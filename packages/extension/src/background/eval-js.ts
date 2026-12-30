import { withHandledDialog } from './page-messaging.js';
import { isBlockedDomain } from './page-tabs.js';
import { CDP_EVALUATE, EVAL_TIMEOUT_MS, PageError, debuggers, openDialogs } from './sw-state.js';

/** chars of a value carried back to the SW; the server shows 20000 of them (D90) and needs only the total beyond */
export const EVAL_CARRY_CHARS = 200_000;

const SLOT = 'Symbol.for("bea.eval")';
const PARK = `function () { globalThis[${SLOT}] = this; }`;
// runs as a second evaluate so V8's timeout covers it: JSON.stringify calls page getters / toJSON (dogfood r4)
const SERIALIZE = `(() => {
  const v = globalThis[${SLOT}];
  delete globalThis[${SLOT}];
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s === undefined ? { undefined: true } : { total: s.length, head: s.slice(0, ${EVAL_CARRY_CHARS}) };
})()`;

type Thrown = {
  description?: string;
  value?: unknown;
  subtype?: string;
  preview?: { properties?: Array<{ name: string; value?: string }> };
};

/** What was thrown: an Error's text, a thrown string, or the fields of a plain object ("Object" said nothing). */
function thrownText(x: Thrown | undefined): string {
  if (x && x.value !== undefined) return typeof x.value === 'string' ? x.value : JSON.stringify(x.value);
  const fields = x?.subtype === 'error' ? [] : (x?.preview?.properties ?? []);
  const shown = fields.map((f) => `${f.name}: ${f.value ?? '?'}`).join(', ');
  return shown ? `${x?.description ?? 'thrown'} {${shown}}` : (x?.description ?? 'the code threw undefined');
}

type Evaluated = {
  result?: { type?: string; value?: unknown; objectId?: string; unserializableValue?: string };
  exceptionDetails?: { exception?: Thrown };
};

/**
 * Eval JS in tab via chrome.debugger (D22): no remote-debugging-port needed.
 * The value is NOT returned by value: an object is parked in the page and serialized by a second evaluate
 * under the same timeout, so a getter bomb is terminated instead of freezing the tab, and at most
 * EVAL_CARRY_CHARS cross the socket (a 300 MB value dropped the connection, dogfood r4).
 */
export async function evalJs(tabId: number, expression: string, signal: AbortSignal): Promise<unknown> {
  const tab = await chrome.tabs.get(tabId);
  if (tab.url && isBlockedDomain(tab.url)) {
    throw new PageError('DOMAIN_BLOCKED', `tab ${tabId} is on a blocked domain`);
  }
  const target = { tabId };
  const started = Date.now();
  const release = await debuggers.acquire(tabId);
  // releasing the last hold detaches, which aborts a pending Runtime.evaluate
  // (e.g. a never-settling promise); the rejection answers the caller at once
  let onAbort = (): void => {};
  let terminating = false;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = (): void => {
      // a busy loop keeps the page frozen after a detach: stop the script itself first, detach after (dogfood)
      terminating = true;
      void chrome.debugger
        .sendCommand(target, 'Runtime.terminateExecution')
        .catch(() => undefined)
        .finally(release);
      reject(new PageError('COMMAND_CANCELLED', 'eval_js cancelled — the page script was terminated'));
    };
  });
  signal.addEventListener('abort', onAbort, { once: true });
  const run = async (params: Record<string, unknown>, method = CDP_EVALUATE): Promise<Evaluated> => {
    const call = (): Promise<Evaluated | undefined> => chrome.debugger.sendCommand(target, method, params);
    const guarded = openDialogs.race(tabId, call).catch((e: unknown) => {
      if (Date.now() - started >= EVAL_TIMEOUT_MS - 50) {
        throw new PageError(
          'EVAL_FAILED',
          `the expression ran ${EVAL_TIMEOUT_MS / 1000}s and was terminated (busy loop, or a getter that never returns?) — the page is responsive again`,
        );
      }
      throw e;
    });
    const r = await Promise.race([guarded, aborted]);
    // an empty answer is not the value undefined: say so instead of reporting one
    if (!r) throw new PageError('EVAL_FAILED', 'Chrome gave no answer — look at the page before running it again');
    if (r.exceptionDetails) {
      const d = thrownText(r.exceptionDetails.exception);
      if (/circular/i.test(d))
        throw new PageError('EVAL_FAILED', 'the expression ran, but its value is circular — return plain data');
      throw new PageError('EVAL_FAILED', d);
    }
    return r;
  };
  // V8 itself stops a busy loop: a terminate sent over chrome.debugger queues behind the busy evaluate (dogfood)
  const left = (): number => Math.max(1_000, EVAL_TIMEOUT_MS - (Date.now() - started));
  try {
    const first = await run({
      expression,
      returnByValue: false,
      generatePreview: true,
      awaitPromise: true,
      timeout: EVAL_TIMEOUT_MS,
    });
    const obj = first.result ?? {};
    let value: string;
    let total: number | undefined;
    if (!obj.objectId) {
      // a primitive comes back inline (BigInt / NaN / Infinity as unserializableValue)
      const v = obj.type === 'undefined' ? undefined : (obj.unserializableValue ?? obj.value);
      value = typeof v === 'string' ? v : (JSON.stringify(v) ?? 'undefined');
    } else {
      await run({ objectId: obj.objectId, functionDeclaration: PARK, returnByValue: true }, 'Runtime.callFunctionOn');
      const out = (await run({ expression: SERIALIZE, returnByValue: true, timeout: left() })).result?.value as
        { undefined?: true; total?: number; head?: string } | undefined;
      value = out?.undefined || out?.head === undefined ? 'undefined' : out.head;
      if (out?.total !== undefined && out.total > value.length) total = out.total;
    }
    return withHandledDialog(tabId, started, total === undefined ? { value } : { value, total });
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (!terminating) release();
  }
}
