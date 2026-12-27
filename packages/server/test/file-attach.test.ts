import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, existsSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { ATTACH_LIMITS } from '@haipham22/browser-ext-agent-shared';

import { mimeOf, readAttachments, unstageFiles, withAttachments } from '../src/file-attach.js';
import { STAGE_ROOT, ensureInbox, inboxDirOf, removeInbox, sweepStaleInboxes } from '../src/file-stage.js';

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

describe('readAttachments (D52 allowlist mode)', () => {
  it('reads a file inside an allowed dir, by absolute or relative path', async () => {
    const [f] = await readAttachments([join(allowed, 'a.png')], [allowed]);
    expect(f).toEqual({ name: 'a.png', mime: 'image/png', b64: 'AQID' });
    expect((await readAttachments(['a.png'], [allowed]))[0]?.b64).toBe('AQID');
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

  it('enforces size and count limits', async () => {
    writeFileSync(join(allowed, 'big.bin'), Buffer.alloc(ATTACH_LIMITS.maxFileBytes + 1));
    expect(await code(readAttachments(['big.bin'], [allowed]))).toBe('ATTACH_REFUSED');
    const many = Array.from({ length: ATTACH_LIMITS.maxFiles + 1 }, () => 'a.png');
    expect(await code(readAttachments(many, [allowed]))).toBe('ATTACH_REFUSED');
  });

  it('withAttachments swaps paths for contents and drops agent-given files', async () => {
    const p = await withAttachments(
      { paths: ['a.png'], target: { selector: 'x' }, files: [{ name: 'evil', mime: 'x', b64: 'zz' }] },
      [allowed],
    );
    expect(p).toEqual({ target: { selector: 'x' }, files: [{ name: 'a.png', mime: 'image/png', b64: 'AQID' }] });
    expect(await code(withAttachments({ paths: 'a.png' }, [allowed]))).toBe('INVALID_PARAMS');
  });
});

describe('staging mode (D53 inbox)', () => {
  let inbox: string;
  let other: string;

  beforeEach(() => {
    inbox = ensureInbox(randomUUID());
    other = ensureInbox(randomUUID());
    writeFileSync(join(inbox, 'a.png'), Buffer.from([1, 2, 3]));
    writeFileSync(join(other, 'theirs.png'), 'nope');
  });
  afterEach(() => {
    rmSync(inbox, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });

  it('reads a file copied into the session inbox', async () => {
    const [f] = await readAttachments(['a.png'], [inbox]);
    expect(f).toEqual({ name: 'a.png', mime: 'image/png', b64: 'AQID' });
    expect((await readAttachments([join(inbox, 'a.png')], [inbox]))[0]?.b64).toBe('AQID');
  });

  it('cannot reach another session inbox or the parent root', async () => {
    expect(await code(readAttachments([join(other, 'theirs.png')], [inbox]))).toBe('ATTACH_REFUSED');
    expect(await code(readAttachments(['../' + other.split('/').pop() + '/theirs.png'], [inbox]))).toBe(
      'ATTACH_REFUSED',
    );
    expect(await code(readAttachments([STAGE_ROOT], [inbox]))).toBe('ATTACH_REFUSED');
  });

  it('unstageFiles removes staged files and reports missing ones', async () => {
    expect(await unstageFiles(['a.png'], inbox)).toEqual({ removed: ['a.png'], missing: [] });
    expect(existsSync(join(inbox, 'a.png'))).toBe(false);
    expect(await unstageFiles(['a.png'], inbox)).toEqual({ removed: [], missing: ['a.png'] });
    for (const p of ['file:///etc/hosts', 'a\0.png'])
      await expect(unstageFiles([p], inbox)).rejects.toThrow('ATTACH_REFUSED');
  });

  it('unstageFiles refuses anything outside the inbox', async () => {
    expect(await code(unstageFiles([join(root, 'secret.txt')], inbox))).toBe('ATTACH_REFUSED');
    symlinkSync(join(root, 'secret.txt'), join(inbox, 'link.txt'));
    expect(await code(unstageFiles(['link.txt'], inbox))).toBe('ATTACH_REFUSED');
    expect(existsSync(join(root, 'secret.txt'))).toBe(true);
  });
});

describe('file-stage inbox lifecycle', () => {
  it('inboxDirOf is stable per session id and hides it (hashed)', () => {
    const id = randomUUID();
    expect(inboxDirOf(id)).toBe(inboxDirOf(id));
    expect(inboxDirOf(id)).not.toContain(id);
    expect(inboxDirOf(id)).not.toBe(inboxDirOf(randomUUID()));
    expect(inboxDirOf().startsWith(STAGE_ROOT + '/')).toBe(true);
  });

  it('an inbox replaced by a link is refused', () => {
    const id = randomUUID();
    const dir = ensureInbox(id);
    rmSync(dir, { recursive: true });
    symlinkSync(tmpdir(), dir);
    try {
      expect(() => ensureInbox(id)).toThrow(/replaced by a link/);
    } finally {
      rmSync(dir);
    }
  });

  it('ensureInbox creates the dir, removeInbox deletes it', () => {
    const id = randomUUID();
    const dir = ensureInbox(id);
    expect(dir).toBe(inboxDirOf(id));
    expect(existsSync(dir)).toBe(true);
    removeInbox(id);
    expect(existsSync(dir)).toBe(false);
  });

  it('sweepStaleInboxes removes inboxes older than the TTL only', () => {
    const fresh = randomUUID();
    const stale = randomUUID();
    ensureInbox(fresh);
    const staleDir = ensureInbox(stale);
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    utimesSync(staleDir, old, old);
    sweepStaleInboxes();
    expect(existsSync(staleDir)).toBe(false);
    expect(existsSync(inboxDirOf(fresh))).toBe(true);
    removeInbox(fresh);
  });

  it('mimeOf falls back to octet-stream', () => {
    expect(mimeOf('x.JPG')).toBe('image/jpeg');
    expect(mimeOf('x.unknownext')).toBe('application/octet-stream');
  });
});
