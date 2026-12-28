import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it, vi } from 'vitest';

import { registerTools, type ToolCtx } from '../src/mcp/tools.js';
import { loadSecretConfig } from '../src/secret-config.js';
import * as proxyLog from '../src/proxy-log.js';
import { logToken, onExtensionChange, showBanner } from '../src/startup-log.js';
import type { ServerConfig } from '../src/config.js';

type Handler = (
  args: Record<string, unknown>,
  extra: { signal: AbortSignal },
) => Promise<{ content: { text?: string }[] }>;

/** Every tool registered on a fake server, its handler callable with a fake extension behind ctx.send. */
function toolsWith(answer: (action: string, params?: Record<string, unknown>) => unknown) {
  const handlers = new Map<string, Handler>();
  const fake = {
    registerTool: (name: string, _c: unknown, h: Handler) => handlers.set(name, h),
  } as unknown as McpServer;
  const inbox = mkdtempSync(join(tmpdir(), 'bea-tools-'));
  const sent: Array<{ action: string; params?: Record<string, unknown> }> = [];
  const ctx: ToolCtx = {
    send: (action, params) => {
      sent.push({ action, params });
      return Promise.resolve({ result: answer(action, params) });
    },
    attachDirs: () => [],
    attachInbox: () => inbox,
  };
  registerTools(fake, ctx);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const h = handlers.get(name);
    if (!h) throw new Error(`no tool ${name}`);
    const r = await h(args, { signal: new AbortController().signal });
    return r.content.map((c) => c.text ?? '').join('\n');
  };
  return { call, sent, inbox };
}

const answer = (action: string): unknown => {
  if (action === 'snapshot') return { outline: '- button "Go"', total: 1, nextOffset: null };
  if (action === 'eval_js') return { value: '42' };
  if (action === 'tab_list') return [{ id: 1, url: 'https://a.example/', active: true }];
  if (action === 'scenario_list') return [];
  if (action === 'run_list') return [];
  if (action === 'scenario_get')
    return { name: 's', steps: [{ action: 'navigate', params: { url: 'https://a.example/' } }], params: {} };
  if (action === 'run_begin') return { runId: 'r1', activeTabId: 1 };
  if (action === 'screenshot') return { dataUrl: 'data:image/png;base64,AAAA' };
  return { ok: true, action };
};

describe('tool handlers end to end over a fake extension', () => {
  it('every page / tab / form / attach / scenario tool answers and sends the expected action', async () => {
    const { call, sent, inbox } = toolsWith(answer);
    const target = { role: 'button', name: 'Go' };
    expect(await call('browser_navigate', { url: 'https://a.example/' })).toContain('--- snapshot ---');
    expect(await call('browser_snapshot', {})).toContain('button "Go"');
    expect(await call('browser_click', { target })).toContain('button "Go"');
    expect(await call('browser_find', { target })).toContain('find');
    expect(await call('browser_type', { target, text: 'x' })).toContain('type');
    expect(await call('browser_press', { key: 'Enter' })).toContain('press');
    expect(await call('browser_wait_for', { state: 'visible', target })).toContain('wait_for');
    expect(await call('browser_select_option', { target, option: 'a' })).toContain('select_option');
    expect(await call('browser_set_checked', { target, checked: true })).toContain('set_checked');
    expect(await call('browser_scroll', { direction: 'down' })).toContain('scroll');
    expect(await call('browser_handle_dialog', { accept: true })).toContain('handle_dialog');
    expect(await call('browser_frames', {})).toContain('frame_list');
    expect(await call('browser_eval', { expression: '6*7' })).toBe('42');
    expect(await call('browser_tab_list')).toContain('a.example');
    expect(await call('browser_tab_new', { url: 'https://b.example/' })).toContain('tab_new');
    expect(await call('browser_tab_select', { tabId: 1 })).toContain('tab_select');
    expect(await call('browser_tab_close', { tabId: 1 })).toContain('tab_close');
    expect(await call('browser_console_logs', {})).toContain('console_logs');
    await call('browser_screenshot', {});
    // attach: the per-session inbox flow (D53)
    expect(await call('browser_attach_inbox')).toContain(inbox);
    writeFileSync(join(inbox, 'r.txt'), 'receipt');
    expect(await call('browser_attach_files', { paths: ['r.txt'], target })).toContain('attach_files');
    expect(await call('browser_unstage_files', { paths: ['r.txt'] })).toContain('r.txt');
    // scenarios
    expect(
      await call('browser_scenario', { steps: [{ action: 'navigate', params: { url: 'https://a.example/' } }] }),
    ).toContain('"state":"ok"');
    expect(await call('browser_scenario_list')).toBe('[]');
    expect(await call('browser_scenario_runs', {})).toBe('[]');
    expect(await call('browser_scenario_run', { name: 's' })).toContain('"state":"ok"');
    expect(await call('browser_scenario_delete', { name: 's' })).toContain('scenario_delete');
    expect(
      await call('browser_scenario_save', {
        name: 's2',
        steps: [{ action: 'navigate', params: { url: 'https://a.example/' } }],
      }),
    ).toContain('scenario_save');
    expect(sent.map((s) => s.action)).toEqual(
      expect.arrayContaining(['navigate', 'click', 'attach_files', 'scenario_get']),
    );
  });
});

describe('startup and proxy logging', () => {
  it('prints without throwing for every event, token source and proxy situation', () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    for (const e of [
      'connected',
      'disconnected',
      'replaced',
      'contention',
      'rejected',
      'forbidden_origin',
      'capabilities',
      'outdated',
    ] as const)
      onExtensionChange(e, 'detail');
    const base: ServerConfig = { port: 8765, host: 'localhost', http: true, attachDirs: [] };
    logToken(base);
    logToken({ ...base, host: '0.0.0.0' });
    logToken({ ...base, extToken: 'tok', autoToken: { token: 'tok', path: '/x', generated: true, persisted: true } });
    logToken({ ...base, extToken: 'custom' });
    showBanner(base);
    proxyLog.proxyMode('ws://localhost:8765/?token=abc');
    proxyLog.httpNotServed(8765);
    proxyLog.oldOwner(8765);
    proxyLog.handedOver(8765);
    proxyLog.tokenRejected(8765, true);
    proxyLog.givingUp('localhost', 8765, 3);
    proxyLog.unreachable('localhost', 8765, 2000);
    const out = err.mock.calls.map((c) => String(c[0])).join('');
    err.mockRestore();
    expect(out).toContain('token=***');
    expect(out).not.toContain('token=abc');
  });

  it('secret config: defaults, a user file merged; one that cannot be used stops the start', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bea-secret-'));
    expect(loadSecretConfig().sensitivePatterns.length).toBeGreaterThan(0);
    const good = join(dir, 'ok.json');
    writeFileSync(
      good,
      JSON.stringify({ blockedDomains: ['bank.example'], blockedSelectors: [], sensitivePatterns: ['x+'] }),
    );
    const merged = loadSecretConfig(good);
    expect(merged.blockedDomains).toEqual(['bank.example']);
    expect(merged.sensitivePatterns).toContain('x+');
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{not json');
    expect(() => loadSecretConfig(bad)).toThrow(/SECRET_CONFIG_PATH .*bad\.json cannot be used/);
    expect(() => loadSecretConfig(join(dir, 'missing.json'))).toThrow(/cannot be used/);
    writeFileSync(bad, JSON.stringify({ blockedDomains: ['ok.example', 'shop.*.example'] }));
    expect(() => loadSecretConfig(bad)).toThrow(/not a host name: shop\.\*\.example/);
    // a misspelt key or a broken regex used to start without the protection
    writeFileSync(bad, JSON.stringify({ blockedDomain: ['bank.example'] }));
    expect(() => loadSecretConfig(bad)).toThrow(/blockedDomain/);
    writeFileSync(bad, JSON.stringify({ sensitivePatterns: ['(('] }));
    expect(() => loadSecretConfig(bad)).toThrow(/invalid regex/);
    // an extension before 0.6 needs the plain host
    writeFileSync(good, JSON.stringify({ blockedDomains: ['*.shop.example', 'https://pay.example:8443/', ''] }));
    expect(loadSecretConfig(good).blockedDomains).toEqual(['shop.example', 'pay.example:8443']);
  });
});
