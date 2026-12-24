// Formulärens konfiguration: vilka formulär sajten har och vilka fält de innehåller.
// Konfigurationen står i koden (sajtens Worker) och kontrolleras när Workern startar. Är den
// fel kastas ett fel direkt, så att Workern hellre inte startar alls än tar emot något den inte
// borde. Formatet är snålt med flit: varje extra inställning är något mer som kan bli fel.

import { LINE_UNSAFE } from './unsafe';

/** Gemensamt för alla fälttyper. */
interface FieldBase {
  /** Rubriken i mejlet, t.ex. "Namn". */
  label: string;
  /** Måste fyllas i. */
  required?: boolean;
}

/** En rad text, t.ex. namn eller företag. */
export interface TextField extends FieldBase {
  type: 'text';
  maxLength: number;
}

/** Flera rader text, t.ex. ett meddelande. Radbrytningar behålls. */
export interface TextareaField extends FieldBase {
  type: 'textarea';
  maxLength: number;
}

/** En e-postadress. `replyTo` gör den till svarsadress i mejlet (högst ett fält). */
export interface EmailField extends FieldBase {
  type: 'email';
  replyTo?: boolean;
}

/** Ett telefonnummer: siffror, mellanslag och + ( ) - . (högst 30 tecken). */
export interface TelField extends FieldBase {
  type: 'tel';
}

/**
 * Ett datum (ÅÅÅÅ-MM-DD, som `<input type="date">` skickar). Gränserna räknas i dagar från i
 * dag i `timeZone` (standard Europe/Stockholm), t.ex. minDaysAhead 2 = tidigast i övermorgon.
 */
export interface DateField extends FieldBase {
  type: 'date';
  minDaysAhead?: number;
  maxDaysAhead?: number;
}

/** Ett val ur en fast lista. Bara exakt de här värdena godtas. */
export interface SelectField extends FieldBase {
  type: 'select';
  options: readonly string[];
}

/** Ett heltal mellan min och max, t.ex. antal bitar. */
export interface NumberField extends FieldBase {
  type: 'number';
  min: number;
  max: number;
}

/** En kryssruta (webbläsaren skickar "on" när den är ikryssad). */
export interface CheckboxField extends FieldBase {
  type: 'checkbox';
}

export type FieldConfig =
  | TextField
  | TextareaField
  | EmailField
  | TelField
  | DateField
  | SelectField
  | NumberField
  | CheckboxField;

export interface FormConfig {
  /** Adressen formuläret skickas till, t.ex. "/api/kontakt". */
  path: string;
  /** Turnstile-åtgärden (data-action) som biljetten måste vara utfärdad för. */
  action: string;
  /** Ämnesraden i mejlet. Fast, så att inget besökaren skriver hamnar i en huvudrad. */
  subject: string;
  /** Fälten, i den ordning de ska stå i mejlet. Nyckeln är fältets name-attribut. */
  fields: Record<string, FieldConfig>;
  /** Största tillåtna inskick i byte. Standard 32 kB. */
  maxBodyBytes?: number;
}

export interface WorkerConfig {
  forms: readonly FormConfig[];
  /** Tidszonen för datumfält. Standard Europe/Stockholm. */
  timeZone?: string;
  /**
   * Adressen dit sajtens skript rapporterar fel i besökarens webbläsare, t.ex.
   * "/api/formularfel". Utelämnad = inga rapporter tas emot. Se client-error.ts.
   */
  clientErrorPath?: string;
}

/** Fält som formuläret alltid har och som därför inte får användas som egna fältnamn. */
export const RESERVED_FIELDS = ['_gotcha', 'cf-turnstile-response'] as const;

export const DEFAULT_MAX_BODY_BYTES = 32 * 1024;
/** Tidszonen som datumfältens gränser räknas i, om konfigurationen inte anger någon. */
export const DEFAULT_TIME_ZONE = 'Europe/Stockholm';
const MAX_BODY_BYTES_CAP = 64 * 1024;
const PATH = /^\/api\/[a-z0-9-]{1,40}$/;
const MAX_LENGTH_CAP = { text: 500, textarea: 10_000 } as const;
const MAX_FIELDS = 30;
const MAX_OPTIONS = 50;

export class FormConfigError extends Error {
  constructor(message: string) {
    super(`Felaktig formulärkonfiguration: ${message}`);
    this.name = 'FormConfigError';
  }
}

function safeText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= max &&
    !LINE_UNSAFE.test(value)
  );
}

/** Ett vanligt objekt (inte null, inte en lista). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function checkField(form: string, name: string, field: FieldConfig): void {
  const where = `${form} → ${name}`;
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(name)) {
    throw new FormConfigError(`${where}: fältnamn får bara ha a–z, 0–9 och _ (högst 32 tecken)`);
  }
  // Kan inte hända med dagens namnregel (reserverade namn börjar med _ eller har -), men
  // skyddar om regeln ändras.
  /* v8 ignore next 3 */
  // Stryker disable next-line all: kan inte nås, se ovan.
  if ((RESERVED_FIELDS as readonly string[]).includes(name)) {
    throw new FormConfigError(`${where}: namnet är reserverat`);
  }
  if (!isRecord(field)) throw new FormConfigError(`${where}: saknar inställningar`);
  if (!safeText(field.label, 60))
    throw new FormConfigError(`${where}: label saknas eller är ogiltig`);
  if (field.required !== undefined && typeof field.required !== 'boolean') {
    throw new FormConfigError(`${where}: required måste vara true eller false`);
  }
  switch (field.type) {
    case 'text':
    case 'textarea': {
      const cap = MAX_LENGTH_CAP[field.type];
      if (!isInt(field.maxLength) || field.maxLength < 1 || field.maxLength > cap) {
        throw new FormConfigError(`${where}: maxLength måste vara 1–${cap}`);
      }
      return;
    }
    case 'email':
      if (field.replyTo !== undefined && typeof field.replyTo !== 'boolean') {
        throw new FormConfigError(`${where}: replyTo måste vara true eller false`);
      }
      return;
    case 'tel':
    case 'checkbox':
      return;
    case 'date': {
      const { minDaysAhead: lo, maxDaysAhead: hi } = field;
      if ((lo !== undefined && !isInt(lo)) || (hi !== undefined && !isInt(hi))) {
        throw new FormConfigError(`${where}: minDaysAhead och maxDaysAhead måste vara heltal`);
      }
      if (lo !== undefined && hi !== undefined && lo > hi) {
        throw new FormConfigError(`${where}: minDaysAhead är större än maxDaysAhead`);
      }
      return;
    }
    case 'select': {
      const options = field.options;
      if (!Array.isArray(options) || options.length < 1 || options.length > MAX_OPTIONS) {
        throw new FormConfigError(`${where}: options måste ha 1–${MAX_OPTIONS} val`);
      }
      if (!options.every((o) => safeText(o, 100) && o === o.trim().normalize('NFC'))) {
        throw new FormConfigError(
          `${where}: ett val är tomt, för långt eller har otillåtna tecken`,
        );
      }
      if (new Set(options).size !== options.length) {
        throw new FormConfigError(`${where}: samma val står två gånger`);
      }
      return;
    }
    case 'number':
      if (!isInt(field.min) || !isInt(field.max) || field.min > field.max) {
        throw new FormConfigError(`${where}: min och max måste vara heltal och min ≤ max`);
      }
      if (Math.abs(field.min) > 1e9 || Math.abs(field.max) > 1e9) {
        throw new FormConfigError(`${where}: min och max får vara högst en miljard`);
      }
      return;
    default:
      throw new FormConfigError(`${where}: okänd typ`);
  }
}

/** Kontrollerar hela konfigurationen. Kastar FormConfigError vid första felet. */
export function validateConfig(config: WorkerConfig): void {
  if (!isRecord(config) || !Array.isArray(config.forms) || config.forms.length === 0) {
    throw new FormConfigError('forms måste innehålla minst ett formulär');
  }
  if (config.timeZone !== undefined) {
    let valid = typeof config.timeZone === 'string';
    try {
      if (valid) new Intl.DateTimeFormat('sv-SE', { timeZone: config.timeZone });
    } catch {
      valid = false;
    }
    if (!valid) throw new FormConfigError('timeZone är inte en känd tidszon');
  }
  const paths = new Set<string>();
  for (const form of config.forms as unknown[]) {
    if (!isRecord(form)) throw new FormConfigError('varje formulär måste vara ett objekt');
    if (typeof form.path !== 'string' || !PATH.test(form.path)) {
      throw new FormConfigError('path måste se ut som /api/namn');
    }
    if (paths.has(form.path)) throw new FormConfigError(`${form.path} står två gånger`);
    paths.add(form.path);
    if (typeof form.action !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(form.action)) {
      throw new FormConfigError(`${form.path}: action får bara ha A–Z, 0–9, _ och - (högst 32)`);
    }
    if (!safeText(form.subject, 150)) {
      throw new FormConfigError(
        `${form.path}: subject saknas, är för långt eller har otillåtna tecken`,
      );
    }
    if (
      form.maxBodyBytes !== undefined &&
      (!isInt(form.maxBodyBytes) ||
        form.maxBodyBytes < 1024 ||
        form.maxBodyBytes > MAX_BODY_BYTES_CAP)
    ) {
      throw new FormConfigError(`${form.path}: maxBodyBytes måste vara 1024–${MAX_BODY_BYTES_CAP}`);
    }
    if (!isRecord(form.fields)) throw new FormConfigError(`${form.path}: fields saknas`);
    const entries = Object.entries(form.fields) as [string, FieldConfig][];
    if (entries.length === 0 || entries.length > MAX_FIELDS) {
      throw new FormConfigError(`${form.path}: ett formulär har 1–${MAX_FIELDS} fält`);
    }
    for (const [name, field] of entries) checkField(form.path, name, field);
    const replyTo = entries.filter(([, f]) => f.type === 'email' && f.replyTo);
    if (replyTo.length > 1)
      throw new FormConfigError(`${form.path}: högst ett fält får vara replyTo`);
  }
  const { clientErrorPath } = config;
  if (clientErrorPath !== undefined) {
    if (typeof clientErrorPath !== 'string' || !PATH.test(clientErrorPath)) {
      throw new FormConfigError('clientErrorPath måste se ut som /api/namn');
    }
    if (paths.has(clientErrorPath)) {
      throw new FormConfigError('clientErrorPath är redan ett formulärs adress');
    }
  }
}
