// Gemensamma hjälpmedel för testerna: ett påhittat inskick, låtsade bindningar och Turnstile.
import {
  handleRequest,
  type Deps,
  type Env,
  type LogEvent,
  type OutgoingEmail,
  type RateLimit,
} from '../src/index';
import { exampleConfig } from '../example/config';
import type {
  HumanVerifier,
  Mailer,
  SendResult,
  Verdict,
  VerifyCheck,
} from '../src/application/ports';
import type { Message } from '../src/domain/message';

export const ORIGIN = 'https://exempel.pages.dev';
export const KONTAKT = `${ORIGIN}/api/kontakt`;
export const BESTALL = `${ORIGIN}/api/bestall`;
/** Lördag 19 december 2026, kl. 11 svensk tid. */
export const NOW = Date.parse('2026-12-19T10:00:00Z');
export const REAL_SECRET = '0x4AAAAAAAexempelHemligNyckel';
export const TEST_SECRET = '1x0000000000000000000000000000000AA';

export const contactFields = {
  name: 'Anna Andersson',
  company: 'Annas Bageri',
  email: 'anna@example.com',
  phone: '070-174 06 05',
  message: 'Hej!\nJag vill ha en hemsida.',
  _gotcha: '',
  'cf-turnstile-response': 'token-abc.123',
};

export const orderFields = {
  name: 'Bo Berg',
  email: 'bo@example.com',
  cake: 'Prinsesstårta',
  servings: '12',
  date: '2026-12-23',
  gluten_free: 'on',
  note: 'Grattis Lisa!',
  _gotcha: '',
  'cf-turnstile-response': 'token-abc.123',
};

export function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}

export function request(
  body: BodyInit | null = form(contactFields),
  headers: Record<string, string> = {},
  method = 'POST',
  url = KONTAKT,
): Request {
  return new Request(url, {
    method,
    body: method === 'GET' ? null : body,
    headers: {
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      'cf-connecting-ip': '192.0.2.1',
      ...headers,
    },
  });
}

/** En hastighetsgräns som släpper igenom `allow` anrop och sedan säger nej. */
export function limiter(allow = Infinity): RateLimit & { keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    async limit({ key }) {
      keys.push(key);
      return { success: keys.length <= allow };
    },
  };
}

export const goodSiteverify = (action = 'kontakt') => ({
  success: true,
  hostname: 'exempel.pages.dev',
  action,
  challenge_ts: new Date(NOW - 30_000).toISOString(),
});

export interface Setup {
  env?: Partial<Env>;
  siteverify?: Record<string, unknown> | 'down';
}

export function setup({ env = {}, siteverify }: Setup = {}) {
  const sent: OutgoingEmail[] = [];
  const logs: { event: LogEvent; details?: Record<string, string | string[]> }[] = [];
  const verifyCalls: FormData[] = [];
  const fullEnv: Env = {
    MODE: 'dry-run',
    ALLOWED_ORIGINS: ORIGIN,
    TURNSTILE_HOSTNAMES: 'exempel.pages.dev',
    TURNSTILE_SECRET_KEY: REAL_SECRET,
    SITE_NAME: 'Exempelsajten',
    RL_CLIENT: limiter(),
    RL_GLOBAL: limiter(),
    ...env,
  };
  const deps: Deps = {
    fetch: async (_input, init) => {
      const body = init?.body as FormData;
      verifyCalls.push(body);
      if (siteverify === 'down') throw new Error('nätverksfel');
      return Response.json(siteverify ?? goodSiteverify());
    },
    now: () => NOW,
    uuid: () => '00000000-0000-4000-8000-000000000000',
    log: (event, details) => logs.push({ event, details }),
  };
  const sendEnv: Partial<Env> = {
    MODE: 'send',
    MAIL_FROM: 'formular@exempel.se',
    MAIL_TO: 'agare@example.com',
    EMAIL: {
      async send(message) {
        sent.push(message);
      },
    },
  };
  return { env: fullEnv, deps, sent, logs, verifyCalls, sendEnv };
}

export async function call(req: Request, s: ReturnType<typeof setup>) {
  const res = await handleRequest(req, s.env, exampleConfig, s.deps);
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, res };
}

// Låtsade portar för användningsfallet (application/), så att det kan testas utan HTTP och
// utan Cloudflare.

/** En människokontroll som alltid svarar `verdict` och minns vad den fick. */
export function fakeVerifier(verdict: Verdict = { ok: true }) {
  const calls: { token: string; check: VerifyCheck }[] = [];
  const verifier: HumanVerifier = {
    async verify(token, check) {
      calls.push({ token, check });
      return verdict;
    },
  };
  return { verifier, calls };
}

/** En brevlåda som svarar `result` och minns vad den fick. */
export function fakeMailer(result: SendResult = { ok: true }) {
  const messages: Message[] = [];
  const mailer: Mailer = {
    async send(message) {
      messages.push(message);
      return result;
    },
  };
  return { mailer, messages };
}
