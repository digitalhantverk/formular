// Cloudflares mejltjänst som brevlåda (porten Mailer). Den gör om domänens meddelande till
// Cloudflares format och svarar alltid med ett utfall: den kastar aldrig, och bara Cloudflares
// egna felkoder släpps vidare till loggen.
import { describe, expect, it } from 'vitest';
import { cloudflareMailer } from '../../src/adapters/cloudflare/email';
import type { OutgoingEmail } from '../../src/index';

const message = { subject: 'Ämne', text: 'Text', replyTo: 'anna@example.com' };

function mailer(send: (m: OutgoingEmail) => Promise<unknown>) {
  return cloudflareMailer({
    binding: { send },
    from: 'formular@exempel.se',
    to: 'agare@example.com',
    siteName: 'Exempelsajten',
  });
}

describe('cloudflareMailer', () => {
  it('skickar med sajtens namn som avsändarnamn, fast mottagare och svarsadressen', async () => {
    const sent: OutgoingEmail[] = [];
    const result = await mailer(async (m) => sent.push(m)).send(message);
    expect(result).toEqual({ ok: true });
    expect(sent).toEqual([
      {
        from: { email: 'formular@exempel.se', name: 'Exempelsajten (formulär)' },
        to: 'agare@example.com',
        replyTo: 'anna@example.com',
        subject: 'Ämne',
        text: 'Text',
      },
    ]);
  });

  it('utan svarsadress finns ingen replyTo alls i mejlet', async () => {
    const sent: OutgoingEmail[] = [];
    await mailer(async (m) => sent.push(m)).send({ ...message, replyTo: null });
    expect(sent[0]).not.toHaveProperty('replyTo');
  });

  it.each<[string, unknown, string]>([
    ['Cloudflares felkod', { code: 'E_RATE_LIMIT_EXCEEDED' }, 'E_RATE_LIMIT_EXCEEDED'],
    ['felkod med siffror', { code: 'E_SENDER_2' }, 'E_SENDER_2'],
    ['felkod som inte följer formatet', { code: 'anna@example.com' }, 'unknown'],
    ['felkod med gemener', { code: 'E_bad' }, 'unknown'],
    ['felkod som inte är text', { code: 42 }, 'unknown'],
    ['fel utan kod', new Error('Anna Andersson'), 'unknown'],
    ['något annat än ett fel', 'hemlig text', 'unknown'],
    ['null', null, 'unknown'],
    ['för lång felkod kortas', { code: `E_${'A'.repeat(100)}` }, `E_${'A'.repeat(62)}`],
  ])('ett misslyckat mejl ger ett utfall, aldrig ett undantag: %s', async (_, error, code) => {
    const result = await mailer(async () => {
      throw error;
    }).send(message);
    expect(result).toEqual({ ok: false, code });
  });
});
