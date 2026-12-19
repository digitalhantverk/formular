// Portarna: det användningsfallet behöver av omvärlden, beskrivet med domänens ord. Adaptrarna
// i adapters/ uppfyller dem (Turnstile, Cloudflares mejltjänst), och testerna använder låtsade
// varianter. Användningsfallet vet därför inget om HTTP, Cloudflare eller miljövariabler.
import type { Message } from '../domain/message';

/** Det en människokontroll behöver veta utöver biljetten. */
export interface VerifyCheck {
  /** Formulärets åtgärd. Biljetter för andra åtgärder avvisas. */
  action: string;
  /** Besökarens IP-adress, som kontrollen kan använda i sin bedömning. */
  remoteIp: string;
}

/**
 * Människokontrollens svar. `rejected` = biljetten godtas inte (besökarens fel),
 * `unavailable` = kontrollen gick inte att göra (vårt eller Cloudflares fel). `codes` är säkra
 * att logga.
 */
export type Verdict =
  { ok: true } | { ok: false; reason: 'rejected' | 'unavailable'; codes: string[] };

/** Kontrollerar att inskicket kommer från en människa (i dag Turnstile). */
export interface HumanVerifier {
  verify(token: string, check: VerifyCheck): Promise<Verdict>;
}

/** Brevlådans svar. Kastar aldrig; `code` är säker att logga. */
export type SendResult = { ok: true } | { ok: false; code: string };

/** Skickar meddelandet till sajtens ägare (i dag Cloudflares mejltjänst). */
export interface Mailer {
  send(message: Message): Promise<SendResult>;
}

export interface Clock {
  /** Millisekunder sedan 1970, som Date.now(). */
  now(): number;
}
