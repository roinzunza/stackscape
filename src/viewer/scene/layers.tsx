// Look-specific layers, each one or a few instanced draws whatever the graph size.
// Connections: every real edge, then one pipe per bundle (caller -> shelf); the overview shows pipes, focus swaps in their edges.
import { useEffect, useMemo } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { EdgeKind } from '../../shared/graph.ts';
import { placeCard, type Rect } from './placement.ts';
import { tones } from '../model/playback.ts';
import { pointScale, ARC, COLOR_FRAG, asTemplate, cometTemplate, depthFor, instanceAttrs, lineTemplate, patch, tubeTemplate, type SharedUniforms } from './gl.ts';
import { shelfSides, type Bundle, type View } from '../model/view.ts';
import { routeAll, type ShelfSide } from './routing.ts';
import { BAUHAUS_PIECES } from './shapes.ts';
import { ui, useUI, type Playback } from '../state/store.ts';
import type { IslandRole, LookDef, NodeInfo } from '../state/theme.ts';
import { islandAt, type Trans } from './transition.ts';

/** A real edge (index < E) or a bundle pipe. */
export interface Drawn { id: string; from: string; to: string; kind: EdgeKind; confidence: number; count: number; bundle?: Bundle; bundled: boolean }
export interface ViewInfo {
  nodes: NodeInfo[];
  /** Look size per node (scale for solid/flat shapes, dot radius for Minimal). */
  size: Float32Array;
  role: Map<string, IslandRole>;
  fill: Map<string, string>;
  drawn: Drawn[];
  tab: Map<string, string>;
  /** Shelf node / anchor id -> its shelf's side (Bauhaus buses run along it). */
  shelves: Map<string, ShelfSide>;
}
export function viewInfo(view: View, look: LookDef): ViewInfo {
  const deg = new Map<string, number>(), hook = new Set<string>();
  // count underlying connections, so folding a group (which merges parallel edges) never resizes anything else
  for (const e of view.edges) {
    deg.set(e.from, (deg.get(e.from) ?? 0) + e.count); deg.set(e.to, (deg.get(e.to) ?? 0) + e.count);
    if (e.kind === 'async') hook.add(e.from);
  }
  const maxDeg = Math.max(1, ...view.nodes.filter(n => n.kind !== 'external' && n.kind !== 'cluster').map(n => deg.get(n.id) ?? 0));   // a folded group's cluster doesn't rescale the rest
  const byGroup = new Map<string, typeof view.nodes>();
  for (const n of view.nodes) (byGroup.get(n.group) ?? byGroup.set(n.group, []).get(n.group)!).push(n);
  const role = new Map<string, IslandRole>();
  for (const i of view.islands) {
    const ns = byGroup.get(i.id) ?? [];
    role.set(i.id, i.shelf ? 'shelf' : ns.length && ns.every(n => n.kind === 'edge') ? 'round' : 'block');
  }
  const fill = new Map<string, string>(), tab = new Map<string, string>();
  [...view.islands].filter(i => role.get(i.id) !== 'shelf').sort((a, b) => a.x0 - b.x0 || a.z0 - b.z0)
    .forEach((i, k) => { fill.set(i.id, look.islandFill(i, role.get(i.id)!, k)); tab.set(i.id, look.tabFill(i, role.get(i.id)!, k)); });
  for (const i of view.islands) if (role.get(i.id) === 'shelf') { fill.set(i.id, look.islandFill(i, 'shelf', 0)); tab.set(i.id, look.tabFill(i, 'shelf', 0)); }
  const nodes = view.nodes.map<NodeInfo>(n => {
    const d = deg.get(n.id) ?? 0;
    return { kind: n.kind, deg: d, imp: n.kind === 'external' ? 0 : Math.sqrt(d / maxDeg), major: n.kind !== 'external' && d >= 6, hook: hook.has(n.id) && n.kind === 'external',
      under: role.get(n.group) === 'shelf' && look.id === 'bauhaus' ? look.colors.bg : fill.get(n.group) ?? look.colors.bg };   // Bauhaus shelves are a rule: chips sit on paper
  });
  const drawn: Drawn[] = [
    ...view.edges.map(e => ({ id: e.id, from: e.from, to: e.to, kind: e.kind, confidence: e.confidence, count: e.count, bundled: view.bundled.has(e.id) })),
    ...view.bundles.map(b => ({ id: b.id, from: b.from, to: b.to, kind: b.kind, confidence: 1, count: b.count, bundle: b, bundled: false })),
  ];
  return { nodes, size: Float32Array.from(nodes, n => look.size(n)), role, fill, tab, drawn, shelves: shelfSides(view) };
}

/** Written once per frame before any layer draws. */
export interface NodeFrame { pos: Float32Array; scale: Float32Array }
/** edgeState per drawn connection: 1 highlighted, 0 normal, -1 dimmed, -2 hidden (bundled edge in overview, or out of focus). */
export interface Focus { nodeDim: Uint8Array; edgeState: Int8Array; active: boolean; set: Set<string> | null; groups: Set<string> | null }
/** Out-of-focus fade toward the floor: pipes to ~10%, groups to ~45% (nodes use the look's dimMix). */
const FADE_PIPE = 0.9, FADE_GROUP = 0.55;
/** Per island; `fade` is written by the label projector. */
export interface Lettering { fade: Float32Array; height: Float32Array }

export interface Ctx { obstacles: Rect[]; view: View; tr: Trans; look: LookDef; info: ViewInfo; frame: NodeFrame; U: SharedUniforms; focus: Focus; flow: boolean; lettering: Lettering }

const color = new THREE.Color(), bgColor = new THREE.Color();
/** Darken (f > 0) or lighten (f < 0) an sRGB hex color. */
export function shade(hex: string, f: number) {
  const n = parseInt(hex.slice(1), 16), ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const out = ch.map(v => Math.round(f >= 0 ? v * (1 - f) : v + (255 - v) * -f));
  return '#' + out.map(v => v.toString(16).padStart(2, '0')).join('');
}
const isDark = (hex: string) => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11 < 70; };

/** Colors are pushed toward the background when dimmed or low-confidence. */
function edgeColors(c: Ctx, of: (k: EdgeKind) => string, out: Float32Array, per = 1) {
  bgColor.set(c.look.colors.bg);
  const active = ui.get().playback?.anchors.filter(a=>a.transfer.edge && !a.pinned);
  c.info.drawn.forEach((e, k) => {
    color.set(of(e.kind));
    if(active && c.focus.edgeState[k]===1){
      const hit=active.find(a=>c.view.edges[k]?.src.some(s=>s.id===a.transfer.edge));
      if(hit) color.lerp(bgColor.set(tones[hit.transfer.kind]),0.52);
      bgColor.set(c.look.colors.bg);
    }
    if (e.confidence < 0.6) color.lerp(bgColor, 0.3);
    if (c.focus.edgeState[k] === -1) color.lerp(bgColor, e.bundle ? FADE_PIPE : c.look.colors.dimMix);
    for (let r = 0; r < per; r++) out.set([color.r, color.g, color.b], (k * per + r) * 3);
  });
}
/** 0 when hidden; bundles grow with the number of calls inside. */
function weight(c: Ctx, k: number, bundle: (count: number) => number, detail: number, normal: number) {
  const d = c.info.drawn[k], st = c.focus.edgeState[k];
  if (st === -2) return 0;
  return d.bundle ? bundle(d.count) : d.bundled ? detail : normal;
}
const endAt = (tr: Trans, id: string, which: 'from' | 'to') => tr[which].get(id) ?? tr.to.get(id)!;
/** Old and new end points per connection, plus a lift that fans out parallel arcs. */
function arcAttrs(c: Ctx, a: Record<string, THREE.InstancedBufferAttribute>, per = 1) {
  const pairs = new Map<string, number>();
  c.info.drawn.forEach((e, k) => {
    const key = e.from < e.to ? e.from + '|' + e.to : e.to + '|' + e.from, nth = pairs.get(key) ?? 0; pairs.set(key, nth + 1);
    const A0 = endAt(c.tr, e.from, 'from'), B0 = endAt(c.tr, e.to, 'from'), A1 = endAt(c.tr, e.from, 'to'), B1 = endAt(c.tr, e.to, 'to');
    for (let r = 0; r < per; r++) {
      const v = k * per + r;
      a.aA0.array.set(A0, v * 3); a.aB0.array.set(B0, v * 3); a.aA1.array.set(A1, v * 3); a.aB1.array.set(B1, v * 3);
      a.aLift.array[v] = 1 + 0.3 * nth; a.aPlug.array[v] = e.bundle ? 1 : 0;
    }
  });
}
const ARC_ATTRS = { aA0: 3, aB0: 3, aA1: 3, aB1: 3, aLift: 1, aPlug: 1 };
/** Just above the slab top in Clay, the edge height elsewhere. */
const plugY = (look: LookDef) => (look.islands === 'slab' ? 1.1 : look.edgeY);
const arcUniforms = (c: Ctx) => ({ uP: c.U.uP, uTime: c.U.uTime, uFade: c.U.uFade, uY: { value: c.look.edgeY }, uPlugY: { value: plugY(c.look) }, uLift0: { value: c.look.lift0 }, uLiftK: { value: c.look.liftK } });
function useDispose(...xs: { dispose(): void }[]) { useEffect(() => () => xs.forEach(x => x.dispose()), xs); } // eslint-disable-line react-hooks/exhaustive-deps

// ---------------- lights & floors
export function Lights({ c }: { c: Ctx }) {
  const sun = useMemo(() => {
    const l = new THREE.DirectionalLight('#fff7ee', 2.4);
    l.castShadow = true; l.shadow.mapSize.set(2048, 2048); l.shadow.bias = -0.0006; l.shadow.normalBias = 0.03;
    return l;
  }, []);
  useDispose(sun);
  // the shadow camera hugs the graph so the 2048 map isn't spread over empty floor
  useEffect(() => {
    const b = c.view.bounds, cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2, R = Math.hypot(b.x1 - b.x0, b.z1 - b.z0) / 2 + 6;
    const dir = new THREE.Vector3(-14, 30, 18).normalize();
    sun.position.set(cx, 0, cz).addScaledVector(dir, R + 40); sun.target.position.set(cx, 0, cz); sun.target.updateMatrixWorld();
    Object.assign(sun.shadow.camera, { left: -R, right: R, top: R, bottom: -R, near: 1, far: 2 * R + 80 });
    sun.shadow.camera.updateProjectionMatrix(); sun.shadow.needsUpdate = true;
  }, [c.view, sun]);
  return <><hemisphereLight args={['#ffffff', '#a9a3c4', 1.9]} /><primitive object={sun} /><primitive object={sun.target} /></>;
}

export function Floor({ c }: { c: Ctx }) {
  const b = c.view.bounds, cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2, span = Math.max(b.x1 - b.x0, b.z1 - b.z0);
  if (c.look.floor === 'clay') return <mesh rotation-x={-Math.PI / 2} position={[cx, 0, cz]} receiveShadow>
    <planeGeometry args={[span * 6 + 200, span * 6 + 200]} /><meshStandardMaterial color={c.look.colors.floor} roughness={1} metalness={0} /></mesh>;
  if (c.look.floor === 'dots') return <DotFloor c={c} />;
  return null;
}
function DotFloor({ c }: { c: Ctx }) {
  const b = c.view.bounds;
  const pts = useMemo(() => {
    const x0 = b.x0 - 10, x1 = b.x1 + 10, z0 = b.z0 - 10, z1 = b.z1 + 10;
    const step = Math.max(2, Math.sqrt(((x1 - x0) * (z1 - z0)) / 60000));      // ~60k dots at most
    const p: number[] = [];
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) for (let z = Math.ceil(z0 / step) * step; z <= z1; z += step) p.push(x, 0, z);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    const o = new THREE.Points(g, new THREE.PointsMaterial({ color: c.look.colors.floor, size: 1.4, sizeAttenuation: false, transparent: true, opacity: 0.1, depthWrite: false }));
    o.frustumCulled = false; return o;
  }, [b, c.look]);
  useEffect(() => () => { pts.geometry.dispose(); (pts.material as THREE.Material).dispose(); }, [pts]);
  return <primitive object={pts} />;
}

// ---------------- islands
export function Islands({ c }: { c: Ctx }) {
  if (c.look.islands === 'slab') return <SlabIslands c={c} />;
  if (c.look.islands === 'dashed') return <DashedIslands c={c} />;
  return <FlatIslands c={c} />;
}
const islandFade = (c: Ctx, p: number) => (c.tr.enter ? Math.min(1, p * 2) : 1);

/** Clay slabs: one rounded box stretched in the shader so corners keep their radius at any size. */
const SLAB_R = 0.4, SLAB_H = 0.9, LIP = 0.22;
function SlabIslands({ c }: { c: Ctx }) {
  const n = c.view.islands.length;
  const hoverGroup = useUI(s => s.hoverGroup ?? (s.selected?.startsWith('group:') ? s.selected.slice(6) : null));
  const { slab, rim } = useMemo(() => {
    const head = 'attribute vec2 aHalf;';
    const stretch = 'vec3 transformed = position; transformed.x += sign(position.x) * aHalf.x; transformed.z += sign(position.z) * aHalf.y;';
    const mat = patch(new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0 }), 'slab', {}, { head, chunks: { begin_vertex: stretch } });
    const depth = depthFor('slab', {}, head, stretch);
    const mk = () => {
      const geo = new RoundedBoxGeometry(SLAB_R * 2 + 0.02, SLAB_H, SLAB_R * 2 + 0.02, 4, SLAB_R).translate(0, SLAB_H / 2, 0);
      instanceAttrs(geo as unknown as THREE.InstancedBufferGeometry, n, { aHalf: 2 });
      const m = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
      m.count = n; m.customDepthMaterial = depth; m.castShadow = m.receiveShadow = true; m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      return m;
    };
    const slab = mk(), rim = mk();
    return { slab, rim };
  }, [c.view, c.info, n]);
  useEffect(() => {
    bgColor.set(c.look.colors.bg);
    c.view.islands.forEach((i, k) => { color.set(c.info.fill.get(i.id) ?? '#cfd3e0'); if (c.focus.groups && !c.focus.groups.has(i.id)) color.lerp(bgColor, FADE_GROUP); slab.setColorAt(k, color); });
    if (slab.instanceColor) slab.instanceColor.needsUpdate = true;
  }, [slab, c.view, c.info, c.focus, c.look]);
  useEffect(() => () => { slab.geometry.dispose(); rim.geometry.dispose(); (slab.material as THREE.Material).dispose(); slab.customDepthMaterial?.dispose(); }, [slab, rim]);
  // hovering the group's tab darkens the lip further
  useEffect(() => {
    bgColor.set(c.look.colors.bg);
    c.view.islands.forEach((i, k) => {
      color.set(shade(c.info.fill.get(i.id) ?? '#cfd3e0', i.id === hoverGroup ? 0.6 : 0.35));
      if (c.focus.groups && !c.focus.groups.has(i.id)) color.lerp(bgColor, FADE_GROUP);
      rim.setColorAt(k, color);
    });
    if (rim.instanceColor) rim.instanceColor.needsUpdate = true;
  }, [rim, c.view, c.info, hoverGroup, c.focus, c.look]);
  const mtx = useMemo(() => new THREE.Matrix4(), []);
  useFrame(() => {
    const p = c.tr.progress.get(), f = islandFade(c, p);
    const hs = slab.geometry.getAttribute('aHalf') as THREE.InstancedBufferAttribute, hr = rim.geometry.getAttribute('aHalf') as THREE.InstancedBufferAttribute;
    c.view.islands.forEach((i0, k) => {
      const i = islandAt(c.tr, i0, p), cx = (i.x0 + i.x1) / 2, cz = (i.z0 + i.z1) / 2, hx = Math.max(0, (i.x1 - i.x0) / 2 - SLAB_R - 0.01), hz = Math.max(0, (i.z1 - i.z0) / 2 - SLAB_R - 0.01);
      slab.setMatrixAt(k, mtx.makeScale(1, Math.max(0.001, f), 1).setPosition(cx, 0, cz)); hs.setXY(k, hx * f, hz * f);
      rim.setMatrixAt(k, mtx.makeScale(1, Math.max(0.001, f * 0.62), 1).setPosition(cx, 0, cz)); hr.setXY(k, (hx + LIP) * f, (hz + LIP) * f);
    });
    slab.instanceMatrix.needsUpdate = true; rim.instanceMatrix.needsUpdate = true; hs.needsUpdate = true; hr.needsUpdate = true;
  });
  return <><primitive object={rim} /><primitive object={slab} /></>;
}

function DashedIslands({ c }: { c: Ctx }) {
  const n = c.view.islands.length;
  const hoverGroup = useUI(s => s.hoverGroup ?? (s.selected?.startsWith('group:') ? s.selected.slice(6) : null));
  const lines = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 8 * 3), 3));
    g.setAttribute('lineDistance', new THREE.BufferAttribute(new Float32Array(n * 8), 1));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 8 * 3), 3));
    const l = new THREE.LineSegments(g, new THREE.LineDashedMaterial({ vertexColors: true, dashSize: 0.3, gapSize: 0.45, transparent: true, opacity: 0.5, depthWrite: false }));
    l.frustumCulled = false; return l;
  }, [n]);
  useEffect(() => () => { lines.geometry.dispose(); (lines.material as THREE.Material).dispose(); }, [lines]);
  useEffect(() => {
    const col = lines.geometry.getAttribute('color') as THREE.BufferAttribute;
    c.view.islands.forEach((i, k) => {
      color.set(c.info.fill.get(i.id) ?? '#ffffff'); if (i.id === hoverGroup) color.lerp(new THREE.Color('#ffffff'), 0.6);
      if (c.focus.groups && !c.focus.groups.has(i.id)) color.lerp(bgColor.set(c.look.colors.bg), FADE_GROUP);
      for (let v = 0; v < 8; v++) col.setXYZ(k * 8 + v, color.r, color.g, color.b);
    });
    col.needsUpdate = true;
  }, [lines, c.view, c.info, hoverGroup, c.focus, c.look]);
  useFrame(() => {
    const p = c.tr.progress.get(), f = islandFade(c, p);
    const pos = lines.geometry.getAttribute('position') as THREE.BufferAttribute, dist = lines.geometry.getAttribute('lineDistance') as THREE.BufferAttribute;
    c.view.islands.forEach((i0, k) => {
      const i = islandAt(c.tr, i0, p), cx = (i.x0 + i.x1) / 2, cz = (i.z0 + i.z1) / 2, w = (i.x1 - i.x0) * f, d = (i.z1 - i.z0) * f;
      const x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2;
      const pts = [x0, z0, x1, z0, x1, z0, x1, z1, x1, z1, x0, z1, x0, z1, x0, z0];
      for (let v = 0; v < 8; v++) { pos.setXYZ(k * 8 + v, pts[v * 2], 0.01, pts[v * 2 + 1]); dist.setX(k * 8 + v, v % 2 ? (v === 1 || v === 5 ? w : d) : 0); }
    });
    pos.needsUpdate = true; dist.needsUpdate = true;
  });
  return <primitive object={lines} />;
}

/** Bauhaus: a domain-only group is a circle; a third-party shelf is a black rule on its far side. */
function FlatIslands({ c }: { c: Ctx }) {
  const { view, info } = c;
  const rects = view.islands.filter(i => info.role.get(i.id) !== 'round'), rounds = view.islands.filter(i => info.role.get(i.id) === 'round');
  const FRAME = 2;                                                             // two poster rules framing the map (top, left)
  const { block, round } = useMemo(() => {
    const mk = (geo: THREE.BufferGeometry, n: number) => {
      const m = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial(), Math.max(1, n));
      m.count = n; m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); return m;
    };
    const block = mk(BAUHAUS_PIECES.block(), rects.length + FRAME), round = mk(BAUHAUS_PIECES.round(), rounds.length);
    for (let k = 0; k < FRAME; k++) block.setColorAt(rects.length + k, color.set(c.look.colors.label));
    return { block, round };
  }, [view, info]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    bgColor.set(c.look.colors.bg);
    const tint = (id: string) => { color.set(info.fill.get(id)!); if (c.focus.groups && !c.focus.groups.has(id)) color.lerp(bgColor, FADE_GROUP); return color; };
    rects.forEach((i, k) => block.setColorAt(k, tint(i.id))); rounds.forEach((i, k) => round.setColorAt(k, tint(i.id)));
    for (const m of [block, round]) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, [block, round, c.focus, info]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { for (const m of [block, round]) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } }, [block, round]);
  const mtx = useMemo(() => new THREE.Matrix4(), []);
  useFrame(() => {
    const p = c.tr.progress.get(), f = islandFade(c, p);
    const put = (m: THREE.InstancedMesh, k: number, x: number, z: number, w: number, d: number, y: number) => m.setMatrixAt(k, mtx.makeScale(Math.max(1e-3, w * f), 1, Math.max(1e-3, d * f)).setPosition(x, y, z));
    rects.forEach((i0, k) => {
      const i = islandAt(c.tr, i0, p), cx = (i.x0 + i.x1) / 2, cz = (i.z0 + i.z1) / 2, w = i.x1 - i.x0, d = i.z1 - i.z0;
      const side = i0.shelf?.side;
      if (side === 'bottom') put(block, k, cx, i.z1 - 0.4, w, 0.22, 0.01);
      else if (side === 'top') put(block, k, cx, i.z0 + 0.4, w, 0.22, 0.01);
      else if (side === 'right') put(block, k, i.x1 - 0.4, cz, 0.22, d, 0.01);
      else if (side === 'left') put(block, k, i.x0 + 0.4, cz, 0.22, d, 0.01);
      else put(block, k, cx, cz, w, d, 0.01);
    });
    const b = view.bounds, m = 4;
    put(block, rects.length, (b.x0 + b.x1) / 2, b.z0 - m, b.x1 - b.x0 + m * 2.5, 0.12, 0.005);
    put(block, rects.length + 1, b.x0 - m, (b.z0 + b.z1) / 2, 0.12, b.z1 - b.z0 + m * 2.5, 0.005);
    rounds.forEach((i0, k) => {
      const i = islandAt(c.tr, i0, p), r = Math.max(i.x1 - i.x0, i.z1 - i.z0) + 0.4;
      put(round, k, (i.x0 + i.x1) / 2, (i.z0 + i.z1) / 2, r, r, 0.01);
    });
    block.instanceMatrix.needsUpdate = true; round.instanceMatrix.needsUpdate = true;
  });
  return <><primitive object={block} /><primitive object={round} /></>;
}

// ---------------- floor lettering (group names on slab tops)
interface Atlas { tex: THREE.CanvasTexture; cell: Map<string, [number, number, number, number, number]> }   // u, v, du, dv, aspect
const ATLASES = new Map<string, Atlas>();
/** One white texture for all group names (tinted per island), cached across look changes. */
function atlasFor(labels: string[]): Atlas {
  const names = [...new Set(labels.map(l => l.toUpperCase()))], key = names.join('\u0000');
  const hit = ATLASES.get(key); if (hit) return hit;
  const CW = 1024, CH = 128, cols = 2, rows = Math.max(1, Math.ceil(names.length / cols)), W = CW * cols, H = CH * rows;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const cell = new Map<string, [number, number, number, number, number]>();
  names.forEach((name, k) => {
    const col = k % cols, row = Math.floor(k / cols);
    let size = 92; g.font = `800 ${size}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`;
    let w = g.measureText(name).width;
    if (w > CW - 24) { size *= (CW - 24) / w; g.font = `800 ${size}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`; w = g.measureText(name).width; }
    g.fillText(name, col * CW + CW / 2, row * CH + CH / 2 + 4);
    const tw = w + 8;
    cell.set(name, [(col * CW + CW / 2 - tw / 2) / W, 1 - (row + 1) * CH / H, tw / W, CH / H, tw / CH]);
  });
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const a = { tex, cell }; ATLASES.set(key, a); return a;
}
export function Lettering({ c }: { c: Ctx }) {
  const islands = c.view.islands, n = islands.length;
  const atlas = useMemo(() => atlasFor(islands.map(i => i.label)), [islands]);
  const mesh = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const a = instanceAttrs(g as unknown as THREE.InstancedBufferGeometry, n, { aUv: 4, aA: 1 });
    const mat = patch(new THREE.MeshBasicMaterial({ map: atlas.tex, transparent: true, depthWrite: false }), 'letter', {},
      { head: 'attribute vec4 aUv; attribute float aA; varying float vA;', chunks: { uv_vertex: '#include <uv_vertex>\nvMapUv = aUv.xy + uv * aUv.zw; vA = aA;' } },
      { head: 'varying float vA;', chunks: { map_fragment: '#include <map_fragment>\ndiffuseColor.a *= vA;' } });
    const m = new THREE.InstancedMesh(g, mat, Math.max(1, n)); m.count = n; m.frustumCulled = false; m.renderOrder = 1;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    islands.forEach((i, k) => {
      const fill = c.info.fill.get(i.id) ?? '#cfd3e0';
      m.setColorAt(k, color.set(shade(fill, isDark(fill) ? -0.18 : 0.12)));
      a.aUv.array.set(atlas.cell.get(i.label.toUpperCase())!.slice(0, 4), k * 4);
    });
    return m;
  }, [atlas, islands, c.info]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }, [mesh]);
  const mtx = useMemo(() => new THREE.Matrix4(), []);
  useFrame(() => {
    const p = c.tr.progress.get(), f = islandFade(c, p), al = mesh.geometry.getAttribute('aA') as THREE.InstancedBufferAttribute;
    const y = c.look.islands === 'slab' ? SLAB_H + 0.006 : 0.02;
    islands.forEach((i0, k) => {
      const i = islandAt(c.tr, i0, p), role = c.info.role.get(i.id), aspect = atlas.cell.get(i.label.toUpperCase())![4];
      let w = i.x1 - i.x0, d = i.z1 - i.z0;
      if (role === 'round') { w = d = Math.max(w, d) * 0.72; }
      const h = role === 'shelf' && c.look.islands === 'flat' ? 0 : Math.min(d * (role === 'shelf' ? 0.5 : 0.42), (w * 0.84) / aspect);
      c.lettering.height[k] = h;
      mesh.setMatrixAt(k, mtx.makeScale(Math.max(1e-3, h * aspect * f), 1, Math.max(1e-3, h * f)).setPosition((i.x0 + i.x1) / 2, y, (i.z0 + i.z1) / 2));
      al.setX(k, h > 0 ? 0.8 * c.lettering.fade[k] : 0);
    });
    mesh.instanceMatrix.needsUpdate = true; al.needsUpdate = true;
  });
  return <primitive object={mesh} />;
}

// ---------------- nodes
export function Nodes({ c }: { c: Ctx }) {
  if (c.look.nodes === 'dots') return <DotNodes c={c} />;
  return <ShapeNodes c={c} />;
}

function ShapeNodes({ c }: { c: Ctx }) {
  const groups = useMemo(() => {
    const m = new Map<string, number[]>();
    c.info.nodes.forEach((n, i) => { const k = c.look.shapeOf(n); (m.get(k) ?? m.set(k, []).get(k)!).push(i); });
    return [...m];
  }, [c.info, c.look]);
  return <>{groups.map(([shape, idx]) => <ShapeMesh key={`${shape}:${idx.length}`} shape={shape} idx={idx} c={c} />)}</>;
}
function ShapeMesh({ shape, idx, c }: { shape: string; idx: number[]; c: Ctx }) {
  const mesh = useMemo(() => {
    const geo = (c.look.shapes[shape] ?? c.look.shapes.service)();
    const mat = c.look.lit
      ? patch(new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0 }), 'clay-node', { uScreen: { value: new THREE.Color('#f4f3fb') } },
        { head: 'attribute float aTint; varying float vTint;', chunks: { begin_vertex: '#include <begin_vertex>\nvTint = aTint;' } },
        { head: 'varying float vTint; uniform vec3 uScreen;', chunks: { color_fragment: '#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, uScreen, vTint);' } })
      : new THREE.MeshBasicMaterial();
    const m = new THREE.InstancedMesh(geo, mat, idx.length);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(idx.length * 3), 3);
    m.castShadow = m.receiveShadow = c.look.shadows; m.frustumCulled = false;
    return m;
  }, [shape, idx, c.look]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }, [mesh]);
  useEffect(() => {
    bgColor.set(c.look.colors.bg);
    idx.forEach((i, k) => {
      color.set(c.look.color(c.info.nodes[i]));
      if (c.view.nodes[i].confidence < 0.6) color.lerp(bgColor, 0.3);
      if (c.focus.nodeDim[i]) color.lerp(bgColor, c.look.colors.dimMix);
      mesh.setColorAt(k, color);
    });
    mesh.instanceColor!.needsUpdate = true;
  }, [mesh, idx, c.focus, c.info, c.look, c.view]);
  useFrame(() => {
    const a = mesh.instanceMatrix.array as Float32Array, { pos, scale } = c.frame;
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k], s = Math.max(1e-4, scale[i]), o = k * 16;
      a[o] = s; a[o + 1] = 0; a[o + 2] = 0; a[o + 3] = 0; a[o + 4] = 0; a[o + 5] = s; a[o + 6] = 0; a[o + 7] = 0;
      a[o + 8] = 0; a[o + 9] = 0; a[o + 10] = s; a[o + 11] = 0; a[o + 12] = pos[i * 3]; a[o + 13] = pos[i * 3 + 1]; a[o + 14] = pos[i * 3 + 2]; a[o + 15] = 1;
    }
    mesh.instanceMatrix.needsUpdate = true;
  });
  return <primitive object={mesh} />;
}

/** Minimal: core, ring and (hubs) halo per node, all in one Points draw. */
const DOT_VERT = /* glsl */`
  attribute float aSize; attribute vec3 aColor; attribute float aType; attribute float aAlpha;
  uniform float uPx; uniform float uOrtho;
  varying vec3 vColor; varying float vType; varying float vAlpha; varying float vPx;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
    float px = uOrtho > 0.5 ? aSize * uPx : aSize * uPx / -mv.z;
    gl_PointSize = px; vPx = max(px, 1.0); vColor = aColor; vType = aType; vAlpha = aAlpha;
  }`;
const DOT_FRAG = /* glsl */`
  varying vec3 vColor; varying float vType; varying float vAlpha; varying float vPx;
  void main() {
    float d = length(gl_PointCoord - 0.5), a;
    if (vType < 0.5) a = 1.0 - smoothstep(0.5 - 1.5 / vPx, 0.5, d);                                 // core
    else if (vType < 1.5) { float w = max(0.012, 0.7 / vPx); a = 0.75 * (1.0 - smoothstep(w, w + 1.2 / vPx, abs(d - 0.453))); } // ring
    else { float r = d * 2.0; a = 0.7 * (r < 0.4 ? mix(0.55, 0.12, r / 0.4) : mix(0.12, 0.0, (r - 0.4) / 0.6)); }  // halo
    if (a <= 0.003) discard;
    gl_FragColor = vec4(vColor, a * vAlpha);
    #include <colorspace_fragment>
  }`;
function DotNodes({ c }: { c: Ctx }) {
  const n = c.view.nodes.length;
  const pts = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 9), 3));
    for (const [k, s] of [['aSize', 1], ['aColor', 3], ['aType', 1], ['aAlpha', 1]] as const) g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(n * 3 * s), s));
    const type = g.getAttribute('aType') as THREE.BufferAttribute;
    for (let i = 0; i < n; i++) { type.setX(i, 2); type.setX(n + i, 1); type.setX(2 * n + i, 0); }   // halos first, then rings, then cores
    const o = new THREE.Points(g, new THREE.ShaderMaterial({ vertexShader: DOT_VERT, fragmentShader: DOT_FRAG, uniforms: { uPx: c.U.uPx, uOrtho: c.U.uOrtho },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    o.frustumCulled = false; return o;
  }, [n, c.U]);
  useEffect(() => () => { pts.geometry.dispose(); (pts.material as THREE.Material).dispose(); }, [pts]);
  useEffect(() => {
    const col = pts.geometry.getAttribute('aColor') as THREE.BufferAttribute, al = pts.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
    const white = new THREE.Color('#ffffff'), ext = new THREE.Color('#c7cbd6');
    c.info.nodes.forEach((info, i) => {
      color.set(c.look.color(info));
      col.setXYZ(i, color.r, color.g, color.b); col.setXYZ(n + i, color.r, color.g, color.b);
      const core = info.kind === 'external' ? ext : white; col.setXYZ(2 * n + i, core.r, core.g, core.b);
      const a = c.focus.nodeDim[i] ? 0.15 : 1;
      al.setX(i, info.imp > 0.4 ? a : 0); al.setX(n + i, a); al.setX(2 * n + i, a);
    });
    col.needsUpdate = true; al.needsUpdate = true;
  }, [pts, c.info, c.focus, c.look, n]);
  useFrame(() => {
    const pos = pts.geometry.getAttribute('position') as THREE.BufferAttribute, size = pts.geometry.getAttribute('aSize') as THREE.BufferAttribute;
    const p = pos.array as Float32Array, s = size.array as Float32Array, { pos: fp, scale } = c.frame;
    for (let i = 0; i < n; i++) {
      for (let t = 0; t < 3; t++) { p[(t * n + i) * 3] = fp[i * 3]; p[(t * n + i) * 3 + 1] = fp[i * 3 + 1]; p[(t * n + i) * 3 + 2] = fp[i * 3 + 2]; }
      const r = scale[i];
      s[i] = c.info.nodes[i].imp > 0.4 ? r * 16 : 0; s[n + i] = r * 4.2; s[2 * n + i] = r * 2;
    }
    pos.needsUpdate = true; size.needsUpdate = true;
  });
  return <primitive object={pts} />;
}

// ---------------- connections
export function Edges({ c }: { c: Ctx }) {
  if (!c.info.drawn.length) return null;
  if (c.look.edgeStyle === 'orthogonal') return <BarEdges c={c} />;
  return c.look.edgeWidth > 0 ? <TubeEdges c={c} /> : <LineEdges c={c} />;
}
const pipeR = (count: number) => 0.08 + 0.05 * Math.sqrt(count);

const TUBE_HEAD = ARC + /* glsl */`
  uniform float uFade; attribute vec3 aCol; attribute float aW; varying vec3 vCol;
  void tube(out vec3 P, out vec3 N) {
    vec3 a, b, m; arcEnds(a, b, m);
    float t = position.x;
    vec3 c = arcAt(a, b, m, t), T = normalize(arcTan(a, b, m, t) + vec3(1e-5, 0.0, 0.0));
    vec3 S = cross(T, vec3(0.0, 1.0, 0.0)); S = length(S) < 1e-4 ? vec3(1.0, 0.0, 0.0) : normalize(S);
    N = position.y * S + position.z * cross(S, T);
    P = c + N * aW * uFade;
  }`;
/** Clay: all tubes in one instanced mesh, casting shadows. */
function TubeEdges({ c }: { c: Ctx }) {
  const D = c.info.drawn.length, big = D > 2000;
  const mesh = useMemo(() => {
    const g = tubeTemplate(big ? 12 : 24, big ? 6 : 10);
    const a = instanceAttrs(g, D, { ...ARC_ATTRS, aCol: 3, aW: 1 });
    arcAttrs(c, a);
    const u = arcUniforms(c);
    const mat = patch(new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0 }), 'tube', u,
      { head: TUBE_HEAD, chunks: { beginnormal_vertex: 'vec3 tubeP; vec3 objectNormal; tube(tubeP, objectNormal); vCol = aCol;', begin_vertex: 'vec3 transformed = tubeP;' } }, COLOR_FRAG);
    const m = new THREE.Mesh(g, mat);
    m.customDepthMaterial = depthFor('tube', u, TUBE_HEAD, 'vec3 tubeP, tubeN; tube(tubeP, tubeN); vec3 transformed = tubeP;');
    m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
    return m;
  }, [c.view, c.tr, c.look, c.info]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); mesh.customDepthMaterial?.dispose(); }, [mesh]);
  useEffect(() => {
    const col = mesh.geometry.getAttribute('aCol') as THREE.InstancedBufferAttribute, w = mesh.geometry.getAttribute('aW') as THREE.InstancedBufferAttribute;
    edgeColors(c, k => (c.look.colors.edgeBody ?? c.look.colors.edges)[k], col.array as Float32Array);
    for (let k = 0; k < D; k++) w.setX(k, weight(c, k, pipeR, 0.06, c.look.edgeWidth));
    col.needsUpdate = true; w.needsUpdate = true;
  }, [mesh, c.focus]); // eslint-disable-line react-hooks/exhaustive-deps
  return <primitive object={mesh} />;
}

/** Minimal: hairlines at ~7% alpha, ~42% around the focused node. */
const LINE_VERT = ARC + /* glsl */`
  attribute vec3 aCol; attribute float aState; attribute float aW; uniform float uBase; uniform float uHi; uniform float uDim;
  varying vec3 vCol; varying float vA;
  void main() {
    vec3 a, b, m; arcEnds(a, b, m);
    vCol = aCol; vA = (aState > 0.5 ? uHi : aState < -0.5 ? uDim : uBase) * aW;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(arcAt(a, b, m, position.x), 1.0);
  }`;
const LINE_FRAG = /* glsl */`
  uniform float uFade; varying vec3 vCol; varying float vA;
  void main() { gl_FragColor = vec4(vCol, min(1.0, vA) * uFade);
    #include <colorspace_fragment>
  }`;
function LineEdges({ c }: { c: Ctx }) {
  const D = c.info.drawn.length;
  const lines = useMemo(() => {
    const g = lineTemplate(D > 2500 ? 16 : 32);
    const a = instanceAttrs(g, D, { ...ARC_ATTRS, aCol: 3, aState: 1, aW: 1 });
    arcAttrs(c, a);
    const l = new THREE.LineSegments(g, new THREE.ShaderMaterial({ vertexShader: LINE_VERT, fragmentShader: LINE_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { ...arcUniforms(c), uBase: { value: 0.07 }, uHi: { value: 0.42 }, uDim: { value: 0.02 } } }));
    l.frustumCulled = false; return l;
  }, [c.view, c.tr, c.look, c.info]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { lines.geometry.dispose(); (lines.material as THREE.Material).dispose(); }, [lines]);
  useEffect(() => {
    const col = lines.geometry.getAttribute('aCol') as THREE.InstancedBufferAttribute, st = lines.geometry.getAttribute('aState') as THREE.InstancedBufferAttribute, w = lines.geometry.getAttribute('aW') as THREE.InstancedBufferAttribute;
    c.info.drawn.forEach((e, k) => {
      color.set(c.look.colors.edges[e.kind]); col.setXYZ(k, color.r, color.g, color.b); st.setX(k, c.focus.edgeState[k]);
      w.setX(k, weight(c, k, n => 1.6 + 0.6 * Math.sqrt(n), 1, 1));
    });
    col.needsUpdate = true; st.needsUpdate = true; w.needsUpdate = true;
  }, [lines, c.focus]); // eslint-disable-line react-hooks/exhaustive-deps
  return <primitive object={lines} />;
}

/** Bauhaus: each route's 3 segments as flat bars; old and new routes blend with uP. */
const BAR_HEAD = /* glsl */`
  uniform float uP; uniform float uY; uniform float uFade; attribute vec4 aS0; attribute vec4 aS1; attribute float aW; attribute vec3 aCol; varying vec3 vCol;
  vec3 bar(vec3 q) {
    vec4 s = mix(aS0, aS1, uP); vec2 a = s.xy, b = s.zw, d = b - a; float L = length(d);
    vec2 dir = L > 1e-4 ? d / L : vec2(1.0, 0.0), c = (a + b) * 0.5;
    float w = aW * uFade, lx = q.x * (L + w), lz = q.z * w;              // square joints: extend each bar by its width
    return vec3(c.x + lx * dir.x - lz * dir.y, uY, c.y + lx * dir.y + lz * dir.x);
  }`;
export function useRoutes(c: Ctx) {
  return useMemo(() => {
    if (c.look.edgeStyle !== 'orthogonal') return null;
    const at = (m: Map<string, [number, number, number]>) => (id: string) => m.get(id) ?? c.tr.to.get(id);
    return { from: routeAll(c.info.drawn, at(c.tr.from), c.info.shelves), to: routeAll(c.info.drawn, at(c.tr.to), c.info.shelves) };
  }, [c.view, c.tr, c.look, c.info]); // eslint-disable-line react-hooks/exhaustive-deps
}
function BarEdges({ c }: { c: Ctx }) {
  const routes = useRoutes(c)!, D = c.info.drawn.length;
  const mesh = useMemo(() => {
    const g = asTemplate(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
    const a = instanceAttrs(g, D * 3, { aS0: 4, aS1: 4, aW: 1, aCol: 3 });
    for (let k = 0; k < D; k++) for (let s = 0; s < 3; s++) {
      const v = k * 3 + s, o = k * 8 + s * 2;
      a.aS0.array.set([routes.from[o], routes.from[o + 1], routes.from[o + 2], routes.from[o + 3]], v * 4);
      a.aS1.array.set([routes.to[o], routes.to[o + 1], routes.to[o + 2], routes.to[o + 3]], v * 4);
    }
    const mat = patch(new THREE.MeshBasicMaterial(), 'bar', { uP: c.U.uP, uFade: c.U.uFade, uY: { value: c.look.edgeY } },
      { head: BAR_HEAD, chunks: { begin_vertex: 'vec3 transformed = bar(position); vCol = aCol;' } }, COLOR_FRAG);
    const m = new THREE.Mesh(g, mat); m.frustumCulled = false; return m;
  }, [routes]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }, [mesh]);
  useEffect(() => {
    const col = mesh.geometry.getAttribute('aCol') as THREE.InstancedBufferAttribute, w = mesh.geometry.getAttribute('aW') as THREE.InstancedBufferAttribute;
    edgeColors(c, k => c.look.colors.edges[k], col.array as Float32Array, 3);
    c.info.drawn.forEach((e, k) => { const v = weight(c, k, n => 0.14 + 0.05 * Math.sqrt(n), 0.1, e.kind === 'sync' ? 0.14 : 0.2); for (let s = 0; s < 3; s++) w.setX(k * 3 + s, v); });
    col.needsUpdate = true; w.needsUpdate = true;
  }, [mesh, c.focus]); // eslint-disable-line react-hooks/exhaustive-deps
  return <primitive object={mesh} />;
}

// ---------------- plugs (where each pipe meets a slab)
export function Plugs({ c }: { c: Ctx }) {
  if (c.look.islands === 'dashed' || !c.view.bundles.length) return null;
  return <PlugMesh c={c} />;
}
function PlugMesh({ c }: { c: Ctx }) {
  const B = c.view.bundles.length, E = c.view.edges.length, clay = c.look.islands === 'slab';
  const mesh = useMemo(() => {
    const geo = clay ? new THREE.CylinderGeometry(1, 1, 0.14, 24) : new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const mat = clay ? new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0 }) : new THREE.MeshBasicMaterial();
    const m = new THREE.InstancedMesh(geo, mat, B * 2); m.castShadow = m.receiveShadow = clay; m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); return m;
  }, [B, clay]);
  useEffect(() => () => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }, [mesh]);
  useEffect(() => {
    bgColor.set(c.look.colors.bg);
    c.view.bundles.forEach((b, k) => [b.a, b.b].forEach((gid, j) => {
      color.set(clay ? c.info.tab.get(gid) ?? '#5b6080' : c.look.colors.label);
      if (c.focus.edgeState[E + k] === -1) color.lerp(bgColor, FADE_PIPE);
      mesh.setColorAt(k * 2 + j, color);
    }));
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [mesh, c.view, c.info, c.focus, c.look, E]);
  const mtx = useMemo(() => new THREE.Matrix4(), []);
  useFrame(() => {
    const p = c.tr.progress.get(), f = c.U.uFade.value, y = clay ? 0.9 + 0.07 : 0.07;
    c.view.bundles.forEach((b, k) => [`plug:${b.id}:a`, `plug:${b.id}:b`].forEach((id, j) => {
      const q0 = endAt(c.tr, id, 'from'), q1 = endAt(c.tr, id, 'to'), r = (clay ? pipeR(b.count) * 2.2 : 0.42 + 0.05 * Math.sqrt(b.count)) * f;
      mesh.setMatrixAt(k * 2 + j, mtx.makeScale(Math.max(1e-3, r), 1, Math.max(1e-3, r)).setPosition(q0[0] + (q1[0] - q0[0]) * p, y, q0[2] + (q1[2] - q0[2]) * p));
    }));
    mesh.instanceMatrix.needsUpdate = true;
  });
  return <primitive object={mesh} />;
}

// ---------------- flow
export function Flow({ c, reduced }: { c: Ctx; reduced: boolean }) {
  const playback = useUI(s => s.playback);
  if (playback) return <Packets c={c} reduced={reduced} playback={playback} />;
  if (!c.info.drawn.length || !c.flow) return null;
  if (c.look.flow === 'beads') return <Beads c={c} />;
  if (c.look.flow === 'comets') return <Comets c={c} />;
  return <Squares c={c} />;
}
const flowScale = (c: Ctx, k: number) => (c.info.drawn[k].kind === 'deploy' ? 0 : weight(c, k, n => 0.8 + 0.25 * Math.sqrt(n), 0.75, 1));

const BEAD_HEAD = ARC + /* glsl */`
  uniform float uTime; uniform float uSpeed; uniform float uFade; attribute float aOff; attribute float aS; attribute vec3 aCol; varying vec3 vCol;
  vec3 beadAt() { vec3 a, b, m; arcEnds(a, b, m); float L = max(distance(a, b), 1.0); return arcAt(a, b, m, fract(aOff + uTime * uSpeed / L)); }`;
function Beads({ c }: { c: Ctx }) {
  const D = c.info.drawn.length, PER = 2;
  const mesh = useMemo(() => {
    const g = asTemplate(new THREE.SphereGeometry(0.2, D > 2000 ? 8 : 14, D > 2000 ? 6 : 10));
    const a = instanceAttrs(g, D * PER, { ...ARC_ATTRS, aOff: 1, aS: 1, aCol: 3 });
    arcAttrs(c, a, PER);
    for (let k = 0; k < D; k++) for (let r = 0; r < PER; r++) a.aOff.array[k * PER + r] = r / PER + ((k * 0.6180339) % 1);
    const u = { ...arcUniforms(c), uSpeed: { value: 3 } };
    const place = 'vec3 transformed = position * aS * uFade + beadAt(); vCol = aCol;';
    const mat = patch(new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0 }), 'bead', u, { head: BEAD_HEAD, chunks: { begin_vertex: place } }, COLOR_FRAG);
    const m = new THREE.Mesh(g, mat);
    m.customDepthMaterial = depthFor('bead', u, BEAD_HEAD, place);
    m.castShadow = D <= 2000; m.frustumCulled = false; return m;
  }, [c.view, c.tr, c.look, c.info]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); mesh.customDepthMaterial?.dispose(); }, [mesh]);
  useEffect(() => {
    const col = mesh.geometry.getAttribute('aCol') as THREE.InstancedBufferAttribute, s = mesh.geometry.getAttribute('aS') as THREE.InstancedBufferAttribute;
    edgeColors(c, k => c.look.colors.edges[k], col.array as Float32Array, PER);
    for (let k = 0; k < D; k++) { const v = flowScale(c, k); for (let r = 0; r < PER; r++) s.setX(k * PER + r, v); }
    col.needsUpdate = true; s.needsUpdate = true;
  }, [mesh, c.focus]); // eslint-disable-line react-hooks/exhaustive-deps
  return <primitive object={mesh} />;
}

/** Minimal: comet trails for every connection in one Points draw. */
const COMET_VERT = ARC + /* glsl */`
  uniform float uTime; uniform float uPx; uniform float uOrtho; uniform float uCount; uniform float uTrail; uniform float uSize; uniform float uGap; uniform float uSpeed;
  attribute vec3 aCol; attribute float aState; attribute float aS; varying vec3 vCol; varying float vA;
  void main() {
    vec3 a, b, m; arcEnds(a, b, m);
    float L = max(distance(a, b), 0.5), k = position.x, c = position.y;
    float t = fract(c / uCount + uTime * uSpeed / L - k * uGap / L);
    vec4 mv = modelViewMatrix * vec4(arcAt(a, b, m, t), 1.0); gl_Position = projectionMatrix * mv;
    float size = uSize * aS * (1.0 - 0.8 * k / uTrail);
    gl_PointSize = uOrtho > 0.5 ? size * uPx : size * uPx / -mv.z;
    vA = pow(1.0 - k / uTrail, 1.6) * (aState < -0.5 ? 0.04 : 1.0) * step(0.001, aS); vCol = aCol;
  }`;
const COMET_FRAG = /* glsl */`
  uniform float uOpacity; uniform float uFade; varying vec3 vCol; varying float vA;
  void main() { float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d); gl_FragColor = vec4(vCol, a * a * vA * uOpacity * uFade); }`;
function Comets({ c }: { c: Ctx }) {
  const D = c.info.drawn.length, big = D > 2000, COUNT = big ? 2 : 3, TRAIL = big ? 8 : 16;
  const pts = useMemo(() => {
    const g = cometTemplate(COUNT, TRAIL);
    const a = instanceAttrs(g, D, { ...ARC_ATTRS, aCol: 3, aState: 1, aS: 1 });
    arcAttrs(c, a);
    const o = new THREE.Points(g, new THREE.ShaderMaterial({ vertexShader: COMET_VERT, fragmentShader: COMET_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { ...arcUniforms(c), uPx: c.U.uPx, uOrtho: c.U.uOrtho, uCount: { value: COUNT }, uTrail: { value: TRAIL }, uSize: { value: 0.34 }, uGap: { value: big ? 0.3 : 0.16 }, uSpeed: { value: 3.2 }, uOpacity: { value: 0.95 } } }));
    o.frustumCulled = false; return o;
  }, [c.view, c.tr, c.look, c.info]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { pts.geometry.dispose(); (pts.material as THREE.Material).dispose(); }, [pts]);
  useEffect(() => {
    const col = pts.geometry.getAttribute('aCol') as THREE.InstancedBufferAttribute, st = pts.geometry.getAttribute('aState') as THREE.InstancedBufferAttribute, s = pts.geometry.getAttribute('aS') as THREE.InstancedBufferAttribute;
    c.info.drawn.forEach((e, k) => { color.set(c.look.colors.edges[e.kind]); col.setXYZ(k, color.r, color.g, color.b); st.setX(k, c.focus.edgeState[k]); s.setX(k, flowScale(c, k)); });
    col.needsUpdate = true; st.needsUpdate = true; s.needsUpdate = true;
  }, [pts, c.focus]); // eslint-disable-line react-hooks/exhaustive-deps
  return <primitive object={pts} />;
}

const SQUARE_HEAD = /* glsl */`
  uniform float uTime; uniform float uP; uniform float uY; uniform float uSpeed; attribute vec4 aP01; attribute vec4 aP23; attribute float aOff; attribute float aShow; attribute vec3 aCol; varying vec3 vCol;
  vec3 square(vec3 q) {
    vec2 p0 = aP01.xy, p1 = aP01.zw, p2 = aP23.xy, p3 = aP23.zw;
    float l1 = distance(p0, p1), l2 = distance(p1, p2), l3 = distance(p2, p3), L = max(l1 + l2 + l3, 1e-3);
    float d = fract(aOff + uTime * uSpeed / L) * L, f; vec2 a, b;
    if (d < l1) { a = p0; b = p1; f = d / max(l1, 1e-4); } else if (d < l1 + l2) { a = p1; b = p2; f = (d - l1) / max(l2, 1e-4); } else { a = p2; b = p3; f = (d - l1 - l2) / max(l3, 1e-4); }
    vec2 c = mix(a, b, f), dir = normalize(b - a + vec2(1e-5, 0.0));
    float s = aShow * smoothstep(0.9, 1.0, uP);                            // routes are the new layout's: show once it has settled
    return vec3(c.x + (q.x * dir.x - q.z * dir.y) * s, uY, c.y + (q.x * dir.y + q.z * dir.x) * s);
  }`;
function Squares({ c }: { c: Ctx }) {
  const routes = useRoutes(c)!, D = c.info.drawn.length, PER = 2;
  const mesh = useMemo(() => {
    const g = asTemplate(new THREE.PlaneGeometry(0.42, 0.42).rotateX(-Math.PI / 2));
    const a = instanceAttrs(g, D * PER, { aP01: 4, aP23: 4, aOff: 1, aShow: 1, aCol: 3 });
    for (let k = 0; k < D; k++) for (let r = 0; r < PER; r++) {
      const v = k * PER + r, t = routes.to;
      a.aP01.array.set([t[k * 8], t[k * 8 + 1], t[k * 8 + 2], t[k * 8 + 3]], v * 4); a.aP23.array.set([t[k * 8 + 4], t[k * 8 + 5], t[k * 8 + 6], t[k * 8 + 7]], v * 4);
      a.aOff.array[v] = r / PER + ((k * 0.6180339) % 1);
    }
    const mat = patch(new THREE.MeshBasicMaterial(), 'square', { uP: c.U.uP, uTime: c.U.uTime, uY: { value: 0.09 }, uSpeed: { value: 2.6 } },
      { head: SQUARE_HEAD, chunks: { begin_vertex: 'vec3 transformed = square(position); vCol = aCol;' } }, COLOR_FRAG);
    const m = new THREE.Mesh(g, mat); m.frustumCulled = false; return m;
  }, [routes]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }, [mesh]);
  useEffect(() => {
    const col = mesh.geometry.getAttribute('aCol') as THREE.InstancedBufferAttribute, show = mesh.geometry.getAttribute('aShow') as THREE.InstancedBufferAttribute;
    c.info.drawn.forEach((e, k) => {
      color.set(e.kind === 'async' ? c.look.colors.edges.sync : c.look.colors.edges.async);         // red squares; ink on the red webhook bars
      const s = c.focus.edgeState[k] === -1 ? 0 : flowScale(c, k);
      for (let r = 0; r < PER; r++) { col.setXYZ(k * PER + r, color.r, color.g, color.b); show.setX(k * PER + r, s); }
    });
    col.needsUpdate = true; show.needsUpdate = true;
  }, [mesh, c.focus]); // eslint-disable-line react-hooks/exhaustive-deps
  return <primitive object={mesh} />;
}

// ---------------- bundle picking: invisible beads along each pipe make it hoverable
const PICKS = 14;
export function BundlePicker({ c }: { c: Ctx }) {
  const E = c.view.edges.length, B = c.view.bundles.length;
  const routes = useRoutes(c);
  const mesh = useMemo(() => {
    const m = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), Math.max(1, B * PICKS));
    m.count = B * PICKS; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; return m;
  }, [B]);
  useEffect(() => () => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }, [mesh]);
  const mtx = useMemo(() => new THREE.Matrix4(), []), a = useMemo(() => new THREE.Vector3(), []), b = useMemo(() => new THREE.Vector3(), []), m3 = useMemo(() => new THREE.Vector3(), []);
  const last = useMemo(() => ({ p: -1, focus: null as Focus | null }), [mesh, routes]);
  useFrame(() => {
    const p = c.tr.progress.get(), L = c.look, r = L.edgeStyle === 'orthogonal' ? 0.45 : 0.6;
    if (p === last.p && c.focus === last.focus) return;                      // pipes only move during a transition
    last.p = p; last.focus = c.focus;
    c.view.bundles.forEach((bd, k) => {
      const hidden = c.focus.edgeState[E + k] === -2;
      if (routes) {
        const o = (E + k) * 8, P = (i: number) => routes.from[o + i] + (routes.to[o + i] - routes.from[o + i]) * p;
        const pts = [0, 1, 2, 3].map(i => [P(i * 2), P(i * 2 + 1)]);
        const lens = [1, 2, 3].map(i => Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])), tot = lens.reduce((x, y) => x + y, 0) || 1;
        for (let s = 0; s < PICKS; s++) {
          let d = ((s + 0.5) / PICKS) * tot, i = 0; while (i < 2 && d > lens[i]) { d -= lens[i]; i++; }
          const f = lens[i] ? d / lens[i] : 0, x = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, z = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f;
          mesh.setMatrixAt(k * PICKS + s, mtx.makeScale(hidden ? 0 : r, hidden ? 0 : r, hidden ? 0 : r).setPosition(x, L.edgeY, z));
        }
      } else {
        const lerp = (id: string, out: THREE.Vector3) => { const q0 = endAt(c.tr, id, 'from'), q1 = endAt(c.tr, id, 'to'); return out.set(q0[0] + (q1[0] - q0[0]) * p, plugY(L), q0[2] + (q1[2] - q0[2]) * p); };
        lerp(bd.from, a); lerp(bd.to, b); m3.copy(a).add(b).multiplyScalar(0.5); m3.y += L.lift0 + L.liftK * a.distanceTo(b);
        for (let s = 0; s < PICKS; s++) {
          const t = (s + 0.5) / PICKS, u = 1 - t;
          mesh.setMatrixAt(k * PICKS + s, mtx.makeScale(hidden ? 0 : r, hidden ? 0 : r, hidden ? 0 : r).setPosition(
            u * u * a.x + 2 * u * t * m3.x + t * t * b.x, u * u * a.y + 2 * u * t * m3.y + t * t * b.y, u * u * a.z + 2 * u * t * m3.z + t * t * b.z));
        }
      }
    });
    mesh.instanceMatrix.needsUpdate = true; mesh.computeBoundingSphere();
  });
  const idOf = (e: ThreeEvent<PointerEvent | MouseEvent>) => c.view.bundles[Math.floor(e.instanceId! / PICKS)]?.id;
  return <primitive object={mesh}
    onPointerMove={(e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); const id = idOf(e); if (id && ui.get().hovered !== id) { ui.set({ hovered: id }); document.body.style.cursor = 'pointer'; } }}
    onPointerOut={() => { if (ui.get().hovered?.startsWith('bundle:')) ui.set({ hovered: null }); document.body.style.cursor = ''; }}
    onClick={(e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); const id = idOf(e); if (id && !ui.get().traceMode) ui.set(s => ({ selected: s.selected === id ? null : id, path: null })); }} />;
}

// Sample the same quadratic arc or orthogonal route as the instanced edge shaders.
function Packets({ c, reduced, playback }: { c: Ctx; reduced: boolean; playback: Playback }) {
  const routes = useRoutes(c);
  const paths = useMemo(() => {
    const pairs = new Map<string, number>(),
      paths = new Map<string, { index: number; lift: number }>();
    c.view.edges.forEach((e, index) => {
      const pair = [e.from, e.to].sort().join('|');
      const nth = pairs.get(pair) ?? 0;
      pairs.set(pair, nth + 1);
      for (const src of e.src) paths.set(src.id, { index, lift: 1 + 0.3 * nth });
    });
    return paths;
  }, [c.view]);
  const packets = useMemo(
    () =>
      playback.anchors.map((a) => {
        const path = paths.get(a.transfer.edge ?? '');
        return {
          a,
          path,
          reverse: path && c.view.edges[path.index].to === a.from,
          curve: new THREE.QuadraticBezierCurve3(),
          points: Array.from({ length: 4 }, () => new THREE.Vector3()),
          packet: null as THREE.Group | null,
          trail: [] as THREE.Mesh[],
          ring: null as THREE.Mesh | null,
          tip: new THREE.Vector3(),
          anchor: new THREE.Vector3(),
          slot: -1,
        };
      }),
    [paths, playback.anchors, c.view]
  );
  const box = useMemo(() => new RoundedBoxGeometry(1, 0.85, 0.72, 3, 0.17), []);
  useDispose(box);
  const capsule = useMemo(() => new THREE.CapsuleGeometry(0.34, 0.52, 6, 16).rotateZ(Math.PI/2), []);
  const drum = useMemo(() => new THREE.CylinderGeometry(0.5,0.5,0.91,24), []);
  useDispose(capsule);
  useDispose(drum);
  const v = useMemo(() => new THREE.Vector3(), []);
  const trailPoint = useMemo(() => new THREE.Vector3(), []);
  const up = useMemo(() => new THREE.Vector3(0, 1, 0), []);
  useFrame(({ camera, size: { width, height } }) => {
    const progress = c.tr.progress.get(),
      L = c.look;
    const time = reduced ? 0.5 : Math.min(1, playback.clock.t);
    const ps = pointScale(camera, height);
    const scale = (q: THREE.Vector3) => (ps.ortho ? 1 : q.distanceTo(camera.position)) / ps.px;
    const screen = (q: THREE.Vector3) => {
      q.project(camera);
      q.set(((1 + q.x) * width) / 2, ((1 - q.y) * height) / 2, q.z);
    };
    const avoid: Rect[] = c.obstacles.slice(0, 80);
    const { insets } = ui.get();
    const protect = c.view.nodes.length <= 40 ? c.view.nodes.map((n) => n.id) : playback.spot.nodes;
    for (const id of protect) {
      const i = c.view.index.get(id);
      if (i === undefined) continue;
      v.fromArray(c.frame.pos, i * 3);
      v.y += 1;
      const r = Math.min(96, Math.max(36, 1.5 / scale(v))) * (playback.spot.nodes.includes(id) ? 1 : 0.74);
      screen(v);
      avoid.push({ x: v.x - r, y: v.y - r - 24, w: r * 2, h: r * 2 + 32 });
    }
    for (const item of packets) {
      const { path, a, points, curve, packet, tip, anchor, ring } = item;
      const source = c.view.index.get(a.from ?? ''),
        dest = c.view.index.get(a.to ?? '') ?? source;
      const local = source ?? dest;
      if (a.element) {
        const activity=path?(time<0.77?'moving':'received'):'local';
        if(a.element.dataset.phase!==activity)a.element.dataset.phase=activity;
      }
      if (path) {
        const edge = c.view.edges[path.index];
        if (routes) {
          for (let j = 0; j < 4; j++) {
            const k = path.index * 8 + j * 2;
            points[j].set(
              THREE.MathUtils.lerp(routes.from[k], routes.to[k], progress),
              L.edgeY,
              THREE.MathUtils.lerp(routes.from[k + 1], routes.to[k + 1], progress)
            );
          }
        } else {
          const end = (id: string, q: THREE.Vector3) =>
            q
              .fromArray(endAt(c.tr, id, 'from'))
              .lerp(v.fromArray(endAt(c.tr, id, 'to')), progress)
              .setY(L.edgeY);
          end(edge.from, curve.v0);
          end(edge.to, curve.v2);
          curve.v1.lerpVectors(curve.v0, curve.v2, 0.5);
          curve.v1.y += path.lift * (L.lift0 + L.liftK * curve.v0.distanceTo(curve.v2));
        }
        const sample = (f: number, q: THREE.Vector3) => {
          const t = item.reverse ? 1 - f : f;
          if (!routes) return curve.getPoint(t, q);
          let d = t * (points[0].distanceTo(points[1]) + points[1].distanceTo(points[2]) + points[2].distanceTo(points[3]));
          for (let j = 0; j < 3; j++) {
            const len = points[j].distanceTo(points[j + 1]);
            if (d <= len || j === 2) return q.lerpVectors(points[j], points[j + 1], d / (len || 1));
            d -= len;
          }
        };
        sample(0.5, anchor);
        const t = 0.11 + 0.78 * Math.min(1, time / 0.85);
        sample(a.pinned ? 0.5 : t, tip);
        if (packet) {
          packet.position.copy(tip);
          packet.scale.setScalar(scale(tip) * (width < 540 ? 17 : 23));
          packet.quaternion.copy(camera.quaternion);
          packet.rotateX(0.38);
          packet.rotateY(-0.56);
          trailPoint.copy(tip);
          for (const [j, m] of item.trail.entries()) {
            sample(Math.max(0, t - (j + 1) * 0.044), m.position);
            const width = scale(tip) * (3.8 - j * 0.8);
            m.scale.set(width, m.position.distanceTo(trailPoint), width);
            m.quaternion.setFromUnitVectors(up, v.subVectors(trailPoint, m.position).normalize());
            v.copy(m.position);
            m.position.lerp(trailPoint, 0.5);
            trailPoint.copy(v);
            m.visible = t > (j + 1) * 0.044;
          }
        }
      } else if (local !== undefined) {
        anchor.fromArray(c.frame.pos, local * 3);
        anchor.y += 1.25;
        tip.copy(anchor);
      } else {
        // An uncorrelated span has no physical location. Keep its preview readable without drawing a link.
        anchor.set((width + insets.l - insets.r) / 2, (height + insets.t - insets.b) / 2, 0);
        tip.copy(anchor);
      }
      if (ring && dest !== undefined) {
        ring.position.fromArray(c.frame.pos, dest * 3);
        ring.position.y += 0.12;
        const pulse = path ? Math.max(0, (time - 0.72) / 0.28) : time;
        ring.scale.setScalar(1.55 + (reduced ? 0 : 0.36 * Math.sin(Math.PI * pulse)));
        (ring.material as THREE.MeshBasicMaterial).opacity = reduced ? 0.55 : 0.32 + 0.5 * Math.sin(Math.PI * pulse);
      }
      if (path || local !== undefined) {
        screen(tip);
        screen(anchor);
      }
      avoid.push({ x: anchor.x - 28, y: anchor.y - 28, w: 56, h: 56 });
    }
    for (const item of packets) {
      const { a, tip, anchor } = item;
      if (!a.element) continue;
      if (Math.abs(anchor.z) > 1) {
        a.element.style.visibility = 'hidden';
        continue;
      }
      item.slot = placeCard(a.element, anchor.x, anchor.y, tip.x, tip.y, width, height, insets, avoid, item.slot);
    }
  });
  return (
    <>
      {packets.map((item, i) => {
        if (item.a.pinned) return null;
        const kind = item.a.transfer.kind;
        const color = tones[kind];
        const shape = kind === 'query' ? drum : kind === 'cache' ? capsule : box;
        // A drum, grid, capsule, envelope or return chevron remains legible at small scales.
        const marks = kind==='result' ? [-0.18,0.18].flatMap(x=>[-0.13,0.13].map(y=>[x,y,0.24,0.14,0]))
          : kind==='query' ? [[0,0.14,0.56,0.065,0],[0,-0.14,0.56,0.065,0]]
          : kind==='cache' ? [[0,0,0.48,0.1,0]]
          : kind==='event' ? [[-0.16,0,0.4,0.08,-0.6],[0.16,0,0.4,0.08,0.6]]
          : kind==='response' ? [[0,0.11,0.4,0.1,0.68],[0,-0.11,0.4,0.1,-0.68]]
          : kind==='error' ? [[0,0,0.56,0.1,0.79],[0,0,0.56,0.1,-0.79]]
          : [[0,0.1,0.54,0.08,0],[-0.08,-0.1,0.38,0.08,0]];
        return (
          <group key={i}>
            {(item.a.to || item.a.from) && (
              <mesh
                ref={(el) => {
                  item.ring = el;
                }}
                rotation={[-Math.PI / 2, 0, 0]}
              >
                <ringGeometry args={[0.94, 1, 48]} />
                <meshBasicMaterial transparent color={color} depthWrite={false} side={THREE.DoubleSide} />
              </mesh>
            )}
            {item.path && (
              <>
                {!reduced &&
                  [0, 1, 2, 3].map((j) => (
                    <mesh
                      key={j}
                      ref={(el) => {
                        if (el) item.trail[j] = el;
                      }}
                      renderOrder={8}
                    >
                      <cylinderGeometry args={[1, 0.76, 1, 8]} />
                      <meshBasicMaterial color={color} depthTest={false} transparent opacity={0.78 - j * 0.17} />
                    </mesh>
                  ))}
                <group
                  ref={(el) => {
                    item.packet = el;
                  }}
                  onClick={(e: ThreeEvent<MouseEvent>) => {
                    e.stopPropagation();
                    playback.inspect(item.a);
                  }}
                  onPointerOver={(e) => {
                    e.stopPropagation();
                    if (item.a.element) item.a.element.dataset.hover = 'true';
                  }}
                  onPointerOut={() => {
                    if (item.a.element) delete item.a.element.dataset.hover;
                  }}
                >
                  <mesh geometry={shape} scale={1.14} renderOrder={9}>
                    <meshBasicMaterial color="#ffffff" depthTest={false} depthWrite={false} />
                  </mesh>
                  <mesh geometry={shape} renderOrder={10}>
                    {c.look.lit ? (
                      <meshStandardMaterial roughness={0.62} color={color} depthTest={false} depthWrite={false} />
                    ) : (
                      <meshBasicMaterial color={color} depthTest={false} depthWrite={false} />
                    )}
                  </mesh>
                  {marks.map(([x,y,w,h,angle],k) => (
                    <mesh key={k} position={[x,y,kind==='query'?0.5:0.365]} rotation={[0,0,angle]} renderOrder={11}>
                      <boxGeometry args={[w,h,0.02]} />
                      <meshBasicMaterial color="white" depthTest={false} depthWrite={false} />
                    </mesh>
                  ))}
                </group>
              </>
            )}
          </group>
        );
      })}
    </>
  );
}
