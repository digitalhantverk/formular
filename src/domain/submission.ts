// Inskicket: det besökaren skickar, kontrollerat mot formulärets fält. Grundregeln: allt som
// inte uttryckligen godkänns avvisas. Inget här litar på webbläsaren; samma gränser bör stå i
// formuläret för besökarens skull.
import { daysBetween } from './calendar';
import { EMAIL_MAX_LENGTH, normalizeEmail } from './email-address';
import { RESERVED_FIELDS, type FieldConfig, type FormConfig } from './form-config';
import { length, multiLine, singleLine } from './text';

export const TOKEN_MAX_LENGTH = 2048;
/** Övre gräns för alla enradsfält innan de kontrolleras var för sig. */
const SINGLE_LINE_CAP = 1000;

/**
 * Gränser som inte står i konfigurationen men gäller alla formulär. Sajtens formulär sätter
 * samma maxlength och pattern, så att webbläsaren säger ifrån innan servern behöver göra det.
 * Mönstret fungerar både här och i HTML-attributet pattern (flaggan v).
 */
export const FIELD_LIMITS = {
  email: { maxLength: EMAIL_MAX_LENGTH },
  tel: { maxLength: 30, pattern: '[0-9+\\(\\)\\-. ]*' },
} as const;

const TEL = new RegExp(`^(?:${FIELD_LIMITS.tel.pattern})$`, 'v');

/** Ett kontrollerat fält: värdet som det ska stå i mejlet ('' = inte ifyllt). */
type FieldResult = { ok: true; value: string } | { ok: false };

function checkValue(field: FieldConfig, raw: string, today: string): FieldResult {
  const fail = { ok: false } as const;
  if (field.type === 'checkbox') {
    if (raw !== '' && raw !== 'on') return fail;
    if (field.required && raw !== 'on') return fail;
    return { ok: true, value: raw === 'on' ? 'Ja' : 'Nej' };
  }

  const value =
    field.type === 'textarea' ? multiLine(raw, field.maxLength) : singleLine(raw, SINGLE_LINE_CAP);
  if (value === null) return fail;
  if (value === '') return field.required ? fail : { ok: true, value: '' };

  switch (field.type) {
    case 'text':
      return length(value) <= field.maxLength ? { ok: true, value } : fail;
    case 'textarea':
      return { ok: true, value };
    case 'email': {
      const email = normalizeEmail(value);
      return email === null ? fail : { ok: true, value: email };
    }
    case 'tel':
      return length(value) <= FIELD_LIMITS.tel.maxLength && TEL.test(value)
        ? { ok: true, value }
        : fail;
    case 'date': {
      const days = daysBetween(today, value);
      if (days === null) return fail;
      if (field.minDaysAhead !== undefined && days < field.minDaysAhead) return fail;
      if (field.maxDaysAhead !== undefined && days > field.maxDaysAhead) return fail;
      return { ok: true, value };
    }
    case 'select':
      return field.options.includes(value) ? { ok: true, value } : fail;
    case 'number': {
      if (!/^-?\d{1,10}$/.test(value)) return fail;
      const n = Number(value);
      return n >= field.min && n <= field.max ? { ok: true, value: String(n) } : fail;
    }
  }
}

/** Ett godkänt inskick: värdena som de ska stå i mejlet. */
export interface Submission {
  /** Fältens värden, i konfigurationens ordning ('' = inte ifyllt). */
  values: Record<string, string>;
  /** Svarsadressen, om formuläret har ett replyTo-fält som är ifyllt. */
  replyTo: string | null;
}

export type ParseResult =
  | (Submission & {
      ok: true;
      /** Turnstile-biljetten, kontrollerad till form men inte hos Cloudflare. */
      token: string;
      /** Fällan är ifylld: troligen en bot. */
      honeypot: boolean;
    })
  /** `field` är ett fältnamn ur konfigurationen, eller 'unknown' / 'turnstile'. */
  | { ok: false; field: string };

/** Läser fälten ur ett inskick. Okända fält, dubbletter och filer avvisas. */
export function parseSubmission(data: FormData, form: FormConfig, today: string): ParseResult {
  const names = Object.keys(form.fields);
  const allowed = [...names, ...RESERVED_FIELDS];
  for (const key of data.keys()) {
    if (!allowed.includes(key)) return { ok: false, field: 'unknown' };
  }
  const raw: Record<string, string> = {};
  for (const name of allowed) {
    const all = data.getAll(name);
    if (all.length > 1) return { ok: false, field: name in form.fields ? name : 'unknown' };
    const value = all[0] ?? '';
    if (typeof value !== 'string')
      return { ok: false, field: name in form.fields ? name : 'unknown' };
    raw[name] = value;
  }

  const token = raw['cf-turnstile-response'].trim();
  if (token === '' || token.length > TOKEN_MAX_LENGTH || !/^[\x21-\x7e]+$/.test(token)) {
    return { ok: false, field: 'turnstile' };
  }

  const values: Record<string, string> = {};
  let replyTo: string | null = null;
  for (const name of names) {
    const field = form.fields[name];
    const result = checkValue(field, raw[name], today);
    if (!result.ok) return { ok: false, field: name };
    values[name] = result.value;
    if (field.type === 'email' && field.replyTo && result.value !== '') replyTo = result.value;
  }

  return { ok: true, values, replyTo, token, honeypot: raw._gotcha.trim() !== '' };
}
