// Inställningarna i Workerns miljö (vars, hemligheter, bindningar) läses på ett ställe och blir
// ett färdigt, kontrollerat objekt, eller null om något saknas. Resten av koden behöver då
// aldrig fråga om ett värde finns ("parse, don't validate"), och saknas något skickas inget
// (hellre stängt än öppet).
import { normalizeEmail } from '../../domain/email-address';
import { singleLine } from '../../domain/text';
import type { Env, RateLimit, SendEmail } from './env';
import { isTestSecret } from './turnstile';

export interface MailSettings {
  binding: SendEmail;
  from: string;
  to: string;
  /** Visas som avsändarnamn: "<siteName> (formulär)". */
  siteName: string;
}

interface CommonSettings {
  /** Sajtens adresser (Origin), gemener. */
  allowedOrigins: string[];
  turnstile: {
    secret: string;
    /** Värdnamn som biljetten måste vara utfärdad för, gemener. */
    hostnames: string[];
    /** Testnycklar godtas bara i torrläge. */
    allowTestSecret: boolean;
  };
  rateLimits: { client: RateLimit; global: RateLimit };
}

export type Settings =
  (CommonSettings & { mode: 'dry-run' }) | (CommonSettings & { mode: 'send'; mail: MailSettings });

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

/** 'send' skickar på riktigt; allt annat, även ett saknat värde, är torrläge. */
export function readMode(env: Pick<Env, 'MODE'>): Settings['mode'] {
  return env.MODE === 'send' ? 'send' : 'dry-run';
}

export function readSettings(env: Env): Settings | null {
  const send = readMode(env) === 'send';
  const secret = env.TURNSTILE_SECRET_KEY?.trim() ?? '';
  const allowedOrigins = list(env.ALLOWED_ORIGINS);
  const hostnames = list(env.TURNSTILE_HOSTNAMES);
  const { RL_CLIENT, RL_GLOBAL } = env;
  if (secret === '' || allowedOrigins.length === 0) return null;
  // Testnycklarnas svar saknar värdnamn, så då behövs inga. Riktiga nycklar kräver värdnamn.
  if (hostnames.length === 0 && !isTestSecret(secret)) return null;
  if (RL_CLIENT === undefined || RL_GLOBAL === undefined) return null;

  const common: CommonSettings = {
    allowedOrigins,
    turnstile: { secret, hostnames, allowTestSecret: !send },
    rateLimits: { client: RL_CLIENT, global: RL_GLOBAL },
  };
  if (!send) return { ...common, mode: 'dry-run' };

  const from = normalizeEmail(env.MAIL_FROM ?? '');
  const to = normalizeEmail(env.MAIL_TO ?? '');
  if (env.EMAIL === undefined || from === null || to === null) return null;
  const siteName = singleLine(env.SITE_NAME ?? '', 60) || 'Hemsidan';
  return { ...common, mode: 'send', mail: { binding: env.EMAIL, from, to, siteName } };
}
