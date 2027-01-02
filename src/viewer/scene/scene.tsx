// The 3D scene shell: cameras, node animator, picking, focus, labels and camera rig; drawing lives in layers.tsx.
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls, OrthographicCamera, PerspectiveCamera } from '@react-three/drei';
import { animate, useReducedMotion } from 'motion/react';
import * as THREE from 'three';
import { pointScale, sharedUniforms, type SharedUniforms } from './gl.ts';
import { BundlePicker, Edges, Floor, Flow, Islands, Lettering, Lights, Nodes, Plugs, viewInfo, type Ctx, type Focus, type Lettering as LetteringState, type NodeFrame, type ViewInfo } from './layers.tsx';
import { Glyph } from '../ui/glyphs.tsx';
import { findPath, type VEdge, type View, type VNode } from '../model/view.ts';
import { ui, useUI } from '../state/store.ts';
import { BAUHAUS, useLookDef, type LookDef } from '../state/theme.ts';
import { at, islandAt, useLayoutTransition } from './transition.ts';

export function pick(id: string, view: View) {
  const s = ui.get();
  if (s.traceMode) {
    if (!s.traceFrom || s.path) ui.set({ traceFrom: id, path: null, selected: id });
    else {
      const path = findPath(view, s.traceFrom!, id);
      ui.set({ path: path ?? [s.traceFrom!, id], selected: null });
    }
    return;
  }
  const next = s.selected === id ? null : id;
  ui.set({ selected: next, path: null, spot: null, history: next && s.selected ? [...s.history, s.selected].slice(-30) : s.history });
}
/** Toggles: selecting the same group again clears it. */
export function selectGroup(gid: string) {
  const id = 'group:' + gid;
  ui.set(s => ({ selected: s.selected === id ? null : id, path: null }));
}
export function toggleCollapse(gid: string) {
  const c = new Set(ui.get().collapsed);
  if (c.has(gid)) c.delete(gid); else c.add(gid);
  ui.set({ collapsed: c, selected: null, path: null });
}

// ---------------- focus: any focus fades the bundle pipes and shows the real edges that belong to it
function useFocus(view: View, nbrs: Map<string, Set<string>>, info: ViewInfo): Focus {
  const selected = useUI(s => s.selected), hovered = useUI(s => s.hovered), path = useUI(s => s.path), search = useUI(s => s.search), hoverGroup = useUI(s => s.hoverGroup);
  const playback = useUI(s => s.playback);
  const spot = useUI(s => s.spot), hoverSpot = useUI(s => s.hoverSpot);
  return useMemo(() => {
    // hover beats selection, then groups, then spots
    const active = path ? null : (hovered ?? selected ?? (hoverGroup ? 'group:' + hoverGroup : null));
    let set: Set<string> | null = null, hot: (e: VEdge) => boolean = () => false;
    const groupSet = (gid: string) => {
      const M = new Set(view.nodes.filter(n => n.group === gid).map(n => n.id));
      set = new Set(M); hot = e => M.has(e.from) || M.has(e.to);
      for (const e of view.edges) if (hot(e)) { set.add(e.from); set.add(e.to); }
    };
    if (path) set = new Set(path);
    else if (active?.startsWith('bundle:')) {
      const b = view.bundles.find(x => x.id === active);
      if (b) { const ids = new Set(b.edges.map(e => e.id)); set = new Set(b.edges.flatMap(e => [e.from, e.to])); hot = e => ids.has(e.id); }
    } else if (active?.startsWith('group:') || active?.startsWith('cluster:')) groupSet(active.replace(/^(group|cluster):/, ''));
    else if (active && view.index.has(active)) {
      set = new Set([active, ...(nbrs.get(active) ?? [])]); hot = e => e.from === active || e.to === active;
    } else {
      // a folded group's members map onto its cluster
      const sp = hoverSpot ?? (playback?.spot.nodes.length ? playback.spot : spot);
      if (sp) {
        const shown = (id: string) => (view.index.has(id) ? id : view.nodes.find(n => n.members?.includes(id))?.id);
        const es = new Set(sp.edges);
        set = new Set(sp.nodes.map(shown).filter((x): x is string => !!x));
        hot = e => e.src.some(x => es.has(x.id));
      }
    }
    const q = search.trim().toLowerCase();
    const nodeDim = Uint8Array.from(view.nodes, n => ((set && !set.has(n.id)) || (q && !`${n.label} ${n.tech ?? ''} ${n.src?.dir ?? ''}`.toLowerCase().includes(q)) ? 1 : 0));
    const onPath = path ? new Set(path.slice(1).map((b, i) => `${path[i]}>${b}`)) : null;
    const edgeState = new Int8Array(info.drawn.length);
    view.edges.forEach((e, k) => {
      const bundled = view.bundled.has(e.id), off = bundled ? -2 : -1;
      edgeState[k] = onPath ? (onPath.has(`${e.from}>${e.to}`) || onPath.has(`${e.to}>${e.from}`) ? 1 : off) : set ? (hot(e) ? 1 : off) : (bundled ? -2 : 0);
    });
    for (let b = 0; b < view.bundles.length; b++) edgeState[view.edges.length + b] = set ? -1 : 0;
    const fs = set as Set<string> | null;
    const groups = fs ? new Set(view.nodes.filter(n => fs.has(n.id)).map(n => n.group)) : null;
    return { nodeDim, edgeState, active: !!set, set, groups };
  }, [view, nbrs, info, selected, hovered, path, search, hoverGroup, spot, hoverSpot, playback]);
}

// ---------------- per-frame node state
function Animator({ c, reduced }: { c: Ctx; reduced: boolean }) {
  const { view, tr, look, info, frame, U } = c;
  // entering nodes start at zero so they grow in instead of flashing
  const anim = useMemo(() => Float32Array.from(view.nodes, n => (tr.appear.has(n.id) ? 0 : 1)), [view, tr]);
  useFrame((state, dt) => {
    const p = tr.progress.get();
    U.uP.value = p;
    U.uFade.value = tr.enter ? Math.min(1, Math.max(0, p * 1.4 - 0.4)) : 1;
    U.uTime.value += Math.min(dt, 0.05) * (reduced ? 0.05 : 1);
    const ps = pointScale(state.camera, state.gl.domElement.height); U.uPx.value = ps.px; U.uOrtho.value = ps.ortho;
    const { selected: sel, hovered: hov, playback } = ui.get();
    const active = reduced ? undefined : playback?.anchors.filter(a=>!a.pinned);
    for (let i = 0; i < view.nodes.length; i++) {
      const n = view.nodes[i], q = at(tr, n.id, p)!;
      frame.pos[i * 3] = q[0]; frame.pos[i * 3 + 1] = look.nodeY; frame.pos[i * 3 + 2] = q[2];
      let target = n.id === hov ? 1.1 : n.id === sel ? 1.06 : 1;
      if (playback && active?.some(a=>(a.to ?? a.from)===n.id)) {
        const t=playback.clock.t;
        target+=0.11*Math.sin(Math.PI*(active.some(a=>a.to===n.id&&a.transfer.edge)?Math.max(0,(t-0.72)/0.28):t));
      }
      if (tr.appear.has(n.id)) target *= Math.max(0, Math.min(1.12, p * 1.35 - (n.tier / 4) * 0.35));
      anim[i] += (target - anim[i]) * Math.min(1, dt * 12);
      frame.scale[i] = info.size[i] * anim[i];
    }
  }, -1);
  return null;
}

/** Invisible pick sphere per node: [lift, radius]. */
function pickBall(look: LookDef, s: number): [number, number] {
  if (look.nodes === 'dots') return [0, Math.max(0.55, s * 2.4)];
  if (look.nodes === 'flat') return [0, s * 0.95];
  return [0.75 * s, 0.95 * s];
}
function Picker({ c }: { c: Ctx }) {
  const { view, frame, look } = c, n = view.nodes.length;
  const mesh = useMemo(() => {
    const m = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), Math.max(1, n));
    m.count = n; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; return m;
  }, [n]);
  useEffect(() => () => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }, [mesh]);
  const mtx = useMemo(() => new THREE.Matrix4(), []);
  useFrame(() => {
    for (let i = 0; i < n; i++) {
      const [dy, r] = pickBall(look, frame.scale[i]);
      mesh.setMatrixAt(i, mtx.makeScale(r, r, r).setPosition(frame.pos[i * 3], frame.pos[i * 3 + 1] + dy, frame.pos[i * 3 + 2]));
    }
    mesh.instanceMatrix.needsUpdate = true; mesh.computeBoundingSphere();
  });
  return <primitive object={mesh}
    onPointerMove={(e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); const id = view.nodes[e.instanceId!]?.id; if (id && ui.get().hovered !== id) { ui.set({ hovered: id }); document.body.style.cursor = 'pointer'; } }}
    onPointerOut={() => { ui.set({ hovered: null }); document.body.style.cursor = ''; }}
    onClick={(e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); const id = view.nodes[e.instanceId!]?.id; if (id) pick(id, view); }}
    onDoubleClick={(e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); const nd = view.nodes[e.instanceId!]; if (nd?.members) toggleCollapse(nd.group);
      else if(nd)ui.set(s=>({selected:nd.id,tool:'service',serviceId:nd.id,focusTick:s.focusTick+1})); }} />;
}

// ---------------- labels: DOM overlay, moved per frame by a projector inside the canvas
interface LabelSpec { key: string; i?: number; node?: VNode; island?: View['islands'][number] }
type Registry = Map<string, HTMLDivElement>;
function useLabelSpecs(view: View, nbrs: Map<string, Set<string>>, focus: Focus): LabelSpec[] {
  const selected = useUI(s => s.selected), hovered = useUI(s => s.hovered), path = useUI(s => s.path), search = useUI(s => s.search);
  return useMemo<LabelSpec[]>(() => {
    const out: LabelSpec[] = view.islands.slice(0, 300).map(i => ({ key: 'i:' + i.id, island: i }));
    const many = view.nodes.length > 220;
    const want = new Set<string>();
    // third-party chips are labeled only when in focus
    const shelfGroups = new Set(view.islands.filter(i => i.shelf).map(i => i.id));
    if (!many) view.nodes.forEach(n => { if (n.kind !== 'cluster' && (!shelfGroups.has(n.group) || focus.set?.has(n.id))) want.add(n.id); });
    else {
      const q = search.trim().toLowerCase();
      if (q) view.nodes.filter(n => n.label.toLowerCase().includes(q)).slice(0, 60).forEach(n => want.add(n.id));
    }
    if (selected) { want.add(selected); nbrs.get(selected)?.forEach(x => want.add(x)); }
    path?.forEach(x => want.add(x));
    if (hovered) want.add(hovered);
    for (const id of want) { const i = view.index.get(id); if (i !== undefined) out.push({ key: 'n:' + id, i, node: view.nodes[i] }); }
    return out;
  }, [view, selected, hovered, path, search, nbrs, focus]);
}

function LabelLayer({ c, nbrs, reg }: { c: Ctx; nbrs: Map<string, Set<string>>; reg: Registry }) {
  const specs = useLabelSpecs(c.view, nbrs, c.focus);
  const selected = useUI(s => s.selected), hovered = useUI(s => s.hovered);
  const { focus, info, look } = c;
  const bind = (key: string) => (el: HTMLDivElement | null) => { if (el) reg.set(key, el); else reg.delete(key); };
  const groupsInFocus = useMemo(() => focus.set ? new Set(c.view.nodes.filter(n => focus.set!.has(n.id)).map(n => n.group)) : null, [focus, c.view]);
  const inv = (under: string) => look.id === 'bauhaus' && (under === BAUHAUS.BLUE || under === BAUHAUS.INK);
  return <div className={`labels ${look.labelClass}`}>{specs.map(s => {
    if (s.island) {
      const isl = s.island, role = info.role.get(isl.id) ?? 'block', fill = info.fill.get(isl.id) ?? '#888888';
      const cls = `${role}${isl.collapsed ? ' collapsed' : ''}${groupsInFocus && !groupsInFocus.has(isl.id) ? ' dim' : ''}`;
      const hover = { onMouseEnter: () => ui.set({ hoverGroup: isl.id }), onMouseLeave: () => { if (ui.get().hoverGroup === isl.id) ui.set({ hoverGroup: null }); } };
      const picked = selected === 'group:' + isl.id ? ' sel' : '';
      const act = { onClick: () => selectGroup(isl.id), onDoubleClick: () => toggleCollapse(isl.id), title: `${isl.label}: click to see what's inside, double-click to ${isl.collapsed ? 'unfold' : 'fold'}` };
      const fold = <button className="fold" aria-label={isl.collapsed ? `Unfold ${isl.label}` : `Fold ${isl.label}`} title={isl.collapsed ? 'Unfold' : 'Fold'}
        onClick={e => { e.stopPropagation(); toggleCollapse(isl.id); }} onDoubleClick={e => e.stopPropagation()}>{isl.collapsed ? '+' : '\u2212'}</button>;
      if (look.tabs) return <div key={s.key} ref={bind(s.key)} className={`lbl tab ${cls}${picked}`} {...hover} {...act}
        style={{ display: 'none', background: info.tab.get(isl.id) ?? fill }}>
        <span className="t"><Glyph name={isl.glyph} size={role === 'shelf' ? 11 : 13} /><span>{isl.label}</span><small>{isl.size}</small>{fold}</span>
        {isl.subtitle ? <span className="s">{isl.subtitle}</span> : null}
      </div>;
      return <div key={s.key} ref={bind(s.key)} style={{ display: 'none' }} className={`lbl island ${cls}${picked}`} {...hover} {...act}>
        <span>{isl.label}</span><b>{isl.size}</b>{fold}
        {role === 'shelf' && isl.subtitle ? <small>{isl.subtitle}</small> : null}
      </div>;
    }
    const n = s.node!, ni = info.nodes[s.i!];
    return <div key={s.key} ref={bind(s.key)} style={{ display: 'none' }} data-group={n.group}
      className={`lbl node${ni.major ? ' major' : ''}${n.kind === 'external' ? ' ext' : ''}${inv(ni.under) ? ' inv' : ''}${n.id === selected ? ' sel' : ''}${focus.nodeDim[s.i!] ? ' dim' : ''}${n.id === hovered ? ' hov' : ''}`}>
      <span className="nl"><i className="kd" style={{ background: look.colors.kinds[n.kind] }} />{n.label}{n.members ? ` · ${n.members.length}` : ''}</span>
      {(n.id === hovered || n.id === selected) && n.tech ? <small>{n.tech}</small> : null}
    </div>;
  })}</div>;
}

function LabelProjector({ c, nbrs, reg }: { c: Ctx; nbrs: Map<string, Set<string>>; reg: Registry }) {
  const specs = useLabelSpecs(c.view, nbrs, c.focus);
  const camera = useThree(s => s.camera), size = useThree(s => s.size);
  const v = useMemo(() => new THREE.Vector3(), []);
  const sizes = useRef(new Map<string, number[]>());
  useEffect(() => { sizes.current.clear(); }, [c.look]);
  const selected = useUI(s => s.selected), hovered = useUI(s => s.hovered);
  // colliding lower-priority labels hide; bigger groups' tabs win over smaller ones
  const ordered = useMemo(() => [...specs].sort((a, b) => rank(a) - rank(b) || (b.island?.size ?? 0) - (a.island?.size ?? 0)), [specs, selected, hovered]); // eslint-disable-line react-hooks/exhaustive-deps
  function rank(s: LabelSpec) { const id = s.node?.id; return s.island ? -1 : id && (id === selected || id === hovered) ? 0 : s.node?.kind === 'cluster' ? 2 : 3; }
  const islandIndex = useMemo(() => new Map(c.view.islands.map((i, k) => [i.id, k])), [c.view]);
  const corner = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    const p = c.tr.progress.get(), { pos, scale } = c.frame;
    const below = c.look.id === 'bauhaus';
    const placed: number[] = [];
    c.obstacles.length=0;
    // floor lettering shows when names are big on screen; tabs hand over to it only when zoomed far out
    const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera, zoom = camera.zoom, flat = ui.get().view === '2d';
    const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    c.view.islands.forEach((_i, k) => {
      const f = c.look.lettering && ortho ? (flat ? 1 : ss(15, 8, zoom)) * ss(12, 26, c.lettering.height[k] * zoom) : 0;
      c.lettering.fade[k] += (f - c.lettering.fade[k]) * 0.12;
    });
    const slabTop = c.look.islands === 'slab' ? 0.9 : 0.01;
    let dx = 0, dy = 0, tabEnd = 0;
    for (const s of ordered) {
      const el = reg.get(s.key); if (!el) continue;
      if (s.node) {
        const i = s.i!, [dy, dz] = c.look.labelAt(c.info.nodes[i], scale[i]);
        v.set(pos[i * 3], pos[i * 3 + 1] + dy, pos[i * 3 + 2] + dz);
      } else if (c.look.tabs) {
        // tab hangs below the slab's front-left corner
        const i = islandAt(c.tr, s.island!, p);
        v.copy(corner.set(i.x0 + 0.2, slabTop, i.z1 - 0.2).project(camera));
        const k = islandIndex.get(i.id) ?? 0, far = ortho && c.look.lettering ? ss(10, 6, zoom) * ss(26, 44, c.lettering.height[k] * zoom) : 0;
        const o = 1 - far * c.lettering.fade[k];
        el.style.opacity = o.toFixed(2); el.style.visibility = o < 0.05 ? 'hidden' : '';
        const a = corner.set(i.x0, slabTop, i.z0).project(camera).x, bx = corner.set(i.x1, slabTop, i.z0).project(camera).x, cz = corner.set(i.x0, slabTop, i.z1).project(camera).x;
        const px = Math.max(60, Math.max(Math.abs(bx - a), Math.abs(cz - a)) / 2 * size.width) | 0;
        if (el.dataset.w !== String(px)) { el.dataset.w = String(px); el.style.setProperty('--sub-w', px + 'px'); }
      } else {
        const i = islandAt(c.tr, s.island!, p), [x, y, z] = c.look.islandLabelAt(i, c.info.role.get(i.id) ?? 'block');
        v.set(x, y, z);
        const px = Math.max(80, Math.abs(corner.set(i.x1, 0, i.z0).project(camera).x - corner.set(i.x0, 0, i.z0).project(camera).x) / 2 * size.width) | 0;
        if (el.dataset.w !== String(px)) { el.dataset.w = String(px); el.style.setProperty('--sub-w', px + 'px'); }
      }
      if (!(s.island && c.look.tabs)) v.project(camera);
      let vis = v.z < 1 && v.z > -1 && Math.abs(v.x) < 1.2 && Math.abs(v.y) < 1.2;
      const x = (v.x + 1) / 2 * size.width, y = (1 - v.y) / 2 * size.height;
      if (vis) {
        let wh = sizes.current.get(s.key);
        if (!wh) {
          el.style.display = ''; const r = el.getBoundingClientRect();
          wh = [r.width, r.height];
          if (wh[0] > 0) sizes.current.set(s.key, wh);
        }
        const tab = !!s.island && c.look.tabs;
        let x0 = s.node ? x - wh[0] / 2 : tab ? x - 14 : x;
        const r = rank(s);
        let y0 = tab ? y + 10 : below && s.node ? y : y - wh[1];
        /** 0 = free, 1 = only a group tab is in the way, 2 = another label is */
        const blocked = (xx: number, yy: number) => {
          let b = 0;
          for (let k = 0; k < placed.length; k += 4) if (xx < placed[k + 2] + 2 && xx + wh[0] + 2 > placed[k] && yy < placed[k + 3] + 1 && yy + wh[1] + 1 > placed[k + 1]) { if (k >= tabEnd) return 2; b = 1; }
          return b;
        };
        // a colliding node label tries nearby spots before hiding (Bauhaus captions only move down)
        dx = 0; dy = 0;
        if (tab && blocked(x0, y0)) vis = false;
        else if (r >= 0 && blocked(x0, y0)) {
          if (!s.node) vis = false;
          else {
            const v = wh[1] + 3, h = wh[0] / 2 + 6;
            const spots: [number, number][] = below ? [[0, v], [0, 2 * v], [-h, 0], [h, 0], [-h, v], [h, v]]
              : [[0, -v], [0, v], [-h, 0], [h, 0], [0, -2 * v], [0, 2 * v], [-h, -v], [h, -v]];
            const ok = spots.find(([ax, ay]) => blocked(x0 + ax, y0 + ay) === 0);
            if (!ok) vis = false; else { dx = ok[0]; dy = ok[1]; x0 += dx; y0 += dy; }
          }
        }
        if(vis && ui.get().playback && c.obstacles.length<80) c.obstacles.push({x:x0,y:y0,w:wh[0],h:wh[1]});
        if (vis) { placed.push(x0, y0, x0 + wh[0], y0 + wh[1]); if (tab) tabEnd = placed.length; }
      }
      el.style.display = vis ? '' : 'none';
      if (vis) el.style.transform = `translate3d(${(x + dx).toFixed(1)}px, ${(y + dy).toFixed(1)}px, 0)`;
    }
  });
  return null;
}

// ---------------- camera
type Controls = { target: THREE.Vector3; update(): void; enableRotate: boolean; minZoom: number; maxZoom: number; minDistance: number; maxDistance: number } | null;
function viewDir(look: LookDef, mode: '2d' | '3d') {
  const pitch = THREE.MathUtils.degToRad(mode === '2d' ? 89.95 : Math.min(89.95, look.camera.pitch)), yaw = THREE.MathUtils.degToRad(mode === '2d' ? 0 : look.camera.yaw);
  return new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
}
const ORTHO_DIST = 400;

function CameraRig({ view, look, far }: { view: View; look: LookDef; far: number }) {
  const size = useThree(s => s.size);
  const camera = useThree(s => s.camera), controls = useThree(s => s.controls) as unknown as Controls;
  const mode = useUI(s => s.view), fitTick = useUI(s => s.fitTick), focusTick = useUI(s => s.focusTick), insets = useUI(s => s.insets);
  const reduced = useReducedMotion();
  const anim = useRef<{ stop(): void } | null>(null);
  const ortho = !!(camera as THREE.OrthographicCamera).isOrthographicCamera;
  const fovH = () => 2 * Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov) / 2);
  // target and visible height survive a camera swap (new look)
  const keep = useRef<{ target: THREE.Vector3; height: number } | null>(null);
  const fly = (pos: THREE.Vector3, target: THREE.Vector3, zoom?: number) => {
    if (!controls) return;
    anim.current?.stop();
    const p0 = camera.position.clone(), t0 = controls.target.clone(), z0 = camera.zoom;
    anim.current = animate(0, 1, { duration: reduced ? 0 : 1.1, ease: [0.22, 1, 0.36, 1], onUpdate: k => {
      camera.position.lerpVectors(p0, pos, k); controls.target.lerpVectors(t0, target, k);
      if (zoom) { camera.zoom = z0 + (zoom - z0) * k; camera.updateProjectionMatrix(); }
      controls.update();
    } });
  };
  const frame = useUI(s=>s.playback?.frame);
  const fitPose = (preserveAngle=false) => {
    const ids:string[]=frame ? JSON.parse(frame) : [];
    const points=ids.flatMap(id=>view.pos.has(id)?[view.pos.get(id)!]:[]);
    const b=points.length ? {
      x0:Math.min(...points.map(p=>p[0]))-3,x1:Math.max(...points.map(p=>p[0]))+3,
      z0:Math.min(...points.map(p=>p[2]))-3,z1:Math.max(...points.map(p=>p[2]))+3,
    } : view.bounds;
    const dir = preserveAngle && mode==='3d' && controls ? camera.position.clone().sub(controls.target).normalize() : viewDir(look, mode);
    const basis = new THREE.Matrix4().lookAt(dir, new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
    const right = new THREE.Vector3().setFromMatrixColumn(basis, 0), up = new THREE.Vector3().setFromMatrixColumn(basis, 1);
    const c = new THREE.Vector3((b.x0 + b.x1) / 2, 0.5, (b.z0 + b.z1) / 2);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const x of [b.x0, b.x1]) for (const z of [b.z0, b.z1]) for (const y of [0, 2.5]) {
      const d = new THREE.Vector3(x, y, z).sub(c), px = d.dot(right), py = d.dot(up);
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
    const target = c.clone().addScaledVector(right, (x0 + x1) / 2).addScaledVector(up, (y0 + y1) / 2);
    // fit the free area between panels; the view offset below centers it there
    const W = size.width, H = size.height, fw = Math.max(80, W - insets.l - insets.r - 32), fh = Math.max(80, H - insets.t - insets.b - 32);
    const ew = Math.max(points.length?22:0,x1 - x0 + 4), eh = Math.max(points.length?17:0,y1 - y0 + 4);
    if (ortho) return { pos: target.clone().addScaledVector(dir, ORTHO_DIST), target, zoom: Math.min(fw / ew, fh / eh) };
    const vf = THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov), hf = 2 * Math.atan(Math.tan(vf / 2) * (W / H));
    const dist = Math.max(ew / 2 / Math.tan(hf / 2) * (W / fw), eh / 2 / Math.tan(vf / 2) * (H / fh)) * 1.04;
    return { pos: target.clone().addScaledVector(dir, dist), target, zoom: undefined };
  };
  const fit = () => { const f = fitPose(); fly(f.pos, f.target, f.zoom); };
  useFrame(() => {
    if (!controls) return;
    const o = camera as THREE.OrthographicCamera;
    keep.current = { target: controls.target.clone(), height: ortho ? (o.top - o.bottom) / o.zoom : camera.position.distanceTo(controls.target) * fovH() };
  });
  useEffect(() => {
    if (!controls) return;
    controls.enableRotate = mode === '3d';
    if (ortho) { const z = fitPose().zoom!; controls.minZoom = z * 0.15; controls.maxZoom = z * 40; }
    else { controls.minDistance = 4; controls.maxDistance = far * 0.8; }
    const k = keep.current;
    if (!k) { fit(); return; }
    anim.current?.stop();
    const dir = viewDir(look, mode);
    controls.target.copy(k.target);
    if (ortho) { const o = camera as THREE.OrthographicCamera; o.zoom = (o.top - o.bottom) / Math.max(1e-3, k.height); camera.position.copy(k.target).addScaledVector(dir, ORTHO_DIST); }
    else camera.position.copy(k.target).addScaledVector(dir, k.height / fovH());
    camera.updateProjectionMatrix(); controls.update();
    fit();
  }, [camera, controls, look]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (controls) controls.enableRotate = mode === '3d'; }, [mode, controls]);
  useEffect(() => { if (keep.current) fit(); }, [mode, fitTick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{
    if (frame && controls) {const f=fitPose(!!keep.current);fly(f.pos,f.target,f.zoom);}
    if (frame==='') anim.current?.stop();
  },[frame]);
  useEffect(()=>{
    const cancel=()=>anim.current?.stop();
    const orbit=controls as unknown as THREE.EventDispatcher<{start:object}>;
    orbit?.addEventListener('start',cancel);
    return ()=>{orbit?.removeEventListener('start',cancel); cancel();};
  },[controls]);
  // view offset centers the map in the free area between panels (ortho and perspective)
  useEffect(() => {
    const W = size.width, H = size.height;
    if (W && H) camera.setViewOffset(W, H, (insets.r - insets.l) / 2, (insets.b - insets.t) / 2, W, H);
    camera.updateProjectionMatrix();
  }, [camera, size, insets]);
  const insetKey = `${insets.l}|${insets.r}|${insets.t}|${insets.b}|${size.width}|${size.height}`, lastInsets = useRef('');
  useEffect(() => { if (lastInsets.current && keep.current && frame!=='') fit(); lastInsets.current = insetKey; }, [insetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // refit only on extent changes; folding keeps the expanded bounds, so the camera stays put
  const lastBounds = useRef('');
  useEffect(() => {
    const b = view.bounds, key = [b.x0, b.z0, b.x1, b.z1].map(v => v.toFixed(1)).join();
    if (lastBounds.current && key !== lastBounds.current) fit();
    lastBounds.current = key;
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const id = ui.get().selected ?? ui.get().path?.[0]; if (!id || !controls) return;
    const q = view.pos.get(id); if (!q) return;
    const target = new THREE.Vector3(q[0], look.nodeY, q[2]), dir = viewDir(look, mode);
    if (ortho) { const o = camera as THREE.OrthographicCamera; fly(target.clone().addScaledVector(dir, ORTHO_DIST), target, (o.top - o.bottom) / 34); }
    else fly(target.clone().addScaledVector(dir, 34 / fovH()), target);
  }, [focusTick]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function Cameras({ look, far }: { look: LookDef; far: number }) {
  return look.camera.kind === 'persp'
    ? <PerspectiveCamera makeDefault fov={look.camera.fov ?? 42} near={0.5} far={far} position={[0, 80, 120]} />
    : <OrthographicCamera makeDefault near={-far} far={far} position={[0, 80, 120]} zoom={8} />;
}

export function Scene({ view, nbrs, overlay }: { view: View; nbrs: Map<string, Set<string>>; overlay: ReactNode }) {
  const look = useLookDef();
  const reduced = !!useReducedMotion();
  const tr = useLayoutTransition(view, reduced, look.id);
  const flow = useUI(s => s.flow);
  const info: ViewInfo = useMemo(() => viewInfo(view, look), [view, look]);
  const frame: NodeFrame = useMemo(() => ({ pos: new Float32Array(view.nodes.length * 3), scale: new Float32Array(view.nodes.length) }), [view]);
  const U: SharedUniforms = useMemo(sharedUniforms, []);
  const focus = useFocus(view, nbrs, info);
  const lettering: LetteringState = useMemo(() => ({ fade: new Float32Array(view.islands.length), height: new Float32Array(view.islands.length) }), [view]);
  const obstacles = useMemo<Ctx["obstacles"]>(()=>[],[]);
  const c: Ctx = { obstacles, view, tr, look, info, frame, U, focus, flow, lettering };
  const reg = useMemo<Registry>(() => new Map(), []);
  const b = view.bounds, far = Math.max(b.x1 - b.x0, b.z1 - b.z0) * 4 + 400;
  return (
    <div className="stage">
      <Canvas dpr={[1, 1.75]} shadows="soft" gl={{ antialias: true, powerPreference: 'high-performance' }}
        onPointerMissed={() => ui.set(s => s.traceMode ? {} : { selected: null, path: null })}>
        <color attach="background" args={[look.colors.bg]} />
        <Cameras look={look} far={far} />
        <Animator c={c} reduced={reduced} />
        <group key={`${look.id}:${look.hud}`}>
          {look.lit ? <Lights c={c} /> : null}
          <Floor c={c} />
          <Islands c={c} />
          {look.lettering ? <Lettering c={c} /> : null}
          <Edges c={c} />
          <Plugs c={c} />
          <Flow c={c} reduced={reduced} />
          <Nodes c={c} />
          <BundlePicker c={c} />
        </group>
        <Picker c={c} />
        <LabelProjector c={c} nbrs={nbrs} reg={reg} />
        <OrbitControls makeDefault enableDamping dampingFactor={0.08} maxPolarAngle={Math.PI / 2 - 0.08} screenSpacePanning={false} />
        <CameraRig view={view} look={look} far={far} />
      </Canvas>
      <LabelLayer c={c} nbrs={nbrs} reg={reg} />
      {overlay}
    </div>
  );
}
