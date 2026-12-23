import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Test 1 (D60) runs the REAL shipped entry exactly as npx does: bin/mcp.js is
// the bundled server (not committed, D39) — build it with the project's own
// script when it is missing (CI tests before it packages).
const BIN = fileURLToPath(new URL('../bin/mcp.js', import.meta.url));
const MAKE_BIN = fileURLToPath(new URL('../make-bin.mjs', import.meta.url));

let nextPort = 19300;
const running: ChildProcess[] = [];

beforeAll(() => {
  if (!existsSync(BIN)) execFileSync(process.execPath, [MAKE_BIN], { timeout: 120_000 });
}, 120_000);

afterEach(() => {
  for (const c of running.splice(0)) {
    if (c.exitCode === null && c.signalCode === null) c.kill();
  }
});

function startServer(args: string[]) {
  const port = nextPort++;
  const child = spawn(process.execPath, [BIN, '--port', String(port), ...args], { stdio: ['pipe', 'ignore', 'pipe'] });
  running.push(child);
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => (stderr += String(d)));
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server on port ${port} not ready; stderr:\n${stderr}`)), 20_000);
    child.stderr.on('data', (d: Buffer) => {
      if (String(d).includes('MCP ready')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error(`server exited before MCP ready; stderr:\n${stderr}`));
    });
  });
  const exit = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
    child.once('close', (code, signal) => resolve({ code, signal })),
  );
  return { child, port, ready, exit, stderr: () => stderr };
}

describe('D60 — stdio server lifecycle follows the MCP client', () => {
  it('stdio mode: when stdin closes the process exits cleanly', async () => {
    const s = startServer([]);
    await s.ready;
    s.child.stdin.end(); // the MCP client went away
    const { code } = await s.exit;
    expect(code).toBe(0);
    expect(s.stderr()).toContain('stdin closed');
  }, 30_000);

  it('--http mode: stdin stays closed and the daemon keeps running', async () => {
    const s = startServer(['--http']);
    await s.ready;
    s.child.stdin.end(); // stdin is closed from the start in daemon mode — must not kill it
    const outcome = await Promise.race([
      s.exit.then(() => 'exited' as const),
      new Promise((r) => setTimeout(() => r('alive' as const), 2_500)),
    ]);
    expect(outcome).toBe('alive');
    s.child.kill(); // graceful shutdown (SIGTERM handled) -> exit code 0
    const { code } = await s.exit;
    expect(code).toBe(0);
    expect(s.stderr()).not.toContain('stdin closed');
  }, 30_000);
});
