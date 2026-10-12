// Bauhaus right-angle routing: every edge is exactly 4 points so routes interpolate point by point on the GPU.

export interface RouteEdge { from: string; to: string }
export type Pos = (id: string) => readonly [number, number, number] | undefined;

const SPACING = 0.55, MAX_HALF = 1.2;       // port spacing along a node's side, and how far ports may spread
const LANE_GAP = 0.8, LANES = 5;            // shared buses above a third-party shelf

/** Evenly spaced ports per node side so parallel bars don't overlap. */
export function ports(edges: RouteEdge[], pos: Pos) {
  const byNode = new Map<string, { k: number; end: 0 | 1; dx: number; dz: number }[]>();
  edges.forEach((e, k) => {
    const a = pos(e.from), b = pos(e.to); if (!a || !b) return;
    (byNode.get(e.from) ?? byNode.set(e.from, []).get(e.from)!).push({ k, end: 0, dx: b[0] - a[0], dz: b[2] - a[2] });
    (byNode.get(e.to) ?? byNode.set(e.to, []).get(e.to)!).push({ k, end: 1, dx: a[0] - b[0], dz: a[2] - b[2] });
  });
  const off = new Float32Array(edges.length * 4);            // [end0 dx, end0 dz, end1 dx, end1 dz]
  for (const list of byNode.values()) {
    for (const side of [0, 1]) {                             // 0 = leaves sideways (spread along z), 1 = up/down (spread along x)
      const ps = list.filter(p => (Math.abs(p.dx) >= Math.abs(p.dz)) === (side === 0));
      ps.sort((a, b) => side === 0 ? a.dz - b.dz : a.dx - b.dx);
      ps.forEach((p, i) => {
        const o = Math.max(-MAX_HALF, Math.min(MAX_HALF, (i - (ps.length - 1) / 2) * SPACING));
        off[p.k * 4 + p.end * 2 + (side === 0 ? 1 : 0)] = o;
      });
    }
  }
  return (k: number, end: 0 | 1): [number, number] => {
    const p = pos(end ? edges[k].to : edges[k].from)!;
    return [p[0] + off[k * 4 + end * 2], p[2] + off[k * 4 + end * 2 + 1]];
  };
}

/** Straight, turn, straight: the long axis picks the middle segment's direction. */
export function routeOrth(a: [number, number], b: [number, number], off: number): number[] {
  if (Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1])) { const mx = (a[0] + b[0]) / 2 + off; return [a[0], a[1], mx, a[1], mx, b[1], b[0], b[1]]; }
  const mz = (a[1] + b[1]) / 2 + off; return [a[0], a[1], a[0], mz, b[0], mz, b[0], b[1]];
}

export type Side = 'top' | 'bottom' | 'left' | 'right';
/** `edge` is the coordinate of the shelf's border facing the map. */
export interface ShelfSide { side: Side; edge: number }
// work in a frame where the shelf is "below" (v grows toward it), then map back
const toL = (s: Side, x: number, z: number): [number, number] => s === 'bottom' ? [x, z] : s === 'top' ? [x, -z] : s === 'right' ? [z, x] : [z, -x];
const fromL = (s: Side, u: number, v: number): [number, number] => s === 'bottom' ? [u, v] : s === 'top' ? [u, -v] : s === 'right' ? [v, u] : [-v, u];
const edgeL = (sh: ShelfSide) => (sh.side === 'top' || sh.side === 'left' ? -sh.edge : sh.edge);

/** Caller-to-shelf edges share buses: one lane per caller along the shelf's border, with drops to each service. */
export function routeAll(edges: RouteEdge[], pos: Pos, shelves: Map<string, ShelfSide>): Float32Array {
  const out = new Float32Array(edges.length * 8);
  const port = ports(edges, pos);
  const key = (sh: ShelfSide) => sh.side + sh.edge.toFixed(2);
  // lanes per (shelf, caller): the caller nearest the shelf gets the lane closest to it
  const callers = new Map<string, { sh: ShelfSide; ids: Set<string> }>();
  edges.forEach(e => {
    const fs = shelves.get(e.from), ts = shelves.get(e.to); if (!fs === !ts) return;
    const sh = (fs ?? ts)!, k = key(sh), caller = fs ? e.to : e.from;
    (callers.get(k) ?? callers.set(k, { sh, ids: new Set() }).get(k)!).ids.add(caller);
  });
  const lane = new Map<string, number>();
  for (const [k, { sh, ids }] of callers) {
    const v = (id: string) => { const p = pos(id)!; return toL(sh.side, p[0], p[2]); };
    const list = [...ids].filter(id => pos(id)).sort((a, b) => v(b)[1] - v(a)[1] || v(a)[0] - v(b)[0]);
    list.forEach((id, i) => lane.set(k + '|' + id, i % LANES));
  }
  const pairs = new Map<string, number>();
  edges.forEach((e, k) => {
    const a = pos(e.from), b = pos(e.to); if (!a || !b) return;
    const fs = shelves.get(e.from), ts = shelves.get(e.to);
    let pts: number[];
    if (!fs !== !ts) {
      const sh = (fs ?? ts)!, ext = fs ? a : b, callerEnd: 0 | 1 = fs ? 1 : 0, sk = key(sh);
      const L = lane.get(sk + '|' + (fs ? e.to : e.from)) ?? 0, n = Math.min(LANES, callers.get(sk)!.ids.size);
      const c = port(k, callerEnd), cl = toL(sh.side, c[0], c[1]), xl = toL(sh.side, ext[0], ext[2]);
      const laneV = edgeL(sh) - 1.2 - L * LANE_GAP, su = (L - (n - 1) / 2) * 0.45;
      pts = [cl, [cl[0], laneV], [xl[0] + su, laneV], [xl[0] + su, xl[1]]].flatMap(([u, v]) => fromL(sh.side, u, v));
      if (fs) pts = [pts[6], pts[7], pts[4], pts[5], pts[2], pts[3], pts[0], pts[1]];   // the service calls in (webhooks)
    } else {
      const pk = [e.from, e.to].sort().join('|'), nth = pairs.get(pk) ?? 0; pairs.set(pk, nth + 1);
      pts = routeOrth(port(k, 0), port(k, 1), ((k * 7) % 5 - 2) * 0.45 + nth * 0.5);
    }
    out.set(pts, k * 8);
  });
  return out;
}
