import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sourceRevision } from '../revision.mjs';

const DIRS = ['packages/shared/src', 'packages/extension/src', 'packages/extension/sandbox'];

describe('sourceRevision', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bea-rev-'));
    for (const d of DIRS) {
      mkdirSync(join(root, d), { recursive: true });
      writeFileSync(join(root, d, 'a.ts'), 'export const a = 1;\n');
    }
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it.each(DIRS)('changes when a source in %s changes', (dir) => {
    const before = sourceRevision(root);
    expect(before).toMatch(/^[0-9a-f]{12}$/);
    writeFileSync(join(root, dir, 'a.ts'), 'export const a = 2;\n');
    expect(sourceRevision(root)).not.toBe(before);
  });

  it("is 'unknown' when the sources are not on disk", () => {
    rmSync(join(root, 'packages'), { recursive: true });
    expect(sourceRevision(root)).toBe('unknown');
  });
});
