import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, statSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadConfig, normalizeArgs } from '../src/config.js';
import { resolveAutoToken } from '../src/token-store.js';

const ENV_KEYS = ['EXT_TOKEN', 'MCP_HTTP', 'HOST', 'PORT'] as const;
let saved: Record<string, string | undefined> = {};
let dir: string;
let tokenFile: string;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  ENV_KEYS.forEach((k) => delete process.env[k]);
  dir = mkdtempSync(join(tmpdir(), 'bea-token-'));
  tokenFile = join(dir, 'sub', 'token');
});
afterEach(() => {
  ENV_KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])));
  rmSync(dir, { recursive: true, force: true });
});

const load = (...args: string[]) => loadConfig(['node', 'mcp.js', ...args], { tokenFile });

describe('normalizeArgs', () => {
  it('a bad port is named as it was typed', () => {
    for (const p of ['abc', '99999', '0', '1.5'])
      expect(() => loadConfig(['node', 'mcp', '--port', p])).toThrow(`bad port: "${p}"`);
  });

  it('bare --token becomes auto, a real value is kept even if it starts with -', () => {
    expect(normalizeArgs(['--token'])).toEqual(['--token', 'auto']);
    expect(normalizeArgs(['--token', '--http'])).toEqual(['--token', 'auto', '--http']);
    expect(normalizeArgs(['-t', '--port=1'])).toEqual(['-t', 'auto', '--port=1']);
    expect(normalizeArgs(['--token='])).toEqual(['--token=auto']);
    expect(normalizeArgs(['--token', 'abc'])).toEqual(['--token', 'abc']);
    expect(normalizeArgs(['--token', '-xYz'])).toEqual(['--token', '-xYz']);
  });
});

describe('loadConfig token', () => {
  it('--sandbox is gone: browser_script runs in the extension (D76)', () => {
    expect(() => load('--sandbox')).toThrow(/--help/);
  });

  it('no flag = token off, no token file written (D59)', () => {
    const c = load();
    expect(c.extToken).toBeUndefined();
    expect(c.autoToken).toBeUndefined();
    expect(existsSync(tokenFile)).toBe(false);
  });

  it('bare --token = auto: generates, persists (0600) and reuses the same token', () => {
    const a = load('--token');
    expect(a.extToken).toMatch(/^[\w-]{43}$/);
    expect(a.autoToken?.generated).toBe(true);
    expect(readFileSync(tokenFile, 'utf8').trim()).toBe(a.extToken);
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    const b = load('--token', 'auto');
    expect(b.extToken).toBe(a.extToken);
    expect(b.autoToken?.generated).toBe(false);
  });

  it('explicit --token / EXT_TOKEN value is used as-is, flag wins over env', () => {
    expect(load('--token', 'abc').extToken).toBe('abc');
    process.env.EXT_TOKEN = 'envtok';
    expect(load().extToken).toBe('envtok');
    expect(load('--token', 'flag').extToken).toBe('flag');
  });

  it('EXT_TOKEN=auto behaves like bare --token', () => {
    process.env.EXT_TOKEN = 'auto';
    expect(load().autoToken).toBeDefined();
  });

  it('token, host and http are independent: no combination is refused (D59)', () => {
    expect(load('--token', 'off').extToken).toBeUndefined();
    expect(load('--host', '0.0.0.0').extToken).toBeUndefined();
    expect(load('--host', '0.0.0.0', '--http').extToken).toBeUndefined();
    expect(load('--host', '0.0.0.0', '--token', 'off').extToken).toBeUndefined();
    expect(load('--host', '0.0.0.0', '--token').extToken).toBeTruthy();
    expect(load('--http', '--token', 'abc').extToken).toBe('abc');
  });

  it('--http flag or MCP_HTTP=1 turns HTTP mode on', () => {
    expect(load().http).toBe(false);
    expect(load('--http').http).toBe(true);
    process.env.MCP_HTTP = '1';
    expect(load().http).toBe(true);
  });

  it('returns help=true on --help / -h and wraps unknown flags as INVALID_PARAMS', () => {
    expect(load('--help').help).toBe(true);
    expect(load('-h').help).toBe(true);
    expect(() => load('--badflag')).toThrow(/--help/);
  });
});

describe('resolveAutoToken', () => {
  it('falls back to an unpersisted token when the path is not writable', () => {
    // parent is a regular file -> mkdir/write fail with ENOTDIR
    const blocker = join(dir, 'not-a-dir');
    writeFileSync(blocker, '');
    const r = resolveAutoToken(join(blocker, 'token'));
    expect(r.token).toBeTruthy();
    expect(r.persisted).toBe(false);
  });
});
