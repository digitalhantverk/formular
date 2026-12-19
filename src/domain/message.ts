// Meddelandet till sajtens ägare. Ren text, ingen HTML, så att inget besökaren skriver kan visas
// som länkar, bilder eller formatering. Besökarens uppgifter hamnar bara i texten, utom en
// kontrollerad e-postadress som kan bli svarsadress. Avsändare och mottagare bestämmer
// brevlådan (adapters/cloudflare/email.ts), inte domänen.
import type { FormConfig } from './form-config';
import type { Submission } from './submission';

export interface Message {
  /** Formulärets fasta ämnesrad. */
  subject: string;
  text: string;
  /** Besökarens kontrollerade e-postadress, eller null. */
  replyTo: string | null;
}

/**
 * Besökarens flerradstext citeras rad för rad ("> "), så att den inte kan se ut som mejlets egna
 * rader, t.ex. en falsk sidfot eller en annan e-postadress.
 */
function quote(text: string): string[] {
  return text.split('\n').map((line) => (line === '' ? '>' : `> ${line}`));
}

/** `origin` är sajtens adress, t.ex. "https://exempel.se", så att ägaren ser var det kom ifrån. */
export function composeMessage(form: FormConfig, submission: Submission, origin: string): Message {
  const lines = [`Nytt inskick från formuläret på ${origin}${form.path}.`, ''];
  const blocks: string[] = [];
  for (const [name, field] of Object.entries(form.fields)) {
    const value = submission.values[name] || '(inget angivet)';
    if (field.type === 'textarea') blocks.push('', `${field.label}:`, ...quote(value));
    else lines.push(`${field.label}: ${value}`);
  }
  lines.push(...blocks, '', '--');
  lines.push(
    submission.replyTo
      ? 'Svara på det här mejlet för att svara avsändaren.'
      : 'Inskicket har ingen svarsadress.',
    'Uppgifterna ovan är inte kontrollerade: avsändaren kan ha skrivit vad som helst.',
    'Öppna inga länkar du inte känner igen.',
  );
  return { subject: form.subject, text: lines.join('\n'), replyTo: submission.replyTo };
}
