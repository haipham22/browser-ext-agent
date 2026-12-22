import { describe, it, expect } from 'vitest';

import { formatLine, formatFields } from '../src/log.js';
import { buildBanner, lanIPv4s } from '../src/banner.js';

// eslint-disable-next-line no-control-regex -- strips ANSI colours
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

describe('formatLine', () => {
  it('HH:MM:SS LEVEL message key=value', () => {
    const d = new Date(2026, 11, 9, 7, 53, 5);
    expect(formatLine('INFO', 'listening', { ws: 'ws://x:1', mcp: 'stdio' }, d)).toBe(
      '07:53:05 INFO  listening ws=ws://x:1 mcp=stdio',
    );
    expect(formatLine('WARN', 'replaced', undefined, d)).toBe('07:53:05 WARN  replaced');
  });
  it('drops empty fields', () => {
    expect(formatFields({ a: 1, b: undefined, c: null, d: '' })).toBe('a=1');
  });
});

describe('lanIPv4s', () => {
  it('keeps non-internal IPv4 only', () => {
    const ifaces = {
      lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
      wlan0: [
        { family: 'IPv4', internal: false, address: '192.168.1.20' },
        { family: 'IPv6', internal: false, address: 'fe80::1' },
      ],
    } as unknown as Parameters<typeof lanIPv4s>[0];
    expect(lanIPv4s(ifaces)).toEqual([{ iface: 'wlan0', address: '192.168.1.20' }]);
  });
});

describe('buildBanner', () => {
  const base = { port: 8765, token: 'TOK', mcpPath: '/mcp' };
  const lan = [
    { iface: 'eth0', address: '192.168.1.20' },
    { iface: 'wlan0', address: '10.0.0.5' },
  ];

  it('http on 0.0.0.0: extension block + remote agent command with the first LAN IP + alternatives', () => {
    const t = strip(buildBanner({ ...base, mode: 'http', host: '0.0.0.0', lan }).join('\n'));
    expect(t).toContain('Server URL:  ws://localhost:8765');
    expect(t).toContain('Token:       TOK');
    expect(t).toContain(
      'claude mcp add --transport http browser-ext-agent http://192.168.1.20:8765/mcp --header "Authorization: Bearer TOK"',
    );
    expect(t).toContain('2 LAN IPs');
    expect(t).toContain('10.0.0.5 (wlan0)');
    expect(t).toContain('http://localhost:8765/mcp');
  });

  it('http on localhost: no remote command, explains --host 0.0.0.0', () => {
    const t = strip(buildBanner({ ...base, mode: 'http', host: 'localhost', lan }).join('\n'));
    expect(t).not.toContain('192.168.1.20');
    expect(t).toContain('Only this machine can connect');
    expect(t).toContain('--host 0.0.0.0');
  });

  it('stdio: points at claude mcp add and --http', () => {
    const t = strip(buildBanner({ ...base, mode: 'stdio', host: 'localhost', lan }).join('\n'));
    expect(t).toContain('claude mcp add browser-ext-agent -- npx -y browser-ext-agent');
    expect(t).toContain('--http --host 0.0.0.0');
  });
});
