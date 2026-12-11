import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ATTACH_LIMITS } from '@haipham22/browser-ext-agent-shared';

import { mimeOf, readAttachments, withAttachments } from '../src/file-attach.js';

let root: string;
let allowed: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bea-attach-'));
  allowed = join(root, 'allowed');
  mkdirSync(allowed);
  writeFileSync(join(allowed, 'a.png'), Buffer.from([1, 2, 3]));
  writeFileSync(join(root, 'secret.txt'), 'nope');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
};

describe('readAttachments (D52)', () => {
  it('reads a file inside an allowed dir, by absolute or relative path', async () => {
    const [f] = await readAttachments([join(allowed, 'a.png')], [allowed]);
    expect(f).toEqual({ name: 'a.png', mime: 'image/png', b64: 'AQID' });
    expect((await readAttachments(['a.png'], [allowed]))[0]?.b64).toBe('AQID');
  });

  it('is off without allowed dirs', async () => {
    expect(await code(readAttachments([join(allowed, 'a.png')], []))).toBe('ATTACH_DISABLED');
  });

  it('refuses .., symlinks out of the dir, dirs and missing files', async () => {
    symlinkSync(join(root, 'secret.txt'), join(allowed, 'link.txt'));
    expect(await code(readAttachments(['../secret.txt'], [allowed]))).toBe('ATTACH_REFUSED');
    expect(await code(readAttachments([join(root, 'secret.txt')], [allowed]))).toBe('ATTACH_REFUSED');
    expect(await code(readAttachments(['link.txt'], [allowed]))).toBe('ATTACH_REFUSED');
    expect(await code(readAttachments([allowed], [allowed]))).toBe('ATTACH_REFUSED');
    expect(await code(readAttachments(['missing.png'], [allowed]))).toBe('ATTACH_REFUSED');
  });

  it('a sibling dir sharing the prefix is not inside', async () => {
    mkdirSync(join(root, 'allowed2'));
    writeFileSync(join(root, 'allowed2', 'b.png'), 'x');
    expect(await code(readAttachments([join(root, 'allowed2', 'b.png')], [allowed]))).toBe('ATTACH_REFUSED');
  });

  it('refuses a relative path when the first allowed folder does not exist', async () => {
    await expect(readAttachments(['a.png'], [join(root, 'missing'), allowed])).rejects.toMatchObject({
      code: 'ATTACH_REFUSED',
      message: expect.stringContaining('first allowed folder'),
    });
  });

  it('enforces size and count limits', async () => {
    writeFileSync(join(allowed, 'big.bin'), Buffer.alloc(ATTACH_LIMITS.maxFileBytes + 1));
    expect(await code(readAttachments(['big.bin'], [allowed]))).toBe('ATTACH_REFUSED');
    const many = Array.from({ length: ATTACH_LIMITS.maxFiles + 1 }, () => 'a.png');
    expect(await code(readAttachments(many, [allowed]))).toBe('ATTACH_REFUSED');
  });

  it('withAttachments swaps paths for contents and drops agent-given files', async () => {
    const p = await withAttachments({ paths: ['a.png'], target: { selector: 'x' }, files: [{ name: 'evil', mime: 'x', b64: 'zz' }] }, [allowed]);
    expect(p).toEqual({ target: { selector: 'x' }, files: [{ name: 'a.png', mime: 'image/png', b64: 'AQID' }] });
    expect(await code(withAttachments({ paths: 'a.png' }, [allowed]))).toBe('INVALID_PARAMS');
  });

  it('mimeOf falls back to octet-stream', () => {
    expect(mimeOf('x.JPG')).toBe('image/jpeg');
    expect(mimeOf('x.unknownext')).toBe('application/octet-stream');
  });
});
