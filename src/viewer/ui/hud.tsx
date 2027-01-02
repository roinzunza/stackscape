// Panels float over a full-bleed map and report the space they cover (`insets`) so the camera frames the rest.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { ArchGraph, NodeKind } from '../../shared/graph.ts';
import { KIND_LABEL } from '../../shared/graph.ts';
import type { View } from '../model/view.ts';
import {Architecture,Minimap} from './architecture.tsx';
import { Explorer } from './explorer.tsx';
import { Inspector } from './inspector.tsx';
import { GroupByBar, Outline } from './outline.tsx';
import { I, Icon, KindDot, relTime, select, useDismiss, useWindowSize } from './parts.tsx';
import { ui, useUI } from '../state/store.ts';
import { LOOK_DEFS, LOOKS, SHOW_LOOKS, useLookDef } from '../state/theme.ts';

export const BP = { outline: 1100, sheet: 760 };
const KIND_ORDER: NodeKind[] = ['client', 'edge', 'service', 'worker', 'function', 'database', 'cache', 'queue', 'storage', 'external', 'pipeline'];

export function HUD({ graph, view }: { graph: ArchGraph; view: View }) {
  const explorer = useUI(s => s.explorer);
  const panel = useUI(s=>s.flowPanel);
  const { w, h } = useWindowSize();
  const minimap=useUI(s=>s.minimap);
  const tool=useUI(s=>s.tool);
  const outlineOpen = useUI(s => s.outlineOpen)&&!tool;
  const wide = w >= BP.outline, phone = w < BP.sheet;
  // crossing a breakpoint resets the outline: docked if wide, else a closed drawer
  const lastWide = useRef(wide);
  useEffect(() => { if (lastWide.current !== wide) { ui.set({ outlineOpen: wide }); lastWide.current = wide; } }, [wide]);
  useEffect(() => {
    const inspector = !explorer || panel;
    const insets = { l: wide && (outlineOpen||tool) ? 268 + 24 : 0, r: phone || !inspector ? 0 : 336 + 24,
      t: explorer ? 116 : 64, b: (phone && inspector ? Math.round(h * (explorer ? 0.30 : 0.42)) + 12 : 0) + (explorer ? 114 : 0) };
    const cur = ui.get().insets;
    if (cur.l !== insets.l || cur.r !== insets.r || cur.t !== insets.t || cur.b !== insets.b) ui.set({ insets });
  }, [w, h, wide, phone, tool, outlineOpen, panel, explorer]);
  return <>
    <TopBar graph={graph} view={view} wide={wide} phone={phone} />
    <AnimatePresence>{outlineOpen && <Outline key="outline" graph={graph} view={view} drawer={!wide} />}</AnimatePresence>
    {!wide && outlineOpen && <div className="scrim" onClick={() => ui.set({ outlineOpen: false })} />}
    {explorer ? <Explorer graph={graph} view={view} sheet={phone} /> : <Inspector graph={graph} view={view} sheet={phone} />}
    {(tool==='service'||tool==='ask')&&<Architecture key={tool} graph={graph} inside={tool==='service'}/>}
    {minimap&&!phone&&<Minimap view={view}/>}
    <TraceBanner view={view} />
    {!phone && !explorer && <Hint />}
  </>;
}

// ---------------- top bar
function TopBar({ graph, view, wide, phone }: { graph: ArchGraph; view: View; wide: boolean; phone: boolean }) {
  const explorer = useUI(s => s.explorer);
  const mode = useUI(s => s.view), outlineOpen = useUI(s => s.outlineOpen);
  const scanned = relTime(graph.scannedAt), ref = graph.repo.ref;
  return <header className="top">
    <div className="proj surface">
      {(!wide || !outlineOpen) && <button className="iconbtn" aria-label="Show the stack outline" title="Stack outline" onClick={() => ui.set({ tool:null,outlineOpen: true })}><Icon d={I.outline} size={16} /></button>}
      <div className="mark" aria-hidden>{(graph.repo.name[0] ?? 's').toLowerCase()}</div>
      <div className="proj-t"><b>{graph.repo.name}</b>{!phone && (scanned || ref) && <span>{[scanned && `scanned ${scanned}`, ref].filter(Boolean).join(' · ')}</span>}</div>
    </div>
    <Search graph={graph} view={view} compact={phone} />
    <div className="seg surface" role="group" aria-label="View">
      {!phone&&<button title="Architecture questions" onClick={()=>ui.set({tool:'ask',explorer:false,spot:null,selected:null,path:null})}>Ask</button>}
      {(['3d', '2d'] as const).map(m => <button key={m} aria-pressed={mode === m} onClick={() => ui.set({ view: m })}>{m.toUpperCase()}</button>)}
      {(explorer || document.querySelector('meta[name="stackscape-live"]') || graph.system?.nodes.some(n => n.entry)) && <button aria-pressed={explorer} onClick={() => ui.set({ tool:null,spot:null,explorer: !explorer, selected:null, path:null, traceMode:false })}>Flows</button>}
    </div>
    {SHOW_LOOKS && !phone && <LookMenu />}
    <SchemeToggle />
    <ViewMenu graph={graph} view={view} />
  </header>;
}

function Search({ graph, view, compact }: { graph: ArchGraph; view: View; compact: boolean }) {
  const q = useUI(s => s.search);
  const [open, setOpen] = useState(false), [expanded, setExpanded] = useState(false);
  const input = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null);
  const mac = typeof navigator !== 'undefined' && /Mac|iP(hone|ad)/.test(navigator.platform);
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setExpanded(true); requestAnimationFrame(() => input.current?.focus()); } };
    window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on);
  }, []);
  useDismiss(open, () => setOpen(false), box);
  const results = useMemo(() => {
    const t = q.trim().toLowerCase(); if (!t) return [];
    return graph.nodes.filter(n => `${n.label} ${n.tech ?? ''} ${n.platform ?? ''} ${n.dir ?? ''}`.toLowerCase().includes(t)).slice(0, 8);
  }, [q, graph]);
  const pick = (id: string) => { select(view, graph, id, true, true); setOpen(false); input.current?.blur(); setExpanded(false); };
  if (compact && !expanded) return <button className="search surface iconbtn" aria-label="Search" onClick={() => { setExpanded(true); requestAnimationFrame(() => input.current?.focus()); }}><Icon d={I.search} size={15} /></button>;
  return <div className={`search surface${compact ? ' over' : ''}`} role="search" ref={box} onClick={() => input.current?.focus()}>
    <Icon d={I.search} size={15} />
    <input ref={input} value={q} placeholder="Find a component, service or file…" aria-label="Search components"
      onFocus={() => setOpen(true)} onBlur={() => compact && !q && setTimeout(() => setExpanded(false), 150)}
      onChange={e => { ui.set({ search: e.target.value }); setOpen(true); }}
      onKeyDown={e => {
        if (e.key === 'Enter' && results[0]) pick(results[0].id);
        if (e.key === 'Escape') { ui.set({ search: '' }); input.current?.blur(); setExpanded(false); }
      }} />
    {!q && !compact && <kbd>{mac ? '⌘K' : 'Ctrl K'}</kbd>}
    {q && <button className="iconbtn sm" aria-label="Clear search" onClick={e => { e.stopPropagation(); ui.set({ search: '' }); }}><Icon d={I.x} size={13} /></button>}
    <AnimatePresence>{open && results.length > 0 && (
      <motion.ul className="results surface" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.12 }}>
        {results.map(n => <li key={n.id}><button onMouseDown={e => { e.preventDefault(); pick(n.id); }} onMouseEnter={() => ui.set({ hovered: n.id })} onMouseLeave={() => ui.set({ hovered: null })}>
          <KindDot kind={n.kind} /><span>{n.label}</span><em>{n.tech ?? KIND_LABEL[n.kind]}</em></button></li>)}
      </motion.ul>)}</AnimatePresence>
  </div>;
}

function SchemeToggle() {
  const scheme = useUI(s => s.scheme), dark = scheme === 'dark';
  return <button className="look surface scheme" aria-label={dark ? 'Switch to light' : 'Switch to dark'} title={dark ? 'Light theme' : 'Dark theme'}
    onClick={() => ui.set({ scheme: dark ? 'light' : 'dark' })}><Icon d={dark ? I.sun : I.moon} size={15} /></button>;
}

function LookMenu() {
  const look = useLookDef(), [open, setOpen] = useState(false), ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  const swatch = (l: typeof look) => l.id === 'clay' ? '#c9b8f3' : l.id === 'minimal' ? '#9ec5ff' : '#d6372a';
  return <div className="menu" ref={ref}>
    <button className="look surface" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
      <i style={{ background: swatch(look) }} />{look.label}<Icon d={I.chev} size={12} />
    </button>
    {open && <div className="pop surface" role="menu">
      {LOOKS.map(l => { const d = LOOK_DEFS[l]; return <button key={l} role="menuitemradio" aria-checked={l === look.id} className={l === look.id ? 'on' : ''} onClick={() => { ui.set({ look: l }); setOpen(false); }}>
        <i style={{ background: swatch(d) }} />{d.label}<kbd>{d.key.toUpperCase()}</kbd></button>; })}
    </div>}
  </div>;
}

function ViewMenu({ graph, view }: { graph: ArchGraph; view: View }) {
  const [open, setOpen] = useState(false), ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  const minimap=useUI(s=>s.minimap);
  const flow = useUI(s => s.flow), low = useUI(s => s.lowConfidence), deploy = useUI(s => s.showDeploy), hidden = useUI(s => s.hiddenKinds), collapsed = useUI(s => s.collapsed);
  const counts = useMemo(() => graph.nodes.reduce<Record<string, number>>((m, n) => ((m[n.kind] = (m[n.kind] ?? 0) + 1), m), {}), [graph]);
  const kinds = KIND_ORDER.filter(k => counts[k] && k !== 'pipeline');
  const toggleKind = (k: NodeKind) => { const s = new Set(hidden); if (s.has(k)) s.delete(k); else s.add(k); ui.set({ hiddenKinds: s, selected: null, path: null }); };
  return <div className="menu" ref={ref}>
    <button className="look surface" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)} title="View options"><Icon d={I.sliders} size={15} /><span className="hide-sm">View</span></button>
    {open && <div className="pop surface wide" role="menu">
      <div className="pop-row">
      <button className="link" onClick={()=>{ui.set({tool:'ask',explorer:false,selected:null,path:null});setOpen(false)}}>Ask the graph</button>
      {document.fullscreenEnabled&&<button className="link" onClick={()=>{setOpen(false); void (document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen()).catch(()=>{})}}>{document.fullscreenElement?'Exit fullscreen':'Fullscreen'}</button>}
      </div>
      <Switch label="Minimap" on={minimap} set={v=>ui.set({minimap:v})}/>
      <Switch label="Animate request flow" on={flow} set={v => ui.set({ flow: v })} />
      <Switch label="Low-confidence links" on={low} set={v => ui.set({ lowConfidence: v })} />
      {counts.pipeline ? <Switch label="CI/CD deploys" on={deploy} set={v => ui.set({ showDeploy: v })} /> : null}
      <div className="pop-h">Group by</div>
      <GroupByBar view={view} />
      <div className="pop-h">Kinds</div>
      <div className="kinds">{kinds.map(k => <button key={k} className={hidden.has(k) ? 'off' : ''} aria-pressed={!hidden.has(k)} onClick={() => toggleKind(k)}>
        <KindDot kind={k} />{KIND_LABEL[k]}<b>{counts[k]}</b></button>)}</div>
      <div className="pop-row">
        <button className="link" onClick={() => ui.set({ collapsed: new Set(graph.groups.map(g => g.id).concat('third-party')), selected: null, path: null })}>Collapse all</button>
        <button className="link" disabled={!collapsed.size} onClick={() => ui.set({ collapsed: new Set(), selected: null, path: null })}>Expand all</button>
      </div>
    </div>}
  </div>;
}
function Switch({ label, on, set }: { label: string; on: boolean; set: (v: boolean) => void }) {
  return <button className="switch" role="menuitemcheckbox" aria-checked={on} onClick={() => set(!on)}><span>{label}</span><span className={`sw${on ? ' on' : ''}`}><i /></span></button>;
}

// ---------------- trace banner & hint
function TraceBanner({ view }: { view: View }) {
  const trace = useUI(s => s.traceMode), from = useUI(s => s.traceFrom), path = useUI(s => s.path);
  const label = (id: string) => view.nodes[view.index.get(id) ?? -1]?.label ?? id;
  return <AnimatePresence>{trace && (
    <motion.div className="trace surface" initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 30, opacity: 0 }}>
      <Icon d={I.trace} size={15} />
      {!from && <span>Click where the request starts.</span>}
      {from && !path && <span>From <b>{label(from)}</b>. Now click where it ends.</span>}
      {path && <ol className="steps">{path.map((id, i) => <li key={id + i}>{label(id)}</li>)}</ol>}
      <button className="iconbtn sm" aria-label="Exit trace" onClick={() => ui.set({ traceMode: false, traceFrom: null, path: null })}><Icon d={I.x} size={14} /></button>
    </motion.div>)}</AnimatePresence>;
}
function Hint() {
  const sel = useUI(s => s.selected), trace = useUI(s => s.traceMode);
  return <AnimatePresence>{!sel && !trace && <motion.p className="hint" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
    Hover anything to isolate it · click to inspect · drag to orbit</motion.p>}</AnimatePresence>;
}
