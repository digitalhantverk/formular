// Hela kedjan i handleRequest: varje kontroll prövas med elaka exempel. Turnstile och
// mejltjänsten är låtsade, så inget lämnar datorn.
import { describe, expect, it } from 'vitest';
import type { Env } from '../../src/index';
import {
  BESTALL,
  ORIGIN,
  KONTAKT,
  REAL_SECRET,
  TEST_SECRET,
  NOW,
  call,
  contactFields,
  form,
  goodSiteverify,
  limiter,
  orderFields,
  request,
  setup,
} from '../helpers';

describe('lyckade inskick', () => {
  it('kontrollerar allt men skickar inget i torrläge', async () => {
    const s = setup();
    const { status, body, res } = await call(request(), s);
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, dryRun: true });
    expect(s.sent).toHaveLength(0);
    expect(s.verifyCalls).toHaveLength(1);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toContain('application/json');
  });

  it('mejlar i skarpt läge, med formulärets ämne och besökaren som svarsadress', async () => {
    const s = setup();
    Object.assign(s.env, s.sendEnv);
    const { status, body } = await call(request(), s);
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true });
    expect(s.sent).toHaveLength(1);
    const mail = s.sent[0];
    expect(mail.to).toBe('agare@example.com');
    expect(mail.from).toEqual({ email: 'formular@exempel.se', name: 'Exempelsajten (formulär)' });
    expect(mail.replyTo).toBe('anna@example.com');
    expect(mail.subject).toBe('Ny förfrågan från hemsidan');
    expect(mail.text).toContain(`${ORIGIN}/api/kontakt`);
    expect(mail.text).toContain('Namn: Anna Andersson');
    expect(mail.text).toContain('Meddelande:\n> Hej!\n> Jag vill ha en hemsida.');
    expect(mail).not.toHaveProperty('html');
  });

  it('tar emot en tårtbeställning i ett annat formulär med andra fält', async () => {
    const s = setup({ siteverify: goodSiteverify('bestall') });
    Object.assign(s.env, s.sendEnv);
    const { status } = await call(request(form(orderFields), {}, 'POST', BESTALL), s);
    expect(status).toBe(200);
    const mail = s.sent[0];
    expect(mail.subject).toBe('Ny tårtbeställning');
    expect(mail.text).toContain('Tårta: Prinsesstårta');
    expect(mail.text).toContain('Antal bitar: 12');
    expect(mail.text).toContain('Datum: 2026-12-23');
    expect(mail.text).toContain('Glutenfri: Ja');
    expect(mail.text).toContain('Önskemål:\n> Grattis Lisa!');
  });

  it('skickar biljetten, IP-adressen och en idempotensnyckel till Cloudflare', async () => {
    const s = setup();
    await call(request(), s);
    const sentToCloudflare = s.verifyCalls[0];
    expect(sentToCloudflare.get('secret')).toBe(REAL_SECRET);
    expect(sentToCloudflare.get('response')).toBe('token-abc.123');
    expect(sentToCloudflare.get('remoteip')).toBe('192.0.2.1');
    expect(sentToCloudflare.get('idempotency_key')).toBe('00000000-0000-4000-8000-000000000000');
  });

  it('godtar urlencoded och domäner med å, ä och ö', async () => {
    const s = setup();
    const body = new URLSearchParams({ ...contactFields, email: 'anna@bageriet-på-ön.se' });
    const req = request(body.toString(), { 'content-type': 'application/x-www-form-urlencoded' });
    Object.assign(s.env, s.sendEnv);
    expect((await call(req, s)).status).toBe(200);
    expect(s.sent[0].replyTo).toBe('anna@xn--bageriet-p-n-2cb3v.se');
  });

  it('loggar aldrig något som besökaren skrivit', async () => {
    const s = setup();
    Object.assign(s.env, s.sendEnv);
    await call(request(), s);
    await call(request(form({ ...contactFields, email: 'fel' })), s);
    const logged = JSON.stringify(s.logs);
    for (const value of [contactFields.name, contactFields.email, 'Jag vill', '192.0.2.1']) {
      expect(logged).not.toContain(value);
    }
  });
});

describe('metod, adress och inställningar', () => {
  it('svarar 404 på adresser som inget formulär har', async () => {
    const { status } = await call(
      request(form(contactFields), {}, 'POST', `${ORIGIN}/api/annat`),
      setup(),
    );
    expect(status).toBe(404);
  });

  it('tar bara emot POST', async () => {
    const { status, res } = await call(request(null, {}, 'GET'), setup());
    expect(status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  it.each([
    ['utan Turnstile-nyckel', { TURNSTILE_SECRET_KEY: undefined }],
    ['med tom Turnstile-nyckel', { TURNSTILE_SECRET_KEY: '  ' }],
    ['utan tillåtna adresser', { ALLOWED_ORIGINS: '' }],
    ['utan värdnamn', { TURNSTILE_HOSTNAMES: '' }],
    ['utan hastighetsgräns per besökare', { RL_CLIENT: undefined }],
    ['utan gemensam hastighetsgräns', { RL_GLOBAL: undefined }],
    ['i skarpt läge utan mejlbindning', { MODE: 'send', MAIL_FROM: 'a@b.se', MAIL_TO: 'c@d.se' }],
    [
      'i skarpt läge utan mottagare',
      { MODE: 'send', MAIL_FROM: 'a@b.se', EMAIL: { send: async () => undefined } },
    ],
    [
      'i skarpt läge med trasig avsändare',
      {
        MODE: 'send',
        MAIL_FROM: 'a@b.se, c@d.se',
        MAIL_TO: 'c@d.se',
        EMAIL: { send: async () => undefined },
      },
    ],
  ] as [string, Partial<Env>][])('skickar inget %s (hellre stängt än öppet)', async (_, env) => {
    const s = setup({ env });
    const { status, body } = await call(request(), s);
    expect(status).toBe(503);
    expect(body.error).toBe('unavailable');
    expect(s.verifyCalls).toHaveLength(0);
  });

  it('vägrar Cloudflares testnycklar i skarpt läge', async () => {
    const s = setup();
    Object.assign(s.env, s.sendEnv, { TURNSTILE_SECRET_KEY: TEST_SECRET });
    expect((await call(request(), s)).status).toBe(503);
    expect(s.sent).toHaveLength(0);
  });

  it('ersätter ett konstigt sajtnamn i avsändarnamnet', async () => {
    const s = setup();
    Object.assign(s.env, s.sendEnv, { SITE_NAME: 'Sajt\r\nBcc: offer@example.com' });
    await call(request(), s);
    expect(s.sent[0].from).toEqual({ email: 'formular@exempel.se', name: 'Hemsidan (formulär)' });
  });
});

describe('ursprung', () => {
  it.each([
    ['saknas', { origin: '' }],
    ['är en annan sajt', { origin: 'https://ond.example' }],
    ['är en förhandsvisning', { origin: 'https://abc123.exempel.pages.dev' }],
    ['är null', { origin: 'null' }],
    ['är cross-site enligt webbläsaren', { 'sec-fetch-site': 'cross-site' }],
    ['är same-site enligt webbläsaren', { 'sec-fetch-site': 'same-site' }],
  ])('avvisar när ursprunget %s', async (_, headers) => {
    const s = setup();
    expect((await call(request(form(contactFields), headers), s)).status).toBe(403);
    expect(s.verifyCalls).toHaveLength(0);
  });

  it('avvisar när anropets adress inte stämmer med ursprunget', async () => {
    const s = setup({ env: { ALLOWED_ORIGINS: `${ORIGIN},https://annan.example` } });
    const req = request(form(contactFields), { origin: 'https://annan.example' });
    expect((await call(req, s)).status).toBe(403);
  });
});

describe('typ och storlek', () => {
  it('avvisar JSON och andra format', async () => {
    const req = request(JSON.stringify(contactFields), { 'content-type': 'application/json' });
    expect((await call(req, setup())).status).toBe(415);
  });

  it('avvisar för stora inskick, även utan angiven storlek', async () => {
    const big = form({ ...contactFields, message: 'x'.repeat(40_000) });
    expect((await call(request(big), setup())).status).toBe(413);

    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 10; i++)
          controller.enqueue(new TextEncoder().encode('a='.padEnd(5000, 'x')));
        controller.close();
      },
    });
    const chunked = new Request(KONTAKT, {
      method: 'POST',
      body: stream,
      headers: {
        origin: ORIGIN,
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': '192.0.2.1',
      },
      duplex: 'half',
    } as RequestInit);
    expect((await call(chunked, setup())).status).toBe(413);
  });

  it('avvisar trasiga formulär', async () => {
    const req = request('--trasig', { 'content-type': 'multipart/form-data; boundary=x' });
    expect((await call(req, setup())).status).toBe(400);
  });
});

describe('hastighetsgräns', () => {
  it('stoppar en besökare som skickar för ofta, innan Turnstile anropas', async () => {
    const s = setup({ env: { RL_CLIENT: limiter(1) } });
    expect((await call(request(), s)).status).toBe(200);
    const second = await call(request(), s);
    expect(second.status).toBe(429);
    expect(second.res.headers.get('retry-after')).toBe('60');
    expect(s.verifyCalls).toHaveLength(1);
  });

  it('stoppar alla när taket för alla tillsammans är nått', async () => {
    const s = setup({ env: { RL_GLOBAL: limiter(0) } });
    expect((await call(request(), s)).status).toBe(429);
  });

  it('räknar per IP-adress, gemensamt för sajtens alla formulär', async () => {
    const client = limiter();
    const s = setup({ env: { RL_CLIENT: client }, siteverify: goodSiteverify('bestall') });
    await call(request(form(contactFields), { 'cf-connecting-ip': '198.51.100.7' }), s);
    await call(
      request(form(orderFields), { 'cf-connecting-ip': '198.51.100.7' }, 'POST', BESTALL),
      s,
    );
    expect(client.keys).toEqual(['ip:198.51.100.7', 'ip:198.51.100.7']);
  });
});

describe('fälten', () => {
  it.each([
    ['okänt fält', { ...contactFields, extra: 'x' }, 'unknown'],
    ['fält från ett annat formulär', { ...contactFields, cake: 'Kladdkaka' }, 'unknown'],
    ['namn saknas', { ...contactFields, name: '   ' }, 'name'],
    ['för långt namn', { ...contactFields, name: 'a'.repeat(101) }, 'name'],
    ['radbrytning i namnet', { ...contactFields, name: 'Anna\r\nBcc: offer@example.com' }, 'name'],
    ['osynliga tecken i namnet', { ...contactFields, name: 'An\u200bna' }, 'name'],
    [
      'radbrytning i e-posten',
      { ...contactFields, email: 'anna@example.com\r\nBcc: offer@example.com' },
      'email',
    ],
    ['två adresser', { ...contactFields, email: 'anna@example.com, offer@example.com' }, 'email'],
    [
      'adress med vinkelparenteser',
      { ...contactFields, email: 'Anna <anna@example.com>' },
      'email',
    ],
    ['bokstäver i telefonnumret', { ...contactFields, phone: '070 ring mig' }, 'phone'],
    ['tomt meddelande', { ...contactFields, message: '\n\n  ' }, 'message'],
    ['för långt meddelande', { ...contactFields, message: 'x'.repeat(5001) }, 'message'],
    ['biljett saknas', { ...contactFields, 'cf-turnstile-response': '' }, 'turnstile'],
    ['biljett med mellanslag', { ...contactFields, 'cf-turnstile-response': 'a b' }, 'turnstile'],
  ])('avvisar %s', async (_, fields, field) => {
    const s = setup();
    const { status, body } = await call(request(form(fields as Record<string, string>)), s);
    expect(status).toBe(400);
    expect(body).toEqual({ ok: false, error: 'invalid', field });
    expect(s.verifyCalls).toHaveLength(0);
  });

  it.each([
    ['en tårta som inte finns', { cake: 'Tårta<script>' }, 'cake'],
    ['för få bitar', { servings: '5' }, 'servings'],
    ['för många bitar', { servings: '41' }, 'servings'],
    ['bitar med decimaler', { servings: '12.5' }, 'servings'],
    ['ett datum i morgon (för tidigt)', { date: '2026-12-20' }, 'date'],
    ['ett datum för långt fram', { date: '2027-03-20' }, 'date'],
    ['ett datum som inte finns', { date: '2027-02-30' }, 'date'],
    ['ett datum i fel format', { date: '23/12/2026' }, 'date'],
    ['en kryssruta med annat värde än on', { gluten_free: 'ja' }, 'gluten_free'],
  ])('avvisar i beställningen %s', async (_, change, field) => {
    const s = setup({ siteverify: goodSiteverify('bestall') });
    const req = request(form({ ...orderFields, ...change }), {}, 'POST', BESTALL);
    expect((await call(req, s)).body).toEqual({ ok: false, error: 'invalid', field });
  });

  it('avvisar fält som skickas två gånger', async () => {
    const data = form(contactFields);
    data.append('email', 'offer@example.com');
    expect((await call(request(data), setup())).body.field).toBe('email');
  });

  it('avvisar filer', async () => {
    const data = form(contactFields);
    data.set('message', new Blob(['hej']), 'fil.txt');
    expect((await call(request(data), setup())).status).toBe(400);
  });

  it('svarar som vanligt men skickar inget när fällan är ifylld', async () => {
    const s = setup();
    Object.assign(s.env, s.sendEnv);
    const { status, body } = await call(
      request(form({ ...contactFields, _gotcha: 'http://spam' })),
      s,
    );
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true });
    expect(s.sent).toHaveLength(0);
    expect(s.verifyCalls).toHaveLength(0);
  });
});

describe('Turnstile', () => {
  const ok = goodSiteverify();

  it.each([
    ['nekas av Cloudflare', { success: false, 'error-codes': ['invalid-input-response'] }],
    ['redan har använts', { success: false, 'error-codes': ['timeout-or-duplicate'] }],
    ['gäller en annan sajt', { ...ok, hostname: 'ond.example' }],
    ['gäller ett annat formulär', { ...ok, action: 'bestall' }],
    ['saknar åtgärd', { ...ok, action: undefined }],
    ['är äldre än 5 minuter', { ...ok, challenge_ts: new Date(NOW - 6 * 60_000).toISOString() }],
    ['saknar tidpunkt', { ...ok, challenge_ts: undefined }],
    ['är ett svar som inte är true', { ...ok, success: 'true' }],
  ])('avvisar en biljett som %s', async (_, siteverify) => {
    const s = setup({ siteverify });
    Object.assign(s.env, s.sendEnv);
    const { status, body } = await call(request(), s);
    expect(status).toBe(403);
    expect(body.error).toBe('turnstile');
    expect(s.sent).toHaveLength(0);
  });

  it('skickar inget när Cloudflare inte svarar, och försöker en gång till', async () => {
    const s = setup({ siteverify: 'down' });
    Object.assign(s.env, s.sendEnv);
    expect((await call(request(), s)).status).toBe(503);
    expect(s.verifyCalls).toHaveLength(2);
    expect(s.sent).toHaveLength(0);
  });

  it('godtar testnycklarna i torrläge, där svaret saknar åtgärd', async () => {
    const s = setup({
      env: { TURNSTILE_SECRET_KEY: TEST_SECRET, TURNSTILE_HOSTNAMES: '' },
      siteverify: { success: true, hostname: 'example.com' },
    });
    expect((await call(request(), s)).status).toBe(200);
  });
});

describe('mejltjänsten', () => {
  it('svarar 502 och loggar bara felkoden när mejlet inte går iväg', async () => {
    const s = setup();
    Object.assign(s.env, s.sendEnv, {
      EMAIL: {
        async send() {
          throw Object.assign(new Error('anna@example.com'), { code: 'E_RATE_LIMIT_EXCEEDED' });
        },
      },
    });
    const { status, body } = await call(request(), s);
    expect(status).toBe(502);
    expect(body.error).toBe('unavailable');
    expect(s.logs.at(-1)).toEqual({
      event: 'send-failed',
      details: { form: '/api/kontakt', code: 'E_RATE_LIMIT_EXCEEDED' },
    });
    expect(JSON.stringify(s.logs)).not.toContain('anna@');
  });
});
