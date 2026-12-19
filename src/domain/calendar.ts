// Datum som ÅÅÅÅ-MM-DD, som <input type="date"> skickar dem.

/** Dagens datum (ÅÅÅÅ-MM-DD) i en tidszon. Byggs av delarna, så att det inte beror på hur
 * ett visst språk skriver datum. */
export function todayIn(timeZone: string, now: number): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Ett riktigt datum (ÅÅÅÅ-MM-DD) som dagar sedan 1970, eller null. */
function dayNumber(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  // Avvisar t.ex. 2026-02-30, som Date annars flyttar till mars.
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return date.getTime() / 86_400_000;
}

/**
 * Dagar från `from` till `to`, eller null om något av dem inte är ett riktigt datum. Är dagens
 * datum oläsligt avvisas fältet hellre än att gränserna hoppas över.
 */
export function daysBetween(from: string, to: string): number | null {
  const start = dayNumber(from);
  const end = dayNumber(to);
  return start === null || end === null ? null : end - start;
}
