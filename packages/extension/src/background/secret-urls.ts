/**
 * A value typed into a secret field can come back inside a URL (a GET form puts it in the query):
 * navigate / expect / tab results replace such query values with ••• (R33). Only exact matches of
 * values the extension saw typed into secret fields (hashed, D8) are replaced.
 */

type Hash = (s: string) => Promise<string>;

const MASK = '•••';

export async function redactSecretUrl(url: string, hashes: readonly string[], hash: Hash): Promise<string> {
  if (!hashes.length) return url;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  // collect first: set() drops repeated keys, and changing the live params mid-loop would skip the next one
  const secretKeys = new Set<string>();
  for (const [k, v] of u.searchParams) {
    if (v && hashes.includes(await hash(v))) secretKeys.add(k);
  }
  for (const k of secretKeys) u.searchParams.set(k, MASK);
  return secretKeys.size ? u.toString() : url;
}

async function redactEntry(x: unknown, hashes: readonly string[], hash: Hash): Promise<unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return x;
  const r = { ...(x as Record<string, unknown>) };
  if (typeof r.url === 'string') r.url = await redactSecretUrl(r.url, hashes, hash);
  for (const k of ['navigation', 'popup']) {
    const sub = r[k] as { url?: unknown } | undefined;
    if (sub && typeof sub.url === 'string') r[k] = { ...sub, url: await redactSecretUrl(sub.url, hashes, hash) };
  }
  return r;
}

export async function redactResultUrls(result: unknown, hashes: readonly string[], hash: Hash): Promise<unknown> {
  if (!hashes.length) return result;
  if (Array.isArray(result)) return Promise.all(result.map((x) => redactEntry(x, hashes, hash)));
  return redactEntry(result, hashes, hash);
}
