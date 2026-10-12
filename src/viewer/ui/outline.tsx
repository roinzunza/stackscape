// Stack outline: groups and their components, then third-party shelves. Rows are windowed for thousands of components.
import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import type { ArchGraph, ArchNode } from '../../shared/graph.ts';
import { groupsOf, type GroupInfo, type View } from '../model/view.ts';
import { GROUP_BY, GROUP_BY_LABEL } from '../model/grouping.ts';
import { I, Icon, KindDot, select, selectGroupId } from './parts.tsx';
import { ui, useUI } from '../state/store.ts';
import { useLookDef } from '../state/theme.ts';

type Row = { t: 'group'; g: GroupInfo } | { t: 'node'; n: ArchNode; g: GroupInfo } | { t: 'sub'; label: string };
const H = { group: 34, node: 26, sub: 34 };
const OVERSCAN = 8;

export function Outline({ graph, view, drawer }: { graph: ArchGraph; view: View; drawer: boolean }) {
  const look = useLookDef();
  const q = useUI(s => s.search).trim().toLowerCase(), selected = useUI(s => s.selected), hiddenGroups = useUI(s => s.hiddenGroups);
  const groupBy = useUI(s => s.groupBy);
  const groups = useMemo(() => groupsOf(graph, groupBy).map(g => ({ ...g, members: g.members.map(n => (view.labels.has(n.id) ? { ...n, label: view.labels.get(n.id)! } : n)) })), [graph, view.labels, groupBy]);
  const deg = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of graph.edges) if (e.kind !== 'deploy') { m.set(e.from, (m.get(e.from) ?? 0) + 1); m.set(e.to, (m.get(e.to) ?? 0) + 1); }
    return m;
  }, [graph]);
  // search keeps a group when its name or any member matches
  const rows = useMemo<Row[]>(() => {
    const hit = (n: ArchNode) => `${n.label} ${n.tech ?? ''} ${n.dir ?? ''}`.toLowerCase().includes(q);
    const out: Row[] = [];
    let sub = false;
    for (const g of groups) {
      const members = !q || g.label.toLowerCase().includes(q) ? g.members : g.members.filter(hit);
      if (!members.length) continue;
      if (g.shelf && !sub) { out.push({ t: 'sub', label: 'Third-party services' }); sub = true; }
      out.push({ t: 'group', g });
      if (!hiddenGroups.has(g.id)) for (const n of [...members].sort((a, b) => (deg.get(b.id) ?? 0) - (deg.get(a.id) ?? 0) || a.label.localeCompare(b.label))) out.push({ t: 'node', n, g });
    }
    return out;
  }, [groups, q, deg, hiddenGroups]);
  const tops = useMemo(() => { let y = 0; return rows.map(r => { const t = y; y += H[r.t]; return t; }).concat(y); }, [rows]);
  const total = tops[tops.length - 1];

  const scroller = useRef<HTMLDivElement>(null);
  const [win, setWin] = useState({ top: 0, h: 600 });
  useEffect(() => {
    const el = scroller.current; if (!el) return;
    const on = () => setWin({ top: el.scrollTop, h: el.clientHeight });
    on(); el.addEventListener('scroll', on, { passive: true }); const ro = new ResizeObserver(on); ro.observe(el);
    return () => { el.removeEventListener('scroll', on); ro.disconnect(); };
  }, []);
  const first = Math.max(0, upper(tops, win.top) - 1 - OVERSCAN), last = Math.min(rows.length, upper(tops, win.top + win.h) + OVERSCAN);

  // the keyboard-active row isolates on the map like a hover
  const [active, setActive] = useState(-1);
  const focusRow = (i: number) => {
    setActive(i); const r = rows[i]; if (!r) return;
    hover(r, view);
    const el = scroller.current; if (el && (tops[i] < el.scrollTop || tops[i + 1] > el.scrollTop + el.clientHeight)) el.scrollTop = tops[i] - el.clientHeight / 2;
  };
  const onKey = (e: React.KeyboardEvent) => {
    const step = (d: number) => { let i = active; do i += d; while (rows[i] && rows[i].t === 'sub'); if (rows[i]) focusRow(i); };
    if (e.key === 'ArrowDown') { e.preventDefault(); step(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
    else if (e.key === 'Enter' && rows[active]) open(rows[active], view, graph);
    else if (e.key === 'Escape') { unhover(); setActive(-1); }
  };
  const parts = graph.nodes.filter(n => n.kind !== 'pipeline').length;
  const platformOrder = groups.filter(g => !g.shelf);
  const swatch = (g: GroupInfo) => {
    const box = { id: g.id, platform: g.platform, x0: 0, z0: 0, x1: 0, z1: 0, shelf: g.shelf ? { side: 'bottom' as const, category: g.category } : undefined };
    const role = g.shelf ? 'shelf' : g.members.every(n => n.kind === 'edge') ? 'round' : 'block';
    const k = platformOrder.indexOf(g);
    return { fill: look.islandFill(box, role, k), tab: look.tabFill(box, role, k) };
  };

  return <motion.aside className={`stack surface${drawer ? ' drawer' : ''}`} aria-label="Stack outline"
    initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }} transition={{ duration: 0.18 }}>
    <header><h2>Stack</h2><span>{q ? `${rows.filter(r => r.t === 'node').length} of ${parts}` : `${parts} parts`}</span>
      <button className="iconbtn sm" aria-label="Hide the stack outline" title="Hide" onClick={() => ui.set({ outlineOpen: false })}><Icon d={I.x} size={13} /></button>
    </header>
    <GroupByBar view={view} />
    <div className="tree" ref={scroller} tabIndex={0} role="tree" aria-label="Components by group" onKeyDown={onKey} onMouseLeave={unhover}
      aria-activedescendant={active >= 0 ? `row-${active}` : undefined}>
      <div style={{ height: total, position: 'relative' }}>
        {rows.slice(first, last).map((r, k) => {
          const i = first + k, style = { position: 'absolute' as const, top: tops[i], left: 0, right: 0, height: H[r.t] };
          if (r.t === 'sub') return <div key={'s' + i} className="subh" style={style}>{r.label}</div>;
          if (r.t === 'group') {
            const sw = swatch(r.g), off = hiddenGroups.has(r.g.id), on = selected === 'group:' + r.g.id;
            return <div key={'g' + r.g.id} id={`row-${i}`} role="treeitem" aria-expanded={!off} className={`grp-h${on ? ' on' : ''}${i === active ? ' act' : ''}${off ? ' off' : ''}`} style={style}
              onMouseEnter={() => hover(r, view)} onClick={() => open(r, view, graph)}>
              <i className="sw" style={{ background: r.g.shelf ? sw.tab : sw.fill, boxShadow: r.g.shelf ? undefined : `inset 0 0 0 2px ${sw.tab}` }} />
              <b>{r.g.label}</b>
              <button className="eye" aria-label={off ? `Show ${r.g.label}` : `Hide ${r.g.label}`} title={off ? 'Show on the map' : 'Hide from the map'}
                onClick={e => { e.stopPropagation(); const s = new Set(ui.get().hiddenGroups); if (off) s.delete(r.g.id); else s.add(r.g.id); ui.set({ hiddenGroups: s, selected: null, hoverGroup: null }); }}>
                <Icon d={off ? I.eyeOff : I.eye} size={13} /></button>
              <small>{r.g.members.length}</small>
            </div>;
          }
          const sel = selected === r.n.id;
          return <div key={r.n.id} id={`row-${i}`} role="treeitem" className={`row${sel ? ' sel' : ''}${i === active ? ' act' : ''}`} style={style}
            onMouseEnter={() => hover(r, view)} onClick={() => open(r, view, graph)}>
            <KindDot kind={r.n.kind} size={11} /><span>{mark(r.n.label, q)}</span><small>{deg.get(r.n.id) ?? 0}</small>
          </div>;
        })}
      </div>
      {!rows.length && <p className="empty">Nothing matches “{q}”.</p>}
    </div>
    <footer>
      <div className="lg"><i style={{ background: look.colors.edges.sync }} />Request</div>
      <div className="lg"><i style={{ background: look.colors.edges.data }} />Data access</div>
      <div className="lg"><i style={{ background: look.colors.edges.async }} />Webhook (calls in)</div>
      <div className="lg"><i className="thick" />Thicker pipe = more calls</div>
    </footer>
  </motion.aside>;
}

/** Service (backend plus its data), Platform (where things run) or Folder (repo structure). */
export function GroupByBar({ view }: { view: View }) {
  const groupBy = useUI(s => s.groupBy), fell = view.grouping.effective !== view.grouping.mode;
  return <div className="groupby">
    <div className="seg mini" role="radiogroup" aria-label="Group by">
      {GROUP_BY.map(m => <button key={m} role="radio" aria-checked={groupBy === m} aria-pressed={groupBy === m} onClick={() => ui.set({ groupBy: m })}
        title={m === 'service' ? 'Each backend with the data only it uses' : m === 'platform' ? 'Where things run' : 'How the repo is laid out'}>{GROUP_BY_LABEL[m]}</button>)}
    </div>
    {fell && <p className="note">Too many {view.grouping.mode === 'service' ? 'services' : 'folders'} to group by; showing platforms.</p>}
  </div>;
}

/** First row whose top is after y. */
function upper(tops: number[], y: number) { let lo = 0, hi = tops.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (tops[m] <= y) lo = m + 1; else hi = m; } return lo; }
/** Itself, or the cluster of its folded group. */
const shown = (view: View, id: string) => (view.index.has(id) ? id : view.nodes.find(n => n.members?.includes(id))?.id ?? null);
function hover(r: Row, view: View) {
  if (r.t === 'node') ui.set({ hovered: shown(view, r.n.id), hoverGroup: null });
  else if (r.t === 'group') ui.set({ hoverGroup: r.g.id, hovered: null });
}
function unhover() { ui.set({ hovered: null, hoverGroup: null }); }
function open(r: Row, view: View, graph: ArchGraph) {
  if (r.t === 'node') { select(view, graph, r.n.id); if (window.innerWidth < 1100) ui.set({ outlineOpen: false }); }
  else if (r.t === 'group') selectGroupId(r.g.id);
}
function mark(label: string, q: string) {
  if (!q) return label;
  const i = label.toLowerCase().indexOf(q); if (i < 0) return label;
  return <>{label.slice(0, i)}<mark>{label.slice(i, i + q.length)}</mark>{label.slice(i + q.length)}</>;
}
