// Looks: everything that decides how the map is drawn. The scene reads only the current LookDef, so a look is data.
import type { EdgeKind, NodeKind } from '../../shared/graph.ts';
import { BAUHAUS_SHAPES, CLAY_LABEL_Y, CLAY_SHAPES, type ShapeSet } from '../scene/shapes.ts';
import { useUI } from './store.ts';

export type Look = 'clay' | 'minimal' | 'bauhaus';
/** Look picker hidden: only Clay is offered (Minimal and Bauhaus stay reachable via ?look= for testing). */
export const SHOW_LOOKS = false;
export type Scheme = 'light' | 'dark';
export const LOOKS: Look[] = ['clay', 'minimal', 'bauhaus'];
export const DEFAULT_LOOK: Look = 'clay';
export const isLook = (x: unknown): x is Look => typeof x === 'string' && (LOOKS as string[]).includes(x);

export interface NodeInfo {
  kind: NodeKind;
  deg: number;
  /** sqrt(degree / max degree); 0 for third parties. */
  imp: number;
  /** A hub: 6+ connections and not a third party. */
  major: boolean;
  /** Third party that calls us (webhooks). */
  hook: boolean;
  /** Fill of the island underneath (Bauhaus contrasts against it). */
  under: string;
}
/** round = only domains/CDNs; shelf = a row of third-party services beside its callers. */
export type IslandRole = 'block' | 'round' | 'shelf';
export interface IslandBox { id: string; platform?: string; x0: number; z0: number; x1: number; z1: number; shelf?: { side: 'top' | 'bottom' | 'left' | 'right'; category?: string } }

export interface LookColors {
  bg: string; floor: string;
  label: string;
  /** 0..1: how far unfocused things fade toward the background. */
  dimMix: number;
  kinds: Record<NodeKind, string>;
  /** sync = request, data = data access, async = webhook/event, deploy = CI/CD. */
  edges: Record<EdgeKind, string>;
  /** Tube color when it differs from the flow color (Clay's pale tubes). */
  edgeBody?: Record<EdgeKind, string>;
}
export interface LookCamera {
  kind: 'ortho-iso' | 'ortho-top' | 'persp';
  /** Degrees. */
  pitch: number; yaw: number;
  fov?: number;
}
export interface LookDef {
  id: Look; label: string; key: string;
  hud: 'light' | 'dark';
  colors: LookColors;
  camera: LookCamera;
  lit: boolean; shadows: boolean;
  floor: 'clay' | 'dots' | 'paper';
  islands: 'slab' | 'dashed' | 'flat';
  nodes: 'solid' | 'dots' | 'flat';
  shapes: ShapeSet;
  shapeOf(n: NodeInfo): string;
  /** Uniform scale of a node (Clay, Bauhaus) or the dot radius (Minimal). */
  size(n: NodeInfo): number;
  color(n: NodeInfo): string;
  /** Node base height, connection end height; arcs rise lift0 + liftK * length. */
  nodeY: number; edgeY: number; lift0: number; liftK: number;
  edgeStyle: 'arc' | 'orthogonal';
  /** Tube radius for arcs (0 = hairline). */
  edgeWidth: number;
  flow: 'beads' | 'comets' | 'squares';
  islandFill(i: IslandBox, role: IslandRole, order: number): string;
  tabFill(i: IslandBox, role: IslandRole, order: number): string;
  /** Node label offset from its base for size s: [dy, dz]. */
  labelAt(n: NodeInfo, s: number): [number, number];
  islandLabelAt(i: IslandBox, role: IslandRole): [number, number, number];
  labelClass: string;
  /** Folder tabs on the slab corner (Bauhaus uses poster titles instead). */
  tabs: boolean;
  /** Group names lettered onto the slab, shown when zoomed out or in 2D. */
  lettering: boolean;
}

const INK = '#141414', PAPER = '#f6f3ea', RED = '#d6372a', BLUE = '#1d4ea3', YELLOW = '#f1b409';
const hash = (s: string) => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

const CLAY_PLATFORM: Record<string, string> = { Cloudflare: '#f4c5a5', Railway: '#cebef3', Vercel: '#d4d6e2', AWS: '#f7d2a6', 'AWS Lambda': '#f7d2a6', GCP: '#bcd3f5', Kubernetes: '#c4cff5', 'Fly.io': '#d6c6f5', Render: '#bfe9dc', Netlify: '#bfe9e4' };
const CLAY_SPARE = ['#b8e6d2', '#f3c1d6', '#c9e4f5', '#f0d6b8', '#d8d0f0', '#e2ecb8'];
const SHELF_FILL = '#e4e5ee', SHELF_TAB = '#5b6080';      // third-party shelves are one neutral family
/** Slab color made saturated and dark enough for white text (#bccdf6 -> #4a68cc); shelves share one slate tab. */
export function tabColor(fill: string, shelf = false) {
  if (shelf || fill.toLowerCase() === SHELF_FILL) return SHELF_TAB;
  const n = parseInt(fill.slice(1), 16), r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  let h = 0; const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (l < 0.3) return fill;                                                    // already dark (Bauhaus ink)
  const S = Math.min(0.75, Math.max(0.45, sat * 0.85)), L = h > 30 && h < 75 ? 0.41 : 0.52;   // yellows need to go darker for contrast
  const k = (m: number) => { const kk = (m + h / 30) % 12, a = S * Math.min(L, 1 - L); return Math.round((L - a * Math.max(-1, Math.min(kk - 3, 9 - kk, 1))) * 255); };
  return '#' + [k(0), k(8), k(4)].map(v => v.toString(16).padStart(2, '0')).join('');
}
/** A group's pastel by platform, role or third-party category. */
export function groupColor(i: IslandBox, role: IslandRole) {
  if (role === 'shelf') return SHELF_FILL;
  if (role === 'round') return '#f2dca0';
  if (i.id === 'clients') return '#bccdf6';
  return CLAY_PLATFORM[i.platform ?? ''] ?? CLAY_SPARE[hash(i.id) % CLAY_SPARE.length];
}

export const LOOK_DEFS: Record<Look, LookDef> = {
  clay: {
    id: 'clay', label: 'Clay', key: 'c', hud: 'light',
    colors: {
      bg: '#dcdde8', floor: '#dcdde8', label: '#3b3554', dimMix: 0.7,
      kinds: { client: '#5b7fe0', edge: '#e8a93a', function: '#ef7f4c', service: '#7d5ad8', worker: '#9479e0', database: '#2fb58b', cache: '#d9558f',
        queue: '#e08a4f', storage: '#2fb58b', external: '#8a91a8', pipeline: '#8a91a8', cluster: '#7d5ad8' },
      edges: { sync: '#7d5ad8', data: '#1f9a73', async: '#d9558f', deploy: '#8a91a8' },
      edgeBody: { sync: '#f2f0fb', data: '#9fe3c6', async: '#f6a6c9', deploy: '#e4e5ee' },
    },
    camera: { kind: 'ortho-iso', pitch: 33.3, yaw: 43.6 },
    lit: true, shadows: true, floor: 'clay', islands: 'slab', nodes: 'solid',
    shapes: CLAY_SHAPES, shapeOf: n => n.kind,
    size: n => n.kind === 'external' ? 0.8 : n.kind === 'cluster' ? 1 : 0.85 + 0.75 * n.imp,
    color: n => LOOK_DEFS.clay.colors.kinds[n.kind],
    nodeY: 0.9, edgeY: 1.6, lift0: 1.4, liftK: 0.13,
    edgeStyle: 'arc', edgeWidth: 0.11, flow: 'beads',
    islandFill: (i, role) => groupColor(i, role),
    tabFill: (i, role) => tabColor(groupColor(i, role), role === 'shelf'),
    labelAt: (n, s) => [(CLAY_LABEL_Y[n.kind] ?? 1.7) * s, 0],
    islandLabelAt: i => [i.x0 + 1.2, 0.95, i.z1 + 0.2],
    labelClass: 'look-clay', tabs: true, lettering: true,
  },
  minimal: {
    id: 'minimal', label: 'Minimal', key: 'm', hud: 'dark',
    colors: {
      bg: '#06070a', floor: '#ffffff', label: '#e1e8ff', dimMix: 0.85,
      kinds: { client: '#9ec5ff', edge: '#ffd98a', function: '#7ef0ff', service: '#c9b0ff', worker: '#c9b0ff', database: '#7dffc4', cache: '#ff9ad5',
        queue: '#ffd98a', storage: '#7dffc4', external: '#9aa0ad', pipeline: '#9aa0ad', cluster: '#c9b0ff' },
      edges: { sync: '#bfe3ff', data: '#7dffc4', async: '#ff9ad5', deploy: '#5a5f6b' },
    },
    camera: { kind: 'persp', pitch: 38, yaw: 0, fov: 32 },
    lit: false, shadows: false, floor: 'dots', islands: 'dashed', nodes: 'dots',
    shapes: {}, shapeOf: () => 'dot',
    size: n => n.kind === 'external' ? 0.13 : n.kind === 'cluster' ? 0.5 : 0.17 + 0.32 * n.imp,
    color: n => LOOK_DEFS.minimal.colors.kinds[n.kind],
    nodeY: 0.9, edgeY: 0.9, lift0: 1, liftK: 0.14,
    edgeStyle: 'arc', edgeWidth: 0, flow: 'comets',
    islandFill: (i, role) => groupColor(i, role),
    tabFill: (i, role) => tabColor(groupColor(i, role), role === 'shelf'),
    labelAt: (_n, r) => [r * 2.6, 0],
    islandLabelAt: i => [i.x0 + 0.3, 0, i.z1 + 1.1],
    labelClass: 'look-minimal', tabs: true, lettering: false,
  },
  bauhaus: {
    id: 'bauhaus', label: 'Bauhaus', key: 'b', hud: 'light',
    colors: {
      bg: '#ebe7dc', floor: '#ebe7dc', label: INK, dimMix: 0.8,
      kinds: { client: BLUE, edge: YELLOW, function: YELLOW, service: INK, worker: INK, database: INK, cache: INK,
        queue: INK, storage: RED, external: INK, pipeline: INK, cluster: INK },
      edges: { sync: INK, data: BLUE, async: RED, deploy: '#8a8577' },
    },
    camera: { kind: 'ortho-top', pitch: 90, yaw: 0 },
    lit: false, shadows: false, floor: 'paper', islands: 'flat', nodes: 'flat',
    shapes: BAUHAUS_SHAPES, shapeOf: n => n.kind === 'external' && n.hook ? 'external-hook' : n.kind,
    size: n => n.kind === 'external' ? 0.5 + 0.03 * n.deg : n.kind === 'cluster' ? 1 : 0.8 + 0.9 * n.imp,
    // ink or paper against the block underneath; storage and webhook senders are red
    color: n => {
      if (n.kind === 'external') return n.hook ? RED : INK;
      if (n.kind === 'storage' && n.under !== RED) return RED;
      if (n.under === BLUE) return PAPER;
      if (n.under === INK) return n.kind === 'database' ? PAPER : YELLOW;
      return INK;
    },
    nodeY: 0.12, edgeY: 0.06, lift0: 0, liftK: 0,
    edgeStyle: 'orthogonal', edgeWidth: 0, flow: 'squares',
    // fixed order: blue, yellow, black, red, then round again; a domain-only group is the yellow circle
    islandFill: (_i, role, order) => role === 'shelf' ? INK : role === 'round' ? YELLOW : [BLUE, YELLOW, INK, RED][order % 4],
    tabFill: (i, role, order) => tabColor(LOOK_DEFS.bauhaus.islandFill(i, role, order)),
    labelAt: (_n, s) => [0.08, s * 1.0],
    islandLabelAt: (i, role) => role === 'shelf' ? (i.shelf?.side === 'top' ? [i.x0, 0, i.z0 - 0.6] : [i.x0, 0, i.z1 + 0.2])
      : role === 'round' ? [(i.x0 + i.x1) / 2 - Math.max(i.x1 - i.x0, i.z1 - i.z0) / 2, 0, (i.z0 + i.z1) / 2 - Math.max(i.x1 - i.x0, i.z1 - i.z0) / 2 - 0.6]
      : [i.x0, 0, i.z0 - 0.6],
    labelClass: 'look-bauhaus', tabs: false, lettering: true,
  },
};
export const BAUHAUS = { INK, PAPER, RED, BLUE, YELLOW };

function mixHex(a: string, b: string, t: number) {
  const p = (h: string) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const x = p(a), y = p(b);
  return '#' + x.map((v, k) => Math.round(v + (y[k] - v) * t).toString(16).padStart(2, '0')).join('');
}
/** Clay at night: slabs keep their hue pushed toward the floor, tabs stay saturated, pipes go dark so beads read. */
const CLAY_FLOOR_DARK = '#1b1a24';
export const CLAY_DARK: LookDef = {
  ...LOOK_DEFS.clay, hud: 'dark',
  colors: {
    ...LOOK_DEFS.clay.colors, bg: '#16151d', floor: CLAY_FLOOR_DARK, label: '#ece9f7', dimMix: 0.72,
    kinds: { ...LOOK_DEFS.clay.colors.kinds, service: '#8f6cf0', worker: '#a38cf0', external: '#7d8399', pipeline: '#7d8399', cluster: '#8f6cf0' },
    edges: { sync: '#a48cf0', data: '#3fd1a0', async: '#f07ab0', deploy: '#7d8399' },
    edgeBody: { sync: '#6f6896', data: '#2f8a6f', async: '#a0527c', deploy: '#4a4a5a' },
  },
  islandFill: (i, role) => mixHex(groupColor(i, role), CLAY_FLOOR_DARK, role === 'shelf' ? 0.72 : 0.6),
  color: n => CLAY_DARK.colors.kinds[n.kind],
};
export function lookDefOf(look: Look, scheme: Scheme): LookDef { return look === 'clay' && scheme === 'dark' ? CLAY_DARK : LOOK_DEFS[look]; }
export function useLookDef(): LookDef { return lookDefOf(useUI(s => s.look), useUI(s => s.scheme)); }

export const SCHEME_STORAGE_KEY = 'stackscape.scheme';
export function initialScheme(): Scheme {
  try { const s = localStorage.getItem(SCHEME_STORAGE_KEY); if (s === 'light' || s === 'dark') return s; } catch { /* storage blocked */ }
  try { return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch { return 'light'; }
}
export function saveScheme(s: Scheme) { try { localStorage.setItem(SCHEME_STORAGE_KEY, s); } catch { /* private window */ } }

/** Saved choice (only while the picker is shown), then ?look=, then the CLI's --look embedded in the page, then Clay. */
export function initialLook(): Look {
  if (SHOW_LOOKS) try { const saved = localStorage.getItem(LOOK_STORAGE_KEY); if (isLook(saved)) return saved; } catch { /* storage blocked */ }
  try { const q = new URLSearchParams(location.search).get('look'); if (isLook(q)) return q; } catch { /* no location */ }
  try { const o = JSON.parse(document.getElementById('stackscape-options')?.textContent ?? 'null'); if (isLook(o?.look)) return o.look; } catch { /* bad JSON */ }
  return DEFAULT_LOOK;
}
export const LOOK_STORAGE_KEY = 'stackscape.look';
export function saveLook(l: Look) { try { localStorage.setItem(LOOK_STORAGE_KEY, l); } catch { /* private window */ } }
