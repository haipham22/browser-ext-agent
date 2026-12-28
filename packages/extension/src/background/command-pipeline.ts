import type { Command } from '@haipham22/browser-ext-agent-shared';
import { STORAGE_KEYS } from '../shared/types.js';
import type { ActivityLog } from './activity-log.js';
import { shouldLog } from './activity-log.js';
import type { CommandQueue } from './command-queue.js';
import type { RunJournal } from './run-journal.js';
import type { LocalResponse } from './script-host.js';
import { tabOwners } from './sw-state.js';
import {
  assertFrontSteady,
  failureOf,
  forActivityLog,
  handleApplyConfig,
  laneFor,
  outcomeForLog,
  outcomeOf,
  pinnedTab,
  rememberIfSecretTyped,
  withFollowUpSnapshot,
  withTabId,
} from './sw-routing.js';

/** One server command through the whole pipeline: internal frames, lane, run journal, route, activity log, answer. */

const JOURNAL_LOG = 'run journal';

export interface CommandPipelineDeps {
  queue: CommandQueue;
  activity: ActivityLog;
  runs: Pick<RunJournal, 'intent' | 'result'>;
  /** a page / tab command (routeWithFocus) */
  route(cmd: Command, signal: AbortSignal): Promise<unknown>;
  /** a browser_script run (script host) */
  runScript(cmd: Command, signal: AbortSignal): Promise<unknown>;
  stopScripts(reason: string): void;
  /** the answer frame to the server */
  send(frame: string): void;
}

export function createCommandPipeline(deps: CommandPipelineDeps) {
  const { queue, activity, runs } = deps;
  /** script_run commands whose answer is not sent yet: a switch-off lets them answer before the socket closes (R44) */
  const scriptAnswers = new Set<Promise<unknown>>();

  /** Server-internal frames, never answered: true when cmd was one of them. */
  async function handleInternalFrame(cmd: Command): Promise<boolean> {
    switch (cmd.action) {
      case 'apply_config':
        await handleApplyConfig(cmd);
        return true;
      case 'session_end':
        if (typeof cmd.params?.session === 'string') tabOwners.release(cmd.params.session);
        return true;
      case 'cancel':
        // server gave up (timeout / agent abort): skip if queued, stop waits if running
        queue.cancel(typeof cmd.params?.id === 'string' ? cmd.params.id : '');
        return true;
      case 'compat_status':
        // R28: connected, but every tool call fails EXTENSION_OUTDATED — the popup shows why
        if (String(cmd.id).startsWith('compat-') && typeof cmd.params?.issue === 'string') {
          await chrome.storage.session.set({
            [STORAGE_KEYS.CONN_STATUS]: 'outdated',
            [STORAGE_KEYS.COMPAT_ISSUE]: cmd.params.issue.slice(0, 300),
          });
        }
        return true;
      default:
        return false;
    }
  }

  /** A script's code is cleaned again once it ran: only then is it known which of its strings went into a secret field. */
  const shownAfterwards = async (cmd: Command): Promise<Record<string, unknown> | undefined> =>
    cmd.action === 'script_run' ? (await forActivityLog(cmd)).params : undefined;

  /** Never throws. */
  async function execute(cmd: Command): Promise<LocalResponse & { id: string }> {
    let response: LocalResponse & { id: string };
    // first of all: the tab in front may change while the log is written
    const arrivedAt = Date.now();
    const lane = await laneFor(cmd);
    const logId = shouldLog(cmd.action) ? activity.start(await forActivityLog(cmd)) : null;
    let journaled = false;
    try {
      const pin = pinnedTab(cmd, lane);
      assertFrontSteady(pin, arrivedAt);
      const { followUpSnapshot, ...actionParams } = cmd.params ?? {};
      const routed = { ...cmd, params: pin === undefined ? actionParams : { ...actionParams, tabId: pin } };
      const result = withTabId(
        await queue.run(
          cmd.id,
          lane,
          async (signal) => {
            if (cmd.run) {
              // R9: intent is on disk before the step touches the page
              await runs.intent(cmd.run);
              journaled = true;
            }
            if (cmd.action === 'script_run') return deps.runScript(cmd, signal);
            const acted = await deps.route(routed, signal);
            return followUpSnapshot && typeof followUpSnapshot === 'object'
              ? withFollowUpSnapshot(cmd, acted, followUpSnapshot as Record<string, unknown>, pin, signal)
              : acted;
          },
          { first: cmd.action === 'snapshot' && cmd.params?.followUp === true },
        ),
        pin,
      );
      const outcome = outcomeOf(cmd, result);
      // the step already acted on the page: a journal write failure must not turn it into an error
      if (journaled) await runs.result(cmd.run!, outcome.ok).catch((err) => console.error(JOURNAL_LOG, err));
      response = { id: cmd.id, ok: true, result };
      await rememberIfSecretTyped(cmd, result);
      if (logId) activity.finish(logId, await outcomeForLog(outcome), await shownAfterwards(cmd));
    } catch (e) {
      await rememberIfSecretTyped(cmd, e);
      const error = await failureOf(cmd, e, lane);
      response = { id: cmd.id, ok: false, error };
      if (logId)
        activity.finish(logId, await outcomeForLog({ ok: false, error: error.message }), await shownAfterwards(cmd));
      if (journaled) await runs.result(cmd.run!, false, error.code).catch((err) => console.error(JOURNAL_LOG, err));
    }
    return response;
  }

  async function handleServerMessage(raw: string): Promise<void> {
    let cmd: Command;
    try {
      cmd = JSON.parse(raw) as Command;
    } catch {
      return;
    }
    if (await handleInternalFrame(cmd)) return;
    const answer = execute(cmd);
    if (cmd.action === 'script_run') {
      scriptAnswers.add(answer);
      void answer.finally(() => scriptAnswers.delete(answer));
    }
    deps.send(JSON.stringify(await answer));
  }

  async function answerScriptsBeforeClose(): Promise<void> {
    if (scriptAnswers.size === 0) return;
    deps.stopScripts('EXTENSION_NOT_ENABLED: the user switched the extension off while the script ran');
    // the answers are sent by handleServerMessage, which awaited them first
    await Promise.race([Promise.allSettled(scriptAnswers), new Promise((r) => setTimeout(r, 2000))]);
  }

  return { execute, handleServerMessage, answerScriptsBeforeClose };
}
