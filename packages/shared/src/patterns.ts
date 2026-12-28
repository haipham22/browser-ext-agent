/** ReDoS guards (D49): sensitivePatterns are user-supplied regexes run over page text. */
export const MAX_PATTERN_LENGTH = 200;
const REPEAT_QUANTIFIER = /^\{\d+,\d*\}/;

function isQuantifierAt(p: string, idx: number): boolean {
  const c = p[idx];
  return c === '+' || c === '*' || (c === '{' && REPEAT_QUANTIFIER.test(p.slice(idx)));
}

function markTop(stack: boolean[]): void {
  if (stack.length > 0) stack[stack.length - 1] = true;
}

function closeGroup(stack: boolean[], p: string, idx: number): boolean {
  const had = stack.pop() ?? false;
  if (!had) return false;
  if (isQuantifierAt(p, idx + 1)) return true;
  markTop(stack);
  return false;
}

// linear scan: rejects quantified groups containing quantifiers like (a+)+, (\w*)*, (x{2,})+ (D49)
function hasNestedQuantifier(p: string): boolean {
  const stack: boolean[] = [];
  let inClass = false;
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (inClass) {
      inClass = ch !== ']';
      continue;
    }
    if (ch === '[') {
      inClass = true;
      continue;
    }
    if (ch === '(') stack.push(false);
    else if (ch === ')' && closeGroup(stack, p, i)) return true;
    else if (isQuantifierAt(p, i)) markTop(stack);
  }
  return false;
}

/** null = usable; else why the pattern cannot be used: the server refuses to start with it, the extension skips it. */
export function patternIssue(p: string): string | null {
  if (p.length > MAX_PATTERN_LENGTH) return `longer than ${MAX_PATTERN_LENGTH} chars`;
  if (hasNestedQuantifier(p)) return 'nested quantifier (catastrophic backtracking)';
  try {
    new RegExp(p, 'g');
  } catch {
    return 'invalid regex';
  }
  return null;
}
