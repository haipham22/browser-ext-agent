import { describe, expect, it } from 'vitest';

import { scenarioStepSchema } from '../src/protocol.js';

describe('R22 strict scenario steps', () => {
  it('refuses a step whose params were forgotten', () => {
    const r = scenarioStepSchema.safeParse({ action: 'click', target: { name: 'Go' } });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/target/);
    expect(scenarioStepSchema.parse({ action: 'click', params: { target: { name: 'Go' } } }).params).toEqual({
      target: { name: 'Go' },
    });
  });
});
