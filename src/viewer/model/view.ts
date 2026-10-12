// View model: filtering, folding groups into clusters, and the layered 3D layout. Pure (no React, no three.js).
import type { ArchEdge, ArchGraph, ArchNode, EdgeKind, NodeKind } from '../../shared/graph.ts';
import { TIER } from '../../shared/graph.ts';

export interface VNode {
  id: string; label: string; kind: NodeKind; tech?: string; platform?: string; group: string;
  confidence: number; tier: number; members?: string[]; src?: ArchNode;
}
export interface VEdge {
  id: string; from: string; to: string; kind: EdgeKind; protocol?: string; confidence: number;
  count: number; src: ArchEdge[];
}
export type Side = 'top' | 'bottom' | 'left' | 'right';
export interface Island {
  id: string; label: string; platform?: string; collapsed: boolean; size: number;
  x0: number; z0: number; x1: number; z1: number;
  /** Third-party row; `side` is the map side it sits on. */
  shelf?: { side: Side; category?: Category };
  subtitle: string;
  glyph: string;
}
/** One overview pipe for all connections between two groups. */
export interface Bundle {
  id: string;                      // 'bundle:<group a>|<group b>' (a < b)
  a: string; b: string;
  from: string; to: string;        // plug ids, oriented the way most calls go (webhook-only: toward us)
  edges: VEdge[]; count: number;
  kind: EdgeKind;
  webhook: boolean;                // every edge is the service calling us
}
export interface View {
  nodes: VNode[]; edges: VEdge[]; islands: Island[];
  bundles: Bundle[];
  /** `effective` is Platform when Service/Folder fall back on huge repos. */
  grouping: { mode: GroupBy; effective: GroupBy };
  /** Display names (shared prefixes trimmed, duplicates told apart). */
  labels: Map<string, string>;
  /** Edge id -> bundle id. */
  bundled: Map<string, string>;
  /** Plug ids where bundles end: positioned in `pos` but not nodes. */
  anchors: string[];
  pos: Map<string, [number, number, number]>;
  index: Map<string, number>;
  bounds: { x0: number; z0: number; x1: number; z1: number };
}
export interface Filters { hiddenKinds: Set<NodeKind>; showDeploy: boolean; minConfidence: number; collapsed: Set<string>; portrait?: boolean; hiddenGroups?: Set<string>; groupBy?: GroupBy }

const SX = 5.4;         // grid cell width (labels are wide)
const SZ = 3.8;
const TIER_GAP = 2.4;
const PAD = 1.8;        // island padding
const ISLAND_GAP = 4;
const LANE_GAP = 10;
const CHIP = 2.0;       // chip spacing on a shelf (labels show only on demand)
const SHELF_PAD = 1.1;
const SHELF_GAP = 3;
const SHELF_HEAD = 1.4; // extra room at the top of a shelf for its tab's subtitle

export { CATEGORY_LABEL, categoryOf, type Category, type GroupBy } from './grouping.ts';
import { assignGroups, CATEGORY_ORDER, THIRD_PARTY, type Category, type GroupBy, type GroupMeta } from './grouping.ts';

/** Short name for group subtitles ("Worker", "Rust API", "Postgres", "iOS"). */
export function shortName(n: { tech?: string; label: string; kind: NodeKind }): string {
  const t = `${n.tech ?? ''} ${n.label}`;
  const rules: [RegExp, string][] = [
    [/cloudflare worker|\bworkers?\b/i, 'Worker'], [/\bD1\b/, 'D1'], [/\bR2\b/, 'R2'], [/\bKV\b/, 'KV'],
    [/axum|actix|rocket|warp|\brust\b/i, 'Rust API'], [/express|fastify|nest|hono|koa/i, 'Node API'], [/fastapi|django|flask/i, 'Python API'],
    [/\bgin\b|\becho\b|\bgo\b/i, 'Go API'], [/rails/i, 'Rails'], [/postgres/i, 'Postgres'], [/mysql|mariadb/i, 'MySQL'], [/redis/i, 'Redis'],
    [/mongo/i, 'Mongo'], [/sqlite/i, 'SQLite'], [/swiftui|native ios/i, 'iOS'], [/web export|next\.?js|vite|\bweb\b/i, 'Web'],
    [/expo|react native/i, 'Expo'], [/android|kotlin/i, 'Android'], [/\bS3\b/, 'S3'],
  ];
  for (const [re, s] of rules) if (re.test(t)) return s;
  return n.kind === 'cluster' ? n.label : n.label.length <= 14 ? n.label : (n.tech ?? n.kind);
}
function subtitleOf(ns: VNode[], shelf: boolean) {
  const parts = shelf ? ns.map(n => n.src?.label ?? n.label) : [...new Set(ns.map(shortName))];
  const s = parts.join(shelf ? ', ' : ' \u00b7 ');
  return s.length > 40 ? s.slice(0, 39).replace(/[\s,·]+$/, '') + '\u2026' : s;
}
function glyphOf(id: string, platform: string | undefined, ns: VNode[], category?: Category, role?: GroupMeta['role']) {
  if (category) return category;
  if (role === 'folder') return 'folder';
  if (role === 'shared') return 'data';
  if (role === 'ci') return 'box';
  const p = (platform ?? '').toLowerCase();
  for (const k of ['cloudflare', 'railway', 'vercel', 'fly', 'kubernetes', 'docker', 'aws', 'gcp', 'azure', 'netlify', 'render', 'heroku']) if (p.includes(k)) return k;
  if (id === 'clients' || ns.every(n => n.kind === 'client')) return 'clients';
  if (ns.every(n => n.kind === 'edge')) return 'edge';
  if (ns.every(n => n.kind === 'external')) return 'data';
  return 'box';
}

export function defaultCollapsed(g: ArchGraph, mode: GroupBy = 'service'): Set<string> {
  // big graphs start with their large groups folded so they stay readable
  if (g.nodes.length <= 500) return new Set();
  const counts = new Map<string, number>(), of = assignGroups(g, mode).of;
  for (const n of g.nodes) { const id = of.get(n.id) ?? ''; counts.set(id, (counts.get(id) ?? 0) + 1); }
  return new Set([...counts].filter(([, c]) => c > 24).map(([id]) => id));
}

export function buildView(g: ArchGraph, f: Filters): View {
  const vis = g.nodes.filter(n => !f.hiddenKinds.has(n.kind) && (f.showDeploy || n.kind !== 'pipeline'));
  const owner = new Map<string, string>();
  const nodes: VNode[] = [];
  const clusters = new Map<string, VNode>();
  const grouping = assignGroups(g, f.groupBy ?? 'service');
  const groupLabel = grouping.meta;
  const category = new Map<string, Category>([...grouping.meta.values()].filter(m => m.category).map(m => [m.id, m.category!]));
  const groupOf = (n: ArchNode) => grouping.of.get(n.id) ?? 'app';
  // Layout always uses the fully expanded graph (`full`) so folding never moves anything; a folded group is one cluster.
  const folded = (gid: string) => f.collapsed.has(gid) || (gid.startsWith(THIRD_PARTY + ':') && f.collapsed.has(THIRD_PARTY));
  const full: VNode[] = [];
  for (const n of vis) {
    const gid = groupOf(n);
    if (f.hiddenGroups?.has(gid)) continue;
    full.push({ id: n.id, label: n.label, kind: n.kind, tech: n.tech, platform: n.platform, group: gid, confidence: n.confidence, tier: TIER[n.kind], src: n });
    if (folded(gid)) {
      let c = clusters.get(gid);
      if (!c) {
        const gg = groupLabel.get(gid);
        c = { id: 'cluster:' + gid, label: gg?.label ?? gid, kind: 'cluster', platform: gg?.platform, group: gid, confidence: 1, tier: 0, members: [] };
        clusters.set(gid, c); nodes.push(c);
      }
      c.members!.push(n.id); c.tier += TIER[n.kind];
      owner.set(n.id, c.id);
    } else {
      nodes.push(full[full.length - 1]);
      owner.set(n.id, n.id);
    }
  }
  for (const c of clusters.values()) c.tier = Math.round(c.tier / c.members!.length);
  trimSharedPrefix(full);
  disambiguate(full);

  // `edges` point at clusters (drawn); `ledges` join real nodes (laid out)
  const aggregate = (own: (id: string) => string | undefined) => {
    const em = new Map<string, VEdge>();
    for (const e of g.edges) {
      if (!f.showDeploy && e.kind === 'deploy') continue;
      if (e.confidence < f.minConfidence) continue;
      const a = own(e.from), b = own(e.to);
      if (!a || !b || a === b) continue;
      const key = `${a}|${b}|${e.kind}`;
      const cur = em.get(key);
      if (cur) { cur.count++; cur.src.push(e); cur.confidence = Math.max(cur.confidence, e.confidence); }
      else em.set(key, { id: key, from: a, to: b, kind: e.kind, protocol: e.protocol, confidence: e.confidence, count: 1, src: [e] });
    }
    return [...em.values()];
  };
  const edges = aggregate(id => owner.get(id));
  const nodeIndex = new Map(nodes.map((n, i) => [n.id, i]));
  const visible = new Set(full.map(n => n.id)), ledges = aggregate(id => (visible.has(id) ? id : undefined));

  const byGroup = new Map<string, VNode[]>();
  for (const n of full) (byGroup.get(n.group) ?? byGroup.set(n.group, []).get(n.group)!).push(n);
  const deg = new Map<string, number>();
  for (const e of ledges) { deg.set(e.from, (deg.get(e.from) ?? 0) + 1); deg.set(e.to, (deg.get(e.to) ?? 0) + 1); }

  interface Isl { id: string; nodes: VNode[]; cols: { tier: number; nodes: VNode[]; c: number; r: number }[]; w: number; d: number; meanTier: number; x: number; z: number }
  const isls: Isl[] = [];
  for (const [gid, ns] of byGroup) {
    const tiers = new Map<number, VNode[]>();
    for (const n of ns) (tiers.get(n.tier) ?? tiers.set(n.tier, []).get(n.tier)!).push(n);
    const cols = [...tiers.entries()].sort((a, b) => a[0] - b[0]).map(([tier, list]) => {
      list.sort((a, b) => (deg.get(b.id) ?? 0) - (deg.get(a.id) ?? 0) || a.label.localeCompare(b.label));
      const maxRows = Math.max(3, Math.ceil(Math.sqrt(list.length) * 1.15));
      const c = Math.ceil(list.length / maxRows), r = Math.ceil(list.length / c);
      return { tier, nodes: list, c, r };
    });
    const w = cols.reduce((s, c) => s + c.c * SX, 0) + (cols.length - 1) * TIER_GAP + PAD * 2;
    const d = Math.max(...cols.map(c => c.r)) * SZ + PAD * 2;
    const meanTier = ns.reduce((s, n) => s + n.tier, 0) / ns.length;
    isls.push({ id: gid, nodes: ns, cols, w, d, meanTier, x: 0, z: 0 });
  }

  // all-third-party groups become shelves (see placeShelves)
  const isShelf = (i: Isl) => i.nodes.every(n => n.kind === 'external');
  const shelves = isls.some(i => !isShelf(i)) ? isls.filter(isShelf) : [];
  const shelfSet = new Set(shelves);
  const sideOf = new Map<Isl, Side>();
  const main = isls.filter(i => !shelfSet.has(i));
  const rank = placeColumns(main, ledges);
  const lanes = new Map<number, Isl[]>();
  for (const i of main) (lanes.get(rank.get(i)!) ?? lanes.set(rank.get(i)!, []).get(rank.get(i)!)!).push(i);
  const laneKeys = [...lanes.keys()].sort((a, b) => a - b);
  // split tall lanes so the map fits the roughly square free area between the panels
  const ASPECT = 1.0;
  const L = laneKeys.map(k => {
    const list = lanes.get(k)!.sort((a, b) => b.nodes.length - a.nodes.length || a.id.localeCompare(b.id));
    return { list, D: list.reduce((s, i) => s + i.d + ISLAND_GAP, 0), W: Math.max(...list.map(i => i.w)), k: 1 };
  });
  const dims = () => ({ w: L.reduce((s, l) => s + l.k * (l.W + LANE_GAP), 0), d: Math.max(...L.map(l => l.D / l.k)) });
  for (let it = 0; it < 400; it++) {
    const { w, d } = dims();
    if (d * ASPECT <= w) break;
    const tallest = L.reduce((m, l) => (l.D / l.k > m.D / m.k ? l : m));
    if (tallest.k >= tallest.list.length) break;
    tallest.k++;
  }
  const subLanes: Isl[][] = [];
  for (const l of L) {
    const target = l.D / l.k;
    let cur: Isl[] = [], depth = 0;
    for (const i of l.list) {
      if (cur.length && depth + i.d / 2 > target) { subLanes.push(cur); cur = []; depth = 0; }
      cur.push(i); depth += i.d + ISLAND_GAP;
    }
    if (cur.length) subLanes.push(cur);
  }
  const local = new Map<string, [number, number]>();
  const placeLocal = (i: Isl) => {
    let x = -i.w / 2 + PAD;
    for (const col of i.cols) {
      const colD = col.r * SZ;
      col.nodes.forEach((n, k) => {
        const cx = k % col.c, rz = Math.floor(k / col.c);
        local.set(n.id, [x + cx * SX + SX / 2, -colD / 2 + rz * SZ + SZ / 2]);
      });
      x += col.c * SX + TIER_GAP;
    }
  };
  isls.forEach(placeLocal);
  const placeLanes = () => {
    let x = 0;
    for (const lane of subLanes) {
      const w = Math.max(...lane.map(i => i.w));
      const depth = lane.reduce((s, i) => s + i.d, 0) + ISLAND_GAP * (lane.length - 1);
      let z = -depth / 2;
      for (const i of lane) { i.x = x + w / 2; i.z = z + i.d / 2; z += i.d + ISLAND_GAP; }
      x += w + LANE_GAP;
    }
  };
  // one shelf per third-party category, at the free spot outside the map that keeps its farthest caller closest
  const placeShelves = () => {
    if (!shelves.length) return;
    const rest = isls.filter(i => !shelfSet.has(i));
    const X0 = Math.min(...rest.map(i => i.x - i.w / 2)), X1 = Math.max(...rest.map(i => i.x + i.w / 2));
    const Z0 = Math.min(...rest.map(i => i.z - i.d / 2)), Z1 = Math.max(...rest.map(i => i.z + i.d / 2));
    const callers = (i: Isl) => [...new Set(i.nodes.flatMap(n => (nbrs.get(n.id) ?? []).filter(m => !shelfSet.has(islOf.get(m)!))))].map(m => world(m, islOf.get(m)!));
    // a shelf's name may be wider than its chips: reserve room for it
    const nameW = (i: Isl) => 2 + 0.85 * ((groupLabel.get(i.id)?.label ?? i.id).length + 3);
    const span = (i: Isl, x: number): [number, number] => [x - i.w / 2, x - i.w / 2 + Math.max(i.w, nameW(i))];
    const placed: [Isl, number, number][] = [];
    const free = (i: Isl, x: number, z: number) => placed.every(([o, ox, oz]) => {
      const [a0, a1] = span(i, x), [b0, b1] = span(o, ox);
      return a1 + 1 <= b0 || b1 + 1 <= a0 || Math.abs(oz - z) >= (o.d + i.d) / 2 + 1;
    });
    for (const i of [...shelves].sort((a, b) => callers(b).length - callers(a).length || b.nodes.length - a.nodes.length)) {
      const cs = callers(i), cols = Math.min(i.nodes.length, 10), rows = Math.ceil(i.nodes.length / cols);
      i.w = cols * CHIP + SHELF_PAD * 2; i.d = rows * CHIP + SHELF_PAD * 2 + SHELF_HEAD;
      const bx = cs.length ? cs.reduce((s, c) => s + c[0], 0) / cs.length : (X0 + X1) / 2, bz = cs.length ? cs.reduce((s, c) => s + c[1], 0) / cs.length : Z1;
      const nearest = ([['bottom', Z1 - bz], ['top', bz - Z0], ['right', X1 - bx], ['left', bx - X0]] as [Side, number][]).reduce((m, x) => (x[1] < m[1] - 1e-6 ? x : m))[0];
      const score = (x: number, z: number, side: Side) => {
        const ds = cs.map(c => Math.hypot(c[0] - x, c[1] - z)), max = ds.length ? Math.max(...ds) : 0, mean = ds.length ? ds.reduce((a, b) => a + b, 0) / ds.length : 0;
        return max + 0.25 * mean + (side === nearest ? 0 : 2) + Math.hypot(x - bx, z - bz) * 0.02;
      };
      let best: [number, number, Side, number] | null = null;
      for (let row = 0; row < 4 && !best; row++) {
        const out = SHELF_GAP + row * (CHIP * 2 + SHELF_PAD * 2 + 1.5);
        const cands: [number, number, Side][] = [];
        for (let x = X0 + i.w / 2; x <= X1 - i.w / 2 + 1e-6; x += 1) cands.push([x, Z1 + out + i.d / 2, 'bottom'], [x, Z0 - out - i.d / 2, 'top']);
        for (let z = Z0 + i.d / 2; z <= Z1 - i.d / 2 + 1e-6; z += 1) cands.push([X1 + out + i.w / 2, z, 'right'], [X0 - out - i.w / 2, z, 'left']);
        if (!cands.length) cands.push([bx, Z1 + out + i.d / 2, 'bottom']);
        for (const [x, z, side] of cands) {
          if (!free(i, x, z)) continue;
          const sc = score(x, z, side);
          if (!best || sc < best[3]) best = [x, z, side, sc];
        }
      }
      const [x, z, side] = best ?? [bx, Z1 + SHELF_GAP + i.d / 2, 'bottom' as Side];
      i.x = x; i.z = z; sideOf.set(i, side); placed.push([i, x, z]);
      const horiz = side === 'top' || side === 'bottom';
      const key = new Map(i.nodes.map(n => {
        const c = (nbrs.get(n.id) ?? []).filter(m => !shelfSet.has(islOf.get(m)!)).map(m => world(m, islOf.get(m)!)[horiz ? 0 : 1]);
        return [n.id, c.length ? c.reduce((a, b) => a + b, 0) / c.length : 0] as const;
      }));
      [...i.nodes].sort((a, b) => key.get(a.id)! - key.get(b.id)! || a.label.localeCompare(b.label))
        .forEach((n, k) => local.set(n.id, [-i.w / 2 + SHELF_PAD + (k % cols) * CHIP + CHIP / 2, -i.d / 2 + SHELF_PAD + SHELF_HEAD + Math.floor(k / cols) * CHIP + CHIP / 2]));
    }
  };
  placeLanes();
  const world = (id: string, isl: Isl) => { const l = local.get(id)!; return [isl.x + l[0], isl.z + l[1]] as [number, number]; };
  const islOf = new Map<string, Isl>(); for (const i of isls) for (const n of i.nodes) islOf.set(n.id, i);
  const nbrs = new Map<string, string[]>();
  for (const e of ledges) { (nbrs.get(e.from) ?? nbrs.set(e.from, []).get(e.from)!).push(e.to); (nbrs.get(e.to) ?? nbrs.set(e.to, []).get(e.to)!).push(e.from); }
  const zOf = (id: string) => world(id, islOf.get(id)!)[1];
  placeShelves();

  // two barycenter sweeps: order islands in lanes and nodes in columns by where their neighbours are
  for (let sweep = 0; sweep < 2; sweep++) {
    for (const lane of subLanes) {
      const bc = new Map(lane.map(i => {
        const zs = i.nodes.flatMap(n => (nbrs.get(n.id) ?? []).filter(m => islOf.get(m) !== i && !shelfSet.has(islOf.get(m)!)).map(zOf));
        return [i, zs.length ? zs.reduce((a, b) => a + b, 0) / zs.length : i.z] as const;
      }));
      lane.sort((a, b) => bc.get(a)! - bc.get(b)!);
    }
    placeLanes();
    for (const i of isls) {
      for (const col of i.cols) {
        if (col.nodes.length < 2) continue;
        const bc = new Map(col.nodes.map(n => { const zs = (nbrs.get(n.id) ?? []).filter(m => !shelfSet.has(islOf.get(m)!)).map(zOf); return [n.id, zs.length ? zs.reduce((a, b) => a + b, 0) / zs.length : 0]; }));
        col.nodes.sort((a, b) => bc.get(a.id)! - bc.get(b.id)!);
      }
      if (!shelves.includes(i)) placeLocal(i);
    }
    placeShelves();
  }

  const pos = new Map<string, [number, number, number]>();
  const islById = new Map(isls.map(i => [i.id, i]));
  for (const c of clusters.values()) islOf.set(c.id, islById.get(c.group)!);
  for (const n of nodes) {
    if (n.kind === 'cluster') { const i = islOf.get(n.id)!; pos.set(n.id, [i.x, 1.6, i.z]); }
    else { const [x, z] = world(n.id, islOf.get(n.id)!); pos.set(n.id, [x, 1.05, z]); }
  }

  // bundles: one pipe per group pair (edges inside a group stay as they are)
  const bundleMap = new Map<string, Bundle & { fwd: number }>(), bundled = new Map<string, string>();
  for (const e of edges) {
    const ia = islOf.get(e.from)!, ib = islOf.get(e.to)!;
    if (ia === ib) continue;
    const [A, B] = ia.id < ib.id ? [ia, ib] : [ib, ia], id = `bundle:${A.id}|${B.id}`;
    let b = bundleMap.get(id);
    if (!b) bundleMap.set(id, b = { id, a: A.id, b: B.id, from: `plug:${id}:a`, to: `plug:${id}:b`, edges: [], count: 0, kind: e.kind, webhook: true, fwd: 0 });
    b.edges.push(e); b.count += e.count; bundled.set(e.id, id);
    b.fwd += (ia === A ? 1 : -1) * e.count;
    if (!(e.kind === 'async' && nodes[nodeIndex.get(e.from)!]?.kind === 'external')) b.webhook = false;
  }
  for (const b of bundleMap.values()) {
    const by = new Map<EdgeKind, number>();
    for (const e of b.edges) by.set(e.kind, (by.get(e.kind) ?? 0) + e.count);
    b.kind = b.webhook ? 'async' : [...by].sort((x, y) => y[1] - x[1] || (x[0] === 'sync' ? -1 : 1))[0][0];
    if (b.fwd < 0) [b.from, b.to] = [b.to, b.from];
  }

  // a folded group shrinks around its center; nothing else moves
  const FOLD_W = 9.4, FOLD_D = 7.4;
  const islands: Island[] = isls.map(i => {
    const gg = groupLabel.get(i.id), side = sideOf.get(i), fold = folded(i.id);
    const w = fold ? Math.min(i.w, FOLD_W) : i.w, d = fold ? Math.min(i.d, FOLD_D) : i.d;
    return { id: i.id, label: gg?.label ?? i.id, platform: gg?.platform, collapsed: fold, size: i.nodes.length,
      x0: i.x - w / 2, z0: i.z - d / 2, x1: i.x + w / 2, z1: i.z + d / 2,
      shelf: side ? { side, category: category.get(i.id) } : undefined,
      subtitle: subtitleOf(i.nodes, !!side), glyph: glyphOf(i.id, gg?.platform, i.nodes, category.get(i.id) ?? (side ? 'data' : undefined), gg?.role) };
  });
  // portrait: flow top to bottom (transpose x and z)
  if (f.portrait) {
    const T: Record<Side, Side> = { top: 'left', left: 'top', bottom: 'right', right: 'bottom' };
    for (const [id, q] of pos) pos.set(id, [q[2], q[1], q[0]]);
    for (const i of islands) { const { x0, z0, x1, z1 } = i; Object.assign(i, { x0: z0, z0: x0, x1: z1, z1: x1 }); if (i.shelf) i.shelf.side = T[i.shelf.side]; }
  }
  // bounds of the expanded layout, so folding or unfolding never changes the framing
  const t = (x: number, z: number) => (f.portrait ? [z, x] : [x, z]);
  const bounds = isls.reduce((b, i) => {
    const [ax, az] = t(i.x - i.w / 2, i.z - i.d / 2), [bx, bz] = t(i.x + i.w / 2, i.z + i.d / 2);
    return { x0: Math.min(b.x0, ax, bx), z0: Math.min(b.z0, az, bz), x1: Math.max(b.x1, ax, bx), z1: Math.max(b.z1, az, bz) };
  }, { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity });
  if (!islands.length) Object.assign(bounds, { x0: -10, z0: -10, x1: 10, z1: 10 });
  // plugs sit on the slab border facing the other group (after any portrait transpose)
  const islandById = new Map(islands.map(i => [i.id, i])), anchors: string[] = [];
  const port = (i: Island, tx: number, tz: number): [number, number, number] => {
    const cx = (i.x0 + i.x1) / 2, cz = (i.z0 + i.z1) / 2, dx = tx - cx, dz = tz - cz;
    const t = Math.min(Math.abs(dx) > 1e-6 ? Math.max(0, (i.x1 - i.x0) / 2 - 0.6) / Math.abs(dx) : 1e9, Math.abs(dz) > 1e-6 ? Math.max(0, (i.z1 - i.z0) / 2 - 0.6) / Math.abs(dz) : 1e9);
    return [cx + dx * Math.min(1, t), 1.05, cz + dz * Math.min(1, t)];
  };
  for (const b of bundleMap.values()) {
    const A = islandById.get(b.a)!, B = islandById.get(b.b)!;
    pos.set(`plug:${b.id}:a`, port(A, (B.x0 + B.x1) / 2, (B.z0 + B.z1) / 2)); pos.set(`plug:${b.id}:b`, port(B, (A.x0 + A.x1) / 2, (A.z0 + A.z1) / 2));
    anchors.push(`plug:${b.id}:a`, `plug:${b.id}:b`);
  }
  const bundles = [...bundleMap.values()].map(({ fwd, ...b }) => { void fwd; return b; });
  return { nodes, edges, islands, bundles, bundled, grouping: { mode: grouping.mode, effective: grouping.effective }, labels: new Map(full.map(n => [n.id, n.label])), anchors, pos, index: new Map(nodes.map((n, i) => [n.id, i])), bounds };
}

/** Drop a label prefix every group member shares ("Acme · Expo app"): the group tab already says it. */
function trimSharedPrefix(nodes: VNode[]) {
  const byGroup = new Map<string, VNode[]>();
  for (const n of nodes) (byGroup.get(n.group) ?? byGroup.set(n.group, []).get(n.group)!).push(n);
  for (const ns of byGroup.values()) {
    if (ns.length < 2) continue;
    const first = ns[0].label.split(' \u00b7 ');
    if (first.length < 2) continue;
    let k = 0;
    while (k < first.length - 1 && ns.every(n => { const p = n.label.split(' \u00b7 '); return p.length > k + 1 && p[k] === first[k]; })) k++;
    if (k) for (const n of ns) n.label = n.label.split(' \u00b7 ').slice(k).join(' \u00b7 ');
  }
}

/** Tell same-named components apart by the shortest differing folder segment. */
function disambiguate(nodes: VNode[]) {
  const byLabel = new Map<string, VNode[]>();
  for (const n of nodes) if (n.kind !== 'cluster') (byLabel.get(n.label) ?? byLabel.set(n.label, []).get(n.label)!).push(n);
  for (const dups of byLabel.values()) {
    if (dups.length < 2) continue;
    const segs = dups.map(n => (n.src?.dir && n.src.dir !== '.' ? n.src.dir : n.id.replace(/^[a-z]+:/, '')).split(/[\/]/).filter(Boolean));
    dups.forEach((n, k) => {
      const mine = segs[k];
      let tag = mine.find((s, i) => segs.every((o, j) => j === k || o[i] !== s));
      tag ??= mine.find(s => segs.every((o, j) => j === k || !o.includes(s))) ?? mine.at(-1) ?? n.id;
      n.label = `${n.label} \u00b7 ${tag}/`;
    });
  }
}

/**
 * Greedy column placement for groups: a group may move one column left or right when that lowers the cost.
 * Cost per connection is column distance times calls (same column 1.2, backwards 1.6x), plus a penalty for overtall
 * columns. Empty columns are closed up, which is where most of the saving comes from.
 */
export function placeColumns<I extends { nodes: VNode[]; meanTier: number; d: number }>(isls: I[], edges: VEdge[]): Map<I, number> {
  const idx = new Map<string, number>(); isls.forEach((i, k) => i.nodes.forEach(n => idx.set(n.id, k)));
  const w = new Map<string, number>();
  for (const e of edges) {
    const a = idx.get(e.from), b = idx.get(e.to); if (a === undefined || b === undefined || a === b) continue;
    const key = a + '>' + b; w.set(key, (w.get(key) ?? 0) + e.count);
  }
  const pairs = [...w].map(([k, v]) => { const [a, b] = k.split('>').map(Number); return { a, b, v }; });
  const tiers = [...new Set(isls.map(i => Math.round(i.meanTier * 2) / 2))].sort((x, y) => x - y);
  const r = isls.map(i => tiers.indexOf(Math.round(i.meanTier * 2) / 2));
  const totalD = isls.reduce((s, i) => s + i.d + ISLAND_GAP, 0);
  const cost = (rr: number[]) => {
    const used = [...new Set(rr)].sort((x, y) => x - y), dense = new Map(used.map((v, k) => [v, k]));
    let c = 0;
    for (const p of pairs) { const d = dense.get(rr[p.b])! - dense.get(rr[p.a])!; c += p.v * (d > 0 ? d : d === 0 ? 1.2 : 1.6 * -d); }
    const load = new Map<number, number>(); rr.forEach((v, k) => load.set(v, (load.get(v) ?? 0) + isls[k].d + ISLAND_GAP));
    const fair = totalD / Math.max(1, Math.min(used.length, 4));
    for (const L of load.values()) if (L > 1.15 * fair) c += 0.08 * (L - 1.15 * fair);
    return c;
  };
  if (isls.length < 3 || pairs.length === 0) return new Map(isls.map((i, k) => [i, r[k]]));
  const order = isls.map((_, k) => k).sort((x, y) => isls[y].nodes.length - isls[x].nodes.length);
  let best = cost(r);
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (const k of order) {
      for (const cand of [r[k] - 1, r[k] + 1]) {
        if (cand < 0) continue;
        const prev = r[k]; r[k] = cand;
        const c = cost(r);
        if (c < best - 1e-6) { best = c; moved = true; } else r[k] = prev;
      }
    }
    if (!moved) break;
  }
  const used = [...new Set(r)].sort((x, y) => x - y);
  return new Map(isls.map((i, k) => [i, used.indexOf(r[k])]));
}

/** Shortest path from a to b: follow call direction first, fall back to ignoring direction. */
export function findPath(v: View, a: string, b: string): string[] | null {
  const run = (directed: boolean) => {
    const adj = new Map<string, string[]>();
    for (const e of v.edges) {
      (adj.get(e.from) ?? adj.set(e.from, []).get(e.from)!).push(e.to);
      if (!directed) (adj.get(e.to) ?? adj.set(e.to, []).get(e.to)!).push(e.from);
    }
    const prev = new Map<string, string>([[a, '']]); const q = [a];
    while (q.length) {
      const x = q.shift()!; if (x === b) break;
      for (const y of adj.get(x) ?? []) if (!prev.has(y)) { prev.set(y, x); q.push(y); }
    }
    if (!prev.has(b)) return null;
    const path = [b]; while (path[0] !== a) path.unshift(prev.get(path[0])!);
    return path;
  };
  return run(true) ?? run(false);
}

/** Which display node holds this graph node (itself, or its cluster). */
export function displayIdOf(v: View, id: string): string | undefined {
  if (v.index.has(id)) return id;
  return v.nodes.find(n => n.members?.includes(id))?.id;
}

/** For routing: shelf node or anchor -> its shelf side and the border coordinate facing the map. */
export function shelfSides(v: View): Map<string, { side: Side; edge: number }> {
  const m = new Map<string, { side: Side; edge: number }>();
  for (const i of v.islands) {
    if (!i.shelf) continue;
    const side = i.shelf.side, edge = side === 'bottom' ? i.z0 : side === 'top' ? i.z1 : side === 'right' ? i.x0 : i.x1, sh = { side, edge };
    m.set('shelf:' + i.id, sh);
    for (const n of v.nodes) if (n.group === i.id) m.set(n.id, sh);
  }
  return m;
}

/** A group as the outline lists it (map grouping, no layout). */
export interface GroupInfo { id: string; label: string; platform?: string; shelf: boolean; category?: Category; members: ArchNode[] }
export function groupsOf(g: ArchGraph, mode: GroupBy = 'service'): GroupInfo[] {
  const nodes = g.nodes.filter(n => n.kind !== 'pipeline');
  const grouping = assignGroups(g, mode);
  const out = new Map<string, GroupInfo>();
  for (const n of nodes) {
    const id = grouping.of.get(n.id) ?? 'app', m = grouping.meta.get(id);
    let gi = out.get(id);
    if (!gi) out.set(id, gi = { id, label: m?.label ?? id, platform: m?.platform, shelf: false, category: m?.category, members: [] });
    gi.members.push(n);
  }
  const list = [...out.values()];
  const anyPlatform = list.some(x => !x.members.every(n => n.kind === 'external'));
  for (const x of list) x.shelf = anyPlatform && x.members.every(n => n.kind === 'external');
  const tier = (x: GroupInfo) => x.members.reduce((s, n) => s + TIER[n.kind], 0) / x.members.length;
  return list.sort((a, b) => Number(a.shelf) - Number(b.shelf)
    || (a.shelf ? CATEGORY_ORDER.indexOf(a.category ?? 'data') - CATEGORY_ORDER.indexOf(b.category ?? 'data') : tier(a) - tier(b))
    || a.label.localeCompare(b.label));
}
