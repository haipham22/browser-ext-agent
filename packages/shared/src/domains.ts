/**
 * blockedDomains matcher (D8, A3): ONE implementation for the service worker,
 * the content script (frame-level check) and the server's CDP fallback (A4).
 * A host matches a blocked domain when it equals it or is a subdomain of it.
 * Rules with `:port` (e.g. `127.0.0.1:8080`) match host+port; rules without a
 * port block all ports on that host. Unparsable URLs fail closed.
 */
const HAS_PORT = /:\d+$/;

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
    const u = new URL(url);
    hostname = u.hostname.toLowerCase();
    const port = u.port || defaultPort(u.protocol);
    hostPort = port ? `${hostname}:${port}` : hostname;
  } catch {
    return true;
  }
  return blockedDomains.some((raw) => {
    const d = raw.trim().toLowerCase().replace(/^\.+/, '');
    if (!d) return false;
    const matchTarget = HAS_PORT.test(d) ? hostPort : hostname;
    return matchTarget === d || matchTarget.endsWith(`.${d}`);
  });
}
