import { TYPED_MASK } from './typed-secrets.js';

/**
 * What the activity log may show of a command's params: nobody has confirmed yet that a field value, a dialog answer
 * or a pressed character is no secret, so those are ••• from the start (D49); `clean` masks everything else that holds
 * a value typed into a secret field.
 */

type Params = Record<string, unknown>;

/** `text: '…'` in a script or expression is typed text, unless it names a target */
const CODE_FIELD_LITERAL =
  /(?<!\btarget\s*:\s*\{[^{}]*)(\b(?:text|value|promptText)["']?\s*[:=]\s*)(["'`])(?:\\.|(?!\2)[^\\])*\2/g;
/** comments are matched too, so that an apostrophe in one does not open a string */
const COMMENT_OR_STRING = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|(["'])(?:\\.|(?!\1)[^\\\n])*\1|(`)(?:\\.|[^\\`])*`/g;
export function maskCode(code: string): string {
  // a value pressed key by key can stand in any string of the code
  if (/\bpress\b/.test(code))
    return code.replace(COMMENT_OR_STRING, (m, quote?: string, tick?: string) => {
      const q = quote ?? tick;
      return q ? q + TYPED_MASK + q : m;
    });
  return code.replace(CODE_FIELD_LITERAL, `$1$2${TYPED_MASK}$2`);
}

/** `[value="…"]` in a selector is a guess at what a field holds */
const VALUE_SELECTOR = /(\[\s*value\s*[~|^$*]?=\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\]\s]+)/gi;

const ONE_CHARACTER = /^(shift\+)?\S$/iu;

function maskStep(step: unknown): unknown {
  const s = step as { action?: unknown; params?: unknown } | null;
  if (!s || typeof s !== 'object' || !s.params || typeof s.params !== 'object') return step;
  const params = maskFieldValues(String(s.action), s.params as Params);
  const text = s.action === 'type' && typeof params.text === 'string' && !params.text.includes('{{');
  return { ...s, params: text ? { ...params, text: TYPED_MASK } : params };
}

export function maskFieldValues(action: string, p: Params): Params {
  const out = { ...p };
  const target = out.target as Params | undefined;
  if (typeof target?.selector === 'string')
    out.target = { ...target, selector: target.selector.replace(VALUE_SELECTOR, `$1${TYPED_MASK}`) };
  if (action === 'wait_for' && out.value != null) out.value = TYPED_MASK;
  if (action === 'handle_dialog' && out.promptText != null) out.promptText = TYPED_MASK;
  if (action === 'press' && typeof out.key === 'string' && ONE_CHARACTER.test(out.key)) out.key = TYPED_MASK;
  if (typeof out.expression === 'string') out.expression = maskCode(out.expression);
  if (action === 'script_run' && typeof out.code === 'string') out.code = maskCode(out.code);
  if (action === 'scenario_save' && out.scenario && typeof out.scenario === 'object') {
    const s = out.scenario as Params;
    out.scenario = {
      ...s,
      ...(Array.isArray(s.steps) ? { steps: s.steps.map(maskStep) } : {}),
      ...(typeof s.extract === 'string' ? { extract: maskCode(s.extract) } : {}),
    };
  }
  return out;
}

export async function cleanDeep(
  v: unknown,
  clean: (s: string, key: string) => Promise<string>,
  key = '',
): Promise<unknown> {
  if (typeof v === 'string') return clean(v, key);
  // file contents (D52): the log keeps names and sizes only
  if (!v || typeof v !== 'object' || key === 'files') return v;
  if (Array.isArray(v)) return Promise.all(v.map((x) => cleanDeep(x, clean, key)));
  const entries = Object.entries(v).map(async ([k, x]) => [k, await cleanDeep(x, clean, k)] as const);
  return Object.fromEntries(await Promise.all(entries));
}
