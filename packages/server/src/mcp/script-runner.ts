import { spawn } from 'node:child_process';

import { ExtAgentError, type RunEndState } from '@haipham22/browser-ext-agent-shared';
import { beginRun, codeOf, finishRun } from './scenario-runner.js';
import { CHILD_SOURCE, MAX_RESULT_CHARS } from './script-child-source.js';
import { ScriptSession, SCRIPT_MAX_TRACE, errText, type ScriptOptions } from './script-session.js';

export type { ScriptOptions, TraceEntry } from './script-session.js';
import type { ToolCtx } from './tool-helpers.js';

/**
 * browser_script (ROADMAP R14, D63; D74): the agent's JS runs in a SEPARATE node process under the
 * permission model (no fs / child processes / workers, empty env, eval/Function/import() off, process/
 * require/fetch removed — see script-child-source.ts). Its only capability is `browser.*`: each call
 * comes over IPC as {name, params} and is resolved HERE to a fixed wire action, then sent with the same
 * ctx.send the scenario runner uses. Timeout or abort kills the process (a busy loop included).
 */

export const SCRIPT_LIMITS = { defaultTimeoutMs: 60_000, maxTimeoutMs: 300_000, maxResultChars: MAX_RESULT_CHARS, maxTrace: SCRIPT_MAX_TRACE } as const;

/** method -> wire action; attach_files is left out (it needs the server-side file read path) */
const METHODS = {
  navigate: 'navigate',
  click: 'click',
  type: 'type',
  press: 'press',
  selectOption: 'select_option',
  setChecked: 'set_checked',
  scroll: 'scroll',
  waitFor: 'wait_for',
  newTab: 'tab_new',
  selectTab: 'tab_select',
  frames: 'frame_list',
  find: 'find',
} as const;

/** every name the child may call -> wire action (anything else is refused: the child is untrusted) */
const CALLABLE: Readonly<Record<string, string>> = { ...METHODS, snapshot: 'snapshot', eval: 'eval_js', tabs: 'tab_list' };
const MAX_PARAMS_CHARS = 1_000_000;

/** The script's own throw / reject, already turned into text in the child. */
class ScriptError extends Error {}




/** Rejects on the overall timeout or the agent's abort; dispose() when the script settled first. */
function stopper(timeoutMs: number, signal: AbortSignal): { stop: Promise<never>; dispose: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ExtAgentError('COMMAND_TIMEOUT', `script still running after ${timeoutMs}ms`)), timeoutMs);
    onAbort = () => reject(new ExtAgentError('COMMAND_CANCELLED', 'the agent aborted the call'));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  stop.catch(() => {}); // settles unobserved when the script ends first
  return {
    stop,
    dispose: () => {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    },
  };
}

type ChildMessage =
  | { type: 'call'; id: number; name: string; params: string }
  | { type: 'log'; line: string }
  | { type: 'done'; ok: boolean; result?: string; error?: string };

/** Run the agent's code in a locked-down child process; resolves with its result, rejects with its error. */
function runInChild(session: ScriptSession, code: string, timeoutMs: number, stop: Promise<never>): Promise<unknown> {
  // empty env: the server's env (tokens, paths) is not the script's business
  const child = spawn(
    process.execPath,
    ['--permission', '--disallow-code-generation-from-strings', '--max-old-space-size=256', '-e', CHILD_SOURCE],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: {} },
  );
  let stderr = '';
  let oom = false;
  child.stderr?.on('data', (d: Buffer) => {
    const text = d.toString('utf8');
    oom ||= /heap out of memory|Allocation failed/.test(text);
    stderr = (stderr + text).slice(-2000);
  });
  const reply = (m: Record<string, unknown>): void => {
    if (child.connected) child.send(m);
  };
  const onCall = (m: Extract<ChildMessage, { type: 'call' }>): void => {
    const action = Object.hasOwn(CALLABLE, m.name) ? CALLABLE[m.name] : undefined;
    if (!action || typeof m.params !== 'string' || m.params.length > MAX_PARAMS_CHARS) {
      reply({ type: 'reply', id: m.id, ok: false, error: `browser.${String(m.name).slice(0, 40)} is not available` });
      return;
    }
    let params: Record<string, unknown>;
    try {
      params = JSON.parse(m.params) as Record<string, unknown>;
    } catch {
      reply({ type: 'reply', id: m.id, ok: false, error: 'params must be JSON' });
      return;
    }
    session.call(m.name, action, params).then(
      (r) => reply({ type: 'reply', id: m.id, ok: true, value: r === undefined ? undefined : JSON.stringify(r) }),
      (e: unknown) => reply({ type: 'reply', id: m.id, ok: false, error: errText(e) }),
    );
  };
  const done = new Promise<unknown>((resolve, reject) => {
    child.on('message', (raw: unknown) => {
      const m = raw as ChildMessage;
      if (!m || typeof m !== 'object') return;
      if (m.type === 'call') onCall(m);
      else if (m.type === 'log') session.log(String(m.line));
      else if (m.type === 'done') {
        if (m.ok) resolve(JSON.parse(String(m.result)) as unknown);
        else reject(new ScriptError(String(m.error)));
      }
    });
    child.on('error', (e) => reject(new ScriptError(`script process failed to start: ${e.message}`)));
    child.on('exit', (code, signal) => {
      if (oom) {
        reject(new ScriptError('script process ran out of memory (256 MB limit)'));
        return;
      }
      const last = stderr.trim().split('\n').at(-1);
      reject(new ScriptError(`script process exited (${signal ?? code})${last ? ': ' + last : ''}`));
    });
  });
  done.catch(() => {}); // the race below observes it
  child.send({ type: 'start', code, methods: Object.keys(METHODS), sleepCap: timeoutMs, max: MAX_RESULT_CHARS });
  return Promise.race([done, stop]).finally(() => child.kill('SIGKILL'));
}

export async function runScript(ctx: ToolCtx, code: string, o: ScriptOptions): Promise<string> {
  const timeoutMs = Math.min(o.timeoutMs ?? SCRIPT_LIMITS.defaultTimeoutMs, SCRIPT_LIMITS.maxTimeoutMs);
  // the whole script is ONE journaled step: every call is tagged with it, so a call cut off mid-flight leaves it in `intent`
  const runId = await beginRun(ctx, ['script'], { name: 'browser_script', signal: o.signal });
  const session = new ScriptSession(ctx, o, runId ? { run: { runId, step: 0 } } : {});
  const { stop, dispose } = stopper(timeoutMs, o.signal);

  let ok = true;
  let result: unknown = null;
  let error: string | undefined;
  try {
    if (o.signal.aborted) throw new ExtAgentError('COMMAND_CANCELLED', 'the agent aborted the call before the script started');
    result = await runInChild(session, code, timeoutMs, stop);
  } catch (e) {
    ok = false;
    error = errText(e);
    const c = codeOf(e);
    if (c === 'COMMAND_TIMEOUT' || c === 'COMMAND_CANCELLED') session.unknownOutcome ??= error;
  } finally {
    session.close(ok);
    dispose();
  }

  let state: RunEndState = 'ok';
  if (!ok) state = session.unknownOutcome ? 'interrupted' : 'stopped';
  const reason = ok ? `${session.calls} browser calls` : `${session.calls} browser calls; ${session.unknownOutcome ?? error}`;
  await finishRun(ctx, runId, state, reason.slice(0, 300));
  const { trace, logs, traceDropped, logsDropped } = session;
  return JSON.stringify({
    ok,
    state,
    ...(ok ? { result } : { error }),
    ...(state === 'interrupted' ? { note: 'a browser call may have acted on the page — inspect it before running again; nothing is replayed' } : {}),
    // one line per call keeps a long loop's trace cheap in context
    trace: trace.map((t) => `${t.call} ${t.ok ? 'ok' : 'FAIL'} ${t.ms}ms${t.error ? ': ' + t.error : ''}`),
    ...(traceDropped ? { traceDropped } : {}),
    ...(logs.length ? { logs } : {}),
    ...(logsDropped ? { logsDropped } : {}),
    runId: runId ?? 'not journaled (extension predates R9)',
  });
}
