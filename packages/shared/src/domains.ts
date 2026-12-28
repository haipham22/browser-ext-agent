/**
 * blockedDomains matcher (D8, A3): ONE implementation for the service worker,
 * the content script (frame-level check) and the server's CDP fallback (A4).
 * A host matches a blocked domain when it equals it or is a subdomain of it.
 * Rules with `:port` (e.g. `127.0.0.1:8080`) match host+port; rules without a
 * port block all ports on that host. Unparsable URLs fail closed.
 */
// 0.0.0.0 and [::] reach the same local services as 127.0.0.1
const LOOPBACK_SPELLINGS = [/^(localhost|0\.0\.0\.0|\[::\]|\[::1\])$/, /^127(\.\d{1,3}){3}$/];
const LOOPBACK = { test: (h: string): boolean => LOOPBACK_SPELLINGS.some((re) => re.test(h)) };

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** `[::ffff:c0a8:105]` reaches 192.168.1.5 */
function unmapIpv4(host: string): string {
  const m = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/.exec(host);
  if (!m) return host;
  return [m[1]!, m[2]!].flatMap((x) => [Number.parseInt(x, 16) >> 8, Number.parseInt(x, 16) & 255]).join('.');
}

/** "example.org." and "EXAMPLE.org" are example.org; every loopback spelling is one host (dogfood: rule bypasses). */
function canonHost(host: string): string {
  // a loop, not /\.+$/: the page picks the host, and a long run of dots made that regex quadratic
  let end = host.length;
  while (host[end - 1] === '.') end--;
  const h = unmapIpv4(host.slice(0, end).toLowerCase());
  return LOOPBACK.test(h) ? 'localhost' : h;
}

function defaultPort(protocol: string): string {
  if (protocol === 'https:') return '443';
  if (protocol === 'http:') return '80';
  return '';
}

/**
 * One blockedDomains entry the way people write it — `*.site.test`, `https://site.test/`, `chặn.vn`, `::1` — as the
 * host (punycode, lower case) and port a URL is compared with; null when it names no single host: an address range, a
 * list, a regex or a short address would quietly block something else.
 */
export function parseDomainRule(raw: string): { host: string; port: string } | null {
  const entry = raw.trim();
  if (/[,\\\s]/.test(entry) || /^([\d.]+|[\da-f]*:[\da-f]*:[\da-f:.]*)\/\d+$/i.test(entry)) return null;
  const authority = entry
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .replace(/^.*@/, '')
    .replace(/^(\*?\.)+/, '');
  const bareIpv6 = !authority.startsWith('[') && authority.split(':').length > 2;
  const port = bareIpv6 ? '' : (/:(\d+)$/.exec(authority)?.[1] ?? '');
  const host = port ? authority.slice(0, -port.length - 1) : authority;
  // a colon left at the end is a mistyped scheme: `https:/site.test`
  if (!host || host.includes('*') || (!bareIpv6 && host.endsWith(':'))) return null;
  try {
    const { hostname } = new URL(`http://${bareIpv6 ? `[${host}]` : host}`);
    // `192.168.1` is read as 192.168.0.1
    return IPV4.test(hostname) && !IPV4.test(host) ? null : { host: canonHost(hostname), port };
  } catch {
    return null;
  }
}

export function isBlockedUrl(url: string | undefined | null, blockedDomains: readonly string[] | undefined): boolean {
  if (!blockedDomains?.length || !url) return false;
  let hostname: string;
  let port: string;
  try {
    const u = new URL(url.replace(/^(\s*(view-source|blob|filesystem):)+/i, ''));
    hostname = canonHost(u.hostname);
    port = u.port || defaultPort(u.protocol);
  } catch {
    return true;
  }
  return blockedDomains.some((raw) => {
    const rule = parseDomainRule(raw);
    if (!rule || (rule.port && rule.port !== port)) return false;
    return hostname === rule.host || hostname.endsWith(`.${rule.host}`);
  });
}

/** CDP's securityOrigin of a frame; "://" and "null" (no page behind it) are not blocked. */
export function isBlockedOrigin(origin: string, blockedDomains: readonly string[] | undefined): boolean {
  return /^https?:/.test(origin) && isBlockedUrl(origin, blockedDomains);
}

/** No address of its own: a window or frame another page opened and may have filled ('' before anything loaded). */
export const hasNoAddress = (url: string | undefined | null): boolean => !url || url.startsWith('about:');

/**
 * A frame judged by its address or, for one without its own (srcdoc, about:blank), by the pages it stands in.
 * where = [location.href, self.origin, ...location.ancestorOrigins], read in the isolated world: a page can fake them.
 */
export function isBlockedFrame(where: readonly string[], blockedDomains: readonly string[] | undefined): boolean {
  const [url = '', ...origins] = where;
  if (isBlockedUrl(url, blockedDomains)) return true;
  return !/^https?:/.test(url) && origins.some((o) => isBlockedOrigin(o, blockedDomains));
}
