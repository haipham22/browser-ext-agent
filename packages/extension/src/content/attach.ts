import { ATTACH_MODES, attachFileSchema, type AttachFile, type AttachMode } from '@haipham22/browser-ext-agent-shared';

import { resolveElement } from './locate.js';
import { registerRef } from './refs.js';
import { prepareTarget } from './target.js';

/**
 * Hands server-read files to the page (R10, D52). File and DataTransfer are
 * platform objects, so the page's listeners in the main world see them as
 * they are (unlike CustomEvent.detail). Paste/drop events are synthetic
 * (isTrusted false); most web apps accept them, a page that checks isTrusted
 * does not — the result reports whether the page handled the event.
 */

export function decodeFiles(raw: unknown): AttachFile[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('INVALID_PARAMS: attach_files needs files');
  return raw.map((f) => {
    const r = attachFileSchema.safeParse(f);
    if (!r.success) throw new Error('INVALID_PARAMS: malformed file entry');
    return r.data;
  });
}

export function parseMode(raw: unknown): AttachMode {
  if (raw === undefined) return 'auto';
  if ((ATTACH_MODES as readonly unknown[]).includes(raw)) return raw as AttachMode;
  throw new Error(`INVALID_PARAMS: mode must be one of ${ATTACH_MODES.join(', ')}`);
}

export function bytesOf(b64: string): Uint8Array<ArrayBuffer> {
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    throw new Error('INVALID_PARAMS: bad file encoding');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.codePointAt(i) ?? 0;
  return out;
}

function transferOf(files: AttachFile[]): DataTransfer {
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(new File([bytesOf(f.b64)], f.name, { type: f.mime, lastModified: Date.now() }));
  return dt;
}

const isFileInput = (el: Element): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === 'file';

function setInputFiles(el: Element, dt: DataTransfer): void {
  if (!isFileInput(el)) {
    throw new Error(
      `INVALID_PARAMS: <${el.tagName.toLowerCase()}> is not an <input type=file> — use mode paste or drop`,
    );
  }
  if (el.disabled) throw new Error('ELEMENT_DISABLED: the file input is disabled — not performed');
  if (dt.files.length > 1 && !el.multiple)
    throw new Error('INVALID_PARAMS: several files given but the input takes one');
  el.files = dt.files;
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  if (el.files?.length !== dt.files.length) {
    throw new Error(
      'STATE_VERIFY_FAILED: the input does not hold the files after the change — inspect before retrying',
    );
  }
}

/** true = a listener called preventDefault, i.e. the page took the files. */
function paste(el: Element, dt: DataTransfer): boolean {
  if (el instanceof HTMLElement) el.focus();
  const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true, composed: true });
  el.dispatchEvent(ev);
  return ev.defaultPrevented;
}

function drop(el: Element, dt: DataTransfer, x: number, y: number): boolean {
  const init = { dataTransfer: dt, bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y };
  el.dispatchEvent(new DragEvent('dragenter', init));
  el.dispatchEvent(new DragEvent('dragover', init));
  const ev = new DragEvent('drop', init);
  el.dispatchEvent(ev);
  return ev.defaultPrevented;
}

export function attachFiles(p: Record<string, unknown>): unknown {
  const files = decodeFiles(p.files);
  let mode = parseMode(p.mode);
  const dt = transferOf(files);
  const listed = files.map((f, i) => ({ name: f.name, size: dt.files[i]?.size ?? 0 }));
  const direct = mode === 'auto' || mode === 'input' ? resolveElement(p) : null;
  if (mode === 'auto') mode = direct && isFileInput(direct) ? 'input' : 'paste';
  if (mode === 'input' && direct) {
    // file inputs are usually hidden behind a styled button: no visibility pre-check
    setInputFiles(direct, dt);
    return { attached: registerRef(direct), mode, files: listed };
  }
  const { el, x, y } = prepareTarget(p);
  const handled = mode === 'paste' ? paste(el, dt) : drop(el, dt, x, y);
  return { attached: registerRef(el), mode, files: listed, handled };
}
