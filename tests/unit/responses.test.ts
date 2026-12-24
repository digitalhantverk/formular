// Varje stopp i HTTP-skyddet och varje utfall av användningsfallet blir exakt ett svar och
// högst en loggrad, på ett enda ställe. Svaren är allmänt hållna, och loggraden innehåller aldrig något besökaren skrivit.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Outcome } from '../../src/application/submit-form';
import {
  crashed,
  reject,
  respond,
  writeLog,
  type LogEvent,
  type Rejection,
} from '../../src/adapters/http/responses';

type Log = { event: LogEvent; details?: Record<string, string | string[]> };

async function check(outcome: Outcome) {
  const logs: Log[] = [];
  const res = respond(outcome, '/api/kontakt', (event, details) => logs.push({ event, details }));
  return { status: res.status, body: await res.json(), logs, headers: res.headers };
}

describe('respond', () => {
  it.each<[Outcome, number, Record<string, unknown>, Log]>([
    [
      { kind: 'invalid', field: 'email' },
      400,
      { ok: false, error: 'invalid', field: 'email' },
      { event: 'invalid', details: { form: '/api/kontakt', field: 'email' } },
    ],
    [
      { kind: 'honeypot' },
      200,
      { ok: true },
      { event: 'honeypot', details: { form: '/api/kontakt' } },
    ],
    [
      { kind: 'human-rejected', codes: ['invalid-input-response'] },
      403,
      { ok: false, error: 'turnstile' },
      {
        event: 'turnstile-rejected',
        details: { form: '/api/kontakt', codes: ['invalid-input-response'] },
      },
    ],
    [
      { kind: 'verifier-unavailable', codes: ['siteverify-unreachable'] },
      503,
      { ok: false, error: 'unavailable' },
      {
        event: 'turnstile-unavailable',
        details: { form: '/api/kontakt', codes: ['siteverify-unreachable'] },
      },
    ],
    [
      { kind: 'dry-run' },
      200,
      { ok: true, dryRun: true },
      { event: 'dry-run', details: { form: '/api/kontakt' } },
    ],
    [
      { kind: 'send-failed', code: 'E_X' },
      502,
      { ok: false, error: 'unavailable' },
      { event: 'send-failed', details: { form: '/api/kontakt', code: 'E_X' } },
    ],
    [{ kind: 'sent' }, 200, { ok: true }, { event: 'sent', details: { form: '/api/kontakt' } }],
  ])('%o → %i', async (outcome, status, body, log) => {
    const result = await check(outcome);
    expect(result.status).toBe(status);
    expect(result.body).toEqual(body);
    expect(result.logs).toEqual([log]);
  });

  it('alla svar har säkerhetshuvudena och JSON som typ', async () => {
    const { headers } = await check({ kind: 'sent' });
    expect(headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(headers.get('cache-control')).toBe('no-store');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('referrer-policy')).toBe('no-referrer');
  });
});

describe('reject', () => {
  it.each<[Rejection, number, string, Log | null, Record<string, string>]>([
    [{ kind: 'not-found' }, 404, 'not_found', null, {}],
    [{ kind: 'method' }, 405, 'method', null, { allow: 'POST' }],
    [
      { kind: 'not-configured', mode: 'send' },
      503,
      'unavailable',
      { event: 'not-configured', details: { mode: 'send' } },
      {},
    ],
    [{ kind: 'forbidden-origin' }, 403, 'forbidden', { event: 'forbidden-origin' }, {}],
    [{ kind: 'forbidden-fetch-site' }, 403, 'forbidden', { event: 'forbidden-fetch-site' }, {}],
    [{ kind: 'unsupported' }, 415, 'unsupported', { event: 'unsupported' }, {}],
    [{ kind: 'missing-client-ip' }, 503, 'unavailable', { event: 'missing-client-ip' }, {}],
    [
      { kind: 'rate-limited', scope: 'global' },
      429,
      'rate_limited',
      { event: 'rate-limited', details: { scope: 'global' } },
      { 'retry-after': '60' },
    ],
    [{ kind: 'too-large' }, 413, 'too_large', { event: 'too-large' }, {}],
    [{ kind: 'unreadable' }, 400, 'invalid', { event: 'unreadable' }, {}],
    [{ kind: 'invalid-client-error' }, 400, 'invalid', { event: 'invalid-client-error' }, {}],
  ])('%o → %i %s', async (rejection, status, error, log, headers) => {
    const logs: Log[] = [];
    const res = reject(rejection, (event, details) =>
      logs.push(details === undefined ? { event } : { event, details }),
    );
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ ok: false, error });
    expect(logs).toEqual(log === null ? [] : [log]);
    for (const [name, value] of Object.entries(headers)) expect(res.headers.get(name)).toBe(value);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('crashed', () => {
  it.each<[unknown, string]>([
    [new TypeError('anna@example.com skrev något'), 'TypeError'],
    [new Error('hemligt'), 'Error'],
    [Object.assign(new Error(), { name: 'Anna Andersson' }), 'unknown'],
    [{ name: 'a'.repeat(65) }, 'unknown'],
    [{ name: 42 }, 'unknown'],
    ['bara text', 'unknown'],
    [null, 'unknown'],
  ])('ett oväntat fel ger 500 och loggar bara feltypen: %o', async (error, type) => {
    const logs: Log[] = [];
    const res = crashed(error, (event, details) => logs.push({ event, details }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: 'unavailable' });
    expect(logs).toMatchObject([{ event: 'error', details: { type } }]);
    expect(JSON.stringify(logs)).not.toMatch(/anna|hemligt/i);
  });
});

describe('platsen i koden vid ett oväntat fel', () => {
  /** Det som loggas för ett fel med den här stackspårningen. */
  const at = (error: unknown) => {
    const logs: Log[] = [];
    crashed(error, (event, details) => logs.push({ event, details }));
    return logs[0].details?.at;
  };
  const withStack = (stack: unknown, message = 'x') =>
    Object.assign(new Error(message), { stack }) as Error;

  it('står med funktion, rad och kolumn, men utan filnamn', () => {
    const stack = [
      'Error: x',
      '    at parseSubmission (file:///srv/index.js:120:7)',
      '    at async Object.fetch (index.js:9:1)',
      '    at new Reader (index.js:3:2)',
      '    at sen (index.js:1:1)',
    ].join('\n');
    expect(at(withStack(stack))).toEqual([
      'parseSubmission:120:7',
      'Object.fetch:9:1',
      'Reader:3:2',
    ]);
  });

  it.each([
    ['anonym funktion', '    at file:///srv/index.js:5:6', ['anonym:5:6']],
    ['metod med annat namn', '    at Foo.bar [as baz] (index.js:5:6)', ['Foo.bar:5:6']],
    ['<anonymous>', '    at Object.<anonymous> (index.js:5:6)', ['Object.<anonymous>:5:6']],
  ])('klarar %s', (_, line, expected) => {
    expect(at(withStack(`Error: x\n${line}`))).toEqual(expected);
  });

  it('hoppar över rader utan plats', () => {
    const stack = 'Error: x\n    at String.normalize (<anonymous>)\n    at clean (index.js:4:2)';
    expect(at(withStack(stack))).toEqual(['clean:4:2']);
  });

  it('ett riktigt fel har en plats', () => {
    function gickSonder() {
      return new TypeError('anna@example.com');
    }
    expect(at(gickSonder())).toEqual(
      expect.arrayContaining([expect.stringMatching(/^gickSonder:\d+:\d+$/)]),
    );
  });

  it('ett fel utan meddelande har en plats', () => {
    expect(at(withStack('Error\n    at clean (index.js:4:2)', ''))).toEqual(['clean:4:2']);
  });

  // Besökarens text kan hamna i felmeddelandet, och meddelandet står först i spårningen.
  it('ett meddelande som ser ut som en rad i spårningen loggas inte', () => {
    const message = 'x\n    at AnnaAndersson (hemligt:1:2)';
    const stack = `Error: ${message}\n    at clean (index.js:4:2)`;
    expect(at(withStack(stack, message))).toEqual(['clean:4:2']);
  });

  it.each<[string, unknown]>([
    ['spårningen börjar med något annat', withStack('Annat: x\n    at Anna (index.js:1:2)')],
    ['meddelandet är längre i spårningen', withStack('Error: x, Anna\n    at Anna (a:1:2)')],
    ['spårningen saknas', withStack(undefined)],
    ['spårningen är tom', withStack('Error: x\n')],
    [
      'det inte är ett fel',
      { name: 'Error', message: 'x', stack: 'Error: x\n    at Anna (a:1:2)' },
    ],
    ['det är null', null],
  ])('utelämnas när %s', (_, error) => {
    const logs: Log[] = [];
    crashed(error, (event, details) => logs.push({ event, details }));
    expect(logs[0].details).not.toHaveProperty('at');
  });
});

describe('nivån i loggen', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each<['info' | 'warn' | 'error', LogEvent[]]>([
    ['info', ['sent', 'dry-run']],
    [
      'warn',
      [
        'invalid',
        'honeypot',
        'turnstile-rejected',
        'forbidden-origin',
        'forbidden-fetch-site',
        'unsupported',
        'rate-limited',
        'too-large',
        'unreadable',
        'client-error',
        'invalid-client-error',
      ],
    ],
    [
      'error',
      ['not-configured', 'missing-client-ip', 'turnstile-unavailable', 'send-failed', 'error'],
    ],
  ])('%s', (level, events) => {
    const lines: Record<string, string[]> = { info: [], warn: [], error: [] };
    for (const method of ['info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((line: string) => lines[method].push(line));
    }
    for (const event of events) writeLog(event, { form: '/api/kontakt' });
    const expected = events.map((event) => JSON.stringify({ event, form: '/api/kontakt' }));
    expect(lines).toEqual({ info: [], warn: [], error: [], [level]: expected });
  });
});
