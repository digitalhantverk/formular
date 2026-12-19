// Användningsfallet "skicka ett formulär", testat för sig med låtsade portar: inget HTTP, ingen
// Cloudflare. Här syns vad som händer med ett inskick, i vilken ordning, och vad som aldrig får
// hända (t.ex. att något mejlas när en kontroll fallerat).
import { describe, expect, it } from 'vitest';
import { submitForm, type Delivery } from '../../src/application/submit-form';
import type { FormConfig } from '../../src/index';
import { exampleConfig } from '../../example/config';
import {
  NOW,
  ORIGIN,
  contactFields,
  fakeMailer,
  fakeVerifier,
  form,
  orderFields,
} from '../helpers';

const [kontakt, bestall] = exampleConfig.forms as readonly FormConfig[];
const clock = { now: () => NOW };

function run(
  fields: Record<string, string>,
  {
    config = kontakt,
    verifier = fakeVerifier().verifier,
    delivery = { mode: 'dry-run' } as Delivery,
    timeZone = 'Europe/Stockholm',
  } = {},
) {
  return submitForm(
    { form: config, data: form(fields), remoteIp: '192.0.2.1', origin: ORIGIN },
    { timeZone, clock, verifier, delivery },
  );
}

describe('submitForm', () => {
  it('ett ogiltigt fält ger "invalid" med fältets namn, och varken kontroll eller mejl görs', async () => {
    const v = fakeVerifier();
    const m = fakeMailer();
    const outcome = await run(
      { ...contactFields, email: 'inte-en-adress' },
      { verifier: v.verifier, delivery: { mode: 'send', mailer: m.mailer } },
    );
    expect(outcome).toEqual({ kind: 'invalid', field: 'email' });
    expect(v.calls).toEqual([]);
    expect(m.messages).toEqual([]);
  });

  it('fällan (honeypot) ger "honeypot" utan Turnstile-kontroll och utan mejl', async () => {
    const v = fakeVerifier();
    const m = fakeMailer();
    const outcome = await run(
      { ...contactFields, _gotcha: 'bot' },
      { verifier: v.verifier, delivery: { mode: 'send', mailer: m.mailer } },
    );
    expect(outcome).toEqual({ kind: 'honeypot' });
    expect(v.calls).toEqual([]);
    expect(m.messages).toEqual([]);
  });

  it('kontrollerar biljetten med formulärets åtgärd och besökarens IP-adress', async () => {
    const v = fakeVerifier();
    await run(orderFields, { config: bestall, verifier: v.verifier });
    expect(v.calls).toEqual([
      { token: 'token-abc.123', check: { action: 'bestall', remoteIp: '192.0.2.1' } },
    ]);
  });

  it('en nekad biljett ger "human-rejected" med felkoderna och inget mejl', async () => {
    const m = fakeMailer();
    const outcome = await run(contactFields, {
      verifier: fakeVerifier({ ok: false, reason: 'rejected', codes: ['timeout-or-duplicate'] })
        .verifier,
      delivery: { mode: 'send', mailer: m.mailer },
    });
    expect(outcome).toEqual({ kind: 'human-rejected', codes: ['timeout-or-duplicate'] });
    expect(m.messages).toEqual([]);
  });

  it('en kontroll som inte går att göra ger "verifier-unavailable" och inget mejl', async () => {
    const m = fakeMailer();
    const outcome = await run(contactFields, {
      verifier: fakeVerifier({ ok: false, reason: 'unavailable', codes: ['internal-error'] })
        .verifier,
      delivery: { mode: 'send', mailer: m.mailer },
    });
    expect(outcome).toEqual({ kind: 'verifier-unavailable', codes: ['internal-error'] });
    expect(m.messages).toEqual([]);
  });

  it('torrläget kontrollerar också biljetten: en nekad biljett ger "human-rejected"', async () => {
    const outcome = await run(contactFields, {
      verifier: fakeVerifier({ ok: false, reason: 'rejected', codes: [] }).verifier,
    });
    expect(outcome).toEqual({ kind: 'human-rejected', codes: [] });
  });

  it('i torrläge blir det "dry-run" och ingenting mejlas', async () => {
    expect(await run(contactFields)).toEqual({ kind: 'dry-run' });
  });

  it('skickar bara när läget uttryckligen är "send" (hellre stängt än öppet)', async () => {
    const m = fakeMailer();
    const unknown = { mode: 'skicka', mailer: m.mailer } as unknown as Delivery;
    expect(await run(contactFields, { delivery: unknown })).toEqual({ kind: 'dry-run' });
    expect(m.messages).toEqual([]);
  });

  it('i skarpt läge mejlas inskicket med fast ämne, svarsadress och värdena i texten', async () => {
    const m = fakeMailer();
    const outcome = await run(contactFields, { delivery: { mode: 'send', mailer: m.mailer } });
    expect(outcome).toEqual({ kind: 'sent' });
    expect(m.messages).toHaveLength(1);
    const [message] = m.messages;
    expect(message.subject).toBe('Ny förfrågan från hemsidan');
    expect(message.replyTo).toBe('anna@example.com');
    expect(message.text).toContain(`${ORIGIN}/api/kontakt`);
    expect(message.text).toContain('Namn: Anna Andersson');
    expect(message.text).toContain('> Jag vill ha en hemsida.');
  });

  it('ett mejl som inte går fram ger "send-failed" med brevlådans felkod', async () => {
    const m = fakeMailer({ ok: false, code: 'E_RATE_LIMIT_EXCEEDED' });
    const outcome = await run(contactFields, { delivery: { mode: 'send', mailer: m.mailer } });
    expect(outcome).toEqual({ kind: 'send-failed', code: 'E_RATE_LIMIT_EXCEEDED' });
  });

  it('räknar dagens datum i formulärens tidszon', async () => {
    // NOW är lördag 19 december kl. 11 i Stockholm. I Pacific/Kiritimati (UTC+14) är det redan
    // söndag 20 december, så den 21:a är bara en dag bort och för tidigt (minDaysAhead 2).
    const fields = { ...orderFields, date: '2026-12-21' };
    expect(await run(fields, { config: bestall })).toEqual({ kind: 'dry-run' });
    expect(await run(fields, { config: bestall, timeZone: 'Pacific/Kiritimati' })).toEqual({
      kind: 'invalid',
      field: 'date',
    });
  });
});
