/**
 * Registry ref -> element. Ref ổn định trong vòng đời trang:
 * cùng element -> cùng ref (element xong -> WeakRef thu hồi).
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

export function getRef(id: string): Element | null {
  return refToEl.get(id)?.deref() ?? null;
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
