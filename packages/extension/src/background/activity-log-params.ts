import { SENSITIVE_FIELD } from '@haipham22/browser-ext-agent-shared';
import { TYPED_MASK } from './typed-secrets.js';

export { TYPED_MASK } from './typed-secrets.js';

const MAX_STR = 300;

export function clip(s: string, n = MAX_STR): string {
  return s.length > n ? `${s.slice(0, n)}… (+${s.length - n} chars)` : s;
}

export const same = (s: string): string => s;

/** R52: redact whole strings BEFORE anything shortens them — a JWT cut first no longer matched its pattern */
export function redactDeep(v: unknown, redact: (s: string) => string): unknown {
  if (typeof v === 'string') return redact(v);
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, redact));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x, redact)]));
}

function clipDeep(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return clip(v);
  if (depth >= 3 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => clipDeep(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clipDeep(x, depth + 1)]));
}

function asText(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v == null) return fallback;
  return JSON.stringify(v) ?? fallback;
}

/** attach_files carries file contents (D52): the log keeps names and sizes only. */
function withoutFileBytes(p: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(p.files)) return p;
  const files = p.files.map((f) => {
    const x = (f ?? {}) as { name?: unknown; b64?: unknown };
    return { name: asText(x.name, '?'), bytes: typeof x.b64 === 'string' ? Math.floor((x.b64.length * 3) / 4) : 0 };
  });
  return { ...p, files };
}

export function summarizeParams(
  p: Record<string, unknown> | undefined,
  redact: (s: string) => string = same,
): Record<string, unknown> {
  return (clipDeep(redactDeep(withoutFileBytes(p ?? {}), redact)) as Record<string, unknown>) ?? {};
}

/**
 * A5: the text of a `type` is stored masked when the row is written — the
 * command has not yet said whether the field was secret. finish() puts it back
 * only after the page answered `sensitive` false and the target does not look
 * secret by name (D49).
 */
export function maskTypedText(
  action: string,
  p: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (action !== 'type' || p?.text == null) return p;
  return { ...p, text: TYPED_MASK };
}

export function typedTextMayShow(p: Record<string, unknown>, result: unknown): boolean {
  if ((result as { sensitive?: unknown } | null | undefined)?.sensitive === true) return false;
  return !SENSITIVE_FIELD.test(JSON.stringify(p.target ?? '') + asText(p.ref));
}

const fmt = (v: unknown, n = 60): string => clip(asText(v), n);

/** The words that tell two rows apart come first: `Refund 7 (button)`. */
function describeTarget(target: unknown): string {
  const t = target as { selector?: unknown; role?: unknown; name?: unknown; text?: unknown };
  const what = t.name ?? t.text ?? t.selector;
  if (what == null) return t.role == null ? clip(JSON.stringify(target), 80) : fmt(t.role);
  return t.role == null ? fmt(what) : `${fmt(what)} (${fmt(t.role, 20)})`;
}

const TARGET_FIELDS: Array<(p: Record<string, unknown>) => string | null> = [
  (p) => (p.ref ? `ref=${fmt(p.ref, 20)}` : null),
  (p) => (p.target ? describeTarget(p.target) : null),
  (p) => (p.text == null ? null : `"${fmt(p.text, 40)}"`),
  (p) => (p.key == null ? null : `key ${fmt(p.key, 30)}`),
  (p) => (p.option == null ? null : `option ${clip(JSON.stringify(p.option), 60)}`),
  (p) => (p.checked == null ? null : `checked=${asText(p.checked)}`),
  (p) =>
    Array.isArray(p.files)
      ? `files ${clip(p.files.map((f) => asText((f as { name?: unknown } | null)?.name, '?')).join(', '), 60)}`
      : null,
  (p) => (p.frameId == null ? null : `frame ${fmt(p.frameId, 10)}`),
  (p) => (p.expression == null ? null : fmt(p.expression, 80)),
  (p) => {
    if (!p.direction) return null;
    const amt = p.amount == null ? '' : ` ${fmt(p.amount, 10)}`;
    return fmt(p.direction, 10) + amt;
  },
];

/** One-line "what" for the row: url, ref/target + text, expression, direction, tab. */
export function targetOf(p: Record<string, unknown> | undefined): string {
  if (!p) return '';
  if (p.url) return fmt(asText(p.url).replace(/^https?:\/\//, ''), 100);
  const scenario =
    (p.scenario as { name?: unknown } | undefined)?.name ?? (typeof p.name === 'string' ? p.name : undefined);
  if (scenario != null) return `scenario "${fmt(scenario, 60)}"`;
  const parts = TARGET_FIELDS.map((fn) => fn(p)).filter((x): x is string => x !== null);
  if (p.tabId != null && parts.length === 0) parts.push(`tab ${fmt(p.tabId, 20)}`);
  return parts.join(' ');
}

/** Short result text — never stores image data. */
export function summarizeResult(action: string, raw: unknown, redact: (s: string) => string = same): string {
  const image = (raw as { dataUrl?: unknown } | null | undefined)?.dataUrl;
  if (typeof image === 'string') return `image ${Math.round((image.length * 3) / 4 / 1024)} KB`;
  const result = redactDeep(raw, redact);
  if (result && typeof result === 'object') {
    const r = result as Record<string, unknown>;
    if (action === 'snapshot' && typeof r.outline === 'string') {
      const lines = r.outline.split('\n');
      return (
        `${lines.length} lines\n` +
        lines
          .slice(0, 3)
          .map((l) => clip(l, 120))
          .join('\n')
      );
    }
  }
  if (result === undefined) return '';
  return clip(JSON.stringify(result) ?? asText(result));
}
