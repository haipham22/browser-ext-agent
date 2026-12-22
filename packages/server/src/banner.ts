import { networkInterfaces } from 'node:os';

import { paint } from './log.js';

export interface LanAddress {
  iface: string;
  address: string;
}

/** Non-internal IPv4 addresses, e.g. 192.168.1.20 on wlan0. */
export function lanIPv4s(ifaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): LanAddress[] {
  const out: LanAddress[] = [];
  for (const [iface, addrs] of Object.entries(ifaces)) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ iface, address: a.address });
    }
  }
  return out;
}

export interface BannerInput {
  mode: 'http' | 'stdio';
  host: string;
  port: number;
  token?: string;
  lan: LanAddress[];
  mcpPath: string;
}

export const isLoopback = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '::1';

/** A6: plain ws/http off loopback — token, snapshots, screenshots and typed text cross the network in clear. */
export const CLEARTEXT_WARNING =
  'traffic is UNENCRYPTED (ws:// + http://): the token, page snapshots, screenshots and typed text — passwords included — cross the network in clear. Use only on a trusted network, or keep the default localhost bind and reach it over an SSH tunnel (ssh -L 8765:localhost:8765 <this-host>).';
const isWildcard = (h: string) => h === '0.0.0.0' || h === '::';

function mcpAdd(url: string, token?: string): string {
  return (
    `claude mcp add --transport http browser-ext-agent ${url}` +
    (token ? ` --header "Authorization: Bearer ${token}"` : '')
  );
}

/** "What to paste where" block printed after startup. Pure — tested. */
export function buildBanner(b: BannerInput): string[] {
  const L = buildBannerBody(b);
  if (!isLoopback(b.host)) {
    L.push('', '  ' + paint('yellow', `WARNING: bound to ${b.host} — ${CLEARTEXT_WARNING}`));
  }
  return L;
}

function resolveRemoteHosts(b: BannerInput): string[] {
  if (isWildcard(b.host)) return b.lan.map((l) => l.address);
  return isLoopback(b.host) ? [] : [b.host];
}

function buildBannerBody(b: BannerInput): string[] {
  const cmd = (s: string) => '      ' + paint('cyan', s);
  const tokenLine = b.token ? paint('bold', b.token) : '(none — token off)';

  if (b.mode === 'stdio') {
    return [
      '  browser-ext-agent (stdio mode) — Ctrl+C stops it.',
      '',
      '  This mode speaks MCP on stdin/stdout, so an MCP client normally launches it:',
      cmd('claude mcp add browser-ext-agent -- npx -y browser-ext-agent'),
      '',
      '  Extension popup (browser on this machine):',
      `      Server URL:  ws://localhost:${b.port}`,
      `      Token:       ${tokenLine}`,
      '',
      '  Agent on another machine? Run instead:  ' + paint('cyan', 'npx -y browser-ext-agent --http --host 0.0.0.0'),
    ];
  }

  // reachable host for other machines
  const remoteHosts = resolveRemoteHosts(b);
  const primary = remoteHosts[0];

  const L: string[] = [
    '  browser-ext-agent is running — Ctrl+C stops it.',
    '',
    '  1. Extension popup (Chrome/Edge on this machine):',
    `      Server URL:  ws://localhost:${b.port}`,
    `      Token:       ${tokenLine}`,
  ];
  if (primary) L.push(`      (browser on another machine: ws://${primary}:${b.port})`);
  L.push('');
  if (primary) {
    L.push(
      '  2. Agent on another machine — run once there, then restart Claude Code:',
      cmd(mcpAdd(`http://${primary}:${b.port}${b.mcpPath}`, b.token)),
    );
    if (remoteHosts.length > 1) {
      const others = b.lan
        .slice(1)
        .map((l) => `${l.address} (${l.iface})`)
        .join(', ');
      L.push(
        `      This machine has ${remoteHosts.length} LAN IPs — if the agent cannot reach ${primary} (${b.lan[0]!.iface}), use: ${others}`,
      );
    }
    L.push('', '  3. Agent on this machine:');
  } else {
    L.push('  2. Agent on this machine:');
  }
  L.push(cmd(mcpAdd(`http://localhost:${b.port}${b.mcpPath}`, b.token)));
  if (!primary) {
    L.push(
      '',
      `  Only this machine can connect (bound to ${b.host}). For an agent on another machine restart with ${paint('cyan', '--host 0.0.0.0')}.`,
    );
  } else if (isWildcard(b.host) && remoteHosts.length === 0) {
    L.push('', '  No LAN IPv4 address found — other machines may not reach this one.');
  }
  return L;
}
