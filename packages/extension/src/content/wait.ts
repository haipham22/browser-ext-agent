import { normalizeWaitParams, type WaitSpec } from '@haipham22/browser-ext-agent-shared';

import { isVisible, oneLine } from './a11y.js';
import { ambiguousError, matchesNow, pick, textMatches } from './locate.js';
import { registerRef } from './refs.js';

/**
 * In-page wait_for (ROADMAP R3). Polls every 100ms; a timeout is an error
 * (WAIT_TIMEOUT, with what was last observed), never a fake success.
 * `url` waits run in the service worker (they must survive navigation).
 */

const POLL_MS = 100;

interface Observation {
  done: boolean;
  /** short, non-sensitive description of what the page shows now */
  observed: string;
  el?: Element;
}

function isDisabled(el: Element): boolean {
  return el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true';
}

function describeVisibility(el: Element, vis: boolean): string {
  if (!vis) return 'hidden';
  return isDisabled(el) ? 'visible, disabled' : 'visible';
}

function readFieldValue(el: Element): string | null {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    return el.value;
  }
  return null;
}

function observeElement(el: Element, spec: WaitSpec): Observation {
  const vis = isVisible(el);
  const base = describeVisibility(el, vis);
  switch (spec.state) {
    case 'attached':
      return { done: true, observed: base, el };
    case 'visible':
      return { done: vis, observed: base, el };
    case 'enabled':
      return { done: vis && !isDisabled(el), observed: base, el };
    case 'text': {
      const ok = textMatches((el as HTMLElement).innerText ?? el.textContent ?? '', spec.text!, false);
      return { done: ok, observed: ok ? 'text present' : `${base}, text not in element`, el };
    }
    case 'value': {
      const v = readFieldValue(el);
      if (v === null) return { done: false, observed: `${base}, not a form field`, el };
      // the value itself is not echoed: it may be sensitive (D8)
      return { done: v === spec.value, observed: `${base}, value differs (${v.length} chars)`, el };
    }
    default:
      return { done: false, observed: `unsupported in page: ${spec.state}` };
  }
}

function observe(spec: WaitSpec): Observation {
  if (spec.state === 'text' && !spec.ref && !spec.target) {
    const found = textMatches(document.body?.innerText ?? '', spec.text!, false);
    return { done: found, observed: found ? 'text present' : 'text not on page' };
  }
  const found = matchesNow(spec.ref, spec.target);
  const visibleCount = found.filter(isVisible).length;
  if (spec.state === 'absent') return { done: found.length === 0, observed: `${found.length} match(es)` };
  if (spec.state === 'hidden') return { done: visibleCount === 0, observed: `${visibleCount} visible match(es)` };

  const picked = pick(found);
  // waiting will not make an ambiguous target unique — fail now with the candidates
  if (picked.kind === 'ambiguous') throw ambiguousError(spec.target!, picked.visible);
  if (picked.kind === 'none') return { done: false, observed: 'absent' };
  return observeElement(picked.el, spec);
}

export function waitFor(p: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  const spec = normalizeWaitParams(p);
  const start = Date.now();
  let what = 'page';
  if (spec.target) what = JSON.stringify(spec.target);
  else if (spec.ref) what = `ref ${spec.ref}`;
  // hidden/absent also succeed when the target never existed (typo in role/name): say so (dogfood r2)
  const gone = spec.state === 'hidden' || spec.state === 'absent';
  const countMatches = gone && Boolean(spec.target || spec.ref);
  const finish = (o: Observation): unknown => ({
    state: spec.state,
    ms: Date.now() - start,
    ...(o.el ? { ref: registerRef(o.el) } : {}),
    ...(countMatches ? { matched: matchesNow(spec.ref, spec.target).length } : {}),
  });
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error('COMMAND_CANCELLED: wait_for cancelled'));
    };
    const tick = (): void => {
      let o: Observation;
      try {
        o = observe(spec);
      } catch (e) {
        signal.removeEventListener('abort', onAbort);
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      if (o.done) {
        signal.removeEventListener('abort', onAbort);
        resolve(finish(o));
      } else if (Date.now() - start >= spec.timeoutMs) {
        signal.removeEventListener('abort', onAbort);
        reject(
          new Error(
            spec.state === 'text' && !spec.ref && !spec.target
              ? `WAIT_TIMEOUT: text ${JSON.stringify(String(spec.text).slice(0, 80))} did not appear within ${spec.timeoutMs}ms`
              : `WAIT_TIMEOUT: ${what} not "${spec.state}" after ${spec.timeoutMs}ms (last: ${oneLine(o.observed)})`,
          ),
        );
      } else {
        timer = setTimeout(tick, POLL_MS);
      }
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    tick();
  });
}
