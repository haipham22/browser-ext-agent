/**
 * blockedDomains matcher (D8, A3): ONE implementation for the service worker,
 * the content script (frame-level check) and the server's CDP fallback (A4).
 * A host matches a blocked domain when it equals it or is a subdomain of it.
 * An unparsable URL counts as blocked (fail closed); no URL = nothing to match.
 */
export function isBlockedUrl(url: string | undefined | null, blockedDomains: readonly string[] | undefined): boolean {
  if (!blockedDomains?.length || !url) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return true;
  }
  return blockedDomains.some((raw) => {
    const d = raw.trim().toLowerCase().replace(/^\.+/, '');
    return d !== '' && (host === d || host.endsWith(`.${d}`));
  });
}
