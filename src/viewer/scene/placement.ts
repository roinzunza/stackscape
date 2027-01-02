import type { UIState } from '../state/store.ts';

export type Rect = { x: number; y: number; w: number; h: number };
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));

// Anchor the card to a stable point on the path. Only the leader tip follows the moving packet.
export function placeCard(
  el: HTMLDivElement,
  x: number,
  y: number,
  tipX: number,
  tipY: number,
  width: number,
  height: number,
  insets: UIState['insets'],
  avoid: Rect[],
  previous: number
) {
  const line = el.firstElementChild as HTMLElement,
    card = el.lastElementChild as HTMLElement;
  const l = insets.l + 12,
    r = width - insets.r - 12,
    top = insets.t + 4,
    bottom = height - insets.b - 4;
  if (x < l - 20 || x > r + 20 || y < top - 20 || y > bottom + 20 || bottom - top < 65) {
    el.style.visibility = 'hidden';
    return previous;
  }
  const maxHeight = Math.floor(bottom - top) + 'px';
  if (el.style.getPropertyValue('--available') !== maxHeight) el.style.setProperty('--available', maxHeight);
  const w = card.offsetWidth,
    h = card.offsetHeight;
  let best = Infinity,
    bx = 0,
    by = 0,
    slot = previous;
  const candidates = [
    [x - w / 2, y - h - 78],
    [x - w / 2, y + 80],
    [x + 92, y - h / 2],
    [x - w - 92, y - h / 2],
    [x - w - 56, y - h - 54],
    [x + 56, y - h - 54],
    [x - w - 56, y + 54],
    [x + 56, y + 54],
    [x - w / 2, top],
    [x - w / 2, bottom - h],
    [x - w, top],
    [x - w, bottom - h],
    [l, top],
    [r - w, top],
    [l, bottom - h],
    [r - w, bottom - h],
  ];
  for (let i = 0; i < candidates.length; i++) {
    const cx = clamp(candidates[i][0], l, r - w),
      cy = clamp(candidates[i][1], top, bottom - h);
    let cost = Math.hypot(cx + w / 2 - x, cy + h / 2 - y) + (i === previous ? -42 : 0);
    for (const a of avoid) {
      const dx = Math.min(cx + w + 8, a.x + a.w) - Math.max(cx - 8, a.x);
      const dy = Math.min(cy + h + 8, a.y + a.h) - Math.max(cy - 8, a.y);
      if (dx > 0 && dy > 0) cost += dx * dy;
    }
    if (cost < best) {
      best = cost;
      bx = cx;
      by = cy;
      slot = i;
    }
  }
  avoid.push({ x: bx, y: by, w, h });
  el.style.visibility = 'visible';
  card.style.transform = 'translate3d(' + Math.round(bx) + 'px,' + Math.round(by) + 'px,0)';
  const dx = clamp(tipX, bx + 12, bx + w - 12) - tipX,
    dy = clamp(tipY, by + 10, by + h - 10) - tipY;
  line.style.transform =
    'translate3d(' + tipX + 'px,' + tipY + 'px,0) rotate(' + Math.atan2(dy, dx) + 'rad) scaleX(' + Math.hypot(dx, dy) + ')';
  return slot;
}
