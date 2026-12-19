// Typer för de Cloudflare-bindningar som formulär-Workern använder. Skrivna för hand i stället
// för att dra in @cloudflare/workers-types, så att paketet inte har några beroenden alls.

/** Hastighetsgräns (Workers Rate Limiting). `success: false` betyder att gränsen är nådd. */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** En adress med visningsnamn, som Cloudflares mejltjänst vill ha den. */
export interface EmailAddress {
  email: string;
  name: string;
}

/** Ett mejl i Cloudflares strukturerade format (Email Sending, `send()`). */
export interface OutgoingEmail {
  from: string | EmailAddress;
  to: string | string[];
  subject: string;
  text: string;
  replyTo?: string | EmailAddress;
}

/** Mejlbindningen (`send_email` i wrangler.jsonc). Saknas på sajter som inte ska skicka. */
export interface SendEmail {
  send(message: OutgoingEmail): Promise<unknown>;
}

/** Allt Workern läser från sin miljö: variabler (vars), hemligheter och bindningar. */
export interface Env {
  /** 'send' skickar på riktigt. Allt annat (och saknat värde) är torrläge: inget skickas. */
  MODE?: string;
  /** Sajtens adresser, kommaseparerade, t.ex. "https://exempel.se". */
  ALLOWED_ORIGINS?: string;
  /** Värdnamn som Turnstile-biljetten måste vara utfärdad för, kommaseparerade. */
  TURNSTILE_HOSTNAMES?: string;
  /** Turnstiles hemliga nyckel. Sätts som secret i Cloudflare, aldrig i koden. */
  TURNSTILE_SECRET_KEY?: string;
  /** Avsändaren, en adress på sajtens domän (krävs i skarpt läge). */
  MAIL_FROM?: string;
  /** Mottagaren, en verifierad adress (krävs i skarpt läge). */
  MAIL_TO?: string;
  /** Namnet som står som avsändare i mejlet, t.ex. "Digital Hantverk". */
  SITE_NAME?: string;
  /** Hastighetsgräns per besökare. */
  RL_CLIENT?: RateLimit;
  /** Hastighetsgräns för alla besökare tillsammans. */
  RL_GLOBAL?: RateLimit;
  /** Mejlbindningen. Finns bara i skarpt läge. */
  EMAIL?: SendEmail;
}
