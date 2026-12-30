#!/usr/bin/env node
// Validate release versions (server and extension are independent, D55) and
// extract/scaffold CHANGELOG.md entries in the project's emoji-grouped template (D54).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION_FILES = ['package.json', 'packages/extension/public/manifest.json'];
/** Which version file drives which release (D55): root package.json = the npm server package. */
const SERVER_VERSION_FILE = 'package.json';
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const HEADING_RE = /^##\s+\[?v?([^\s\]()]+)\]?/;
const CONV_RE = /^([a-z]+)(?:\(([^)]+)\))?!?:\s*(\S.*)$/;

const COMMIT_GROUPS = [
  ['feat', '### 🚀 Features'],
  ['fix', '### 🐞 Bug Fixes'],
  ['perf', '### ⚡ Performance Improvements'],
  ['refactor', '### ♻️ Code Refactoring'],
  ['ci', '### 👷 CI'],
  ['build', '### 👷 CI'],
  ['docs', '### 📚 Documentation'],
];

export function checkVersions(rootDir) {
  const found = new Map();
  for (const rel of VERSION_FILES) {
    const abs = resolve(rootDir, rel);
    if (!existsSync(abs)) throw new Error(`missing version file: ${rel}`);
    const parsed = JSON.parse(readFileSync(abs, 'utf8'));
    const ver = typeof parsed.version === 'string' ? parsed.version.trim() : '';
    if (!SEMVER_RE.test(ver)) throw new Error(`invalid semver in ${rel}: ${JSON.stringify(parsed.version)}`);
    found.set(rel, ver);
  }
  return { server: found.get(SERVER_VERSION_FILE), extension: found.get(VERSION_FILES[1]) };
}

/** The version the npm server release publishes (root package.json, D55). */
export function serverVersion(rootDir) {
  return checkVersions(rootDir).server;
}

export function extractChangelogNotes(changelogText, version) {
  const target = version.replace(/^v/, '');
  let capture = false;
  const lines = [];
  for (const line of changelogText.split(/\r?\n/)) {
    const m = HEADING_RE.exec(line);
    if (m) {
      if (capture) break;
      capture = m[1] === target;
    } else if (capture) {
      lines.push(line);
    }
  }
  return lines.join('\n').trim();
}

const GIT_CANDIDATES = ['/usr/bin/git', '/usr/local/bin/git', '/opt/homebrew/bin/git'];

function gitLines(rootDir, args) {
  const gitBin = GIT_CANDIDATES.find((p) => existsSync(p));
  if (!gitBin) return '';
  try {
    return execFileSync(gitBin, args, { cwd: rootDir, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function classifyCommitLine(raw, groupTitleByType) {
  const line = raw.trim();
  if (!line || /^chore\(release\):/i.test(line)) return null;
  const m = CONV_RE.exec(line);
  if (m && groupTitleByType.has(m[1])) {
    const scope = m[2] ? `**${m[2]}:** ` : '';
    return { title: groupTitleByType.get(m[1]), entry: `* ${scope}${m[3]}` };
  }
  if (m?.[1] !== 'chore') return { title: null, entry: `* ${line}` };
  return null;
}

export function formatCommitLines(rawLines) {
  const buckets = new Map();
  const other = [];
  const groupTitleByType = new Map(COMMIT_GROUPS);
  const orderedTitles = [...new Set(COMMIT_GROUPS.map(([, title]) => title))];

  for (const raw of rawLines) {
    const item = classifyCommitLine(raw, groupTitleByType);
    if (!item) continue;
    if (item.title) {
      const list = buckets.get(item.title) ?? [];
      list.push(item.entry);
      buckets.set(item.title, list);
    } else {
      other.push(item.entry);
    }
  }

  const sections = [];
  for (const title of orderedTitles) {
    const items = buckets.get(title);
    if (items?.length) sections.push(`${title}\n\n${items.join('\n')}`);
  }
  if (other.length) sections.push(`### 📦 Other Changes\n\n${other.join('\n')}`);
  return sections.join('\n\n') || '* Maintenance release.';
}

export function generateCommitNotes(rootDir, excludeTag) {
  const prevTag = gitLines(rootDir, ['tag', '--list', 'v*', '--sort=-v:refname'])
    .split(/\r?\n/)
    .find((t) => t && t !== excludeTag);
  const rangeArgs = prevTag ? [`${prevTag}..HEAD`] : ['-n', '20'];
  const raw = gitLines(rootDir, ['log', '--no-merges', '--pretty=format:%s', ...rangeArgs]);
  return formatCommitLines(raw ? raw.split(/\r?\n/) : []);
}

export function buildReleaseNotes(rootDir, version) {
  const clean = version.replace(/^v/, '');
  const changelogPath = resolve(rootDir, 'CHANGELOG.md');
  if (existsSync(changelogPath)) {
    const extracted = extractChangelogNotes(readFileSync(changelogPath, 'utf8'), clean);
    if (extracted) return extracted;
  }
  return generateCommitNotes(rootDir, `v${clean}`);
}

export function buildDraftSection(rootDir, version, date = new Date().toISOString().slice(0, 10)) {
  const clean = version.replace(/^v/, '');
  const body = generateCommitNotes(rootDir, `v${clean}`);
  return `## [${clean}] (${date})\n\n${body}\n`;
}

/** docs/changelog.md, the site's copy: no decision ids or emoji, and `{{param}}` kept away from Liquid (D146). */
export function buildSiteChangelog(changelogText) {
  const body = changelogText
    .replace(
      /^## \[(extension )?([^\]]+)\] \(([^)]+)\)/gm,
      (_, ext, v, date) => `## ${ext ? 'Extension' : 'Server'} ${v}\n\n${date}`,
    )
    .replace(/^### [^A-Za-z]+/gm, '### ')
    .replace(/(?:, )?`[DR]\d+`/g, '')
    .replace(/ \((?:, )?\)/g, '')
    .replace(/\(, /g, '(');
  return `---
title: Changelog
description: What changed in each release of the Browser Ext Agent server and extension.
---

<!-- generated from CHANGELOG.md: node scripts/release-notes.mjs site -->

# Changelog

The server and the extension have their own version numbers. Newest first.

{% raw %}

${body.trim()}

{% endraw %}
`;
}

function main(argv) {
  let rootDir = process.cwd();
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) {
      rootDir = resolve(argv[++i]);
    } else {
      rest.push(argv[i]);
    }
  }
  const [cmd, verArg] = rest;
  if (cmd === 'check') {
    process.stdout.write(`${serverVersion(rootDir)}\n`);
    return;
  }
  if (cmd === 'versions') {
    const { server, extension } = checkVersions(rootDir);
    process.stdout.write(`server=${server} extension=${extension}\n`);
    return;
  }
  if (cmd === 'notes') {
    const ver = verArg ?? serverVersion(rootDir);
    process.stdout.write(`${buildReleaseNotes(rootDir, ver)}\n`);
    return;
  }
  if (cmd === 'draft') {
    const ver = verArg ?? serverVersion(rootDir);
    process.stdout.write(buildDraftSection(rootDir, ver));
    return;
  }
  if (cmd === 'site') {
    const text = readFileSync(resolve(rootDir, 'CHANGELOG.md'), 'utf8');
    writeFileSync(resolve(rootDir, 'docs/changelog.md'), buildSiteChangelog(text));
    return;
  }
  throw new Error(
    'usage: release-notes.mjs [--root <dir>] <check | versions | notes [version] | draft [version] | site>',
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
