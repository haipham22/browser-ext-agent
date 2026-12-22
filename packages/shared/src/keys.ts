import { ExtAgentError } from './errors.js';

/**
 * Key combos for the press action (ROADMAP R6): "Enter", "Tab", "Escape",
 * "ArrowDown", "Control+a", "Meta+Shift+K", "Control++". Parsed into the fields
 * of a CDP Input.dispatchKeyEvent so the key arrives as trusted input.
 */

export const MODIFIER_BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as const;
type Modifier = keyof typeof MODIFIER_BITS;

const MODIFIER_ALIASES: Record<string, Modifier> = {
  alt: 'Alt',
  option: 'Alt',
  control: 'Control',
  ctrl: 'Control',
  meta: 'Meta',
  cmd: 'Meta',
  command: 'Meta',
  shift: 'Shift',
};

interface KeyDef {
  code: string;
  keyCode: number;
  text?: string;
}

const NAMED_KEYS: Record<string, KeyDef> = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { code: 'Tab', keyCode: 9 },
  Escape: { code: 'Escape', keyCode: 27 },
  Backspace: { code: 'Backspace', keyCode: 8 },
  Delete: { code: 'Delete', keyCode: 46 },
  Insert: { code: 'Insert', keyCode: 45 },
  Space: { code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  Home: { code: 'Home', keyCode: 36 },
  End: { code: 'End', keyCode: 35 },
  PageUp: { code: 'PageUp', keyCode: 33 },
  PageDown: { code: 'PageDown', keyCode: 34 },
};
for (let i = 1; i <= 12; i++) NAMED_KEYS[`F${i}`] = { code: `F${i}`, keyCode: 111 + i };
const NAMED_LOWER = new Map(Object.keys(NAMED_KEYS).map((k) => [k.toLowerCase(), k]));
NAMED_LOWER.set('esc', 'Escape');
NAMED_LOWER.set('return', 'Enter');

export interface KeyPress {
  /** KeyboardEvent.key */
  key: string;
  code: string;
  keyCode: number;
  /** inserted text; absent for non-printing keys and Control/Alt/Meta combos */
  text?: string;
  /** CDP modifier bitmask (Alt 1, Control 2, Meta 4, Shift 8) */
  modifiers: number;
}

const invalid = (detail: string): ExtAgentError => new ExtAgentError('INVALID_PARAMS', `press: ${detail}`);

function keyDef(name: string, shift: boolean): { key: string } & KeyDef {
  const named = NAMED_LOWER.get(name.toLowerCase());
  if (named) {
    const d = NAMED_KEYS[named]!;
    return { key: named === 'Space' ? ' ' : named, ...d };
  }
  if ([...name].length !== 1)
    throw invalid(`unknown key "${name}" (named keys: ${Object.keys(NAMED_KEYS).join(', ')}; or one character)`);
  if (/^[a-z]$/i.test(name)) {
    const upper = name.toUpperCase();
    const key = shift ? upper : name.toLowerCase();
    return { key, code: `Key${upper}`, keyCode: upper.codePointAt(0)!, text: key };
  }
  if (/^\d$/.test(name)) return { key: name, code: `Digit${name}`, keyCode: name.codePointAt(0)!, text: name };
  return { key: name, code: '', keyCode: 0, text: name };
}

function splitCombo(s: string): string[] {
  // "Control++" = Control + the plus key; a lone "+" is the plus key
  if (s === '+') return ['+'];
  if (s.endsWith('++')) return [...s.slice(0, -2).split('+'), '+'];
  return s.split('+');
}

export function parseKeyCombo(combo: string): KeyPress {
  if (typeof combo !== 'string' || combo.trim() === '') throw invalid('key must be a non-empty string');
  const parts = splitCombo(combo.trim());
  if (parts.includes('')) throw invalid(`malformed combo "${combo}"`);
  const keyName = parts.pop()!;
  let modifiers = 0;
  for (const m of parts) {
    const mod = MODIFIER_ALIASES[m.toLowerCase()];
    if (!mod) throw invalid(`unknown modifier "${m}" (use Alt, Control, Meta, Shift)`);
    modifiers |= MODIFIER_BITS[mod];
  }
  const d = keyDef(keyName, (modifiers & MODIFIER_BITS.Shift) !== 0);
  // a shortcut (Control/Alt/Meta held) types nothing
  const shortcut = (modifiers & (MODIFIER_BITS.Alt | MODIFIER_BITS.Control | MODIFIER_BITS.Meta)) !== 0;
  return { key: d.key, code: d.code, keyCode: d.keyCode, modifiers, ...(d.text && !shortcut ? { text: d.text } : {}) };
}
