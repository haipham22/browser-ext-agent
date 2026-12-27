/**
 * Values typed into secret fields (D8), remembered for the browser session as `sha256:length:checksum` so they are
 * found again INSIDE a longer text: length and checksum pick the few windows of the text worth hashing.
 */

export const TYPED_MASK = '•••';
/** shorter values (one digit of a code, one key per box) would match half of any text: only a whole string counts */
const MIN_INSIDE = 4;
const SUM_MOD = 4093;

type Hash = (s: string) => Promise<string>;

const checksum = (s: string): number => {
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += s.charCodeAt(i);
  return sum % SUM_MOD;
};

export async function typedRecord(text: string, hash: Hash): Promise<string> {
  return `${await hash(text)}:${text.length}:${checksum(text)}`;
}

export const hashOf = (record: string): string => record.split(':')[0]!;

/** text with every remembered value replaced by ••• */
export async function maskTyped(text: string, records: readonly string[], hash: Hash): Promise<string> {
  if (!records.length || !text) return text;
  if (records.map(hashOf).includes(await hash(text))) return TYPED_MASK;
  let out = text;
  // longest first: a short value inside a longer one would leave the rest of it readable
  const lengthOf = (record: string): number => Number(record.split(':')[1]);
  for (const record of records.toSorted((a, b) => lengthOf(b) - lengthOf(a))) {
    const [want, len, sum] = record.split(':');
    const n = Number(len);
    if (!(n >= MIN_INSIDE)) continue;
    let rolling = 0;
    for (let i = 0; i < out.length; i++) {
      rolling += out.charCodeAt(i);
      if (i >= n) rolling -= out.charCodeAt(i - n);
      if (i < n - 1 || rolling % SUM_MOD !== Number(sum)) continue;
      const at = i - n + 1;
      if ((await hash(out.slice(at, i + 1))) !== want) continue;
      out = out.slice(0, at) + TYPED_MASK + out.slice(i + 1);
      // start over behind the mask
      i = at + TYPED_MASK.length - 1;
      rolling = 0;
      for (let k = Math.max(0, i - n + 1); k <= i; k++) rolling += out.charCodeAt(k);
    }
  }
  return out;
}

/** The text as written and as it reads once URL-decoded: `Bearer%20ey…` hides a token from its pattern. */
export function readings(text: string): string[] {
  if (!/%[0-9a-f]{2}/i.test(text)) return [text];
  const decoded = text.replaceAll('+', ' ').replaceAll(/(?:%[0-9a-f]{2})+/gi, (m) => {
    try {
      return decodeURIComponent(m);
    } catch {
      return m;
    }
  });
  return [text, decoded];
}
