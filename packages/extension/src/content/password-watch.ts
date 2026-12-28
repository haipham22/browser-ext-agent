/**
 * "Show password" turns a password field into a text field: a field once seen as a password stays secret.
 * capture-early.js and content.js are two bundles in one isolated world, so the set lives on its global.
 */
const KEY = '__beaSeenAsPassword';
const g = globalThis as unknown as Record<string, WeakSet<Element> | undefined>;
const watching = g[KEY] !== undefined;
export const seenAsPassword: WeakSet<Element> = (g[KEY] ??= new WeakSet());

const isPassword = (type: string | null): boolean => type?.toLowerCase() === 'password';

/** Notice every password field whose type changes before the agent's first command looks at it. */
export function watchPasswordFields(): void {
  if (watching) return;
  new MutationObserver((records) => {
    for (const r of records) if (isPassword(r.oldValue)) seenAsPassword.add(r.target as Element);
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['type'], attributeOldValue: true });
  // the observer does not see into shadow roots; focus and typing cross their border
  const note = (e: Event): void => {
    const el = e.composedPath()[0];
    if (el instanceof HTMLInputElement && isPassword(el.getAttribute('type'))) seenAsPassword.add(el);
  };
  for (const type of ['focusin', 'input']) document.addEventListener(type, note, true);
}
