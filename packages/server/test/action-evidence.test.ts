import { describe, expect, it } from 'vitest';

import { ExtAgentError } from '@haipham22/browser-ext-agent-shared';
import { sendAction, type ToolCtx } from '../src/mcp/tool-helpers.js';

const ctxFailing = (e: Error): ToolCtx => ({
  send: () => {
    return Promise.reject(e);
  },
  attachDirs: () => [],
  attachInbox: () => '/tmp/x',
});

describe('R16 sendAction evidence', () => {
  it('tags errors, keeps the code', async () => {
    await expect(
      sendAction(
        ctxFailing(new ExtAgentError('ELEMENT_OBSCURED', 'ELEMENT_OBSCURED: <div> covers <button>')),
        'click',
        {},
      ),
    ).rejects.toMatchObject({
      code: 'ELEMENT_OBSCURED',
      message: expect.stringMatching(/\[evidence: NOT_DISPATCHED — safe to retry/) as unknown,
    });
    await expect(sendAction(ctxFailing(new ExtAgentError('COMMAND_TIMEOUT')), 'click', {})).rejects.toMatchObject({
      code: 'COMMAND_TIMEOUT',
      message: expect.stringMatching(/\[evidence: DISPATCHED_UNCONFIRMED/) as unknown,
    });
  });
  it('peer-proxy "CODE: detail" errors and the not-sent bridge path', async () => {
    await expect(
      sendAction(
        ctxFailing(new Error('COMMAND_CANCELLED: command 1 cancelled before it ran (not performed)')),
        'type',
        {},
      ),
    ).rejects.toMatchObject({
      code: 'COMMAND_CANCELLED',
      message: expect.stringMatching(/NOT_DISPATCHED/) as unknown,
    });
    await expect(sendAction(ctxFailing(new Error('weird')), 'type', {})).rejects.toThrow(
      /weird \[evidence: DISPATCHED_UNCONFIRMED/,
    );
  });
  it('a redirect onto a blocked domain did navigate', async () => {
    const after = new ExtAgentError(
      'DOMAIN_BLOCKED',
      'the URL ended on a blocked domain after redirects; the tab was closed',
    );
    await expect(sendAction(ctxFailing(after), 'navigate', {})).rejects.toThrow(/DISPATCHED_UNCONFIRMED/);
    await expect(
      sendAction(ctxFailing(new ExtAgentError('DOMAIN_BLOCKED', 'https://x.test')), 'navigate', {}),
    ).rejects.toThrow(/NOT_DISPATCHED/);
  });
  it('a switch-off mid-command may have run, one before sending has not', async () => {
    await expect(
      sendAction(
        ctxFailing(new Error('EXTENSION_NOT_ENABLED: switched off while the command was running')),
        'click',
        {},
      ),
    ).rejects.toThrow(/DISPATCHED_UNCONFIRMED/);
    await expect(
      sendAction(ctxFailing(new Error('EXTENSION_NOT_ENABLED: the user switched it off (not performed)')), 'click', {}),
    ).rejects.toThrow(/\[evidence: NOT_DISPATCHED/);
  });
  it('success passes through untouched', async () => {
    const ok: ToolCtx = { ...ctxFailing(new Error('x')), send: () => Promise.resolve({ result: { clicked: 'e1' } }) };
    expect(await sendAction(ok, 'click', {})).toEqual({ result: { clicked: 'e1' } });
  });
});
