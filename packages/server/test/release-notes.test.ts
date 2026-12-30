import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  buildReleaseNotes,
  buildSiteChangelog,
  checkVersions,
  extractChangelogNotes,
  formatCommitLines,
  generateCommitNotes,
} from '../../../scripts/release-notes.mjs';

function makeTempRepo(pkgVer: string, manifestVer: string, changelog?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'bea-rel-'));
  mkdirSync(join(dir, 'packages/extension/public'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: pkgVer }));
  writeFileSync(join(dir, 'packages/extension/public/manifest.json'), JSON.stringify({ version: manifestVer }));
  if (changelog !== undefined) writeFileSync(join(dir, 'CHANGELOG.md'), changelog);
  return dir;
}

describe('release-notes.mjs (D54 + D55)', () => {
  it('validates semver per track; server and extension versions are independent (D55)', () => {
    const dir = makeTempRepo('0.4.1', '0.4.0');
    const badPkg = makeTempRepo('not-semver', '0.4.0');
    const badManifest = makeTempRepo('0.4.1', 'also-bad');
    try {
      expect(checkVersions(dir)).toEqual({ server: '0.4.1', extension: '0.4.0' });
      expect(() => checkVersions(badPkg)).toThrow(/invalid semver in package\.json/);
      expect(() => checkVersions(badManifest)).toThrow(/invalid semver in .*manifest\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(badPkg, { recursive: true, force: true });
      rmSync(badManifest, { recursive: true, force: true });
    }
  });

  it('extracts matching version section from CHANGELOG.md', () => {
    const sample = [
      '## [0.4.0] (2026-12-11)',
      '',
      '### 🚀 Features',
      '',
      '* **attach:** add `browser_attach_files` (`D52`)',
      '',
      '## [0.3.0] (2026-12-10)',
      '',
      '### 🚀 Features',
      '',
      '* **targets:** semantic targets (`D37`)',
    ].join('\n');
    expect(extractChangelogNotes(sample, 'v0.4.0')).toBe(
      '### 🚀 Features\n\n* **attach:** add `browser_attach_files` (`D52`)',
    );
    expect(extractChangelogNotes(sample, '0.3.0')).toBe('### 🚀 Features\n\n* **targets:** semantic targets (`D37`)');
    expect(extractChangelogNotes(sample, '9.9.9')).toBe('');
  });

  it('formats fallback conventional commits in the emoji-heading template', () => {
    const formatted = formatCommitLines([
      'chore(release): 0.5.0',
      'feat(attach): support folder drag-and-drop',
      'fix(server): close idle peer socket',
      'refactor(mcp): split tool definitions',
      'build(docker): bump alpine image',
    ]);
    expect(formatted).toContain('### 🚀 Features\n\n* **attach:** support folder drag-and-drop');
    expect(formatted).toContain('### 🐞 Bug Fixes\n\n* **server:** close idle peer socket');
    expect(formatted).toContain('### ♻️ Code Refactoring\n\n* **mcp:** split tool definitions');
    expect(formatted).toContain('### 👷 CI\n\n* **docker:** bump alpine image');
    expect(formatted).not.toContain('chore(release)');
  });

  it('prefers CHANGELOG.md section when present in buildReleaseNotes', () => {
    const dir = makeTempRepo('0.4.0', '0.4.0', '## [0.4.0] (2026-12-11)\n\n### 🚀 Features\n\n* **core:** shipped\n');
    try {
      expect(buildReleaseNotes(dir, '0.4.0')).toBe('### 🚀 Features\n\n* **core:** shipped');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('falls back to git commit log via generateCommitNotes when CHANGELOG is absent', () => {
    const repoRoot = join(import.meta.dirname, '../../..');
    const notes = generateCommitNotes(repoRoot, 'v999.0.0');
    expect(notes.length).toBeGreaterThan(0);
    expect(notes).toContain('* ');
  });

  it('site changelog matches CHANGELOG.md (stale? run: node scripts/release-notes.mjs site)', () => {
    const read = (f: string) => readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8');
    const site = buildSiteChangelog(read('CHANGELOG.md'));
    expect(read('docs/changelog.md')).toBe(site);
    expect(site).toContain('## Server 0.7.0\n\n2026-12-28');
    expect(site).not.toMatch(/`D\d+`/);
  });
});
