/// <reference types="vite/client" />
import { StrictMode, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { motion } from 'motion/react';
import { isGraph, type ArchGraph } from '../shared/graph.ts';
import { buildView, defaultCollapsed } from './model/view.ts';
import { Scene } from './scene/scene.tsx';
import { ui, useUI } from './state/store.ts';
import { HUD } from './ui/hud.tsx';
import { select } from './ui/parts.tsx';
import { LOOK_DEFS, LOOKS, SHOW_LOOKS, initialLook, initialScheme, lookDefOf, saveLook, saveScheme } from './state/theme.ts';
// label fonts are bundled (Latin only) so the map works offline and never calls a font CDN
import '@fontsource/fredoka/latin-600.css';
import '@fontsource/fredoka/latin-700.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import '@fontsource/jost/latin-600.css';
import '@fontsource/jost/latin-800.css';
import '@fontsource/instrument-sans/latin-400.css';
import '@fontsource/instrument-sans/latin-500.css';
import '@fontsource/instrument-sans/latin-600.css';
import '@fontsource/instrument-sans/latin-700.css';
import './styles.css';

function App({ graph }: { graph: ArchGraph }) {
  const hiddenKinds = useUI(s => s.hiddenKinds), showDeploy = useUI(s => s.showDeploy), low = useUI(s => s.lowConfidence), collapsed = useUI(s => s.collapsed), hiddenGroups = useUI(s => s.hiddenGroups), groupBy = useUI(s => s.groupBy);
  // left-to-right flow on every screen: on phones the Inspector is a bottom sheet, so the free area is wide
  const view = useMemo(() => buildView(graph, { hiddenKinds, showDeploy, minConfidence: low ? 0 : 0.6, collapsed, hiddenGroups, groupBy }), [graph, hiddenKinds, showDeploy, low, collapsed, hiddenGroups, groupBy]);
  // new grouping, new group ids: reset folding and drop selections of groups that no longer exist
  const lastGroupBy = useRef(groupBy);
  useEffect(() => {
    if (lastGroupBy.current === groupBy) return; lastGroupBy.current = groupBy;
    const s = ui.get();
    ui.set({ collapsed: defaultCollapsed(graph, groupBy), hiddenGroups: new Set(), hoverGroup: null, selected: s.selected?.startsWith('group:') || s.selected?.startsWith('cluster:') ? null : s.selected });
    try { localStorage.setItem('stackscape.groupBy', groupBy); } catch { /* private window */ }
  }, [groupBy, graph]);
  const nbrs = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const e of view.edges) { (m.get(e.from) ?? m.set(e.from, new Set()).get(e.from)!).add(e.to); (m.get(e.to) ?? m.set(e.to, new Set()).get(e.to)!).add(e.from); }
    return m;
  }, [view]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (['INPUT','SELECT'].includes((e.target as HTMLElement)?.tagName)) return;
      if (e.key === 'Escape') ui.set({ tool:null, selected: null, path: null, traceFrom: null, traceMode: false, spot: null, history: [] });
      else if (e.key === 'f') ui.set(s => ({ fitTick: s.fitTick + 1 }));
      else if (e.key === 't') ui.set(s => ({ traceMode: !s.traceMode, traceFrom: null, path: null }));
      else if (e.key === '2' || e.key === '3') ui.set({ view: e.key === '2' ? '2d' : '3d' });
      else if (SHOW_LOOKS && !e.metaKey && !e.ctrlKey && !e.altKey) { const l = LOOKS.find(x => LOOK_DEFS[x].key === e.key.toLowerCase()); if (l) ui.set({ look: l }); }
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, []);
  // ?focus=<id> (from "Copy link") opens on that component or group
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('focus'); if (!id) return;
    if (id.startsWith('group:')) ui.set({ selected: id });
    else if (graph.nodes.some(n => n.id === id)) select(view, graph, id, false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // dev only: expose UI state and view to browser tests (never in the built file)
  if (import.meta.env.DEV) (window as unknown as { __ss: unknown }).__ss = { ui, view, graph };
  return <Scene view={view} nbrs={nbrs} overlay={<HUD graph={graph} view={view} />} />;
}

function DropZone({ onLoad }: { onLoad: (g: ArchGraph) => void }) {
  const [err, setErr] = useState('');
  const read = async (f?: File | null) => {
    if (!f) return;
    try { const g = JSON.parse(await f.text()); if (!isGraph(g)) throw new Error(); onLoad(g); }
    catch { setErr('That file is not a stackscape graph. Run `npx stackscape --json graph.json` to make one.'); }
  };
  return <div className="drop" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); read(e.dataTransfer.files[0]); }}>
    <motion.div className="drop-card" initial={{ scale: 0.96, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}>
      <span className="logo big" aria-hidden><i /><i /><i /></span>
      <h1>stackscape</h1>
      <p>Drop a <code>graph.json</code> here, or pick one.</p>
      <label className="btn primary">Choose file<input type="file" accept="application/json,.json" hidden onChange={e => read(e.target.files?.[0])} /></label>
      {err && <p className="err">{err}</p>}
    </motion.div>
  </div>;
}

function Root() {
  const [graph, setGraph] = useState<ArchGraph | null>(() => {
    try {
      const raw = document.getElementById('stackscape-data')?.textContent; const g = raw ? JSON.parse(raw) : null;
      if (!isGraph(g)) return null;
      const options = JSON.parse(document.getElementById('stackscape-options')?.textContent ?? 'null');
      ui.set({ explorer: !!options?.flows, collapsed: defaultCollapsed(g, ui.get().groupBy) }); return g;
    } catch { return null; }
  });
  const load = (g: ArchGraph) => { ui.set({ collapsed: defaultCollapsed(g, ui.get().groupBy) }); setGraph(g); };
  // dev server: the map comes from GET /graph.json (a live scan of STACKSCAPE_REPO)
  const [devState, setDevState] = useState<'idle' | 'loading' | string>(import.meta.env.DEV && !graph ? 'loading' : 'idle');
  useEffect(() => {
    if (devState !== 'loading') return;
    fetch('/graph.json').then(r => r.json()).then(g => {
      if (isGraph(g)) { load(g); setDevState('idle'); } else setDevState(g?.error ? `Scan failed: ${g.error}` : 'idle');
    }).catch(e => setDevState(String(e)));
  }, [devState]);
  if (graph) return <App graph={graph} />;
  if (devState === 'loading') return <div className="drop"><p className="muted">Scanning…</p></div>;
  if (devState !== 'idle') return <div className="drop"><p className="err">{devState}</p></div>;
  return <DropZone onLoad={load} />;
}

// keep <html data-look/data-scheme/data-hud> in step for the CSS, and save changes
ui.set({ look: initialLook(), scheme: initialScheme() });
try { const gb = localStorage.getItem('stackscape.groupBy'); if (gb === 'service' || gb === 'platform' || gb === 'folder') ui.set({ groupBy: gb }); } catch { /* storage blocked */ }
let shown = { look: ui.get().look, scheme: ui.get().scheme };
const paint = () => {
  const { look, scheme } = ui.get(), d = document.documentElement.dataset;
  d.look = look; d.scheme = scheme; d.hud = lookDefOf(look, scheme).hud;
};
paint();
ui.subscribe(() => {
  const { look, scheme } = ui.get(); if (look === shown.look && scheme === shown.scheme) return;
  if (look !== shown.look) saveLook(look);
  if (scheme !== shown.scheme) saveScheme(scheme);
  shown = { look, scheme }; paint();
});

createRoot(document.getElementById('root')!).render(<StrictMode><Root /></StrictMode>);
