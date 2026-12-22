#!/usr/bin/env node
// Store gate before the Chrome Web Store upload (ROADMAP R18, D67). Fails (exit 1) on:
// - code-generation sinks in the shipped JS: eval(, new Function(, a Function alias, string timers;
// - remote code: importScripts(, import() of a URL, <script src=http…> in HTML, unexpected http(s) hosts, CSP unsafe-eval / remote script-src;
// - storecheck (pinned devDependency) errors, rule failures, and any Red Titanium / Blue Argon finding.
// Permission warnings are printed but do not fail. Usage: check-store-bundle.mjs <release-dir> <zip>
// ONE sanctioned exception (D76): browser_script compiles the agent's code with exactly one `new Function` in
// script-sandbox.js — a manifest sandbox page whose CSP must also block the network. A second sink, a sink in
// any other file, or a sandbox CSP that allows requests still fails.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Hosts that may appear as plain strings in the bundle (zod's JSON-schema $schema ids). */
const ALLOWED_HOSTS = new Set(['json-schema.org']);
const BLOCKING_FAMILIES = ['Red Titanium', 'Blue Argon'];

/** The browser_script code-generation sink (D76): file, gate rule, storecheck rule, how many. */
export const SANCTIONED_SINK = {
  file: 'script-sandbox.js',
  rule: 'new-function',
  storecheckRule: 'privacy/remote-code-execution',
  count: 1,
};

const JS_RULES = [
  { id: 'eval', re: /(^|[^.\w$])eval\s*\(/ },
  { id: 'new-function', re: /new\s+Function\s*\(/ },
  { id: 'function-alias', re: /[=(,:?]\s*Function\s*[;,)]/ },
  { id: 'string-timer', re: /set(Timeout|Interval)\(\s*["'`]/ },
  { id: 'import-scripts', re: /importScripts\s*\(/ },
  { id: 'remote-import', re: /import\(\s*["'`]https?:/ },
];

/** Findings for one shipped file: [{file, line, rule, text}]. */
export function scanSource(file, text) {
  const out = [];
  const lines = text.split('\n');
  const isJs = /\.(m|c)?js$/.test(file);
  const isHtml = /\.html?$/.test(file);
  lines.forEach((line, i) => {
    const hit = (rule) => out.push({ file, line: i + 1, rule, text: line.trim().slice(0, 160) });
    if (isJs) {
      for (const r of JS_RULES) if (r.re.test(line)) hit(r.id);
      for (const m of line.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
        const host = m[1].toLowerCase();
        if (!ALLOWED_HOSTS.has(host) && host !== 'localhost' && host !== '127.0.0.1') hit(`remote-host:${host}`);
      }
    }
    if (isHtml && /<script[^>]+src\s*=\s*["']?(https?:)?\/\//i.test(line)) hit('remote-script-tag');
  });
  return out;
}

/** Exactly SANCTIONED_SINK.count sinks in SANCTIONED_SINK.file pass as notes; anything else stays a finding. */
export function applySanctioned(findings) {
  const isSink = (f) => f.file === SANCTIONED_SINK.file && f.rule === SANCTIONED_SINK.rule;
  const sinks = findings.filter(isSink);
  if (sinks.length !== SANCTIONED_SINK.count) return { findings, notes: [] };
  return {
    findings: findings.filter((f) => !isSink(f)),
    notes: sinks.map((f) => `sanctioned (D76) ${f.file}:${f.line} ${f.rule}`),
  };
}

/**
 * Manifest CSP: extension pages must not loosen eval or script sources. The sandbox CSP may allow eval
 * (browser_script, D76) only while it also blocks every request (default-src 'none' + connect-src 'none').
 */
export function scanManifest(manifest) {
  const raw = manifest.content_security_policy ?? '';
  const out = [];
  const hit = (rule, text) => out.push({ file: 'manifest.json', line: 0, rule, text });
  const pages = typeof raw === 'string' ? raw : (raw.extension_pages ?? '');
  const sandbox = typeof raw === 'string' ? '' : (raw.sandbox ?? '');
  if (/unsafe-eval|wasm-unsafe-eval/.test(pages)) hit('csp-unsafe-eval', pages);
  for (const csp of [pages, sandbox]) if (/script-src[^;]*https?:/.test(csp)) hit('csp-remote-script', csp);
  if (/unsafe-eval/.test(sandbox) && !(/default-src 'none'/.test(sandbox) && /connect-src 'none'/.test(sandbox)))
    hit('csp-sandbox-network', sandbox);
  return out;
}

/** storecheck JSON report -> {blocking, notes}. */
export function judgeStorecheck(report) {
  const blocking = [];
  const notes = [];
  for (const f of report.findings ?? []) {
    const where = `${f.file ?? ''}:${f.line ?? ''} ${f.ruleId}`;
    const sanctioned = f.file === SANCTIONED_SINK.file && f.ruleId === SANCTIONED_SINK.storecheckRule;
    if (sanctioned) notes.push(`sanctioned (D76) ${where}`);
    else if (f.severity === 'error' || (f.rejectionCodes ?? []).some((c) => BLOCKING_FAMILIES.includes(c)))
      blocking.push(where);
    else notes.push(`${f.severity} ${where}`);
  }
  for (const e of report.ruleErrors ?? [])
    blocking.push(`rule failed: ${typeof e === 'string' ? e : JSON.stringify(e)}`);
  return { blocking, notes };
}

function shippedFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) return shippedFiles(p);
    return name.endsWith('.map') ? [] : [p]; // maps are excluded from the store zip
  });
}

function main() {
  const [dir, zip] = process.argv.slice(2);
  if (!dir || !zip) {
    process.stderr.write('usage: check-store-bundle.mjs <release-dir> <zip>\n');
    process.exit(2);
  }
  const scanned = shippedFiles(dir).flatMap((f) =>
    /\.(m|c)?js$|\.html?$/.test(f) ? scanSource(path.relative(dir, f), readFileSync(f, 'utf8')) : [],
  );
  const { findings, notes: sanctionedNotes } = applySanctioned(scanned);
  findings.push(...scanManifest(JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'))));

  const root = fileURLToPath(new URL('..', import.meta.url));
  let raw;
  try {
    raw = execFileSync('pnpm', ['exec', 'storecheck', zip, '--json', '--severity=info'], {
      cwd: root,
      encoding: 'utf8',
    });
  } catch (e) {
    raw = e.stdout; // exit 1 = error findings; the JSON is still on stdout
    if (!raw) throw e;
  }
  const { blocking, notes } = judgeStorecheck(JSON.parse(raw));

  for (const n of sanctionedNotes) process.stdout.write(`note: ${n}\n`);
  for (const n of notes) process.stdout.write(`note: storecheck ${n}\n`);
  for (const f of findings) process.stdout.write(`FAIL ${f.rule}  ${f.file}:${f.line}  ${f.text}\n`);
  for (const b of blocking) process.stdout.write(`FAIL storecheck ${b}\n`);
  const failed = findings.length + blocking.length;
  process.stdout.write(failed ? `store gate: ${failed} blocking finding(s)\n` : 'store gate: ok\n');
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
