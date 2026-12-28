import { z } from 'zod';

import { assertKnownParams, assertParamValues, fromFilledText } from './action-params.js';
import { ATTACH_LIMITS } from './attach.js';
import { ExtAgentError } from './errors.js';
import { scenarioStepSchema, targetSchema, type ScenarioStep } from './protocol.js';
import { normalizeWaitParams } from './wait.js';
import { parseKeyCombo } from './keys.js';

/**
 * Saved scenarios (ROADMAP R8, D33/D42): a flow the agent finished once, saved
 * in the extension (chrome.storage.local) and replayed later by name.
 *
 * Save rules, run by the server (fail fast) AND the extension (the store of record):
 * - steps address elements by semantic target (R1) — a ref dies with its snapshot;
 * - per-run values are {{param}} placeholders, filled in at run time;
 * - a literal typed into a field that looks sensitive is refused (D8): such
 *   values must be placeholders so they are never stored.
 */

/** Actions a saved scenario may contain — tab ids and screenshots do not replay. */
export const SCENARIO_ACTIONS = [
  'navigate',
  'click',
  'type',
  'press',
  'select_option',
  'set_checked',
  'scroll',
  'snapshot',
  'wait_for',
  'eval_js',
  'tab_new',
  'attach_files',
] as const;

export const SCENARIO_NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}_ .()[\]-]{0,63}$/u;
const PARAM_NAME = /^[A-Za-z_]\w{0,39}$/;
const PLACEHOLDER = /\{\{\s*([A-Za-z_]\w{0,39})\s*\}\}/g;

/** Field names that hold secrets — a literal typed into one is never stored. */
const SENSITIVE_FIELD_TERMS = [
  String.raw`pass(?:word|code|phrase|wd)|\bpass\b`,
  String.raw`m[aậ]t\s*kh[aẩ]u`,
  String.raw`\botp\b`,
  String.raw`one[\s-]?time`,
  '2fa',
  'mfa',
  'verification code',
  String.raw`m[aã]\s*x[aá]c`,
  'cvv',
  'cvc',
  String.raw`\bcvn\b`,
  String.raw`security[\s_-]?code`,
  String.raw`card\s*number`,
  String.raw`s[oố]\s*th[eẻ]`,
  String.raw`\bpin\b`,
  'secret',
  'token',
  String.raw`api[\s_-]?key`,
  String.raw`\bssn\b`,
];
export const SENSITIVE_FIELD = new RegExp(SENSITIVE_FIELD_TERMS.join('|'), 'i');

export const savedScenarioSchema = z.object({
  // NFC: the same accented name typed on another system must find the flow again
  name: z
    .string()
    .normalize('NFC')
    .regex(SCENARIO_NAME, '1-64 chars, letters/digits/space/._-()[] , starting with a letter or digit'),
  description: z.string().max(500).default(''),
  steps: z.array(scenarioStepSchema).min(1).max(100),
  /** placeholder name -> what to pass for it */
  params: z.record(z.string(), z.string().max(200)).default({}),
  /** JS expression evaluated in the active tab after the steps (same as browser_scenario) */
  extract: z.string().optional(),
  savedAt: z.number().optional(),
});
export type SavedScenario = z.infer<typeof savedScenarioSchema>;

/** What list returns — no steps, so the agent's context stays small. */
export interface ScenarioSummary {
  name: string;
  description: string;
  params: Record<string, string>;
  steps: number;
  savedAt?: number;
}

export function summarizeScenario(s: SavedScenario): ScenarioSummary {
  return { name: s.name, description: s.description, params: s.params, steps: s.steps.length, savedAt: s.savedAt };
}

const invalid = (detail: string): ExtAgentError => new ExtAgentError('INVALID_PARAMS', `scenario: ${detail}`);

function placeholdersIn(v: unknown, out: Set<string>): void {
  if (typeof v === 'string') {
    for (const m of v.matchAll(PLACEHOLDER)) if (m[1]) out.add(m[1]);
  } else if (Array.isArray(v)) {
    for (const x of v) placeholdersIn(x, out);
  } else if (v && typeof v === 'object') {
    for (const x of Object.values(v)) placeholdersIn(x, out);
  }
}

const hasPlaceholder = (s: string): boolean => new RegExp(PLACEHOLDER.source).test(s);
const withoutPlaceholders = (s: string): string => s.replaceAll(PLACEHOLDER, '').trim();

/** One-line text describing the element a step addresses — for the sensitive-name check. */
function targetText(p: Record<string, unknown>): string {
  return p.target ? JSON.stringify(p.target) : '';
}

/**
 * Typed literals of a scenario (text with no placeholder) — the extension also
 * checks them against values it saw typed into sensitive fields (D8).
 */
export function typedLiterals(steps: ScenarioStep[]): { step: number; text: string }[] {
  const literal = (s: ScenarioStep): s is ScenarioStep & { params: { text: string } } =>
    s.action === 'type' && typeof s.params.text === 'string' && s.params.text !== '';
  return steps.flatMap((s, i) =>
    literal(s) && !hasPlaceholder(s.params.text) ? [{ step: i + 1, text: s.params.text }] : [],
  );
}

const TARGET_REQUIRED_ACTIONS: ReadonlySet<string> = new Set([
  'click',
  'type',
  'select_option',
  'set_checked',
  'attach_files',
]);

const LUHN = (digits: string): boolean =>
  [...digits].reverse().reduce((acc, d, i) => {
    const n = Number(d) * (i % 2 ? 2 : 1);
    return acc + (n > 9 ? n - 9 : n);
  }, 0) %
    10 ===
  0;

/**
 * 13-19 digits that pass the Luhn check, in one piece or in groups: a payment card number. Every run of
 * neighbouring groups is tried, or an expiry date or CVV typed behind the number would hide it.
 */
export function holdsCardNumber(text: string): boolean {
  return (text.match(/\d+(?:[\s.-]{1,3}\d+)*/g) ?? []).some((run) => {
    const groups = run.split(/\D+/);
    return groups.some((first, i) => {
      // no card number starts with another digit, or with a group this short (phone numbers do)
      if (!/^[2-6]/.test(first) || first.length < 4) return false;
      let digits = '';
      for (const g of groups.slice(i)) {
        digits += g;
        if (digits.length > 19) return false;
        if (digits.length >= 13 && LUHN(digits)) return true;
      }
      return false;
    });
  });
}

/** A literal that ends up in a form field: refused when it may be a secret (D8). */
function checkFieldLiteral(at: string, params: Record<string, unknown>, text: string): void {
  if (!text) return;
  if (holdsCardNumber(text))
    throw new ExtAgentError('SCENARIO_SECRET_VALUE', `${at}: the text holds a card number — make it a {{param}}`);
  // `hunter2{{x}}` still stores a literal
  if (!withoutPlaceholders(text)) return;
  const target = targetText(params);
  if (SENSITIVE_FIELD.test(target))
    throw new ExtAgentError(
      'SCENARIO_SECRET_VALUE',
      `${at}: target ${target} looks like a secret field — make its text a {{param}}`,
    );
  // a CSS selector does not say what the field is: `#mk` was a password field and its value was stored
  if ((params.target as { selector?: unknown } | undefined)?.selector !== undefined)
    throw new ExtAgentError(
      'SCENARIO_SECRET_VALUE',
      `${at}: a CSS selector does not tell whether the field is secret — make the text a {{param}}, or address the field by {role, name}`,
    );
}

function checkTypeStep(at: string, params: Record<string, unknown>): void {
  if (typeof params.text !== 'string') throw invalid(`${at}: needs text (a literal or a {{param}})`);
  checkFieldLiteral(at, params, params.text);
}

function checkAttachStep(at: string, params: Record<string, unknown>): void {
  // only paths are stored; the server reads the bytes at run time (D52)
  if ('files' in params) throw invalid(`${at}: store paths, never file contents`);
  if (!Array.isArray(params.paths) || params.paths.length === 0 || !params.paths.every((x) => typeof x === 'string')) {
    throw invalid(`${at}: needs paths [string] (literals or {{param}})`);
  }
  if (params.paths.length > ATTACH_LIMITS.maxFiles) {
    throw invalid(`${at}: at most ${ATTACH_LIMITS.maxFiles} paths`);
  }
}

function checkEvalStep(at: string, params: Record<string, unknown>): void {
  if (typeof params.expression !== 'string') throw invalid(`${at}: needs expression`);
  checkCode(at, params.expression);
}

/** `el.value = '…'` fills a field as a type step does */
const VALUE_LITERAL = /(?:\.|\[\s*["'`])value(?:["'`]\s*\])?\s*=(?!=)\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;

function checkCode(at: string, code: string): void {
  if (holdsCardNumber(code))
    throw new ExtAgentError('SCENARIO_SECRET_VALUE', `${at}: the code holds a card number — make it a {{param}}`);
  for (const [, , literal] of code.matchAll(VALUE_LITERAL))
    if (withoutPlaceholders(literal!))
      throw new ExtAgentError(
        'SCENARIO_SECRET_VALUE',
        `${at}: the code writes a literal into a field, which may be a secret one — make it a {{param}}`,
      );
}

const ONE_CHARACTER_KEY = /^(shift\+)?\S$/iu;
const MAX_KEYS_IN_A_ROW = 3;

/** A password or a code pressed key by key is stored as plainly as a typed one. */
function checkPressedText(steps: ScenarioStep[]): void {
  let run: string[] = [];
  for (const [i, s] of steps.entries()) {
    const key = s.action === 'press' ? String(s.params.key) : '';
    run = ONE_CHARACTER_KEY.test(key) ? [...run, key] : [];
    if (run.length > MAX_KEYS_IN_A_ROW && new Set(run).size > 1)
      throw new ExtAgentError(
        'SCENARIO_SECRET_VALUE',
        `step ${i + 1} (press): ${run.length} characters pressed in a row may be a secret — use one type step, or a {{param}}`,
      );
  }
}

function checkWaitStep(at: string, params: Record<string, unknown>): void {
  if (typeof params.value === 'string') checkFieldLiteral(at, params, params.value);
  // a placeholder can stand in for a string, so validate with sample values
  normalizeWaitParams(fillValue(params, () => 'x') as Record<string, unknown>);
}

const STEP_VALIDATORS: Partial<Record<string, (at: string, params: Record<string, unknown>) => void>> = {
  type: checkTypeStep,
  attach_files: checkAttachStep,
  press: (at, params) => {
    if (typeof params.key !== 'string') throw invalid(`${at}: needs key`);
    if (!hasPlaceholder(params.key)) parseKeyCombo(params.key);
  },
  navigate: (at, params) => {
    if (typeof params.url !== 'string') throw invalid(`${at}: needs url`);
  },
  eval_js: checkEvalStep,
  wait_for: checkWaitStep,
};

function checkStep(s: ScenarioStep, n: number): ScenarioStep {
  const at = `step ${n} (${s.action})`;
  if (!(SCENARIO_ACTIONS as readonly string[]).includes(s.action)) {
    throw invalid(`${at}: action not allowed in a saved scenario (allowed: ${SCENARIO_ACTIONS.join(', ')})`);
  }
  // tab ids do not survive a browser restart; the runner passes its own tabId
  const params = { ...s.params };
  delete params.tabId;
  if ('ref' in params) {
    throw invalid(`${at}: refs die with their snapshot — use target {role, name} / {text} / {selector} instead`);
  }
  if ('frameId' in params) {
    throw invalid(`${at}: frame ids change on every page load — saved scenarios act on the top frame only`);
  }
  if (TARGET_REQUIRED_ACTIONS.has(s.action) && !targetSchema.safeParse(params.target).success) {
    throw invalid(`${at}: needs a target {role, name} / {text} / {selector}`);
  }
  STEP_VALIDATORS[s.action]?.(at, params);
  return { action: s.action, params };
}

/**
 * Raw save input -> scenario ready to store. Every placeholder used must end
 * up in params (undeclared ones get an empty description); a declared param
 * no step uses is an error (probably a typo).
 */
export function prepareScenarioForSave(input: unknown): SavedScenario {
  const parsed = savedScenarioSchema.safeParse(input);
  if (!parsed.success) {
    throw invalid(parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
  }
  const s = parsed.data;
  const steps = s.steps.map((st, i) => checkStep(st, i + 1));
  // the run refuses unknown / missing params (D91): a flow saved with `value` for `option` could never run (dogfood r4)
  for (const [i, st] of s.steps.entries()) {
    assertKnownParams(st.action, st.params, `step ${i + 1}`);
    // a value with a {{param}} in it is checked when the flow runs
    const literal = Object.entries(st.params).filter(([, v]) => !hasPlaceholder(JSON.stringify(v) ?? ''));
    assertParamValues(st.action, Object.fromEntries(literal), `step ${i + 1}`);
  }
  const used = new Set<string>();
  placeholdersIn(steps, used);
  checkPressedText(steps);
  if (s.extract) checkCode('extract', s.extract);
  if (s.extract) placeholdersIn(s.extract, used);
  for (const k of Object.keys(s.params)) {
    if (!PARAM_NAME.test(k)) throw invalid(`param name "${k}" must match ${PARAM_NAME.source}`);
    if (!used.has(k)) throw invalid(`param "${k}" is declared but no step uses {{${k}}}`);
  }
  const params: Record<string, string> = {};
  for (const k of [...used].sort((a, b) => a.localeCompare(b))) params[k] = s.params[k] ?? '';
  return { name: s.name, description: s.description, steps, params, extract: s.extract, savedAt: s.savedAt };
}

function fillValue(v: unknown, get: (name: string) => string): unknown {
  if (typeof v === 'string') return v.replace(PLACEHOLDER, (_m, k: string) => get(k));
  if (Array.isArray(v)) return v.map((x) => fillValue(x, get));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillValue(x, get)]));
  }
  return v;
}

/** Saved scenario + run values -> concrete steps. Missing values fail before any step runs. */
export function fillScenario(
  s: SavedScenario,
  values: Record<string, string> = {},
): { steps: ScenarioStep[]; extract?: string } {
  const missing = Object.keys(s.params).filter((k) => typeof values[k] !== 'string');
  if (missing.length) {
    const hint = missing.map((k) => (s.params[k] ? `${k} (${s.params[k]})` : k)).join(', ');
    throw invalid(`"${s.name}" needs params: ${hint}`);
  }
  const unknown = Object.keys(values).filter((k) => !(k in s.params));
  if (unknown.length) throw invalid(`"${s.name}" has no params ${unknown.join(', ')}`);
  const get = (k: string): string => values[k] ?? '';
  return {
    steps: s.steps.map((st) => ({
      action: st.action,
      params: Object.fromEntries(
        Object.entries(st.params).map(([k, v]) => {
          const filled = fillValue(v, get);
          return [k, filled === v ? v : fromFilledText(st.action, k, filled)];
        }),
      ),
    })),
    extract: s.extract === undefined ? undefined : (fillValue(s.extract, get) as string),
  };
}
