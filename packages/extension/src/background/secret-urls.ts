/**
 * A value typed into a secret field can come back inside a URL (a GET form puts it in the query):
 * navigate / expect / tab results replace such query values with ••• (R33). Only exact matches of
 * values the extension saw typed into secret fields (hashed, D8) are replaced.
 */

type Hash = (s: string) => Promise<string>;

const MASK = '•••';

type Redact = (s: string) => string;
const same: Redact = (s) => s;

/**
 * Typed-secret values in the query, the fragment (#a=b) or a path segment become •••, a userinfo password
 * always does, and the user's sensitivePatterns apply to the whole URL (a token=sk-… query came back raw, dogfood r4).
 */
export async function redactSecretUrl(
  url: string,
  hashes: readonly string[],
  hash: Hash,
  redact: Redact = same,
): Promise<string> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return redact(url);
  }
  let changed = false;
  if (u.password) {
    u.password = MASK;
    changed = true;
  }
  if (hashes.length) {
    const isSecret = async (v: string): Promise<boolean> => v !== '' && hashes.includes(await hash(v));
    // collect first: set() drops repeated keys, and changing the live params mid-loop would skip the next one
    const secretKeys = new Set<string>();
    for (const [k, v] of u.searchParams) if (await isSecret(v)) secretKeys.add(k);
    for (const k of secretKeys) u.searchParams.set(k, MASK);
    changed ||= secretKeys.size > 0;
    const segments = u.pathname.split('/');
    const masked = await Promise.all(
      segments.map(async (seg) => ((await isSecret(decodeURIComponent(seg))) ? MASK : seg)),
    );
    if (masked.some((m, i) => m !== segments[i])) {
      u.pathname = masked.join('/');
      changed = true;
    }
    if (u.hash.length > 1) {
      const frag = new URLSearchParams(u.hash.slice(1));
      const keys = new Set<string>();
      for (const [k, v] of frag) if ((await isSecret(v)) || (v === '' && (await isSecret(k)))) keys.add(k);
      if (keys.size) {
        u.hash = MASK;
        changed = true;
      }
    }
  }
  return redact(changed ? u.toString() : url);
}

async function redactEntry(x: unknown, hashes: readonly string[], hash: Hash, redact: Redact): Promise<unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return x;
  const r = { ...(x as Record<string, unknown>) };
  if (typeof r.url === 'string') r.url = await redactSecretUrl(r.url, hashes, hash, redact);
  for (const k of ['navigation', 'popup']) {
    const sub = r[k] as { url?: unknown } | undefined;
    if (sub && typeof sub.url === 'string')
      r[k] = { ...sub, url: await redactSecretUrl(sub.url, hashes, hash, redact) };
  }
  return r;
}

export async function redactResultUrls(
  result: unknown,
  hashes: readonly string[],
  hash: Hash,
  redact: Redact = same,
): Promise<unknown> {
  if (Array.isArray(result)) return Promise.all(result.map((x) => redactEntry(x, hashes, hash, redact)));
  return redactEntry(result, hashes, hash, redact);
}
