// Konfigurationen kontrolleras när Workern skapas: fel inställningar ska stoppa den direkt.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createFormWorker,
  FormConfigError,
  validateConfig,
  type FieldConfig,
  type FormConfig,
  type WorkerConfig,
  type Env,
} from '../../src/index';
import { ORIGIN, REAL_SECRET, limiter, request } from '../helpers';
import { exampleConfig } from '../../example/config';

const base: FormConfig = {
  path: '/api/kontakt',
  action: 'kontakt',
  subject: 'Ny förfrågan',
  fields: { name: { type: 'text', label: 'Namn', maxLength: 100 } },
};

function withForm(change: Partial<FormConfig>): WorkerConfig {
  return { forms: [{ ...base, ...change }] };
}

function withField(name: string, field: unknown): WorkerConfig {
  return withForm({ fields: { [name]: field as FieldConfig } });
}

describe('validateConfig', () => {
  it('godtar exempelkonfigurationen', () => {
    expect(() => validateConfig(exampleConfig)).not.toThrow();
  });

  it.each([
    ['inga formulär', { forms: [] }],
    ['felrapporter utanför /api/', { forms: [base], clientErrorPath: '/fel' }],
    ['felrapporter på ett formulärs adress', { forms: [base], clientErrorPath: base.path }],
    ['felrapporter på en adress som inte är text', { forms: [base], clientErrorPath: 1 as never }],
    ['okänd tidszon', { forms: [base], timeZone: 'Mars/Olympus' }],
    ['adress utanför /api/', withForm({ path: '/kontakt' })],
    ['adress med versaler', withForm({ path: '/api/Kontakt' })],
    ['adress med ../', withForm({ path: '/api/../admin' })],
    ['samma adress två gånger', { forms: [base, base] }],
    ['action med mellanslag', withForm({ action: 'kontakt form' })],
    ['tomt ämne', withForm({ subject: ' ' })],
    ['radbrytning i ämnet', withForm({ subject: 'Hej\r\nBcc: offer@example.com' })],
    ['för långt ämne', withForm({ subject: 'x'.repeat(151) })],
    ['för liten maxBodyBytes', withForm({ maxBodyBytes: 100 })],
    ['för stor maxBodyBytes', withForm({ maxBodyBytes: 1_000_000 })],
    ['inga fält', withForm({ fields: {} })],
    [
      'för många fält',
      withForm({
        fields: Object.fromEntries(
          Array.from({ length: 31 }, (_, i) => [`f${i}`, { type: 'tel', label: 'T' }]),
        ),
      }),
    ],
    ['fältnamn med bindestreck', withField('mitt-namn', { type: 'tel', label: 'T' })],
    ['fältnamn med versal', withField('Namn', { type: 'tel', label: 'T' })],
    ['reserverat fältnamn', withField('_gotcha', { type: 'tel', label: 'T' })],
    ['label saknas', withField('name', { type: 'tel' })],
    ['label med radbrytning', withField('name', { type: 'tel', label: 'Namn\nX' })],
    ['okänd typ', withField('name', { type: 'file', label: 'Fil' })],
    ['text utan maxLength', withField('name', { type: 'text', label: 'Namn' })],
    [
      'text med för stor maxLength',
      withField('name', { type: 'text', label: 'N', maxLength: 501 }),
    ],
    ['textarea med maxLength 0', withField('m', { type: 'textarea', label: 'M', maxLength: 0 })],
    ['replyTo som text', withField('e', { type: 'email', label: 'E', replyTo: 'ja' })],
    ['fields som lista', withForm({ fields: [] as unknown as FormConfig['fields'] })],
    ['formulär som är null', { forms: [null] } as unknown as WorkerConfig],
    ['required som text', withField('p', { type: 'tel', label: 'T', required: 'ja' })],
    ['select utan val', withField('c', { type: 'select', label: 'C', options: [] })],
    ['select med dubbletter', withField('c', { type: 'select', label: 'C', options: ['A', 'A'] })],
    ['select med tomt val', withField('c', { type: 'select', label: 'C', options: ['A', ' '] })],
    ['select med mellanslag runt', withField('c', { type: 'select', label: 'C', options: [' A'] })],
    ['number med min > max', withField('n', { type: 'number', label: 'N', min: 5, max: 1 })],
    ['number med decimaler', withField('n', { type: 'number', label: 'N', min: 0.5, max: 1 })],
    ['number utan gräns', withField('n', { type: 'number', label: 'N', min: 0 })],
    ['number över en miljard', withField('n', { type: 'number', label: 'N', min: 0, max: 2e9 })],
    [
      'date med min > max',
      withField('d', { type: 'date', label: 'D', minDaysAhead: 5, maxDaysAhead: 1 }),
    ],
    ['date med decimaler', withField('d', { type: 'date', label: 'D', minDaysAhead: 1.5 })],
    [
      'två svarsadresser',
      withForm({
        fields: {
          a: { type: 'email', label: 'A', replyTo: true },
          b: { type: 'email', label: 'B', replyTo: true },
        },
      }),
    ],
  ] as [string, WorkerConfig][])('stoppar %s', (_, config) => {
    expect(() => validateConfig(config)).toThrow(FormConfigError);
  });
});

describe('createFormWorker', () => {
  it('kastar direkt vid fel konfiguration, så att Workern inte startar', () => {
    expect(() => createFormWorker({ forms: [] })).toThrow(FormConfigError);
  });

  it('påverkas inte av att konfigurationen ändras efteråt', async () => {
    const config = structuredClone(withForm({}));
    const worker = createFormWorker(config, { log: () => undefined });
    (config.forms as FormConfig[])[0].path = '/api/annat';
    const res = await worker.fetch(new Request('https://x.example/api/kontakt'), {});
    // 405 (fel metod) visar att den ursprungliga adressen fortfarande gäller.
    expect(res.status).toBe(405);
  });

  it('svarar 500 utan detaljer om något oväntat går fel', async () => {
    const worker = createFormWorker(withForm({}), {
      log: () => {
        throw new Error('hemlig detalj');
      },
    });
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(...args);
    try {
      const res = await worker.fetch(
        new Request('https://x.example/api/kontakt', { method: 'POST' }),
        {},
      );
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ ok: false, error: 'unavailable' });
    } finally {
      console.error = original;
    }
    expect(JSON.stringify(errors)).not.toContain('hemlig');
    expect(errors.map((e) => JSON.parse(String(e)))).toMatchObject([
      { event: 'error', type: 'Error' },
    ]);
  });
});

describe('createFormWorker med standardberoenden', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('anropar Turnstile med fetch och loggar bara händelsen som JSON', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return Response.json({ success: false, 'error-codes': ['invalid-input-response'] });
    });
    const warnings: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((line: string) => warnings.push(line));
    const worker = createFormWorker(exampleConfig);
    const env: Env = {
      ALLOWED_ORIGINS: ORIGIN,
      TURNSTILE_HOSTNAMES: 'exempel.pages.dev',
      TURNSTILE_SECRET_KEY: REAL_SECRET,
      RL_CLIENT: limiter(),
      RL_GLOBAL: limiter(),
    };
    const res = await worker.fetch(request(), env);
    expect(res.status).toBe(403);
    expect(calls).toEqual(['https://challenges.cloudflare.com/turnstile/v0/siteverify']);
    expect(warnings.map((w) => JSON.parse(w))).toEqual([
      { event: 'turnstile-rejected', form: '/api/kontakt', codes: ['invalid-input-response'] },
    ]);
    expect(warnings.join()).not.toContain('Anna');
  });

  it('använder riktig klocka och slumpad idempotensnyckel', async () => {
    const keys: string[] = [];
    vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
      keys.push(String((init?.body as FormData).get('idempotency_key')));
      return Response.json({
        success: true,
        hostname: 'exempel.pages.dev',
        action: 'kontakt',
        challenge_ts: new Date().toISOString(),
      });
    });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const env: Env = {
      ALLOWED_ORIGINS: ORIGIN,
      TURNSTILE_HOSTNAMES: 'exempel.pages.dev',
      TURNSTILE_SECRET_KEY: REAL_SECRET,
      RL_CLIENT: limiter(),
      RL_GLOBAL: limiter(),
    };
    const worker = createFormWorker(exampleConfig);
    expect((await worker.fetch(request(), env)).status).toBe(200);
    expect((await worker.fetch(request(), env)).status).toBe(200);
    expect(keys[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(keys[0]).not.toBe(keys[1]);
  });
});
