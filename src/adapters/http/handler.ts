// HTTP-sidan av formuläret: tar emot anropet, stoppar allt som inte ska in innan något dyrt
// görs, lämnar inskicket till användningsfallet och gör om utfallet till ett svar.
//
//   1. adress och metod          2. inställningarna (hellre stängt än öppet)
//   3. ursprung och innehållstyp 4. hastighetsgräns
//   5. storleken                 6. användningsfallet: fälten, fällan, Turnstile, mejlet
//
// Inget sparas, och inget som besökaren skrivit loggas.
import type { Clock } from '../../application/ports';
import { submitForm, type SubmitFormContext } from '../../application/submit-form';
import {
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_TIME_ZONE,
  type WorkerConfig,
} from '../../domain/form-config';
import { cloudflareMailer } from '../cloudflare/email';
import type { Env } from '../cloudflare/env';
import { readMode, readSettings, type Settings } from '../cloudflare/settings';
import { turnstileVerifier } from '../cloudflare/turnstile';
import { isFormContentType, readLimitedBody } from './body';
import { reject, respond, withRay, type Log } from './responses';

/** Omvärlden, utbytbar i testerna. */
export interface Deps {
  fetch: typeof fetch;
  now: Clock['now'];
  uuid: () => string;
  /** Loggar en händelse. Får aldrig få något som besökaren skrivit. */
  log: Log;
}

/**
 * Kopplar ihop användningsfallet med Cloudflare: Turnstile som människokontroll och, i skarpt
 * läge, mejltjänsten som brevlåda. Görs per anrop, eftersom miljön kommer med anropet.
 */
function useCaseContext(settings: Settings, config: WorkerConfig, deps: Deps): SubmitFormContext {
  return {
    timeZone: config.timeZone ?? DEFAULT_TIME_ZONE,
    clock: { now: deps.now },
    verifier: turnstileVerifier({
      ...settings.turnstile,
      fetch: deps.fetch,
      now: deps.now,
      uuid: deps.uuid,
    }),
    delivery:
      settings.mode === 'send'
        ? { mode: 'send', mailer: cloudflareMailer(settings.mail) }
        : { mode: 'dry-run' },
  };
}

export async function handleRequest(
  request: Request,
  env: Env,
  config: WorkerConfig,
  deps: Deps,
): Promise<Response> {
  const log = withRay(deps.log, request);

  // 1. Bara formulärens egna adresser, bara POST.
  const url = new URL(request.url);
  const form = config.forms.find((f) => f.path === url.pathname);
  if (!form) return reject({ kind: 'not-found' }, log);
  if (request.method !== 'POST') return reject({ kind: 'method' }, log);

  // 2. Inställningarna måste vara kompletta, annars skickas inget.
  const settings = readSettings(env);
  if (settings === null) return reject({ kind: 'not-configured', mode: readMode(env) }, log);

  // 3. Bara sajten själv får skicka: Origin måste vara samma adress som anropet och stå på
  // listan. Webbläsare sätter Origin på alla POST-anrop och går inte att lura att ändra den.
  const origin = request.headers.get('origin')?.toLowerCase() ?? '';
  if (origin !== url.origin.toLowerCase() || !settings.allowedOrigins.includes(origin)) {
    return reject({ kind: 'forbidden-origin' }, log);
  }
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite !== null && fetchSite !== 'same-origin') {
    return reject({ kind: 'forbidden-fetch-site' }, log);
  }
  const contentType = request.headers.get('content-type');
  if (!isFormContentType(contentType)) return reject({ kind: 'unsupported' }, log);

  // 4. Hastighetsgräns, först per besökare och sedan för alla tillsammans. IP-adressen används
  // bara som nyckel i Cloudflares räknare, som glöms efter en minut. Den sparas inte.
  const ip = request.headers.get('cf-connecting-ip');
  // Cloudflare sätter alltid huvudet. Saknas det har sajten troligen skickat vidare ett nytt
  // anrop i stället för besökarens. Då skulle alla besökare dela samma räknare, så formuläret
  // stängs hellre (hellre stängt än öppet).
  if (!ip) return reject({ kind: 'missing-client-ip' }, log);
  if (!(await settings.rateLimits.client.limit({ key: `ip:${ip}` })).success) {
    return reject({ kind: 'rate-limited', scope: 'client' }, log);
  }
  if (!(await settings.rateLimits.global.limit({ key: 'formular' })).success) {
    return reject({ kind: 'rate-limited', scope: 'global' }, log);
  }

  // 5. Storleken, innan något tolkas.
  const body = await readLimitedBody(request, form.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
  if (body === null) return reject({ kind: 'too-large' }, log);
  let data: FormData;
  try {
    data = await new Response(body, { headers: { 'content-type': contentType } }).formData();
  } catch {
    return reject({ kind: 'unreadable' }, log);
  }

  // 6. Resten är användningsfallet.
  const outcome = await submitForm(
    { form, data, remoteIp: ip, origin: url.origin },
    useCaseContext(settings, config, deps),
  );
  return respond(outcome, form.path, log);
}
