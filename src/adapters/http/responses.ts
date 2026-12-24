// Alla svar till webbläsaren och alla loggrader för ett inskick, på ett ställe: stoppen i
// HTTP-skyddet (reject), användningsfallets utfall (respond) och oväntade fel (crashed). Svaren är allmänt hållna, så
// att de inte hjälper någon som vill fuska, och loggraderna innehåller bara vad som hände,
// formulärets adress, fältnamn ur konfigurationen, Cloudflares felkoder och platsen i koden.
import type { Outcome } from '../../application/submit-form';
import type { ClientError } from '../../domain/client-error';

/** Felkoderna webbläsaren kan få. */
export type ErrorCode =
  | 'not_found'
  | 'method'
  | 'forbidden'
  | 'unsupported'
  | 'too_large'
  | 'rate_limited'
  | 'invalid'
  | 'turnstile'
  | 'unavailable';

/**
 * Svaret webbläsaren får, som JSON. `dryRun` = torrläge, inget skickades. `field` = fältet som
 * var fel (namnet ur konfigurationen, eller 'unknown' / 'turnstile').
 */
export type FormResponse =
  { ok: true; dryRun?: true } | { ok: false; error: ErrorCode; field?: string };

type Level = 'info' | 'warn' | 'error';

/**
 * Varje händelse och dess nivå i loggen, så att det går att se på nivån om någon måste göra något:
 * info = som det ska, warn = stoppat eller besökarens problem, error = fel hos oss eller Cloudflare.
 */
const LEVELS = {
  sent: 'info',
  'dry-run': 'info',

  invalid: 'warn',
  honeypot: 'warn',
  'turnstile-rejected': 'warn',
  'forbidden-origin': 'warn',
  'forbidden-fetch-site': 'warn',
  unsupported: 'warn',
  'rate-limited': 'warn',
  'too-large': 'warn',
  unreadable: 'warn',
  // Rapporten kommer från webbläsaren och går att förfalska, så den blir aldrig error.
  'client-error': 'warn',
  'invalid-client-error': 'warn',

  'not-configured': 'error',
  'missing-client-ip': 'error',
  'turnstile-unavailable': 'error',
  'send-failed': 'error',
  error: 'error',
} as const satisfies Record<string, Level>;

export type LogEvent = keyof typeof LEVELS;

/** Loggar en händelse. Får aldrig få något som besökaren skrivit. */
export type Log = (event: LogEvent, details?: Record<string, string | string[]>) => void;

/** Skriver händelsen som en rad JSON i Cloudflares logg, på händelsens nivå. */
export const writeLog: Log = (event, details) => {
  const line = JSON.stringify({ event, ...details });
  switch (LEVELS[event]) {
    case 'info':
      return console.info(line);
    case 'warn':
      return console.warn(line);
    case 'error':
      return console.error(line);
  }
};

/**
 * Cloudflares id för ett anrop: 16 hexsiffror, i webbläsaren följda av en flygplatskod
 * (8f1e2d3c4b5a6978-ARN). Workern får det utan koden.
 */
const RAY = /^[0-9a-f]{16}(?:-[A-Z]{3})?$/;

/**
 * Lägger anropets cf-ray i varje loggrad, så att samma inskick kan följas från sajtens
 * Pages-funktion till Workern. Huvudet går att förfalska, så det tas bara med om det ser ut som
 * ett ray-id; annars utelämnas det.
 */
export function withRay(log: Log, request: Request): Log {
  const ray = request.headers.get('cf-ray') ?? '';
  if (!RAY.test(ray)) return log;
  return (event, details) => log(event, { ...details, ray });
}

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

function json(status: number, body: FormResponse, extra: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...extra },
  });
}

function fail(status: number, error: ErrorCode, extra: HeadersInit = {}): Response {
  return json(status, { ok: false, error }, extra);
}

/** Varför HTTP-skyddet stoppade anropet, innan användningsfallet fick det. */
export type Rejection =
  | { kind: 'not-found' }
  | { kind: 'method' }
  | { kind: 'not-configured'; mode: 'send' | 'dry-run' }
  | { kind: 'forbidden-origin' }
  | { kind: 'forbidden-fetch-site' }
  | { kind: 'unsupported' }
  | { kind: 'missing-client-ip' }
  | { kind: 'rate-limited'; scope: 'client' | 'global' }
  | { kind: 'too-large' }
  /** Kroppen gick inte att läsa som formulär. */
  | { kind: 'unreadable' }
  /** Felrapporten från webbläsaren innehöll något annat än de fasta koderna. */
  | { kind: 'invalid-client-error' };

/**
 * Ett stopp i HTTP-skyddet som svar. Fel adress och metod loggas inte: det är robotar som letar,
 * och säger inget om formuläret. Resten kan betyda att sajtens eget formulär är trasigt.
 */
export function reject(rejection: Rejection, log: Log): Response {
  switch (rejection.kind) {
    case 'not-found':
      return fail(404, 'not_found');
    case 'method':
      return fail(405, 'method', { allow: 'POST' });
    case 'not-configured':
      log('not-configured', { mode: rejection.mode });
      return fail(503, 'unavailable');
    case 'forbidden-origin':
    case 'forbidden-fetch-site':
      log(rejection.kind);
      return fail(403, 'forbidden');
    case 'unsupported':
      log('unsupported');
      return fail(415, 'unsupported');
    case 'missing-client-ip':
      log('missing-client-ip');
      return fail(503, 'unavailable');
    case 'rate-limited':
      log('rate-limited', { scope: rejection.scope });
      return fail(429, 'rate_limited', { 'retry-after': '60' });
    case 'too-large':
      log('too-large');
      return fail(413, 'too_large');
    case 'unreadable':
    case 'invalid-client-error':
      log(rejection.kind);
      return fail(400, 'invalid');
  }
}

/**
 * Användningsfallets utfall som svar, med en loggrad för varje. `formPath` är formulärets
 * adress, t.ex. /api/kontakt.
 */
export function respond(outcome: Outcome, formPath: string, log: Log): Response {
  switch (outcome.kind) {
    case 'invalid':
      log('invalid', { form: formPath, field: outcome.field });
      // Fältets namn kommer från konfigurationen, inte från besökaren, och hjälper formuläret
      // att visa var felet är.
      return json(400, { ok: false, error: 'invalid', field: outcome.field });
    case 'honeypot':
      // Boten får ett vanligt svar, så att den inte lär sig något.
      log('honeypot', { form: formPath });
      return json(200, { ok: true });
    case 'human-rejected':
      log('turnstile-rejected', { form: formPath, codes: outcome.codes });
      return fail(403, 'turnstile');
    case 'verifier-unavailable':
      log('turnstile-unavailable', { form: formPath, codes: outcome.codes });
      return fail(503, 'unavailable');
    case 'dry-run':
      log('dry-run', { form: formPath });
      return json(200, { ok: true, dryRun: true });
    case 'send-failed':
      log('send-failed', { form: formPath, code: outcome.code });
      return fail(502, 'unavailable');
    case 'sent':
      log('sent', { form: formPath });
      return json(200, { ok: true });
  }
}

/** Svaret på en felrapport från webbläsaren. Den innehåller bara fasta koder (client-error.ts). */
export function noted(report: ClientError, log: Log): Response {
  log('client-error', { ...report });
  return json(200, { ok: true });
}

/** En rad i en stackspårning: "    at namn (fil:rad:kolumn)" eller "    at fil:rad:kolumn". */
const FRAME =
  /^ +at (?:(?:async |new )?([\w$.<>]{1,80}) (?:\[as [\w$]{1,80}\] )?\()?[^()]*:(\d{1,9}):(\d{1,9})\)?$/;
const MAX_FRAMES = 3;

/**
 * Var i koden felet uppstod: de översta raderna i stackspårningen som "funktion:rad:kolumn".
 * Spårningen börjar med felmeddelandet, som kan innehålla inskicket. Den delen måste gå att
 * känna igen och ta bort exakt, annars loggas ingen plats alls.
 */
function crashSite(error: unknown): string[] {
  if (!(error instanceof Error) || typeof error.stack !== 'string') return [];
  const heading = error.message === '' ? error.name : `${error.name}: ${error.message}`;
  if (!error.stack.startsWith(`${heading}\n`)) return [];
  return error.stack
    .slice(heading.length + 1)
    .split('\n')
    .map((line) => FRAME.exec(line))
    .filter((frame) => frame !== null)
    .slice(0, MAX_FRAMES)
    .map(([, name = 'anonym', row, column]) => `${name}:${row}:${column}`);
}

/**
 * Ett oväntat fel (en bugg) som svar. Bara feltypen loggas, och bara om den ser ut som ett
 * vanligt namn (TypeError, RangeError …), och platsen i koden. Aldrig meddelandet, som i värsta
 * fall kan innehålla inskicket.
 */
export function crashed(error: unknown, log: Log): Response {
  const name = (error as { name?: unknown } | null)?.name;
  const at = crashSite(error);
  log('error', {
    type: typeof name === 'string' && /^[A-Za-z]{1,64}$/.test(name) ? name : 'unknown',
    ...(at.length > 0 ? { at } : {}),
  });
  return fail(500, 'unavailable');
}
