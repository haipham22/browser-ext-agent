/** Popup logic without the DOM: server URL check, and what the status line says for each connection state. */

export const DEFAULT_URL = 'ws://localhost:8765';

export function validateWsUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim() || DEFAULT_URL;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL. Use ws://host:port (example: ws://localhost:8765).' };
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return { ok: false, error: 'URL must start with ws:// or wss://.' };
  }
  // new URL() lets these through, but no server can ever answer there
  if (/\s/.test(trimmed)) return { ok: false, error: 'The URL has a space in it. Use ws://host:port.' };
  if (parsed.hash || parsed.search) return { ok: false, error: 'Remove everything after ? or #. Use ws://host:port.' };
  if (parsed.hostname.length > 253 || !/^(\[[\da-f:.]+\]|[a-z\d._-]+)$/i.test(parsed.hostname))
    return { ok: false, error: 'That is not a valid host name. Use ws://host:port.' };
  return { ok: true, url: trimmed };
}

export type StatusDot = 'off' | 'on' | 'err' | 'wait';

export function statusView(
  enabled: boolean,
  connStatus: string | undefined,
  compatIssue?: string,
): { dot: StatusDot; text: string } {
  if (!enabled) return { dot: 'off', text: 'disabled, browser is yours' };
  if (connStatus === 'connected') return { dot: 'on', text: 'connected, agent may drive this browser' };
  if (connStatus === 'replaced')
    return {
      dot: 'err',
      text: 'replaced by another client (duplicate extension or other Chrome profile?). Toggle off/on to take over.',
    };
  if (connStatus === 'unauthorized')
    return { dot: 'err', text: 'server rejected the token. Update it above or toggle off/on.' };
  if (connStatus === 'outdated')
    return {
      dot: 'err',
      text: `connected, but the agent's calls fail: ${compatIssue ?? 'extension and server versions differ'}`,
    };
  return { dot: 'wait', text: 'enabled, waiting for server' };
}
