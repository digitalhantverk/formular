// Värdeobjektet e-postadress: en adress i säker form, eller ingen alls.
import { length } from './text';
import { LINE_UNSAFE } from './unsafe';

export const EMAIL_MAX_LENGTH = 254;
// Lokal del av en e-postadress: bara de tecken RFC 5322 tillåter utan citattecken, punkter bara
// mellan andra tecken. Medvetet striktare än standarden: inga citattecken, kommentarer eller
// IP-adresser, eftersom adressen kan hamna i mejlets svarsadress.
const LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/;
const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TOP_LEVEL = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/**
 * Kontrollerar en e-postadress och returnerar den i säker form (domänen i ASCII, gemener),
 * eller null. Adressen får bara innehålla en adress: inga mellanslag, kommatecken,
 * vinkelparenteser, radbrytningar eller kontrolltecken.
 */
export function normalizeEmail(raw: string): string | null {
  const value = raw.normalize('NFC').trim();
  if (value === '' || length(value) > EMAIL_MAX_LENGTH || LINE_UNSAFE.test(value)) return null;
  const at = value.lastIndexOf('@');
  if (at < 1 || at === value.length - 1) return null;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > 64 || !LOCAL_PART.test(local)) return null;
  // Punkter bara mellan andra tecken. Kontrolleras för sig i stället för i uttrycket ovan, så att
  // uttrycket inte kan fastna i långsam backtracking (ReDoS).
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  // "=?" kan få vissa mejlprogram att visa adressen som kodad text (RFC 2047). Ingen riktig
  // adress behöver det.
  if (local.includes('=?')) return null;
  // Domäner med å, ä och ö görs om till ASCII (punycode) av URL-parsern. Tecken som skulle
  // få parsern att tolka något annat som värdnamn avvisas först.
  if (/[\s/\\?#@:[\]%,;<>"()]/.test(domain)) return null;
  let ascii: string;
  try {
    ascii = new URL(`http://${domain}`).hostname;
  } catch {
    return null;
  }
  if (ascii.length > 253) return null;
  const labels = ascii.split('.');
  if (labels.length < 2 || !labels.every((label) => DOMAIN_LABEL.test(label))) return null;
  if (!TOP_LEVEL.test(labels.at(-1) ?? '')) return null;
  const address = `${local}@${ascii}`;
  return address.length > EMAIL_MAX_LENGTH ? null : address;
}
