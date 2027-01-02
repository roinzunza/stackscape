// Inspector (right): a system overview, or the selected component, group or pipe with its dependencies and evidence.
import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { ArchEdge, ArchGraph, ArchNode, Evidence } from '../../shared/graph.ts';
import { SystemGraph, systemData } from '../../shared/system.ts';
import { KIND_LABEL } from '../../shared/graph.ts';
import { confidence, findings, flowColumns, summary, type Finding } from '../model/findings.ts';
import { Glyph } from './glyphs.tsx';
import { CATEGORY_LABEL, categoryOf, groupsOf, type Bundle, type GroupBy, type GroupInfo, type View } from '../model/view.ts';
import { back, evidenceUrl, I, Icon, KindDot, select, selectGroupId } from './parts.tsx';
import { ui, useUI } from '../state/store.ts';
import { useLookDef } from '../state/theme.ts';

function useModel(graph: ArchGraph, labels: Map<string, string>, groupBy: GroupBy) {
  return useMemo(() => {
    const byId = new Map(graph.nodes.map(n => [n.id, labels.has(n.id) ? { ...n, label: labels.get(n.id)! } : n]));
    const groups = groupsOf(graph, groupBy), groupOf = new Map<string, GroupInfo>();
    for (const g of groups) for (const n of g.members) groupOf.set(n.id, g);
    const edges = graph.edges.filter(e => e.kind !== 'deploy' && byId.has(e.from) && byId.has(e.to));
    for (const g of groups) g.members = g.members.map(n => byId.get(n.id)!);
    return { byId, groups, groupOf, edges };
  }, [graph, labels, groupBy]);
}
type Model = ReturnType<typeof useModel>;

export function Inspector({ graph, view, sheet }: { graph: ArchGraph; view: View; sheet: boolean }) {
  const sel = useUI(s => s.selected), groupBy = useUI(s => s.groupBy), m = useModel(graph, view.labels, groupBy);
  let body: React.ReactNode, key = sel ?? 'overview';
  const node = sel ? m.byId.get(sel) : undefined;
  if (sel?.startsWith('bundle:')) {
    const b = view.bundles.find(x => x.id === sel);
    body = b ? <BundleState graph={graph} view={view} m={m} b={b} /> : <Overview graph={graph} view={view} m={m} />;
  } else if (sel?.startsWith('group:') || sel?.startsWith('cluster:')) {
    const gid = sel.replace(/^(group|cluster):/, ''), g = m.groups.find(x => x.id === gid);
    body = g ? <GroupState graph={graph} view={view} m={m} g={g} /> : <Overview graph={graph} view={view} m={m} />;
  } else if (node) body = <ComponentState graph={graph} view={view} m={m} n={node} />;
  else { body = <Overview graph={graph} view={view} m={m} />; key = 'overview'; }
  return <aside className={`insp surface${sheet ? ' sheet' : ''}`} aria-live="polite" aria-label="Inspector">
    <AnimatePresence mode="wait" initial={false}>
      <motion.div key={key} className="insp-b" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.14 }}>{body}</motion.div>
    </AnimatePresence>
  </aside>;
}

// ---------------- overview
function Overview({ graph, view, m }: { graph: ArchGraph; view: View; m: Model }) {
  const spot = useUI(s => s.spot);
  const cols = useMemo(() => flowColumns(graph), [graph]), fs = useMemo(() => findings(graph, view.labels), [graph, view.labels]), conf = useMemo(() => confidence(graph), [graph]);
  const colSpot = (key: string, nodes: string[]) => { const ns = new Set(nodes); return { key: 'flow:' + key, nodes, edges: m.edges.filter(e => ns.has(e.from) || ns.has(e.to)).map(e => e.id) }; };
  const show = (f: Finding) => ui.set(s => ({ spot: s.spot?.key === 'finding:' + f.id ? null : { key: 'finding:' + f.id, nodes: f.nodes, edges: f.edges }, selected: null }));
  return <>
    <div><h1>{graph.repo.name}</h1><p className="lede">{summary(graph, view.labels)}</p></div>
    {cols.length > 1 && <section><h2>How a request flows</h2>
      <div className="flow" style={{ gridTemplateColumns: `repeat(${cols.length}, 1fr)` }}>
        {cols.map(c => <button key={c.key} onMouseEnter={() => ui.set({ hoverSpot: colSpot(c.key, c.nodes) })} onMouseLeave={() => ui.set({ hoverSpot: null })}
          onFocus={() => ui.set({ hoverSpot: colSpot(c.key, c.nodes) })} onBlur={() => ui.set({ hoverSpot: null })} title={`Show the ${c.label.toLowerCase()} on the map`}>
          <b>{c.nodes.length}</b><span>{c.label}</span></button>)}
      </div></section>}
    {fs.length > 0 && <section><h2>Findings</h2>
      <div className="find">{fs.map(f => { const on = spot?.key === 'finding:' + f.id; return <button key={f.id} className={on ? 'on' : ''} aria-pressed={on} onClick={() => show(f)}>
        <i className={`tone-${f.tone}`} /><div><b>{f.title}</b><span>{f.text}</span></div><small>{on ? 'Showing' : 'Show'}</small></button>; })}</div></section>}
    <section><h2>Confidence</h2><div className="kv">
      <span className="chip">{conf.code} from code</span>
      {conf.inferred > 0 && <span className="chip">{conf.inferred} inferred <span className="tag">check</span></span>}
      {conf.ai > 0 && <span className="chip">{conf.ai} AI-inferred</span>}
    </div></section>
  </>;
}

// ---------------- component
const DATA_KINDS = new Set(['database', 'storage', 'cache', 'queue']);
/** Third-party category, Data, or platform group. */
function bucket(m: Model, o: ArchNode) {
  if (o.kind === 'external') return CATEGORY_LABEL[categoryOf(o)];
  if (DATA_KINDS.has(o.kind)) return 'Data';
  return m.groupOf.get(o.id)?.label ?? 'Other';
}
function useGroupColors() {
  const look = useLookDef();
  return (g?: GroupInfo) => {
    if (!g) return '#6b6b78';
    const box = { id: g.id, platform: g.platform, x0: 0, z0: 0, x1: 0, z1: 0, shelf: g.shelf ? { side: 'bottom' as const, category: g.category } : undefined };
    const role = g.shelf ? 'shelf' : g.members.every(n => n.kind === 'edge') ? 'round' : 'block';
    return look.tabFill(box, role, 0);
  };
}
function ComponentState({ graph, view, m, n }: { graph: ArchGraph; view: View; m: Model; n: ArchNode }) {
  const look = useLookDef(), history = useUI(s => s.history), tabOf = useGroupColors();
  const out = m.edges.filter(e => e.from === n.id), inn = m.edges.filter(e => e.to === n.id);
  const hooks = inn.filter(e => e.kind === 'async' && m.byId.get(e.from)?.kind === 'external').length;
  const grouped = (list: [ArchEdge, ArchNode][]) => {
    const by = new Map<string, [ArchEdge, ArchNode][]>();
    for (const x of list) { const k = bucket(m, x[1]); (by.get(k) ?? by.set(k, []).get(k)!).push(x); }
    return [...by].sort((a, b) => b[1].length - a[1].length);
  };
  const deps = grouped(out.map(e => [e, m.byId.get(e.to)!])), users = grouped(inn.map(e => [e, m.byId.get(e.from)!]));
  const g = m.groupOf.get(n.id), prev = history[history.length - 1];
  const prevLabel = prev && (m.byId.get(prev)?.label ?? m.groups.find(x => 'group:' + x.id === prev)?.label);
  const shown = view.index.has(n.id) ? n.id : view.nodes.find(v => v.members?.includes(n.id))?.id ?? n.id;
  return <>
    <nav className="crumbs"><button className="back" onClick={() => ui.set({ selected: null, history: [] })}>← Overview</button>
      {prevLabel && <button className="back" onClick={back}>‹ {prevLabel}</button>}</nav>
    <div>
      <div className="kv badges"><span className="chip k"><KindDot kind={n.kind} size={9} />{KIND_LABEL[n.kind]}</span>
        {g && <button className="chip plat" style={{ background: tabOf(g), borderColor: tabOf(g) }} onClick={() => selectGroupId(g.id)}>{g.label}</button>}</div>
      <h1>{n.label}</h1>
      {graph.system?.nodes.some(v=>v.owner===n.id)&&<button className="link" onClick={()=>ui.set(s=>({tool:'service',serviceId:n.id,focusTick:s.focusTick+1}))}>Explore inside →</button>}
      <p className="lede">{[n.tech ?? (n.kind === 'external' ? 'External service' : KIND_LABEL[n.kind]), n.platform && n.platform !== g?.label ? n.platform : null].filter(Boolean).join(' · ')}
        {n.dir && n.dir !== '.' && <> · <code>{n.dir}/</code></>}</p>
    </div>
    <div className="stats"><div><b>{out.length}</b><span>calls out</span></div><div><b>{inn.length}</b><span>called by</span></div><div><b>{hooks}</b><span>webhooks in</span></div></div>
    {deps.length > 0 && <section><h2>Depends on</h2><Deps rows={deps} graph={graph} view={view} kindColor={k => look.colors.edges[k]} /></section>}
    {users.length > 0 && <section><h2>Used by</h2><Deps rows={users} graph={graph} view={view} kindColor={k => look.colors.edges[k]} /></section>}
    <Impact graph={graph} id={n.id} />
    <section><h2>Why it's on the map</h2><EvidenceList graph={graph} ev={n.evidence} tokens={tokensFor(n)} /></section>
    <Actions graph={graph} id={n.id} trace={() => ui.set({ traceMode: true, traceFrom: shown, path: null, selected: shown })} />
  </>;
}
function Deps({ rows, graph, view, kindColor }: { rows: [string, [ArchEdge, ArchNode][]][]; graph: ArchGraph; view: View; kindColor: (k: ArchEdge['kind']) => string }) {
  const shown = (id: string) => (view.index.has(id) ? id : view.nodes.find(v => v.members?.includes(id))?.id ?? null);
  return <div className="dep">{rows.map(([k, xs]) => <div className="dep-row" key={k}><span>{k}</span><div>
    {xs.map(([e, o]) => <button key={e.id} title={`${e.protocol ?? e.kind}${e.confidence < 0.6 ? ' · inferred' : ''}`}
      onMouseEnter={() => ui.set({ hovered: shown(o.id) })} onMouseLeave={() => ui.set({ hovered: null })} onClick={() => { ui.set({ hovered: null }); select(view, graph, o.id); }}>
      <i style={{ background: kindColor(e.kind) }} />{o.label}{e.confidence < 0.6 && <em>?</em>}</button>)}
  </div></div>)}</div>;
}

// ---------------- group
function GroupState({ graph, view, m, g }: { graph: ArchGraph; view: View; m: Model; g: GroupInfo }) {
  const tabOf = useGroupColors(), collapsed = useUI(s => s.collapsed), history = useUI(s => s.history);
  const ids = new Set(g.members.map(n => n.id));
  const deg = (id: string) => m.edges.filter(e => e.from === id || e.to === id).length;
  const pairs = useMemo(() => {
    const by = new Map<string, { other: GroupInfo; out: number; in: number }>();
    for (const e of m.edges) {
      const a = ids.has(e.from), b = ids.has(e.to); if (a === b) continue;
      const other = m.groupOf.get(a ? e.to : e.from); if (!other) continue;
      const x = by.get(other.id) ?? by.set(other.id, { other, out: 0, in: 0 }).get(other.id)!;
      if (a) x.out++; else x.in++;
    }
    return [...by.values()].sort((p, q) => q.out + q.in - p.out - p.in);
  }, [g, m]); // eslint-disable-line react-hooks/exhaustive-deps
  const out = pairs.reduce((s, p) => s + p.out, 0), inn = pairs.reduce((s, p) => s + p.in, 0);
  const folded = collapsed.has(g.id), island = view.islands.find(i => i.id === g.id);
  const fold = () => { const c = new Set(ui.get().collapsed); if (c.has(g.id)) c.delete(g.id); else c.add(g.id); ui.set({ collapsed: c }); };
  const ev = g.members.flatMap(n => n.evidence.slice(0, 2).map(v => ({ ...v, who: n.label })));
  return <>
    <nav className="crumbs"><button className="back" onClick={() => ui.set({ selected: null, history: [] })}>← Overview</button>
      {history.length > 0 && <button className="back" onClick={back}>‹ Back</button>}</nav>
    <div>
      <div className="kv badges"><span className="chip plat" style={{ background: tabOf(g), borderColor: tabOf(g) }}>{island && <Glyph name={island.glyph} size={12} />}{g.shelf ? 'Third-party' : g.platform ?? 'Group'}</span></div>
      <h1>{g.label}</h1>{island?.subtitle && <p className="lede">{island.subtitle}</p>}
    </div>
    <div className="stats"><div><b>{g.members.length}</b><span>components</span></div><div><b>{out}</b><span>calls out</span></div><div><b>{inn}</b><span>called by</span></div></div>
    <section><h2>Inside</h2>
      <ul className="list">{g.members.slice(0, 100).map(n => <li key={n.id}><button onClick={() => select(view, graph, n.id)}
        onMouseEnter={() => ui.set({ hovered: view.index.has(n.id) ? n.id : null })} onMouseLeave={() => ui.set({ hovered: null })}>
        <KindDot kind={n.kind} /><span>{n.label}</span><small>{deg(n.id)}</small></button></li>)}
        {g.members.length > 100 && <li className="muted small">…and {g.members.length - 100} more (use search)</li>}</ul></section>
    {pairs.length > 0 && <section><h2>Connections</h2>
      <ul className="list">{pairs.slice(0, 30).map(p => <li key={p.other.id}><button onClick={() => selectGroupId(p.other.id)}
        onMouseEnter={() => ui.set({ hoverGroup: p.other.id })} onMouseLeave={() => ui.set({ hoverGroup: null })}>
        <i className="sw" style={{ background: tabOf(p.other) }} /><span>{p.other.label}</span><small>{[p.out && `${p.out} out`, p.in && `${p.in} in`].filter(Boolean).join(' · ')}</small></button></li>)}</ul></section>}
    <section><h2>Why it's on the map</h2><EvidenceList graph={graph} ev={ev} /></section>
    <div className="acts"><button className="pri" onClick={fold}>{folded ? 'Unfold on the map' : 'Fold on the map'}</button><CopyLink id={'group:' + g.id} /></div>
  </>;
}

// ---------------- pipe
function BundleState({ graph, view, m, b }: { graph: ArchGraph; view: View; m: Model; b: Bundle }) {
  const look = useLookDef(), label = (gid: string) => view.islands.find(i => i.id === gid)?.label ?? gid;
  const real = b.edges.flatMap(e => e.src);
  return <>
    <nav className="crumbs"><button className="back" onClick={() => ui.set({ selected: null })}>← Overview</button></nav>
    <div><h1>{label(b.a)} {b.webhook ? '←' : '→'} {label(b.b)}</h1>
      <p className="lede">{real.length} connection{real.length === 1 ? '' : 's'} in this pipe{b.webhook ? ', all webhooks calling in' : ''}.</p></div>
    <section><h2>In this pipe</h2>
      <ul className="conns">{real.map(e => <Conn key={e.id} graph={graph} view={view} m={m} e={e} color={look.colors.edges[e.kind]} />)}</ul></section>
  </>;
}
function Conn({ graph, view, m, e, color }: { graph: ArchGraph; view: View; m: Model; e: ArchEdge; color: string }) {
  const [open, setOpen] = useState(false), a = m.byId.get(e.from), b = m.byId.get(e.to);
  return <li className="conn">
    <div className="conn-row"><i style={{ background: color }} />
      <button className="link strong" onClick={() => select(view, graph, e.from)}>{a?.label}</button><span className="muted">→</span>
      <button className="link strong" onClick={() => select(view, graph, e.to)}>{b?.label}</button>
      <button className="link tiny" onClick={() => setOpen(o => !o)} aria-expanded={open}>{open ? 'hide' : 'why?'}</button></div>
    {open && <EvidenceList graph={graph} ev={e.evidence} tokens={b ? tokensFor(b) : []} />}
  </li>;
}

// ---------------- evidence
/** Words to highlight in a snippet: name, tech and id parts. */
function tokensFor(n: ArchNode) {
  const words = `${n.label} ${n.tech ?? ''} ${n.id.split(':').pop() ?? ''}`.split(/[^A-Za-z0-9]+/).filter(w => w.length >= 3 && !/^(the|app|api|web|and|with|native)$/i.test(w));
  return [...new Set(words.map(w => w.toLowerCase()))];
}
function highlight(text: string, tokens: string[]) {
  if (!tokens.length) return text;
  const re = new RegExp(`([A-Za-z0-9_]*(?:${tokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})[A-Za-z0-9_]*)`, 'gi');
  return text.split(re).map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p));
}
export function EvidenceList({ graph, ev, tokens = [] }: { graph: ArchGraph; ev: (Evidence & { who?: string })[]; tokens?: string[] }) {
  const [all, setAll] = useState(false);
  if (!ev.length) return <p className="muted small">No direct evidence recorded.</p>;
  const shown = all ? ev : ev.slice(0, 3);
  return <div className="evs">{shown.map((e, i) => {
    const url = evidenceUrl(graph, e), loc = `${e.file}${e.line ? `:${e.line}` : ''}`;
    return <div className="ev" key={i}>
      <header>{url ? <a href={url} target="_blank" rel="noreferrer"><code>{loc}</code></a> : <code>{loc}</code>}<span>{e.who ?? e.extractor.replace(/^code:/, '')}</span></header>
      {e.snippet && <pre>{highlight(e.snippet, tokens)}</pre>}
    </div>;
  })}
    {ev.length > 3 && <button className="link" onClick={() => setAll(a => !a)}>{all ? 'Show less' : `+${ev.length - 3} more`}</button>}
  </div>;
}

function Actions({ graph, id, trace }: { graph: ArchGraph; id: string; trace: () => void }) {
  void graph;
  return <div className="acts"><button className="pri" onClick={trace}><Icon d={I.trace} size={14} />Trace from here</button><CopyLink id={id} /></div>;
}
function CopyLink({ id }: { id: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    const u = new URL(location.href); u.searchParams.set('focus', id);
    try { history.replaceState(null, '', u); } catch { /* file:// in some browsers */ }
    try { await navigator.clipboard.writeText(u.toString()); } catch { /* clipboard blocked: the URL bar has it */ }
    setDone(true); setTimeout(() => setDone(false), 1400);
  };
  return <button onClick={copy}><Icon d={I.link} size={14} />{done ? 'Copied' : 'Copy link'}</button>;
}

function Impact({graph,id}:{graph:ArchGraph;id:string}) {
  const [open,set] = useState(false);
  const g = useMemo(()=>open ? new SystemGraph(systemData({...graph,system:undefined,edges:graph.edges.filter(e=>e.kind!=='deploy')})) : null,[open,graph]);
  return <details onToggle={e=>set(e.currentTarget.open)}><summary className="link">Dependency impact</summary>
    {g && [true,false].map(reverse=>{
      const result = g.walk(id,{reverse});
      return <p key={String(reverse)}><b>{reverse?'Potential blast radius':'Downstream dependencies'} · {result.nodes.length-1}{result.limited?' +':''}</b>
        {result.cycle && ' · reachable cycle'}<br/>{result.nodes.slice(1).map(n=>n.label).join(', ')}</p>;
    })}
  </details>;
}
