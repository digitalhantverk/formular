// Tecken som aldrig får finnas i det som hamnar i mejlet, eftersom de kan ändra hur texten
// visas eller dölja vad som egentligen står. I stället för en lista som måste hållas
// uppdaterad används Unicodes egna kategorier:
//
// - \p{Cc}: kontrolltecken (C0, DEL, C1), där radbrytningar ingår
// - U+2028 och U+2029: rad- och styckeseparatorer
// - \p{Cf}: formattecken, bl.a. riktningstecken (U+061C, U+200E/F, U+202A–E, U+2066–9),
//   nollbreddstecken, mjukt bindestreck och taggtecken (U+E0000–E007F)
// - \p{Default_Ignorable_Code_Point}: allt som ska visas som ingenting, bl.a. variantväljare
//   (U+180B–F, U+FE00–FE0F, U+E0100–E01EF), hangul-utfyllnad och U+034F
// - U+2800: tom punktskrift, som ser ut som ett mellanslag
// - \p{Co}, \p{Cn} och \p{Cs}: tecken för privat användning, otilldelade tecken (även
//   icke-tecken som U+FFFE) och ensamma surrogat, som ofta visas som ingenting
//
// Osynliga tecken kan bära dold text, t.ex. instruktioner till en AI-assistent som läser
// mejlet ("ASCII smuggling", "emoji smuggling"). Bara variantväljaren U+FE0F är tillåten, och
// bara där den syns: efter ett tecken som annars visas som text (❤️, ©️) och i sifferrutor (1️⃣,
// där U+20E3 följer). Aldrig två i rad, och inte efter en emoji som redan visas som emoji, så att
// den inte heller kan användas för att gömma bitar.
//
// Uttrycken använder flaggan v (mängddifferens med --), som finns i Cloudflare Workers och
// Node 20+.

const HIDDEN = '\\p{Cf}\\p{Co}\\p{Cn}\\p{Cs}\\p{Default_Ignorable_Code_Point}\\u2028\\u2029\\u2800';

/**
 * U+FE0F där den inte syns: efter något annat än ett tecken som annars visas som text, eller
 * efter en siffra, # eller * utan att en sifferruta (U+20E3) följer.
 */
const MISPLACED_FE0F =
  '(?<![\\p{Emoji}--\\p{Emoji_Presentation}])\\uFE0F|(?<=[#*0-9])\\uFE0F(?!\\u20E3)';

/** Styrtecken och allt dolt ovan. */
const CONTROL = '\\p{Cc}' + HIDDEN;

// Mönstren byggs med + i stället för mallsträngar: \p{…} i en mallsträng ser för Semgrep ut
// som ett glömt $ (missing-template-string-indicator).

// ESLint tror att U+FE0F i en teckenklass hör ihop med tecknet före. Här står den för sig
// med flit (flaggan v matchar tecken ett och ett).
/* eslint-disable no-misleading-character-class */

/** Allt ovan. För enradsfält, rubriker och ämnen. */
export const LINE_UNSAFE = new RegExp('[[' + CONTROL + ']--[\\uFE0F]]|' + MISPLACED_FE0F, 'v');

/** Samma tecken utom radbrytning (\n, \r) och tabb. För flerradsfält, där de tas bort. */
export const MULTILINE_UNSAFE = new RegExp(
  '[[' + CONTROL + ']--[\\n\\r\\t\\uFE0F]]|' + MISPLACED_FE0F,
  'gv',
);
/* eslint-enable no-misleading-character-class */
