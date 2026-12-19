// Användningsfallet "skicka ett formulär": från ett inskick till ett mejl, eller till ett
// utfall som säger varför inget skickades. Ordningen är säkerhetsregeln: fälten och fällan
// först (billigt, inget nätverk), sedan människokontrollen, och bara om allt gått igenom
// mejlet. HTTP-skyddet före detta (ursprung, hastighetsgräns, storlek) ligger i adapters/http.
import { todayIn } from '../domain/calendar';
import type { FormConfig } from '../domain/form-config';
import { composeMessage } from '../domain/message';
import { parseSubmission } from '../domain/submission';
import type { Clock, HumanVerifier, Mailer } from './ports';

export interface SubmitFormInput {
  form: FormConfig;
  /** Inskicket som webbläsaren skickade det. */
  data: FormData;
  /** Besökarens IP-adress, bara för människokontrollen. */
  remoteIp: string;
  /** Sajtens adress, som står i meddelandet. */
  origin: string;
}

/** Torrläge: allt kontrolleras men inget skickas. Skarpt läge: brevlådan skickar. */
export type Delivery = { mode: 'dry-run' } | { mode: 'send'; mailer: Mailer };

export interface SubmitFormContext {
  /** Tidszonen som datumfältens gränser räknas i. */
  timeZone: string;
  clock: Clock;
  verifier: HumanVerifier;
  delivery: Delivery;
}

/** Varje möjligt slut. adapters/http/responses.ts gör om dem till svar och loggrader. */
export type Outcome =
  /** Ett fält är fel. `field` kommer från konfigurationen (eller 'unknown' / 'turnstile'). */
  | { kind: 'invalid'; field: string }
  /** Fällan är ifylld. Boten får ett vanligt svar, men inget skickas. */
  | { kind: 'honeypot' }
  | { kind: 'human-rejected'; codes: string[] }
  | { kind: 'verifier-unavailable'; codes: string[] }
  | { kind: 'dry-run' }
  | { kind: 'sent' }
  | { kind: 'send-failed'; code: string };

export async function submitForm(input: SubmitFormInput, ctx: SubmitFormContext): Promise<Outcome> {
  const { form } = input;
  const parsed = parseSubmission(input.data, form, todayIn(ctx.timeZone, ctx.clock.now()));
  if (!parsed.ok) return { kind: 'invalid', field: parsed.field };
  if (parsed.honeypot) return { kind: 'honeypot' };

  const verdict = await ctx.verifier.verify(parsed.token, {
    action: form.action,
    remoteIp: input.remoteIp,
  });
  if (!verdict.ok) {
    return verdict.reason === 'rejected'
      ? { kind: 'human-rejected', codes: verdict.codes }
      : { kind: 'verifier-unavailable', codes: verdict.codes };
  }

  if (ctx.delivery.mode !== 'send') return { kind: 'dry-run' };
  const result = await ctx.delivery.mailer.send(composeMessage(form, parsed, input.origin));
  return result.ok ? { kind: 'sent' } : { kind: 'send-failed', code: result.code };
}
