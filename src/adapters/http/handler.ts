// HTTP-sidan av formuläret: tar emot anropet, stoppar allt som inte ska in innan något dyrt
// görs, lämnar inskicket till användningsfallet och gör om utfallet till ett svar.
//
//   1. adress och metod          2. inställningarna (hellre stängt än öppet)
//   3. ursprung och innehållstyp 4. hastighetsgräns
//   5. storleken                 6. användningsfallet: fälten, fällan, Turnstile, mejlet
//
// Felrapporterna från webbläsaren (clientErrorPath) går genom samma steg 1–5 med egna räknare.
// Inget sparas, och inget som besökaren skrivit loggas.
import type { Clock } from '../../application/ports';
import { submitForm, type SubmitFormContext } from '../../application/submit-form';
import { parseClientError } from '../../domain/client-error';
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
import { noted, reject, respond, withRay, type Log, type Rejection } from './responses';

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

/** Gränserna för ett anrop. Formulären och felrapporterna räknas var för sig. */
interface Limits {
  /** Räknarnas namn i hastighetsgränsen, så att rapporter aldrig tar av formulärens utrymme. */
  clientKey: string;
  globalKey: string;
  maxBodyBytes: number;
}

/** En felrapport är tre korta fält. */
const CLIENT_ERROR_LIMITS: Limits = { clientKey: 'fel', globalKey: 'fel', maxBodyBytes: 512 };

/** Ett anrop som HTTP-skyddet släppt igenom. */
interface Admitted {
  settings: Settings;
  data: FormData;
  /** Besökarens IP-adress. */
  ip: string;
  /** Sajtens adress. */
  origin: string;
}

/** Steg 2–5: allt som stoppas innan innehållet tolkas, lika för formulär och felrapporter. */
async function admit(request: Request, env: Env, limits: Limits): Promise<Admitted | Rejection> {
  // 2. Inställningarna måste vara kompletta, annars skickas inget.
  const settings = readSettings(env);
  if (settings === null) return { kind: 'not-configured', mode: readMode(env) };

  // 3. Bara sajten själv får skicka: Origin måste vara samma adress som anropet och stå på
  // listan. Webbläsare sätter Origin på alla POST-anrop och går inte att lura att ändra den.
  const site = new URL(request.url).origin;
  const origin = request.headers.get('origin')?.toLowerCase() ?? '';
  if (origin !== site.toLowerCase() || !settings.allowedOrigins.includes(origin)) {
    return { kind: 'forbidden-origin' };
  }
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite !== null && fetchSite !== 'same-origin') return { kind: 'forbidden-fetch-site' };
  const contentType = request.headers.get('content-type');
  if (!isFormContentType(contentType)) return { kind: 'unsupported' };

  // 4. Hastighetsgräns, först per besökare och sedan för alla tillsammans. IP-adressen används
  // bara som nyckel i Cloudflares räknare, som glöms efter en minut. Den sparas inte.
  const ip = request.headers.get('cf-connecting-ip');
  // Cloudflare sätter alltid huvudet. Saknas det har sajten troligen skickat vidare ett nytt
  // anrop i stället för besökarens. Då skulle alla besökare dela samma räknare, så formuläret
  // stängs hellre (hellre stängt än öppet).
  if (!ip) return { kind: 'missing-client-ip' };
  const { client, global } = settings.rateLimits;
  if (!(await client.limit({ key: `${limits.clientKey}:${ip}` })).success) {
    return { kind: 'rate-limited', scope: 'client' };
  }
  if (!(await global.limit({ key: limits.globalKey })).success) {
    return { kind: 'rate-limited', scope: 'global' };
  }

  // 5. Storleken, innan något tolkas.
  const body = await readLimitedBody(request, limits.maxBodyBytes);
  if (body === null) return { kind: 'too-large' };
  try {
    const headers = { 'content-type': contentType };
    return { settings, data: await new Response(body, { headers }).formData(), ip, origin: site };
  } catch {
    return { kind: 'unreadable' };
  }
}

export async function handleRequest(
  request: Request,
  env: Env,
  config: WorkerConfig,
  deps: Deps,
): Promise<Response> {
  const log = withRay(deps.log, request);

  // 1. Bara formulärens egna adresser och felrapporternas, bara POST.
  const { pathname } = new URL(request.url);
  const form = config.forms.find((f) => f.path === pathname);
  if (!form && pathname !== config.clientErrorPath) return reject({ kind: 'not-found' }, log);
  if (request.method !== 'POST') return reject({ kind: 'method' }, log);

  const admitted = await admit(
    request,
    env,
    form
      ? {
          clientKey: 'ip',
          globalKey: 'formular',
          maxBodyBytes: form.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
        }
      : CLIENT_ERROR_LIMITS,
  );
  if ('kind' in admitted) return reject(admitted, log);
  const { settings, data, ip, origin } = admitted;

  if (!form) {
    const report = parseClientError(data, config.forms);
    return report ? noted(report, log) : reject({ kind: 'invalid-client-error' }, log);
  }

  // 6. Resten är användningsfallet.
  const outcome = await submitForm(
    { form, data, remoteIp: ip, origin },
    useCaseContext(settings, config, deps),
  );
  return respond(outcome, form.path, log);
}
