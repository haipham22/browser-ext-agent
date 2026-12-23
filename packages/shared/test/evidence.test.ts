import { describe, expect, it } from 'vitest';

import { actionEvidence } from '../src/evidence.js';

describe('R16 actionEvidence', () => {
  it('pre-check / routing codes are NOT_DISPATCHED', () => {
    for (const c of [
      'ELEMENT_NOT_FOUND',
      'AMBIGUOUS_TARGET',
      'ELEMENT_OBSCURED',
      'TAB_NOT_ACTIVE',
      'DOMAIN_BLOCKED',
      'EXTENSION_OUTDATED',
    ] as const) {
      expect(actionEvidence(c)).toBe('NOT_DISPATCHED');
    }
  });
  it('timeouts, cancels, lost connections and verify failures are DISPATCHED_UNCONFIRMED', () => {
    for (const c of [
      'COMMAND_TIMEOUT',
      'COMMAND_CANCELLED',
      'EXTENSION_NOT_CONNECTED',
      'TYPE_VERIFY_FAILED',
      'STATE_VERIFY_FAILED',
      'WAIT_TIMEOUT',
      'DIALOG_OPEN',
    ] as const) {
      expect(actionEvidence(c)).toBe('DISPATCHED_UNCONFIRMED');
    }
  });
  it('"(not performed)" in the detail wins — the failing layer knows nothing was sent', () => {
    expect(
      actionEvidence('COMMAND_CANCELLED', 'COMMAND_CANCELLED: command x cancelled before it ran (not performed)'),
    ).toBe('NOT_DISPATCHED');
    expect(actionEvidence('EXTENSION_NOT_CONNECTED', 'not sent (not performed)')).toBe('NOT_DISPATCHED');
  });
});
