// Gränsfall: exakt på gränsen godtas, ett steg över avvisas. Skrivna för att mutationstesterna
// (Stryker) ska upptäcka om en gräns flyttas, t.ex. om < blir <=.
import { describe, expect, it } from 'vitest';
import {
  FIELD_LIMITS,
  FormConfigError,
  handleRequest,
  validateConfig,
  type FieldConfig,
  type FormConfig,
  type WorkerConfig,
} from '../../src/index';
import { crashed, withRay } from '../../src/adapters/http/responses';
import { isValidDomainLabel, normalizeEmail } from '../../src/domain/email-address';
import { decodePunycode } from '../../src/domain/punycode';
import { isTestSecret } from '../../src/adapters/cloudflare/turnstile';
import { exampleConfig } from '../../example/config';
import {
  NOW,
  ORIGIN,
  call,
  contactFields,
  form,
  goodSiteverify,
  limiter,
  request,
  setup,
} from '../helpers';

const base: FormConfig = {
  path: '/api/kontakt',
  action: 'kontakt',
  subject: 'Ny förfrågan',
  fields: { name: { type: 'text', label: 'Namn', maxLength: 100 } },
};
const withForm = (change: Partial<FormConfig>): WorkerConfig => ({
  forms: [{ ...base, ...change }],
});
const withField = (field: unknown): WorkerConfig =>
  withForm({ fields: { f: field as FieldConfig } });

function inSendMode(options: Parameters<typeof setup>[0] = {}) {
  const s = setup(options);
  Object.assign(s.env, s.sendEnv);
  return s;
}

describe('konfigurationens gränser', () => {
  it.each([
    ['label på 60 tecken', withField({ type: 'tel', label: 'x'.repeat(60) })],
    ['ämne på 150 tecken', withForm({ subject: 'x'.repeat(150) })],
    ['text med maxLength 1', withField({ type: 'text', label: 'T', maxLength: 1 })],
    ['text med maxLength 500', withField({ type: 'text', label: 'T', maxLength: 500 })],
    [
      'textarea med maxLength 10 000',
      withField({ type: 'textarea', label: 'T', maxLength: 10_000 }),
    ],
    ['select med ett val', withField({ type: 'select', label: 'S', options: ['A'] })],
    [
      'select med 50 val',
      withField({
        type: 'select',
        label: 'S',
        options: Array.from({ length: 50 }, (_, i) => `V${i}`),
      }),
    ],
    ['number med min = max', withField({ type: 'number', label: 'N', min: 3, max: 3 })],
    ['number på ± en miljard', withField({ type: 'number', label: 'N', min: -1e9, max: 1e9 })],
    [
      'date med min = max',
      withField({ type: 'date', label: 'D', minDaysAhead: 2, maxDaysAhead: 2 }),
    ],
    ['date med bara min', withField({ type: 'date', label: 'D', minDaysAhead: 0 })],
    ['date med bara max', withField({ type: 'date', label: 'D', maxDaysAhead: 10 })],
    ['email utan replyTo', withField({ type: 'email', label: 'E' })],
    ['maxBodyBytes 1024', withForm({ maxBodyBytes: 1024 })],
    ['maxBodyBytes 65536', withForm({ maxBodyBytes: 65_536 })],
    [
      '30 fält',
      withForm({
        fields: Object.fromEntries(
          Array.from({ length: 30 }, (_, i) => [`f${i}`, { type: 'tel', label: 'T' }]),
        ),
      }),
    ],
    [
      'replyTo på ett fält som inte är e-post (ignoreras)',
      withForm({
        fields: {
          e: { type: 'email', label: 'E', replyTo: true },
          t: { type: 'text', label: 'T', maxLength: 5, replyTo: true } as unknown as FieldConfig,
        },
      }),
    ],
    ['tidszon UTC', { forms: [base], timeZone: 'UTC' }],
  ] as [string, WorkerConfig][])('godtar %s', (_, config) => {
    expect(() => validateConfig(config)).not.toThrow();
  });

  it.each([
    ['label på 61 tecken', withField({ type: 'tel', label: 'x'.repeat(61) })],
    ['ämne på 151 tecken', withForm({ subject: 'x'.repeat(151) })],
    [
      'select med 51 val',
      withField({
        type: 'select',
        label: 'S',
        options: Array.from({ length: 51 }, (_, i) => `V${i}`),
      }),
    ],
    [
      'number över en miljard (max)',
      withField({ type: 'number', label: 'N', min: 0, max: 1e9 + 1 }),
    ],
    [
      'number under minus en miljard (min)',
      withField({ type: 'number', label: 'N', min: -1e9 - 1, max: 0 }),
    ],
    ['date med bara ett ogiltigt max', withField({ type: 'date', label: 'D', maxDaysAhead: 1.5 })],
    ['maxLength som text', withField({ type: 'text', label: 'T', maxLength: '100' })],
    ['maxBodyBytes med decimaler', withForm({ maxBodyBytes: 2048.5 })],
    ['maxBodyBytes 1023', withForm({ maxBodyBytes: 1023 })],
    ['maxBodyBytes 65537', withForm({ maxBodyBytes: 65_537 })],
    ['ett fält som är null', withForm({ fields: { f: null as unknown as FieldConfig } })],
    ['fields som är null', withForm({ fields: null as unknown as FormConfig['fields'] })],
    ['tidszon som tal', { forms: [base], timeZone: 123 as unknown as string }],
    ['adress med prefix', withForm({ path: 'x/api/kontakt' })],
    ['adress med extra del', withForm({ path: '/api/kontakt/x' })],
    ['adress som inte är text', withForm({ path: 1 as unknown as string })],
    ['action med åäö', withForm({ action: 'beställ' })],
    ['action som inte är text', withForm({ action: 1 as unknown as string })],
  ] as [string, WorkerConfig][])('stoppar %s', (_, config) => {
    expect(() => validateConfig(config)).toThrow(FormConfigError);
  });
});

describe('fältens gränser', () => {
  it.each([
    ['namn på exakt 100 tecken', { name: 'x'.repeat(100) }, 200],
    ['namn på 100 emojis', { name: '🎂'.repeat(100) }, 200],
    ['telefon på exakt 30 tecken', { phone: '0'.repeat(30) }, 200],
    ['telefon på 31 tecken', { phone: '0'.repeat(31) }, 400],
    ['meddelande på exakt 5000 tecken', { message: 'x'.repeat(5000) }, 200],
    ['biljett på exakt 2048 tecken', { 'cf-turnstile-response': 'a'.repeat(2048) }, 200],
    ['biljett med mellanslag runt', { 'cf-turnstile-response': '  token-abc  ' }, 200],
  ])('%s', async (_, change, status) => {
    const s = setup();
    expect((await call(request(form({ ...contactFields, ...change })), s)).status).toBe(status);
  });

  it('skickar den trimmade biljetten till Cloudflare', async () => {
    const s = setup();
    await call(request(form({ ...contactFields, 'cf-turnstile-response': '  token-abc  ' })), s);
    expect(s.verifyCalls[0].get('response')).toBe('token-abc');
  });

  it.each([
    '@example.com',
    'anna@',
    'anna@example.1ab',
    'anna@example.ab1',
    'anna@example.xn--',
    'anna@example.xn--å',
    'anna.@example.com',
  ])('normalizeEmail avvisar %s', (input) => {
    expect(normalizeEmail(input)).toBeNull();
  });

  it('normalizeEmail är snabb även på elaka adresser (ingen ReDoS)', () => {
    const evil = [
      'a.'.repeat(32) + '"',
      'a'.repeat(64) + '"',
      '.'.repeat(64),
      'a'.repeat(200) + '@' + 'b-'.repeat(120) + '.se',
    ];
    const start = performance.now();
    for (let i = 0; i < 1000; i++) for (const e of evil) normalizeEmail(`${e}@example.com`);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('normalizeEmail godtar internationella toppdomäner', () => {
    expect(normalizeEmail('anna@example.xn--p1ai')).toBe('anna@example.xn--p1ai');
  });

  it.each(['x1x0000000000000000000000000000000AA', '1x0000000000000000000000000000000AAx'])(
    'isTestSecret känner inte igen %s',
    (secret) => {
      expect(isTestSecret(secret)).toBe(false);
    },
  );

  it.each(['x2026-12-23', '2026-12-23x', '2026-12-2'])('datum %s avvisas', async (date) => {
    const s = setup({ siteverify: goodSiteverify('bestall') });
    const req = request(
      form({
        name: 'B',
        email: 'b@example.com',
        cake: 'Kladdkaka',
        servings: '10',
        date,
        'cf-turnstile-response': 't',
      }),
      {},
      'POST',
      `${ORIGIN}/api/bestall`,
    );
    expect((await call(req, s)).body).toEqual({ ok: false, error: 'invalid', field: 'date' });
  });

  it('sätter ingen svarsadress från ett e-postfält utan replyTo', async () => {
    const config: WorkerConfig = {
      forms: [{ ...base, fields: { email: { type: 'email', label: 'E-post', required: true } } }],
    };
    const s = inSendMode();
    await handleRequest(
      request(form({ email: 'anna@example.com', 'cf-turnstile-response': 't' })),
      s.env,
      config,
      s.deps,
    );
    expect(s.sent[0]).not.toHaveProperty('replyTo');
    expect(s.sent[0].text).toContain('E-post: anna@example.com');
  });
});

describe('dagens datum räknas i rätt tidszon', () => {
  const late = Date.parse('2026-12-19T23:30:00Z'); // 20 december i Stockholm, 19 i UTC
  const config = (timeZone?: string): WorkerConfig => ({
    timeZone,
    forms: [
      { ...base, fields: { d: { type: 'date', label: 'D', required: true, minDaysAhead: 2 } } },
    ],
  });
  const req = () => request(form({ d: '2026-12-21', 'cf-turnstile-response': 't' }));

  it.each([
    ['Stockholm (standard)', undefined, 400],
    ['UTC', 'UTC', 200],
  ])('%s', async (_, timeZone, status) => {
    const s = setup({
      siteverify: { ...goodSiteverify(), challenge_ts: new Date(late).toISOString() },
    });
    s.deps.now = () => late;
    expect((await handleRequest(req(), s.env, config(timeZone), s.deps)).status).toBe(status);
  });
});

describe('storleken', () => {
  const small: WorkerConfig = { forms: [{ ...base, maxBodyBytes: 1024 }] };
  const body = (bytes: number) => {
    const prefix = 'cf-turnstile-response=t&name=';
    return prefix + 'x'.repeat(bytes - prefix.length);
  };
  const req = (text: string, headers: Record<string, string> = {}) =>
    request(text, { 'content-type': 'application/x-www-form-urlencoded', ...headers });

  it.each([
    ['exakt på gränsen', 1024, 400], // 400: namnet är för långt, men storleken godtogs
    ['en byte över', 1025, 413],
  ])('%s', async (_, bytes, status) => {
    const s = setup();
    expect((await handleRequest(req(body(bytes)), s.env, small, s.deps)).status).toBe(status);
  });

  it.each([
    ['en giltig Content-Length', '60', 200],
    ['Content-Length med bokstäver efter', '60abc', 413],
    ['Content-Length på exakt gränsen', '1024', 200],
    ['Content-Length en byte över', '1025', 413],
  ])('%s', async (_, length, status) => {
    const s = setup();
    const text = 'cf-turnstile-response=t&name=Anna';
    const res = await handleRequest(req(text, { 'content-length': length }), s.env, small, s.deps);
    expect(res.status).toBe(status);
  });

  it.each(['Multipart/Form-Data', ' APPLICATION/X-WWW-FORM-URLENCODED ; charset=utf-8'])(
    'godtar formulärtypen %s',
    async (type) => {
      const res = await call(
        request('cf-turnstile-response=t&name=A&email=a@example.com&message=x', {
          'content-type': type,
        }),
        setup(),
      );
      expect(res.status).not.toBe(415);
    },
  );
});

describe('Turnstiles tidsgränser', () => {
  it.each([
    ['exakt 5 minuter gammal', -5 * 60_000, 200],
    ['5 minuter och 1 ms gammal', -5 * 60_000 - 1, 403],
    ['30 sekunder i framtiden (klockor går olika)', 30_000, 200],
    ['exakt 60 sekunder i framtiden', 60_000, 200],
    ['60 sekunder och 1 ms i framtiden', 60_001, 403],
  ])('en biljett %s', async (_, offset, status) => {
    const s = setup({
      siteverify: { ...goodSiteverify(), challenge_ts: new Date(NOW + offset).toISOString() },
    });
    expect((await call(request(), s)).status).toBe(status);
  });
});

describe('vad som loggas och svaras', () => {
  it.each([
    ['fel värdnamn', { ...goodSiteverify(), hostname: 'ond.example' }, ['hostname-mismatch']],
    ['fel åtgärd', { ...goodSiteverify(), action: 'x' }, ['action-mismatch']],
    [
      'för gammal',
      { ...goodSiteverify(), challenge_ts: new Date(NOW - 3_600_000).toISOString() },
      ['token-too-old'],
    ],
    ['nekad utan felkoder', { success: false }, []],
    [
      'nekad med konstiga felkoder',
      { success: false, 'error-codes': ['<b>bad', 'Bad', 'ok-code'] },
      ['ok-code'],
    ],
  ])('Turnstile %s', async (_, siteverify, codes) => {
    const s = setup({ siteverify });
    await call(request(), s);
    expect(s.logs).toEqual([
      { event: 'turnstile-rejected', details: { form: '/api/kontakt', codes } },
    ]);
  });

  it.each([
    ['testnyckel i skarpt läge', 'test-secret-not-allowed'],
    ['Cloudflare nås inte', 'siteverify-unreachable'],
  ])('Turnstile otillgänglig: %s', async (name, code) => {
    const s = inSendMode({ siteverify: name.includes('nås') ? 'down' : goodSiteverify() });
    if (name.includes('test')) s.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA';
    const { body } = await call(request(), s);
    expect(body).toEqual({ ok: false, error: 'unavailable' });
    expect(s.logs).toEqual([
      { event: 'turnstile-unavailable', details: { form: '/api/kontakt', codes: [code] } },
    ]);
  });

  it.each(['invalid-input-secret', 'missing-input-secret'])(
    'fel hemlig nyckel (%s) är vårt fel, inte besökarens, och prövas inte igen',
    async (code) => {
      const s = setup({ siteverify: { success: false, 'error-codes': [code] } });
      const { status, body } = await call(request(), s);
      expect(status).toBe(503);
      expect(body).toEqual({ ok: false, error: 'unavailable' });
      expect(s.verifyCalls).toHaveLength(1);
      expect(s.logs).toEqual([
        { event: 'turnstile-unavailable', details: { form: '/api/kontakt', codes: [code] } },
      ]);
    },
  );

  it('loggar varje utfall med rätt detaljer', async () => {
    const logs = async (s: ReturnType<typeof setup>, req: Request) => {
      await call(req, s);
      return s.logs;
    };
    expect(await logs(setup(), request())).toEqual([
      { event: 'dry-run', details: { form: '/api/kontakt' } },
    ]);
    expect(await logs(inSendMode(), request())).toEqual([
      { event: 'sent', details: { form: '/api/kontakt' } },
    ]);
    expect(await logs(setup(), request(form({ ...contactFields, _gotcha: 'x' })))).toEqual([
      { event: 'honeypot', details: { form: '/api/kontakt' } },
    ]);
    expect(await logs(setup(), request(form({ ...contactFields, email: 'x' })))).toEqual([
      { event: 'invalid', details: { form: '/api/kontakt', field: 'email' } },
    ]);
    expect(await logs(setup({ env: { RL_CLIENT: limiter(0) } }), request())).toEqual([
      { event: 'rate-limited', details: { scope: 'client' } },
    ]);
    expect(await logs(setup({ env: { RL_GLOBAL: limiter(0) } }), request())).toEqual([
      { event: 'rate-limited', details: { scope: 'global' } },
    ]);
    expect(await logs(setup({ env: { TURNSTILE_SECRET_KEY: '' } }), request())).toEqual([
      { event: 'not-configured', details: { mode: 'dry-run' } },
    ]);
    const send = setup({ env: { MODE: 'send' } });
    expect(await logs(send, request())).toEqual([
      { event: 'not-configured', details: { mode: 'send' } },
    ]);
  });

  it('svarar med ok: false och rätt felkod, och Retry-After även vid den gemensamma gränsen', async () => {
    const global = limiter(0);
    const s = setup({ env: { RL_GLOBAL: global } });
    const { body, res } = await call(request(), s);
    expect(body).toEqual({ ok: false, error: 'rate_limited' });
    expect(res.headers.get('retry-after')).toBe('60');
    expect(global.keys).toEqual(['formular']);
    expect(
      (await call(request(form(contactFields), {}, 'POST', `${ORIGIN}/api/x`), setup())).body,
    ).toEqual({
      ok: false,
      error: 'not_found',
    });
  });

  it('kortar långa felkoder från mejltjänsten', async () => {
    const s = inSendMode();
    s.env.EMAIL = {
      async send() {
        throw Object.assign(new Error(), { code: `E_${'X'.repeat(100)}` });
      },
    };
    await call(request(), s);
    expect(s.logs.at(-1)).toEqual({
      event: 'send-failed',
      details: { form: '/api/kontakt', code: `E_${'X'.repeat(62)}` },
    });
  });

  it.each([
    [
      'ett serverfel med ett "godkänt" svar',
      () => Response.json(goodSiteverify(), { status: 500 }),
      503,
    ],
    ['JSON som är null', () => Response.json(null), 503],
    ['JSON som är text', () => Response.json('success'), 503],
    ['JSON som är en lista', () => Response.json([goodSiteverify()]), 403],
  ])('Cloudflare svarar med %s', async (_, reply, status) => {
    const s = inSendMode();
    s.deps.fetch = async () => reply();
    expect((await call(request(), s)).status).toBe(status);
    expect(s.sent).toHaveLength(0);
  });
});

describe('mejlets text', () => {
  it('ser ut exakt så här', async () => {
    const s = inSendMode();
    await call(request(form({ ...contactFields, company: '' })), s);
    expect(s.sent[0].text).toBe(
      [
        'Nytt inskick från formuläret på https://exempel.pages.dev/api/kontakt.',
        '',
        'Namn: Anna Andersson',
        'Företag: (inget angivet)',
        'E-post: anna@example.com',
        'Telefon: 070-174 06 05',
        '',
        'Meddelande:',
        '> Hej!',
        '> Jag vill ha en hemsida.',
        '',
        '--',
        'Svara på det här mejlet för att svara avsändaren.',
        'Uppgifterna ovan är inte kontrollerade: avsändaren kan ha skrivit vad som helst.',
        'Öppna inga länkar du inte känner igen.',
      ].join('\n'),
    );
  });

  it('exempelkonfigurationen används oförändrad', () => {
    expect(exampleConfig.forms.map((f) => f.path)).toEqual(['/api/kontakt', '/api/bestall']);
  });
});

describe('exakta svar och loggar för varje stopp', () => {
  it.each([
    ['fel metod', () => request(null, {}, 'GET'), 405, 'method', []],
    [
      'fel ursprung',
      () => request(form(contactFields), { origin: 'https://ond.example' }),
      403,
      'forbidden',
      ['forbidden-origin'],
    ],
    [
      'cross-site',
      () => request(form(contactFields), { 'sec-fetch-site': 'cross-site' }),
      403,
      'forbidden',
      ['forbidden-fetch-site'],
    ],
    [
      'fel typ',
      () => request('x', { 'content-type': 'text/plain' }),
      415,
      'unsupported',
      ['unsupported'],
    ],
    [
      'för stort',
      () => request(form({ ...contactFields, message: 'x'.repeat(40_000) })),
      413,
      'too_large',
      ['too-large'],
    ],
    [
      'trasigt',
      () => request('--x', { 'content-type': 'multipart/form-data; boundary=y' }),
      400,
      'invalid',
      ['unreadable'],
    ],
  ] as [string, () => Request, number, string, string[]][])(
    '%s',
    async (_, req, status, error, events) => {
      const s = setup();
      const result = await call(req(), s);
      expect(result.status).toBe(status);
      expect(result.body).toEqual({ ok: false, error });
      expect(s.logs.map((l) => l.event)).toEqual(events);
    },
  );

  it('frågar Cloudflare med POST och räknar internt fel två gånger som otillgängligt', async () => {
    const s = setup();
    const methods: string[] = [];
    s.deps.fetch = async (_input, init) => {
      methods.push(String(init?.method));
      return Response.json({ success: false, 'error-codes': ['internal-error'] });
    };
    expect((await call(request(), s)).status).toBe(503);
    expect(methods).toEqual(['POST', 'POST']);
    expect(s.logs).toEqual([
      {
        event: 'turnstile-unavailable',
        details: { form: '/api/kontakt', codes: ['internal-error'] },
      },
    ]);
  });
});

describe('besökarens IP-adress', () => {
  it.each([
    ['saknas', undefined, 503],
    ['är tom', '', 503],
    ['finns', '192.0.2.1', 200],
  ])('när den %s blir svaret %s', async (_, ip, status) => {
    const headers: Record<string, string> = { origin: ORIGIN };
    if (ip !== undefined) headers['cf-connecting-ip'] = ip;
    const req = new Request(`${ORIGIN}/api/kontakt`, {
      method: 'POST',
      body: form(contactFields),
      headers,
    });
    const s = setup();
    expect((await call(req, s)).status).toBe(status);
    expect(s.verifyCalls).toHaveLength(status === 200 ? 1 : 0);
  });

  it('skickar alltid IP-adressen till Cloudflare', async () => {
    const s = setup();
    await call(request(), s);
    expect(s.verifyCalls[0].get('remoteip')).toBe('192.0.2.1');
  });
});

describe('U+FE0F på gränsen', () => {
  it.each([
    ['ett hjärta', 'Anna ❤️', 200],
    ['två hjärtan', 'Anna ❤️❤️', 200],
    ['hjärta med två U+FE0F', 'Anna ❤\uFE0F\uFE0F', 400],
    ['sifferruta', 'Anna 1️⃣', 200],
    ['siffra med U+FE0F utan ruta', 'Anna 1\uFE0F', 400],
    ['upphovsrätt', 'Anna ©️', 200],
    ['emoji som redan är emoji', 'Anna 😀', 200],
    ['samma emoji med U+FE0F', 'Anna 😀\uFE0F', 400],
  ])('%s', async (_, name, status) => {
    expect((await call(request(form({ ...contactFields, name })), setup())).status).toBe(status);
  });
});

describe('gränserna som sajtens formulär kan använda (FIELD_LIMITS)', () => {
  // Sajten sätter maxlength och pattern från FIELD_LIMITS, så att webbläsaren säger ifrån innan
  // servern behöver göra det. Gränserna måste vara exakt serverns.
  const tel = (value: string) => ({ ...contactFields, phone: value });
  const telPattern = new RegExp(`^(?:${FIELD_LIMITS.tel.pattern})$`, 'v');

  it('telefonmönstret fungerar med flaggan v, som webbläsare använder för pattern', () => {
    expect(() => new RegExp(FIELD_LIMITS.tel.pattern, 'v')).not.toThrow();
  });

  it.each(['070-174 06 05', '+46 (0)70.123', '', '1', 'a', '070/123', '070_123', '#1'])(
    'telefonmönstret och servern är överens om %j',
    async (value) => {
      const { status } = await call(request(form(tel(value))), setup());
      expect(telPattern.test(value)).toBe(status === 200);
    },
  );

  it('telefonens längd', async () => {
    const max = FIELD_LIMITS.tel.maxLength;
    expect((await call(request(form(tel('1'.repeat(max)))), setup())).status).toBe(200);
    expect((await call(request(form(tel('1'.repeat(max + 1)))), setup())).status).toBe(400);
  });

  it('e-postadressens längd', () => {
    const address = (tld: number) =>
      `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(tld)}`;
    expect(address(61)).toHaveLength(FIELD_LIMITS.email.maxLength);
    expect(normalizeEmail(address(61))).not.toBeNull();
    expect(normalizeEmail(address(62))).toBeNull();
  });
});

describe('feltypen i ett oväntat fel', () => {
  it.each([
    ['a'.repeat(64), 'a'.repeat(64)],
    ['a'.repeat(65), 'unknown'],
    ['', 'unknown'],
    ['A', 'A'],
    ['Type_Error', 'unknown'],
  ])('namnet %j loggas som %j', (name, type) => {
    const logs: unknown[] = [];
    crashed(Object.assign(new Error(), { name }), (event, details) =>
      logs.push({ event, details }),
    );
    expect(logs).toMatchObject([{ event: 'error', details: { type } }]);
  });
});

describe('cf-ray på gränsen', () => {
  const logged = (ray: string) => {
    const entries: Record<string, unknown>[] = [];
    withRay(
      (_, details) => entries.push(details ?? {}),
      new Request(ORIGIN, { headers: { 'cf-ray': ray } }),
    )('sent');
    return entries[0];
  };

  it.each(['0123456789abcdef-ARN', 'ffffffffffffffff-SJC', '0123456789abcdef'])(
    'godtar %s',
    (ray) => {
      expect(logged(ray)).toEqual({ ray });
    },
  );

  it.each([
    '0123456789abcde-ARN', // 15 hexsiffror
    '0123456789abcdef0-ARN', // 17
    '0123456789abcdeg-ARN', // inte hex
    '0123456789abcdef-AR', // två bokstäver
    '0123456789abcdef-ARNA', // fyra
    '0123456789abcdef-arn', // gemener
    '0123456789abcdefARN', // inget bindestreck
    '0123456789abcdef -ARN',
    '0123456789abcdef-', // koden saknas
    '0123456789abcde', // utan kod och för kort
  ])('utelämnar %j', (ray) => {
    expect(logged(ray)).toEqual({});
  });
});

describe('punycode på gränsen', () => {
  it.each([
    ['bcher-kva', 'bücher'],
    ['land-4qa', 'öland'],
    ['rksmrgs-5wao1o', 'räksmörgås'],
    ['mnchen-3ya', 'münchen'],
    ['tda', 'ü'],
    ['9ca', 'é'],
    ['zca', 'ß'],
    ['ls8h', '💩'],
    ['dn32g', '\u{10FFFF}'],
    // Exemplen i RFC 3492, avsnitt 7.1.
    ['egbpdaj6bu4bxfgehfvwxn', 'ليهمابتكلموشعربي؟'],
    ['ihqwcrb4cv8a8dqg056pqjye', '他们为什么不说中文'],
    ['4dbcagdahymbxekheh6e0a7fei0b', 'למההםפשוטלאמדבריםעברית'],
    ['i1baa7eci9glrd9b2ae1bj0hfcgg6iyaf8o0a1dig0cd', 'यहलोगहिन्दीक्योंनहींबोलसकतेहैं'],
    ['n8jok5ay5dzabd5bym9f0cm5685rrjetr6pdxa', 'なぜみんな日本語を話してくれないのか'],
    [
      '989aomsvi5e83db1d2a355cv1e0vak1dwrv93d5xbh15a0dt30a5jpsd879ccm6fea98c',
      '세계의모든사람들이한국어를이해한다면얼마나좋을까',
    ],
    ['b1abfaaepdrnnbgefbadotcwatmq2g4l', 'почемужеонинеговорятпорусски'],
    ['3B-ww4c5e180e575a65lsy2b', '3年B組金八先生'],
    ['example-', 'example'],
    ['', ''],
  ])('avkodar %s', (input, expected) => {
    expect(decodePunycode(input)).toBe(expected);
  });

  it.each([
    'zz', // slutar mitt i ett tal
    'ab--x', // bindestreck är ingen siffra
    '-abc', // avgränsaren först betyder att inget kopierades, och då är "-" en siffra
    'A', // bara gemener, som URL-parsern ger
    '{a', // tecknen precis utanför a–z och 0–9
    '`a',
    '/a',
    ':a',
    'å',
    'é-tda', // tecken utanför ASCII före avgränsaren
    '\u0080-tda',
    '99999999', // för stort tal
    '9'.repeat(400) + 'a', // så stort att det annars blir Infinity och NaN
    'bb00h', // kodpunkt över U+10FFFF
  ])('avvisar %s', (input) => {
    expect(decodePunycode(input)).toBeNull();
  });
});

describe('domänens etiketter på gränsen', () => {
  // Direkt mot etiketten, eftersom URL-parsern i Node 22 redan stoppar en del av fallen innan
  // de når kontrollen. I Cloudflares körmiljö gör den inte det.
  it.each(['example', 'a', 'xn--bcher-kva', 'xn--9ca', 'xn--ls8h', 'ab-cd', 'a--b', 'ab--cd'])(
    'godtar %s',
    (label) => {
      expect(isValidDomainLabel(label)).toBe(true);
    },
  );

  it.each([
    'xn--a', // går inte att avkoda
    'xn--abc', // kontrolltecken
    'xn--wca', // versalt Ü, som URL-parsern gör om till ü
    'xn--a-3o0i', // "a＠", som URL-parsern inte godtar
    'xn--ab-r13a', // "a。b", som blir två etiketter
    'xn--example-a', // bara ASCII före avgränsaren och sedan ett tecken som inte blir samma
    'xn--cd', // "xn--" men inte den form tecknen ger
    '-ab',
    'ab-',
  ])('avvisar %s', (label) => {
    expect(isValidDomainLabel(label)).toBe(false);
  });
});
