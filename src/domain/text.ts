// Text som besökaren skriver: normaliserad (NFC), trimmad och utan farliga tecken.
import { LINE_UNSAFE, MULTILINE_UNSAFE } from './unsafe';

/** Antal tecken (kodpunkter), så att t.ex. emojis räknas som ett tecken. */
export function length(value: string): number {
  return [...value].length;
}

/** Ett enradsfält: trimmat, normaliserat och utan farliga tecken. null = ogiltigt. */
export function singleLine(raw: string, max: number): string | null {
  const value = raw.normalize('NFC').trim();
  if (LINE_UNSAFE.test(value) || length(value) > max) return null;
  return value;
}

/** Ett flerradsfält: radbrytningar normaliseras och farliga tecken tas bort. null = ogiltigt. */
export function multiLine(raw: string, max: number): string | null {
  const value = raw.normalize('NFC').replace(/\r\n?/g, '\n').replace(MULTILINE_UNSAFE, '').trim();
  return length(value) > max ? null : value;
}
