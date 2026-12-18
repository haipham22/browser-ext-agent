import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, statSync, rmSync, writeFileSync } from 'node:fs';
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
  it('no flag = auto: generates, persists (0600) and reuses the same token', () => {
    const a = load();
    expect(a.extToken).toMatch(/^[\w-]{43}$/);
    expect(a.autoToken?.generated).toBe(true);
    expect(readFileSync(tokenFile, 'utf8').trim()).toBe(a.extToken);
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    const b = load('--token');
    expect(b.extToken).toBe(a.extToken);
    expect(b.autoToken?.generated).toBe(false);
  });

  it('explicit --token / EXT_TOKEN wins over the file', () => {
    expect(load('--token', 'abc').extToken).toBe('abc');
    process.env.EXT_TOKEN = 'envtok';
    expect(load().extToken).toBe('envtok');
    expect(load('--token', 'flag').extToken).toBe('flag');
  });

  it('EXT_TOKEN=auto behaves like no token given', () => {
    process.env.EXT_TOKEN = 'auto';
    expect(load().autoToken).toBeDefined();
  });

  it('--token off: allowed on localhost, refused on 0.0.0.0', () => {
    expect(load('--token', 'off').extToken).toBeUndefined();
    expect(() => load('--host', '0.0.0.0', '--token', 'off')).toThrow(/only allowed on localhost/);
  });

  it('non-local host without --token gets an auto token instead of failing', () => {
    expect(load('--host', '0.0.0.0').extToken).toBeTruthy();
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
