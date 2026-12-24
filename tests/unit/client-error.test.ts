// Felrapporterna från besökarens webbläsare: bara fasta koder kommer in, och allt annat stoppas.
// Rapporten kommer från vem som helst, så varje rad här är något en angripare kan prova.
import { describe, expect, it } from 'vitest';
import { handleRequest, type WorkerConfig } from '../../src/index';
import { parseClientError } from '../../src/domain/client-error';
import { exampleConfig } from '../../example/config';
import { ORIGIN, call, form, limiter, request, setup } from '../helpers';

const URL_ = `${ORIGIN}/api/formularfel`;
const REPORT = { form: '/api/kontakt', code: 'turnstile-load' };

const report = (fields: Record<string, string> = REPORT, headers: Record<string, string> = {}) =>
  request(form(fields), headers, 'POST', URL_);

describe('parseClientError', () => {
  const parse = (data: FormData) => parseClientError(data, exampleConfig.forms);

  it.each(['turnstile-load', 'turnstile-error', 'no-response', 'bad-response'])(
    'godtar koden %s',
    (code) => {
      expect(parse(form({ form: '/api/bestall', code }))).toEqual({ form: '/api/bestall', code });
    },
  );

  it.each(['100000', '110200', '699999'])('godtar Turnstiles felkod %s', (turnstile) => {
    const fields = { form: '/api/kontakt', code: 'turnstile-error', turnstile };
    expect(parse(form(fields))).toEqual(fields);
  });

  it.each<[string, Record<string, string>]>([
    ['tom rapport', {}],
    ['formuläret saknas', { code: 'turnstile-load' }],
    ['koden saknas', { form: '/api/kontakt' }],
    ['okänt formulär', { ...REPORT, form: '/api/annat' }],
    ['rapportens egen adress som formulär', { ...REPORT, form: '/api/formularfel' }],
    ['formulär med frågesträng', { ...REPORT, form: '/api/kontakt?epost=anna@example.com' }],
    ['okänd kod', { ...REPORT, code: 'anna@example.com' }],
    ['kod med tillägg', { ...REPORT, code: 'turnstile-load anna' }],
    ['kod med versaler', { ...REPORT, code: 'Turnstile-Load' }],
    ['namn från prototypen', { ...REPORT, code: 'constructor' }],
    ['okänt fält', { ...REPORT, message: 'anna@example.com' }],
    ['felkod till en annan händelse', { ...REPORT, turnstile: '110200' }],
    ['för kort felkod', { ...REPORT, code: 'turnstile-error', turnstile: '11020' }],
    ['för lång felkod', { ...REPORT, code: 'turnstile-error', turnstile: '1102000' }],
    ['felkod som börjar med 0', { ...REPORT, code: 'turnstile-error', turnstile: '012345' }],
    ['felkod som börjar med 7', { ...REPORT, code: 'turnstile-error', turnstile: '700000' }],
    ['felkod med text', { ...REPORT, code: 'turnstile-error', turnstile: 'a110200' }],
    ['felkod med radbrytning', { ...REPORT, code: 'turnstile-error', turnstile: '110200\n' }],
    ['tom felkod', { ...REPORT, code: 'turnstile-error', turnstile: '' }],
  ])('avvisar %s', (_, fields) => {
    expect(parse(form(fields))).toBeNull();
  });

  it('avvisar samma fält två gånger', () => {
    const data = form(REPORT);
    data.append('code', 'turnstile-load');
    expect(parse(data)).toBeNull();
  });

  it.each(['form', 'code', 'turnstile'])('avvisar en fil i fältet %s', (name) => {
    const data = form({ form: '/api/kontakt', code: 'turnstile-error', turnstile: '110200' });
    data.set(name, new File(['110200'], '110200'));
    expect(parse(data)).toBeNull();
  });
});

describe('felrapporten hela vägen', () => {
  it('loggar koden och svarar utan detaljer', async () => {
    const s = setup();
    const result = await call(
      report({ form: '/api/kontakt', code: 'turnstile-error', turnstile: '110200' }),
      s,
    );
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true });
    expect(s.logs).toEqual([
      {
        event: 'client-error',
        details: { form: '/api/kontakt', code: 'turnstile-error', turnstile: '110200' },
      },
    ]);
    // Ingen biljett kontrolleras och inget mejlas.
    expect(s.verifyCalls).toHaveLength(0);
    expect(s.sent).toHaveLength(0);
  });

  it('skickar aldrig mejl, inte ens i skarpt läge', async () => {
    const s = setup();
    Object.assign(s.env, s.sendEnv);
    expect((await call(report(), s)).status).toBe(200);
    expect(s.sent).toHaveLength(0);
  });

  it('loggar inget ur en ogiltig rapport', async () => {
    const s = setup();
    const result = await call(report({ ...REPORT, code: 'anna@example.com' }), s);
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ ok: false, error: 'invalid' });
    expect(s.logs).toEqual([{ event: 'invalid-client-error', details: undefined }]);
  });

  it.each<[string, Record<string, string>, number, string]>([
    ['en annan sajt', { origin: 'https://ond.example' }, 403, 'forbidden-origin'],
    ['en annan sajt i samma domän', { 'sec-fetch-site': 'same-site' }, 403, 'forbidden-fetch-site'],
    ['JSON', { 'content-type': 'application/json' }, 415, 'unsupported'],
  ])('avvisar %s', async (_, headers, status, event) => {
    const s = setup();
    expect((await call(report(REPORT, headers), s)).status).toBe(status);
    expect(s.logs.map((l) => l.event)).toEqual([event]);
  });

  it('avvisar GET', async () => {
    const result = await call(request(null, {}, 'GET', URL_), setup());
    expect(result.status).toBe(405);
  });

  it('tar emot 512 byte men inte 513', async () => {
    const urlencoded = { 'content-type': 'application/x-www-form-urlencoded' };
    const send = async (size: number) => {
      const s = setup();
      const body = 'x='.padEnd(size, 'a');
      const { status } = await call(request(body, urlencoded, 'POST', URL_), s);
      return { status, events: s.logs.map((l) => l.event) };
    };
    // 512 byte läses, men innehållet är inte en rapport.
    expect(await send(512)).toEqual({ status: 400, events: ['invalid-client-error'] });
    expect(await send(513)).toEqual({ status: 413, events: ['too-large'] });
  });

  it('räknas för sig, så att rapporter aldrig tar av formulärens utrymme', async () => {
    const client = limiter();
    const global = limiter();
    const s = setup({ env: { RL_CLIENT: client, RL_GLOBAL: global } });
    await call(report(), s);
    await call(request(), s);
    expect(client.keys).toEqual(['fel:192.0.2.1', 'ip:192.0.2.1']);
    expect(global.keys).toEqual(['fel', 'formular']);
  });

  it.each([
    ['RL_CLIENT', 'client'],
    ['RL_GLOBAL', 'global'],
  ])('stoppas av hastighetsgränsen %s', async (name, scope) => {
    const s = setup({ env: { [name]: limiter(0) } });
    expect((await call(report(), s)).status).toBe(429);
    expect(s.logs).toEqual([{ event: 'rate-limited', details: { scope } }]);
  });

  it('svarar 404 på sajter som inte har slagit på rapporterna', async () => {
    const s = setup();
    const config: WorkerConfig = { forms: exampleConfig.forms };
    const res = await handleRequest(report(), s.env, config, s.deps);
    expect(res.status).toBe(404);
    expect(s.logs).toEqual([]);
  });
});
