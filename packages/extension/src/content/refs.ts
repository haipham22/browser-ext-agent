/**
 * Registry ref -> element. Refs are stable within the page lifecycle:
 * same element -> same ref (removed element -> reclaimed by WeakRef).
 */
const refToEl = new Map<string, WeakRef<Element>>();
const elToRef = new WeakMap<Element, string>();
let counter = 0;

export function registerRef(el: Element): string {
  const known = elToRef.get(el);
  if (known && refToEl.get(known)?.deref()) return known;
  counter += 1;
  const ref = `e${counter}`;
  elToRef.set(el, ref);
  refToEl.set(ref, new WeakRef(el));
  return ref;
}

/** Ref -> live element, or throw: unknown ref vs element removed since the snapshot. */
export function resolveRef(id: string): Element {
  if (!refToEl.has(id)) {
    throw new Error(`ELEMENT_NOT_FOUND: unknown ref ${id} — take a new snapshot`);
  }
  const el = refToEl.get(id)?.deref();
  if (!el || !el.isConnected) {
    throw new Error(`REF_STALE: ref ${id} was removed from the page — take a new snapshot`);
  }
  return el;
}
