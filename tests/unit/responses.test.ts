// Varje stopp i HTTP-skyddet och varje utfall av användningsfallet blir exakt ett svar och
// högst en loggrad, på ett enda ställe. Svaren är allmänt hållna, och loggraden innehåller aldrig något besökaren skrivit.
import { describe, expect, it } from 'vitest';
import type { Outcome } from '../../src/application/submit-form';
import { crashed, reject, respond, type Rejection } from '../../src/adapters/http/responses';

type Log = { event: string; details?: Record<string, string | string[]> };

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
    [{ kind: 'unsupported' }, 415, 'unsupported', null, {}],
    [{ kind: 'missing-client-ip' }, 503, 'unavailable', { event: 'missing-client-ip' }, {}],
    [
      { kind: 'rate-limited', scope: 'global' },
      429,
      'rate_limited',
      { event: 'rate-limited', details: { scope: 'global' } },
      { 'retry-after': '60' },
    ],
    [{ kind: 'too-large' }, 413, 'too_large', null, {}],
    [{ kind: 'unreadable' }, 400, 'invalid', null, {}],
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
    expect(logs).toEqual([{ event: 'error', details: { type } }]);
  });
});
