import { describe, expect, it } from 'vitest';

import { ExtAgentError } from '@haipham22/browser-ext-agent-shared';
import { sendAction, type ToolCtx } from '../src/mcp/tool-helpers.js';

const ctxFailing = (e: Error): ToolCtx => ({
  send: async () => {
    throw e;
  },
  attachDirs: () => [],
  attachInbox: async () => '/tmp/x',
});

describe('R16 sendAction evidence', () => {
  it('tags errors, keeps the code', async () => {
    await expect(sendAction(ctxFailing(new ExtAgentError('ELEMENT_OBSCURED', 'ELEMENT_OBSCURED: <div> covers <button>')), 'click', {})).rejects.toMatchObject({
      code: 'ELEMENT_OBSCURED',
      message: expect.stringMatching(/\[evidence: NOT_DISPATCHED — nothing reached the page/),
    });
    await expect(sendAction(ctxFailing(new ExtAgentError('COMMAND_TIMEOUT')), 'click', {})).rejects.toMatchObject({
      code: 'COMMAND_TIMEOUT',
      message: expect.stringMatching(/\[evidence: DISPATCHED_UNCONFIRMED/),
    });
  });
  it('peer-proxy "CODE: detail" errors and the not-sent bridge path', async () => {
    await expect(sendAction(ctxFailing(new Error('COMMAND_CANCELLED: command 1 cancelled before it ran (not performed)')), 'type', {})).rejects.toMatchObject({
      code: 'COMMAND_CANCELLED',
      message: expect.stringMatching(/NOT_DISPATCHED/),
    });
    await expect(sendAction(ctxFailing(new Error('weird')), 'type', {})).rejects.toThrow(/weird \[evidence: DISPATCHED_UNCONFIRMED/);
  });
  it('success passes through untouched', async () => {
    const ok: ToolCtx = { ...ctxFailing(new Error('x')), send: async () => ({ result: { clicked: 'e1' } }) };
    expect(await sendAction(ok, 'click', {})).toEqual({ result: { clicked: 'e1' } });
  });
});
