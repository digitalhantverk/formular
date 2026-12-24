// Kontroll av Turnstile-biljetten hos Cloudflare (Siteverify). Webbläsarens del av Turnstile
// skyddar ingenting på egen hand; det är den här kontrollen som avgör.
// Docs: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
import type { HumanVerifier, Verdict } from '../../application/ports';

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** En biljett gäller i 5 minuter enligt Cloudflare. */
const MAX_AGE_MS = 5 * 60 * 1000;
/** Tillåten skillnad mellan klockor, om biljetten verkar utfärdad lite i framtiden. */
const CLOCK_SKEW_MS = 60 * 1000;
const TIMEOUT_MS = 5000;
/** Felkoder som är vårt eller Cloudflares fel: fel hemlig nyckel, eller ett internt fel. */
const NOT_THE_VISITOR = ['missing-input-secret', 'invalid-input-secret', 'internal-error'];

export interface TurnstileOptions {
  token: string;
  secret: string;
  /** Besökarens IP-adress (CF-Connecting-IP), som Cloudflare använder i sin bedömning. */
  remoteIp: string;
  hostnames: readonly string[];
  /** Åtgärden formuläret anger (data-action). Biljetter för andra åtgärder avvisas. */
  action: string;
  /** Cloudflares testnycklar godkänns bara i torrläge (se isTestSecret). */
  allowTestSecret: boolean;
  fetch: typeof fetch;
  now: () => number;
  uuid: () => string;
}

/**
 * Cloudflares testnycklar (1x…, 2x…, 3x…) ger alltid samma svar och saknar värdnamn och
 * åtgärd. De får aldrig användas när mejl skickas på riktigt.
 * Docs: https://developers.cloudflare.com/turnstile/troubleshooting/testing/
 */
export function isTestSecret(secret: string): boolean {
  return /^[1-3]x0+AA$/.test(secret);
}

interface SiteverifyResponse {
  success?: unknown;
  hostname?: unknown;
  action?: unknown;
  challenge_ts?: unknown;
  'error-codes'?: unknown;
}

/** Felkoder från Cloudflare, rensade så att de är säkra att logga. */
function errorCodes(data: SiteverifyResponse): string[] {
  const codes = Array.isArray(data['error-codes']) ? data['error-codes'] : [];
  return codes.filter((c): c is string => typeof c === 'string' && /^[a-z0-9-]{1,64}$/.test(c));
}

async function callSiteverify(
  options: TurnstileOptions,
  idempotencyKey: string,
): Promise<SiteverifyResponse | null> {
  const body = new FormData();
  body.append('secret', options.secret);
  body.append('response', options.token);
  body.append('remoteip', options.remoteIp);
  body.append('idempotency_key', idempotencyKey);
  try {
    const response = await options.fetch(SITEVERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const data: unknown = await response.json();
    return data && typeof data === 'object' ? (data as SiteverifyResponse) : null;
  } catch {
    return null;
  }
}

export async function verifyTurnstile(options: TurnstileOptions): Promise<Verdict> {
  const testSecret = isTestSecret(options.secret);
  if (testSecret && !options.allowTestSecret) {
    return { ok: false, reason: 'unavailable', codes: ['test-secret-not-allowed'] };
  }

  // Ett nytt försök vid nätverksfel eller internt fel hos Cloudflare, med samma nyckel så att
  // biljetten inte räknas som använd två gånger.
  const idempotencyKey = options.uuid();
  let data = await callSiteverify(options, idempotencyKey);
  if (data === null || errorCodes(data).includes('internal-error')) {
    data = await callSiteverify(options, idempotencyKey);
  }
  if (data === null) return { ok: false, reason: 'unavailable', codes: ['siteverify-unreachable'] };

  const codes = errorCodes(data);
  if (data.success !== true) {
    return {
      ok: false,
      reason: codes.some((code) => NOT_THE_VISITOR.includes(code)) ? 'unavailable' : 'rejected',
      codes,
    };
  }

  // Testnycklarnas svar har alltid värdnamnet example.com och ingen åtgärd, så de här
  // kontrollerna går bara att göra med riktiga nycklar.
  if (testSecret) return { ok: true };

  const hostname = typeof data.hostname === 'string' ? data.hostname.toLowerCase() : '';
  if (!options.hostnames.includes(hostname)) {
    return { ok: false, reason: 'rejected', codes: ['hostname-mismatch'] };
  }
  if (data.action !== options.action) {
    return { ok: false, reason: 'rejected', codes: ['action-mismatch'] };
  }
  const issued = typeof data.challenge_ts === 'string' ? Date.parse(data.challenge_ts) : NaN;
  const age = options.now() - issued;
  if (!Number.isFinite(issued) || age > MAX_AGE_MS || age < -CLOCK_SKEW_MS) {
    return { ok: false, reason: 'rejected', codes: ['token-too-old'] };
  }
  return { ok: true };
}

/** Det som är samma för alla inskick: nyckeln, värdnamnen och omvärlden. */
export type TurnstileSettings = Omit<TurnstileOptions, 'token' | 'action' | 'remoteIp'>;

/** Turnstile som människokontroll för användningsfallet. */
export function turnstileVerifier(settings: TurnstileSettings): HumanVerifier {
  return {
    verify: (token, { action, remoteIp }) =>
      verifyTurnstile({ ...settings, token, action, remoteIp }),
  };
}
