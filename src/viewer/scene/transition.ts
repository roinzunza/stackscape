// Layout transitions: one Motion value drives every node, island and edge; a look change holds positions and regrows.
import { useEffect, useMemo, useRef } from 'react';
import { animate, useMotionValue, type MotionValue } from 'motion/react';
import type { Island, View } from '../model/view.ts';

export type V3 = [number, number, number];
export interface Trans {
  from: Map<string, V3>;
  to: Map<string, V3>;
  appear: Set<string>;
  islandFrom: Map<string, Island>;
  first: boolean;
  /** Fade edges and islands in (first paint or new look). */
  enter: boolean;
  progress: MotionValue<number>;
}

const lerp3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const at = (tr: Trans, id: string, p: number): V3 | undefined => {
  const a = tr.from.get(id), b = tr.to.get(id);
  return a && b ? lerp3(a, b, p) : b;
};
export const islandAt = (tr: Trans, i: Island, p: number): Island => {
  const a = tr.islandFrom.get(i.id); if (!a) return i;
  const l = (x: number, y: number) => x + (y - x) * p;
  return { ...i, x0: l(a.x0, i.x0), z0: l(a.z0, i.z0), x1: l(a.x1, i.x1), z1: l(a.z1, i.z1) };
};

export function useLayoutTransition(view: View, reduced: boolean, look: string): Trans {
  const progress = useMotionValue(1);
  const prev = useRef<{ tr: Trans; view: View; look: string } | null>(null);

  const tr = useMemo<Trans>(() => {
    const p = Math.min(1, progress.get());
    const old = prev.current;
    if (old && old.look !== look) {                      // restyle: hold every position, grow every node back in
      const pos = new Map<string, V3>(), islandFrom = new Map<string, Island>();
      for (const id of [...view.nodes.map(n => n.id), ...view.anchors]) pos.set(id, at(old.tr, id, p) ?? view.pos.get(id)!);
      for (const i of old.view.islands) islandFrom.set(i.id, islandAt(old.tr, i, p));
      return { from: pos, to: view.pos, appear: new Set(view.nodes.map(n => n.id)), islandFrom, first: false, enter: true, progress };
    }
    const cur = (id: string) => (old ? at(old.tr, id, p) : undefined);
    const oldCluster = new Map<string, string>();
    if (old) for (const n of old.view.nodes) for (const m of n.members ?? []) oldCluster.set(m, n.id);
    const from = new Map<string, V3>(), appear = new Set<string>();
    for (const n of view.nodes) {
      let f = cur(n.id);
      if (!f && n.members) {                           // collapsing: start from the members' centroid
        const ps = n.members.map(cur).filter((x): x is V3 => !!x);
        if (ps.length) f = ps.reduce((s, q) => [s[0] + q[0] / ps.length, s[1] + q[1] / ps.length, s[2] + q[2] / ps.length], [0, 0, 0] as V3);
      }
      if (!f && oldCluster.has(n.id)) f = cur(oldCluster.get(n.id)!);   // expanding: burst out of the cluster
      if (!f) { f = view.pos.get(n.id)!; appear.add(n.id); }
      from.set(n.id, f);
    }
    for (const id of view.anchors) from.set(id, cur(id) ?? view.pos.get(id)!);   // shelf anchors (bundle ends) glide too
    const islandFrom = new Map<string, Island>();
    if (old) for (const i of old.view.islands) islandFrom.set(i.id, islandAt(old.tr, i, p));
    return { from, to: view.pos, appear, islandFrom, first: !old, enter: !old, progress };
  }, [view, look]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    prev.current = { tr, view, look };
    progress.set(0);
    const c = animate(progress, 1, reduced ? { duration: 0 } : tr.first
      ? { type: 'spring', stiffness: 38, damping: 13, mass: 1.1 }
      : { type: 'spring', stiffness: 80, damping: 17 });
    return () => c.stop();
  }, [tr]); // eslint-disable-line react-hooks/exhaustive-deps

  return tr;
}
