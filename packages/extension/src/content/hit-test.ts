/** elementFromPoint that descends into open shadow roots. */
export function deepElementFromPoint(x: number, y: number): Element | null {
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

/** contains() that crosses shadow boundaries (node inside root's shadow tree). */
export function composedContains(root: Element, node: Node): boolean {
  for (let n: Node | null = node; n; n = n.parentNode ?? (n instanceof ShadowRoot ? n.host : null)) {
    if (n === root) return true;
  }
  return false;
}

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Where to probe / click el inside its visible box: the centre of the box, or — for an inline element that
 * wraps onto several lines — the centre of its largest visible line piece. The middle of a wrapped link's
 * bounding box is often over the neighbouring text (ELEMENT_OBSCURED on every phone-width paragraph link, dogfood r4).
 */
export function probePoint(el: Element, box: Box): { x: number; y: number } {
  let best: Box | null = null;
  let bestArea = 0;
  const rects = el.getClientRects();
  if (rects.length > 1) {
    for (const r of rects) {
      const piece = {
        left: Math.max(r.left, box.left),
        right: Math.min(r.right, box.right),
        top: Math.max(r.top, box.top),
        bottom: Math.min(r.bottom, box.bottom),
      };
      const area = Math.max(0, piece.right - piece.left) * Math.max(0, piece.bottom - piece.top);
      if (area > bestArea) [best, bestArea] = [piece, area];
    }
  }
  const b = best ?? box;
  return { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 };
}
