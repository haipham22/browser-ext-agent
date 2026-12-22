/**
 * blockedDomains matcher (D8, A3): ONE implementation for the service worker,
 * the content script (frame-level check) and the server's CDP fallback (A4).
 * A host matches a blocked domain when it equals it or is a subdomain of it.
 * Rules with `:port` (e.g. `127.0.0.1:8080`) match host+port; rules without a
 * port block all ports on that host. Unparsable URLs fail closed.
 */
const HAS_PORT = /:\d+$/;
// 0.0.0.0 and [::] reach the same local services as 127.0.0.1
const LOOPBACK_SPELLINGS = [
  /^(localhost|0\.0\.0\.0|\[::\]|\[::1\])$/,
  /^127(\.\d{1,3}){3}$/,
  /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/,
  /^\[::ffff:127(\.\d{1,3}){3}\]$/,
];
const LOOPBACK = { test: (h: string): boolean => LOOPBACK_SPELLINGS.some((re) => re.test(h)) };

/** "example.org." and "EXAMPLE.org" are example.org; every loopback spelling is one host (dogfood: rule bypasses). */
function canonHost(host: string): string {
  // a loop, not /\.+$/: the page picks the host, and a long run of dots made that regex quadratic
  let end = host.length;
  while (host[end - 1] === '.') end--;
  const h = host.slice(0, end).toLowerCase();
  return LOOPBACK.test(h) ? 'localhost' : h;
}

function defaultPort(protocol: string): string {
  if (protocol === 'https:') return '443';
  if (protocol === 'http:') return '80';
  return '';
}

export function isBlockedUrl(url: string | undefined | null, blockedDomains: readonly string[] | undefined): boolean {
  if (!blockedDomains?.length || !url) return false;
  let hostname: string;
  let hostPort: string;
  try {
    const u = new URL(url.replace(/^(\s*view-source:)+/i, ''));
    hostname = canonHost(u.hostname);
    const port = u.port || defaultPort(u.protocol);
    hostPort = port ? `${hostname}:${port}` : hostname;
  } catch {
    return true;
  }
  return blockedDomains.some((raw) => {
    const r = raw.trim().replace(/^\.+/, '');
    if (!r) return false;
    const withPort = HAS_PORT.test(r);
    const cut = r.lastIndexOf(':');
    const d = withPort ? `${canonHost(r.slice(0, cut))}${r.slice(cut)}` : canonHost(r);
    const matchTarget = withPort ? hostPort : hostname;
    return matchTarget === d || matchTarget.endsWith(`.${d}`);
  });
}
