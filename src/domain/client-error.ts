// Felrapporten: det sajtens skript berättar när formuläret inte fungerar hos besökaren, t.ex. när
// spamskyddet inte går att ladda. Utan den märks felet aldrig, eftersom inget inskick når fram.
//
// Rapporten kommer från webbläsaren och går att förfalska. Därför godtas bara fasta koder, ett
// av sajtens egna formulär och Turnstiles sexsiffriga felkod, aldrig fri text. Då finns det inget
// att skriva in, och rapporten kan loggas som den är.
import type { FormConfig } from './form-config';

export const CLIENT_ERROR_CODES = [
  /** Turnstiles skript gick inte att ladda, t.ex. på grund av en annonsblockerare. */
  'turnstile-load',
  /** Turnstile laddades men misslyckades. `turnstile` är dess felkod. */
  'turnstile-error',
  /** Inskicket fick inget svar alls. */
  'no-response',
  /** Inskicket fick ett svar som inte var Workerns. */
  'bad-response',
] as const;

export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[number];

export interface ClientError {
  /** Formulärets adress, ur konfigurationen. */
  form: string;
  code: ClientErrorCode;
  /** Turnstiles felkod, t.ex. 110200 (värdnamnet är inte tillåtet). */
  turnstile?: string;
}

const FIELDS = ['form', 'code', 'turnstile'];
/** Turnstiles felkoder har sex siffror och börjar med 1–6. */
const TURNSTILE_CODE = /^[1-6]\d{5}$/;

/** Rapporten, eller null om något i den inte uttryckligen är tillåtet. */
export function parseClientError(data: FormData, forms: readonly FormConfig[]): ClientError | null {
  const names = [...data.keys()];
  if (new Set(names).size !== names.length) return null;
  if (!names.every((name) => FIELDS.includes(name))) return null;

  // Värdena tas ur konfigurationen och listan, inte ur rapporten.
  const form = forms.find(({ path }) => path === data.get('form'));
  const code = CLIENT_ERROR_CODES.find((known) => known === data.get('code'));
  if (form === undefined || code === undefined) return null;

  const turnstile = data.get('turnstile');
  if (turnstile === null) return { form: form.path, code };
  if (code !== 'turnstile-error') return null;
  if (typeof turnstile !== 'string' || !TURNSTILE_CODE.test(turnstile)) return null;
  return { form: form.path, code, turnstile };
}
