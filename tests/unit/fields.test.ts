// Fälten var för sig: e-post, datum, text och mejlets utseende.
import { describe, expect, it } from 'vitest';
import { isTestSecret } from '../../src/adapters/cloudflare/turnstile';
import { todayIn } from '../../src/domain/calendar';
import { normalizeEmail } from '../../src/domain/email-address';
import { composeMessage } from '../../src/domain/message';
import { parseSubmission } from '../../src/domain/submission';
import { multiLine } from '../../src/domain/text';
import type { FormConfig } from '../../src/index';
import { exampleConfig } from '../../example/config';
import { NOW, ORIGIN, REAL_SECRET, form, orderFields } from '../helpers';

const [kontakt, bestall] = exampleConfig.forms as readonly FormConfig[];

describe('normalizeEmail', () => {
  it.each([
    ['anna@example.com', 'anna@example.com'],
    ['  Anna.B+kafe@Example.COM ', 'Anna.B+kafe@example.com'],
    ['anna@öland.se', 'anna@xn--land-4qa.se'],
    ['anna@xn--bcher-kva.se', 'anna@xn--bcher-kva.se'],
    ['anna@bücher.рф', 'anna@xn--bcher-kva.xn--p1ai'],
  ])('godtar %s', (input, expected) => {
    expect(normalizeEmail(input)).toBe(expected);
  });

  it.each([
    'anna',
    'anna@@example.com',
    '.anna@example.com',
    'an..na@example.com',
    'anna@example',
    'anna@-example.com',
    'anna@example.com.',
    'anna@exa_mple.com',
    'anna@example.com/x',
    'anna@[127.0.0.1]',
    'anna@192.168.0.1',
    'anna@xn--a.se',
    // Punycode som inte går att avkoda, eller som inte är den form som domänens tecken ger.
    'anna@xn--example-.se',
    'anna@xn--abc.se',
    'anna@xn--wca.se',
    'anna@xn--a-3o0i.se', // "a＠", som URL-parsern inte godtar
    'anna@xn--ab-r13a.se', // "a。b", som blir två etiketter
    'anna@xn--zz.se',
    'anna@xn--ab--x.se',
    'anna@xn--a-ecp.se',
    'anna@xn--99999999.se',
    'anna@example.xn--zz',
    'anna@ab\u0378.se',
    'anna@\u00ad.se',
    'anna@localhost',
    'anna"@example.com',
    'anna@exam\nple.com',
    'ånna@example.com',
    '=?utf-8?b?QW5uYQ==?=@example.com',
    `${'a'.repeat(65)}@example.com`,
  ])('avvisar %s', (input) => {
    expect(normalizeEmail(input)).toBeNull();
  });
});

describe('todayIn', () => {
  it('räknar dagens datum i rätt tidszon', () => {
    const lateEvening = Date.parse('2026-12-19T23:30:00Z');
    expect(todayIn('Europe/Stockholm', lateEvening)).toBe('2026-12-20');
    expect(todayIn('UTC', lateEvening)).toBe('2026-12-19');
  });
});

describe('parseSubmission', () => {
  const today = todayIn('Europe/Stockholm', NOW);

  it('ger värdena i konfigurationens ordning, som de ska stå i mejlet', () => {
    const result = parseSubmission(form({ ...orderFields, gluten_free: '' }), bestall, today);
    expect(result).toEqual({
      ok: true,
      values: {
        name: 'Bo Berg',
        email: 'bo@example.com',
        cake: 'Prinsesstårta',
        servings: '12',
        date: '2026-12-23',
        gluten_free: 'Nej',
        note: 'Grattis Lisa!',
      },
      replyTo: 'bo@example.com',
      token: 'token-abc.123',
      honeypot: false,
    });
  });

  it('godtar att valfria fält saknas helt', () => {
    const data = form({
      name: 'A',
      email: 'a@example.com',
      message: 'Hej',
      'cf-turnstile-response': 't',
    });
    const result = parseSubmission(data, kontakt, today);
    expect(result.ok && result.values).toMatchObject({ company: '', phone: '' });
  });

  it('godtar gränserna för datum och antal', () => {
    const edge = { ...orderFields, date: '2026-12-21', servings: '40' };
    expect(parseSubmission(form(edge), bestall, today).ok).toBe(true);
    const last = { ...orderFields, date: '2027-03-19', servings: '6' };
    expect(parseSubmission(form(last), bestall, today).ok).toBe(true);
  });

  it('kräver en ikryssad ruta när den är obligatorisk', () => {
    const config: FormConfig = {
      ...kontakt,
      fields: { ok: { type: 'checkbox', label: 'Jag godkänner', required: true } },
    };
    const token = { 'cf-turnstile-response': 't' };
    expect(parseSubmission(form({ ...token, ok: 'on' }), config, today).ok).toBe(true);
    expect(parseSubmission(form(token), config, today)).toEqual({ ok: false, field: 'ok' });
  });

  it('jämför val exakt, även med likadana tecken i annan form', () => {
    const decomposed = 'Prinsesstårta'.normalize('NFD');
    expect(parseSubmission(form({ ...orderFields, cake: decomposed }), bestall, today).ok).toBe(
      true,
    );
    expect(
      parseSubmission(form({ ...orderFields, cake: 'prinsesstårta' }), bestall, today).ok,
    ).toBe(false);
  });
});

describe('multiLine', () => {
  it('tar bort kontroll- och riktningstecken men behåller radbrytningar och tabbar', () => {
    expect(multiLine('Rad 1\r\nRad 2\u0007\u202e\u200b\ufeff\u0000\tslut', 100)).toBe(
      'Rad 1\nRad 2\tslut',
    );
  });

  it('räknar emojis som ett tecken', () => {
    expect(multiLine('🎂'.repeat(10), 10)).toBe('🎂'.repeat(10));
  });
});

describe('composeMessage', () => {
  it('blir ren text med formulärets ämne och tomma fält utskrivna', () => {
    const message = composeMessage(
      kontakt,
      {
        values: {
          name: 'A',
          company: '',
          email: 'a@example.com',
          phone: '',
          message: '<b>hej</b>',
        },
        replyTo: 'a@example.com',
      },
      ORIGIN,
    );
    expect(message.subject).toBe('Ny förfrågan från hemsidan');
    expect(message.replyTo).toBe('a@example.com');
    expect(message.text).toContain(`${ORIGIN}/api/kontakt`);
    expect(message.text).toContain('> <b>hej</b>');
    expect(message.text).toContain('Företag: (inget angivet)');
    expect(message.text).toContain('inte kontrollerade');
  });

  it('utan svarsadress står det i texten', () => {
    const message = composeMessage(kontakt, { values: { name: 'A' }, replyTo: null }, ORIGIN);
    expect(message.replyTo).toBeNull();
    expect(message.text).toContain('ingen svarsadress');
  });
});

describe('isTestSecret', () => {
  it('känner igen Cloudflares testnycklar', () => {
    expect(isTestSecret('1x0000000000000000000000000000000AA')).toBe(true);
    expect(isTestSecret('2x0000000000000000000000000000000AA')).toBe(true);
    expect(isTestSecret(REAL_SECRET)).toBe(false);
  });
});
