/**
 * Read-back verification for `type` (ROADMAP R2). Pure — unit-tested.
 * - field (input/textarea): exact value expected.
 * - editor (contenteditable — Draft.js/ProseMirror/Lexical): whitespace is
 *   layout (paragraph breaks, nbsp, the trailing newline editors append), so
 *   compare with whitespace collapsed.
 * Same letters/digits but different punctuation/spacing = the page reformatted
 * the value (input masks: phone, card, date) — accepted, reported as such.
 */
export type TypeVerdict = 'exact' | 'reformatted' | 'mismatch';

const collapseWs = (s: string): string => s.replaceAll('\u00a0', ' ').replaceAll(/\s+/g, ' ').trim();
const alnum = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]/gu, '');

export function verifyTyped(expected: string, got: string, kind: 'field' | 'editor'): TypeVerdict {
  if (kind === 'field' ? got === expected : collapseWs(got) === collapseWs(expected)) return 'exact';
  if (alnum(got) === alnum(expected)) return 'reformatted';
  return 'mismatch';
}
