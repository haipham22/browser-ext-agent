/**
 * A value typed into a secret field can come back inside a URL (a GET form puts it in the query):
 * navigate / expect / tab results replace such query values with ••• (R33). Only exact matches of
 * values the extension saw typed into secret fields (hashed, D8) are replaced.
 */

import { namesSecret } from '../content/redact.js';

type Hash = (s: string) => Promise<string>;

const MASK = '•••';

type Redact = (s: string) => string;
const same: Redact = (s) => s;

type IsSecret = (v: string) => Promise<boolean>;

/** `?pw=…`: a form sent with GET puts a password the browser filled in into the address */
async function maskQuery(u: URL, isSecret: IsSecret): Promise<boolean> {
  // collect first: set() drops repeated keys, and changing the live params mid-loop would skip the next one
  const keys = new Set<string>();
  for (const [k, v] of u.searchParams) if (v && (namesSecret(k) || (await isSecret(v)))) keys.add(k);
  for (const k of keys) u.searchParams.set(k, MASK);
  return keys.size > 0;
}

/** a page's own path may hold a lone % */
function decoded(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

async function maskPath(u: URL, isSecret: IsSecret): Promise<boolean> {
  const segments = u.pathname.split('/');
  const masked = await Promise.all(segments.map(async (seg) => ((await isSecret(decoded(seg))) ? MASK : seg)));
  if (masked.every((m, i) => m === segments[i])) return false;
  u.pathname = masked.join('/');
  return true;
}

async function maskFragment(u: URL, isSecret: IsSecret): Promise<boolean> {
  if (u.hash.length <= 1) return false;
  for (const [k, v] of new URLSearchParams(u.hash.slice(1))) {
    if ((v && namesSecret(k)) || (await isSecret(v)) || (v === '' && (await isSecret(k)))) {
      u.hash = MASK;
      return true;
    }
  }
  return false;
}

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
  // before the URL is taken apart: writing it back may re-encode what a pattern matches
  const raw = redact(url);
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return raw;
  }
  let changed = false;
  if (u.password) {
    u.password = MASK;
    changed = true;
  }
  // v is decoded: `%73k-…` hides a token from its pattern
  const isSecret: IsSecret = async (v) =>
    v !== '' && (redact(v) !== v || (hashes.length > 0 && hashes.includes(await hash(v))));
  const parts = [await maskQuery(u, isSecret), await maskPath(u, isSecret), await maskFragment(u, isSecret)];
  changed ||= parts.some(Boolean);
  return changed ? u.toString() : raw;
}

/**
 * One command's answer on its way to the agent: every string goes through sensitivePatterns (titles, dialog texts,
 * options and frame names carried tokens past the page-side redaction), every `url` through redactSecretUrl.
 */
export async function redactResult(
  v: unknown,
  hashes: readonly string[],
  hash: Hash,
  redact: Redact = same,
  key = '',
): Promise<unknown> {
  if (typeof v === 'string') return key === 'url' ? redactSecretUrl(v, hashes, hash, redact) : redact(v);
  if (Array.isArray(v)) return Promise.all(v.map((x) => redactResult(x, hashes, hash, redact)));
  if (!v || typeof v !== 'object') return v;
  const entries = Object.entries(v).map(async ([k, x]) => [k, await redactResult(x, hashes, hash, redact, k)] as const);
  return Object.fromEntries(await Promise.all(entries));
}
