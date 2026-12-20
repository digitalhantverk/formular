// Slumptester (fuzzing) med fast-check: tusentals slumpade och elaka indata mot det som aldrig
// får hända, oavsett vad besökaren skickar. Hittar fast-check ett fel visas det minsta indata
// som ger felet, och samma frö (seed) återskapar det.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createFormWorker,
  validateConfig,
  FormConfigError,
  type WorkerConfig,
} from '../../src/index';
import { normalizeEmail } from '../../src/domain/email-address';
import { decodePunycode } from '../../src/domain/punycode';
// Node:s egen punycode (punycode.js) är facit. Modulen är föråldrad i Node men finns kvar, och
// den används bara här i testerna.
import { decode as referenceDecode, encode as referenceEncode } from 'node:punycode';
import { multiLine, singleLine } from '../../src/domain/text';
import { LINE_UNSAFE, MULTILINE_UNSAFE } from '../../src/domain/unsafe';
import { exampleConfig } from '../../example/config';
import {
  BESTALL,
  call,
  contactFields,
  form,
  goodSiteverify,
  orderFields,
  request,
  setup,
} from '../helpers';

// FUZZ_RUNS styr antalet försök: 1000 i varje CI-körning, betydligt fler i den nattliga körningen.
const N = Number(process.env.FUZZ_RUNS ?? 1000);
const RUNS = { numRuns: N };

/** Strängar med allt från vanlig text till kontrolltecken, emojis och osynliga tecken. */
const nasty = fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 60 }),
  fc.string({ unit: 'binary', maxLength: 60 }),
  fc.string({
    unit: fc.constantFrom(
      '\r',
      '\n',
      '\u0000',
      '\u0085',
      '\u2028',
      '\u202e',
      '\u200b',
      '\u{e0041}',
      '@',
      ',',
      '<',
      '>',
      '"',
      ';',
      ':',
      '=?',
      ' ',
      'a',
      'å',
      '.',
    ),
    maxLength: 40,
  }),
);

function sendSetup(siteverify = goodSiteverify()) {
  const s = setup({ siteverify });
  Object.assign(s.env, s.sendEnv);
  return s;
}

/** Det som aldrig får finnas i ett skickat mejl. */
function expectSafeMail(s: ReturnType<typeof setup>) {
  for (const mail of s.sent) {
    expect(mail.subject).toBe(mail.subject.trim());
    expect(LINE_UNSAFE.test(mail.subject)).toBe(false);
    const from = typeof mail.from === 'string' ? mail.from : (mail.from.name ?? '');
    expect(LINE_UNSAFE.test(from)).toBe(false);
    expect(mail.to).toBe('agare@example.com');
    if (mail.replyTo !== undefined) {
      expect(mail.replyTo).toMatch(/^[\x21-\x7e]{1,64}@[a-z0-9.-]{1,253}$/);
      expect(mail.replyTo).not.toMatch(/[,;<>"()\s]/);
    }
    MULTILINE_UNSAFE.lastIndex = 0;
    expect(MULTILINE_UNSAFE.test(mail.text)).toBe(false);
    expect(mail.text).not.toMatch(/\r/);
  }
}

describe('slumptester: kontaktformuläret', () => {
  it('kraschar aldrig och skickar bara säkra mejl, vad som än står i fälten', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({ name: nasty, company: nasty, email: nasty, phone: nasty, message: nasty }),
        async (fields) => {
          const s = sendSetup();
          const { status } = await call(request(form({ ...contactFields, ...fields })), s);
          expect([200, 400]).toContain(status);
          expectSafeMail(s);
          if (status === 400) expect(s.sent).toHaveLength(0);
        },
      ),
      RUNS,
    );
  });

  it('godtar aldrig okända fältnamn', async () => {
    const known = new Set([...Object.keys(contactFields)]);
    await fc.assert(
      fc.asyncProperty(
        fc.string({ unit: 'binary', minLength: 1, maxLength: 20 }),
        nasty,
        async (key, value) => {
          fc.pre(!known.has(key));
          const data = form(contactFields);
          data.append(key, value);
          const s = sendSetup();
          const { body } = await call(request(data), s);
          expect(body).toEqual({ ok: false, error: 'invalid', field: 'unknown' });
          expect(s.sent).toHaveLength(0);
        },
      ),
      RUNS,
    );
  });

  it('kraschar aldrig på slumpade byte som formulärkropp', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uint8Array({ maxLength: 2000 }),
        fc.constantFrom(
          'application/x-www-form-urlencoded',
          'multipart/form-data; boundary=x',
          'multipart/form-data',
        ),
        async (bytes, type) => {
          const s = sendSetup();
          const { status } = await call(request(bytes, { 'content-type': type }), s);
          expect([200, 400]).toContain(status);
          expectSafeMail(s);
        },
      ),
      RUNS,
    );
  });

  it('släpper aldrig igenom fel ursprung', async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.webUrl(), nasty), async (origin) => {
        fc.pre(origin.toLowerCase() !== 'https://exempel.pages.dev');
        // Värden som inte får finnas i ett HTTP-huvud (t.ex. nolltecken) går inte ens att skicka.
        let req: Request;
        try {
          req = request(form(contactFields), { origin });
        } catch {
          return fc.pre(false);
        }
        const s = sendSetup();
        const { status } = await call(req, s);
        expect(status).toBe(403);
        expect(s.verifyCalls).toHaveLength(0);
      }),
      RUNS,
    );
  });

  it('godtar aldrig ett Turnstile-svar som inte är exakt rätt', async () => {
    const good = goodSiteverify();
    await fc.assert(
      fc.asyncProperty(
        fc.record(
          {
            success: fc.oneof(fc.constant(true), fc.anything()),
            hostname: fc.oneof(fc.constant(good.hostname), fc.anything()),
            action: fc.oneof(fc.constant(good.action), fc.anything()),
            challenge_ts: fc.oneof(fc.constant(good.challenge_ts), fc.anything()),
          },
          { requiredKeys: [] },
        ),
        async (reply) => {
          const s = sendSetup(reply as ReturnType<typeof goodSiteverify>);
          const { status } = await call(request(), s);
          const exact =
            reply.success === true &&
            typeof reply.hostname === 'string' &&
            reply.hostname.toLowerCase() === good.hostname &&
            reply.action === good.action &&
            reply.challenge_ts === good.challenge_ts;
          expect(status).toBe(exact ? 200 : 403);
          expect(s.sent).toHaveLength(exact ? 1 : 0);
        },
      ),
      RUNS,
    );
  });
});

describe('slumptester: beställningen', () => {
  it('skickar bara värden inom gränserna', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          cake: fc.oneof(fc.constantFrom('Prinsesstårta', 'Kladdkaka', 'Morotskaka'), nasty),
          servings: fc.oneof(fc.integer({ min: -100, max: 100 }).map(String), nasty),
          date: fc.oneof(
            fc.date({ noInvalidDate: true }).map((d) => d.toISOString().slice(0, 10)),
            nasty,
          ),
          gluten_free: fc.oneof(fc.constantFrom('', 'on'), nasty),
        }),
        async (fields) => {
          const s = sendSetup(goodSiteverify('bestall'));
          const { status } = await call(
            request(form({ ...orderFields, ...fields }), {}, 'POST', BESTALL),
            s,
          );
          expect([200, 400]).toContain(status);
          expectSafeMail(s);
          if (status === 200) {
            const text = s.sent[0].text;
            const servings = Number(/Antal bitar: (\d+)/.exec(text)?.[1]);
            expect(servings).toBeGreaterThanOrEqual(6);
            expect(servings).toBeLessThanOrEqual(40);
            const date = /Datum: (\d{4}-\d{2}-\d{2})/.exec(text)?.[1] ?? '';
            expect(date >= '2026-12-21' && date <= '2027-03-19').toBe(true);
            expect(text).toMatch(/Tårta: (Prinsesstårta|Kladdkaka|Morotskaka)\n/);
            expect(text).toMatch(/Glutenfri: (Ja|Nej)\n/);
          }
        },
      ),
      RUNS,
    );
  });
});

describe('slumptester: fälten var för sig', () => {
  it('normalizeEmail ger bara null eller en enda säker adress, och samma svar igen', () => {
    fc.assert(
      fc.property(fc.oneof(nasty, fc.emailAddress()), (input) => {
        const email = normalizeEmail(input);
        if (email === null) return;
        expect(email).toMatch(/^[\x21-\x7e]+@[a-z0-9.-]+$/);
        expect(email).not.toMatch(/[,;<>"()\s\\[\]]/);
        expect(email.split('@')).toHaveLength(2);
        expect(normalizeEmail(email)).toBe(email);
      }),
      { numRuns: N * 5 },
    );
  });

  it('riktiga adresser godtas', () => {
    fc.assert(
      fc.property(fc.emailAddress(), (input) => {
        fc.pre(input.length <= 254 && !input.split('@')[0].includes('=?'));
        expect(normalizeEmail(input)).not.toBeNull();
      }),
      { numRuns: N * 2 },
    );
  });

  it('decodePunycode avkodar allt som punycode.js kodar', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 40 }), (text) => {
        const lower = text.toLowerCase();
        expect(decodePunycode(referenceEncode(lower).toLowerCase())).toBe(
          referenceDecode(referenceEncode(lower).toLowerCase()),
        );
      }),
      RUNS,
    );
  });

  it('decodePunycode svarar som punycode.js på slumpade strängar', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z0-9-]{0,30}$/), (input) => {
        let expected: string | null;
        try {
          expected = referenceDecode(input);
        } catch {
          expected = null;
        }
        expect(decodePunycode(input)).toBe(expected);
      }),
      RUNS,
    );
  });

  it('singleLine och multiLine släpper aldrig igenom farliga tecken', () => {
    fc.assert(
      fc.property(nasty, (input) => {
        const line = singleLine(input, 1000);
        if (line !== null) expect(LINE_UNSAFE.test(line)).toBe(false);
        const text = multiLine(input, 1000) ?? '';
        MULTILINE_UNSAFE.lastIndex = 0;
        expect(MULTILINE_UNSAFE.test(text)).toBe(false);
        expect(text).not.toContain('\r');
      }),
      { numRuns: N * 5 },
    );
  });
});

describe('slumptester: konfigurationen', () => {
  it('kastar bara FormConfigError, aldrig andra fel, vad konfigurationen än innehåller', () => {
    const fieldish = fc.record(
      {
        type: fc.oneof(
          fc.constantFrom(
            'text',
            'textarea',
            'email',
            'tel',
            'date',
            'select',
            'number',
            'checkbox',
          ),
          fc.anything(),
        ),
        label: fc.oneof(fc.constant('Fält'), fc.anything()),
        maxLength: fc.anything(),
        required: fc.anything(),
        replyTo: fc.anything(),
        options: fc.oneof(fc.array(fc.string()), fc.anything()),
        min: fc.anything(),
        max: fc.anything(),
        minDaysAhead: fc.anything(),
        maxDaysAhead: fc.anything(),
      },
      { requiredKeys: [] },
    );
    const formish = fc.record(
      {
        path: fc.oneof(fc.constant('/api/kontakt'), fc.anything()),
        action: fc.oneof(fc.constant('kontakt'), fc.anything()),
        subject: fc.oneof(fc.constant('Ämne'), fc.anything()),
        fields: fc.oneof(
          fc.dictionary(fc.string({ maxLength: 8 }), fieldish, { maxKeys: 4 }),
          fc.anything(),
        ),
        maxBodyBytes: fc.anything(),
      },
      { requiredKeys: [] },
    );
    const configish = fc.oneof(
      fc.record(
        {
          forms: fc.oneof(fc.array(formish, { maxLength: 3 }), fc.anything()),
          timeZone: fc.anything(),
        },
        { requiredKeys: [] },
      ),
      fc.anything(),
    );
    fc.assert(
      fc.property(configish, (config) => {
        try {
          validateConfig(config as WorkerConfig);
          // Godkänd konfiguration: Workern ska gå att skapa.
          createFormWorker(config as WorkerConfig);
        } catch (error) {
          expect(error).toBeInstanceOf(FormConfigError);
        }
      }),
      { numRuns: N * 5 },
    );
  });

  it('exempelkonfigurationen är giltig', () => {
    expect(() => validateConfig(exampleConfig)).not.toThrow();
  });
});
