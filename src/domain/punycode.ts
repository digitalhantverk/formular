// Avkodning av punycode (RFC 3492), formen som domäner med t.ex. å, ä och ö har i ASCII
// ("xn--land-4qa" är "öland"). Behövs för att kontrollera en sådan domän: URL-parsern i
// Cloudflares körmiljö och i Node 26 kontrollerar inte att "xn--"-etiketter går att avkoda.
// Kodaren behövs inte, eftersom URL-parsern gör om tecknen till punycode.

const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 0x80;
const MAX_CODE_POINT = 0x10ffff;
// Talen hålls under 2^31, som i RFC 3492. Utan gränsen kan ett långt tal ge Infinity och sedan
// NaN. w behöver ingen egen gräns: varje siffra som fortsätter talet gör i minst lika stort som w.
const MAX_INT = 0x7fffffff;

/** Siffran för ett tecken: a–z är 0–25 och 0–9 är 26–35. Allt annat ger -1. */
function digit(code: number): number {
  if (code >= 0x61 && code <= 0x7a) return code - 0x61;
  if (code >= 0x30 && code <= 0x39) return code - 0x30 + 26;
  return -1;
}

function adapt(delta: number, points: number, first: boolean): number {
  let d = first ? Math.floor(delta / DAMP) : Math.floor(delta / 2);
  d += Math.floor(d / points);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) / 2) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW));
}

/**
 * Avkodar en punycode-sträng (utan "xn--") till Unicode, eller null om strängen inte är giltig
 * punycode. Siffrorna efter avgränsaren måste vara gemener, som URL-parsern alltid ger.
 */
export function decodePunycode(input: string): string | null {
  const delimiter = input.lastIndexOf('-');
  const output: number[] = [];
  for (let j = 0; j < delimiter; j++) {
    const code = input.charCodeAt(j);
    if (code >= 0x80) return null;
    output.push(code);
  }
  let n = INITIAL_N;
  let bias = INITIAL_BIAS;
  let i = 0;
  let pos = delimiter > 0 ? delimiter + 1 : 0;
  while (pos < input.length) {
    const oldI = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      // Efter sista tecknet ger charCodeAt NaN, som inte är någon siffra: talet tog slut för tidigt.
      const d = digit(input.charCodeAt(pos++));
      if (d < 0) return null;
      i += d * w;
      if (i > MAX_INT) return null;
      const t = Math.min(Math.max(k - bias, T_MIN), T_MAX);
      if (d < t) break;
      w *= BASE - t;
    }
    const length = output.length + 1;
    bias = adapt(i - oldI, length, oldI === 0);
    n += Math.floor(i / length);
    i %= length;
    if (n > MAX_CODE_POINT) return null;
    output.splice(i, 0, n);
    i++;
  }
  return String.fromCodePoint(...output);
}
