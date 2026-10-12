// What the Inspector shows before a selection: summary, request-flow strip, confidence counts, rule-based findings.
// Pure over the graph; every sentence only states what the graph shows.
import type { ArchEdge, ArchGraph, ArchNode, NodeKind } from '../../shared/graph.ts';
import { shortName } from './view.ts';

export type Severity = 1 | 2 | 3;             // 3 = look at this first
export interface Finding {
  id: string;
  severity: Severity;
  title: string;
  text: string;
  /** What "Show" isolates on the map. */
  nodes: string[];
  edges: string[];
  tone: 'warn' | 'req' | 'hook' | 'data' | 'muted';
}

const COMPUTE: NodeKind[] = ['service', 'worker', 'function'];
const STORES: NodeKind[] = ['database', 'storage', 'cache'];
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const num = (n: number) => (n <= 10 ? WORDS[n] : String(n));
const Num = (n: number) => { const w = num(n); return w[0].toUpperCase() + w.slice(1); };
const s = (n: number, one: string, many = one + 's') => (n === 1 ? one : many);
/** "a, b and c" (at most `max` names, then "and N more"). */
export function list(names: string[], max = 6) {
  const u = [...new Set(names)];
  if (u.length <= 1) return u[0] ?? '';
  if (u.length > max) return `${u.slice(0, max).join(', ')} and ${u.length - max} more`;
  return `${u.slice(0, -1).join(', ')} and ${u[u.length - 1]}`;
}

/** Components (no CI/CD) and their connections (no deploys). */
function core(g: ArchGraph, names?: Map<string, string>) {
  // use the map's display names when given, so the Inspector matches the map
  const nodes = g.nodes.filter(n => n.kind !== 'pipeline').map(n => (names?.has(n.id) ? { ...n, label: names.get(n.id)! } : n));
  const byId = new Map(nodes.map(n => [n.id, n]));
  const edges = g.edges.filter(e => e.kind !== 'deploy' && byId.has(e.from) && byId.has(e.to));
  const touch = new Map<string, ArchEdge[]>();
  for (const e of edges) for (const id of [e.from, e.to]) (touch.get(id) ?? touch.set(id, []).get(id)!).push(e);
  return { nodes, byId, edges, touch };
}
const platforms = (nodes: ArchNode[]) => [...new Set(nodes.filter(n => n.kind !== 'external' && n.platform).map(n => n.platform!))];

/** "19 components on 2 platforms, with 32 connections. Most traffic runs through one Rust API on Railway." */
export function summary(g: ArchGraph, names?: Map<string, string>): string {
  const { nodes, edges } = core(g, names), P = platforms(nodes).length;
  const first = `${nodes.length} ${s(nodes.length, 'component')}${P ? ` on ${P === 1 ? 'one platform' : `${P} platforms`}` : ''}, with ${edges.length} ${s(edges.length, 'connection')}.`;
  const h = hub(g, names);
  if (h) {
    const n = h.node, kind = shortName(n);
    const what = /API|Worker|Web/.test(kind) || kind !== n.label ? `one ${kind}` : n.label;
    return `${first} Most traffic runs through ${what}${n.platform ? ` on ${n.platform}` : ''}.`;
  }
  const clients = nodes.filter(n => n.kind === 'client').length, ext = nodes.filter(n => n.kind === 'external').length;
  if (clients && ext) return `${first} Requests start in ${clients} ${s(clients, 'client')} and reach ${ext} third-party ${s(ext, 'service')}.`;
  return first;
}

/** Request-flow strip; empty columns are left out. */
export interface FlowColumn { key: string; label: string; nodes: string[] }
export function flowColumns(g: ArchGraph): FlowColumn[] {
  const { nodes } = core(g);
  const cols: [string, string, NodeKind[]][] = [['clients', 'Clients', ['client']], ['edge', 'Edge', ['edge']], ['compute', 'Compute', COMPUTE],
    ['data', 'Data', ['database', 'cache', 'queue', 'storage']], ['services', 'Services', ['external']]];
  return cols.map(([key, label, kinds]) => ({ key, label, nodes: nodes.filter(n => kinds.includes(n.kind)).map(n => n.id) })).filter(c => c.nodes.length);
}

/** How sure the map is: connections found in code, inferred by heuristics, and proposed by the --ai pass. */
export function confidence(g: ArchGraph) {
  const { edges } = core(g);
  const ai = edges.filter(e => e.label === 'AI-inferred' || e.evidence.some(v => v.extractor === 'llm')).length;
  const inferred = edges.filter(e => e.confidence < 0.6).length;
  return { code: edges.length - inferred - ai, inferred, ai };
}

/** A non-external component that touches at least 40% of connections, or twice as many as the next one. */
function hub(g: ArchGraph, names?: Map<string, string>) {
  const { nodes, edges, touch } = core(g, names);
  const ranked = nodes.filter(n => n.kind !== 'external').map(n => ({ node: n, t: touch.get(n.id)?.length ?? 0 })).sort((a, b) => b.t - a.t);
  const [top, next] = ranked;
  if (!top || edges.length < 4 || top.t < 3) return null;
  if (top.t >= 0.4 * edges.length || top.t >= 2 * (next?.t ?? 0)) return { ...top, total: edges.length };
  return null;
}

export function findings(g: ArchGraph, names?: Map<string, string>): Finding[] {
  const { nodes, byId, edges, touch } = core(g, names);
  const name = (id: string) => byId.get(id)?.label ?? id;
  const out: Finding[] = [];

  const h = hub(g, names);
  if (h) {
    const es = touch.get(h.node.id)!, callers = new Set(es.filter(e => e.to === h.node.id).map(e => e.from)), deps = new Set(es.filter(e => e.from === h.node.id).map(e => e.to));
    out.push({ id: 'hub', severity: 3, tone: 'warn', title: `${h.node.label} carries most of the traffic`,
      text: `${h.t} of ${h.total} connections touch it: ${callers.size} ${s(callers.size, 'caller')} and ${deps.size} ${s(deps.size, 'dependency', 'dependencies')}. If it is down, everything that goes through it stops.`,
      nodes: [h.node.id, ...callers, ...deps], edges: es.map(e => e.id) });
  }

  const direct = edges.filter(e => byId.get(e.from)?.kind === 'client' && byId.get(e.to)?.kind === 'external');
  if (direct.length) {
    const svc = [...new Set(direct.map(e => e.to))], apps = [...new Set(direct.map(e => e.from))];
    out.push({ id: 'direct', severity: 2, tone: 'req', title: `${apps.length === 1 ? name(apps[0]) + ' calls' : 'Apps call'} ${svc.length} ${s(svc.length, 'service')} directly`,
      text: `${list(apps.map(name), 4)} ${apps.length === 1 ? 'talks' : 'talk'} to ${list(svc.map(name))} without going through a backend.`,
      nodes: [...apps, ...svc], edges: direct.map(e => e.id) });
  }

  const hooks = edges.filter(e => e.kind === 'async' && byId.get(e.from)?.kind === 'external');
  if (hooks.length) {
    const from = [...new Set(hooks.map(e => e.from))], to = [...new Set(hooks.map(e => e.to))];
    out.push({ id: 'webhooks', severity: 2, tone: 'hook', title: `${hooks.length} ${s(hooks.length, 'webhook calls', 'webhooks call')} in`,
      text: `${list(from.map(name))} ${from.length === 1 ? 'posts' : 'post'} to ${list(to.map(name))}. These are the calls that come from outside.`,
      nodes: [...from, ...to], edges: hooks.map(e => e.id) });
  }

  const units = nodes.filter(n => COMPUTE.includes(n.kind)).map(n => {
    const own = (touch.get(n.id) ?? []).filter(e => e.from === n.id && STORES.includes(byId.get(e.to)?.kind as NodeKind));
    return { n, own };
  }).filter(u => u.own.length).sort((a, b) => (touch.get(b.n.id)?.length ?? 0) - (touch.get(a.n.id)?.length ?? 0));   // busiest backend first
  if (units.length > 1) {
    const stores = [...new Set(units.flatMap(u => u.own.map(e => e.to)))], dbs = stores.filter(id => byId.get(id)?.kind === 'database');
    const users = new Map<string, number>(); for (const u of units) for (const id of new Set(u.own.map(e => e.to))) users.set(id, (users.get(id) ?? 0) + 1);
    const shared = stores.filter(id => users.get(id)! > 1);
    const uses = units.slice(0, 4).map(u => { const mine = [...new Set(u.own.map(e => e.to))].filter(id => users.get(id) === 1); return mine.length ? `${u.n.label} uses ${list(mine.map(name), 3)}` : ''; })
      .filter(Boolean).join('; ') + (units.length > 4 ? `; and ${units.length - 4} more` : '');
    const share = shared.length ? `${list(units.filter(u => u.own.some(e => shared.includes(e.to))).map(u => u.n.label), 3)} share ${list(shared.map(name), 3)}` : '';
    const unitIds = new Set(units.map(u => u.n.id));
    const both = nodes.filter(n => n.kind === 'client' && new Set(edges.filter(e => e.from === n.id && unitIds.has(e.to)).map(e => e.to)).size > 1);
    const reach = edges.filter(e => unitIds.has(e.to) && byId.get(e.from)?.kind === 'client');
    out.push({ id: 'backends', severity: 1, tone: 'data',
      title: shared.length === stores.length ? `${Num(units.length)} backends share ${num(dbs.length || stores.length)} ${s(dbs.length || stores.length, dbs.length ? 'database' : 'data store')}`
        : dbs.length ? `${Num(units.length)} backends, ${num(dbs.length)} ${s(dbs.length, 'database')}` : `${Num(units.length)} backends with their own storage`,
      text: `${[uses, share].filter(Boolean).join('; ')}.${both.length ? ` ${both.length === 1 ? 'Only ' + both[0].label + ' talks' : list(both.map(x => x.label), 3) + ' talk'} to more than one of them.` : ''}`,
      nodes: [...unitIds, ...stores, ...reach.map(e => e.from)], edges: [...units.flatMap(u => u.own.map(e => e.id)), ...reach.map(e => e.id)] });
  }

  const guesses = edges.filter(e => e.confidence < 0.6);
  if (guesses.length) {
    const why = (e: ArchEdge) => {
      const v = e.evidence[0];
      const basis = e.label ?? (v ? `${v.extractor.replace(/^code:/, '')} in ${v.file.split('/').pop()}${v.line ? ':' + v.line : ''}` : 'no direct evidence');
      return `${name(e.from)} → ${name(e.to)} (${basis})`;
    };
    out.push({ id: 'inferred', severity: 2, tone: 'warn', title: `${guesses.length} ${s(guesses.length, 'connection is', 'connections are')} inferred`,
      text: `${guesses.slice(0, 2).map(why).join('; ')}${guesses.length > 2 ? `; and ${guesses.length - 2} more` : ''}. Worth checking.`,
      nodes: [...new Set(guesses.flatMap(e => [e.from, e.to]))], edges: guesses.map(e => e.id) });
  }

  const orphans = nodes.filter(n => !touch.has(n.id));
  if (orphans.length) {
    out.push({ id: 'orphans', severity: 1, tone: 'muted', title: `${orphans.length} ${s(orphans.length, "component isn't", "components aren't")} connected to anything`,
      text: `${list(orphans.map(n => n.label), 4)}. That may mean a missed link, or code nobody calls.`, nodes: orphans.map(n => n.id), edges: [] });
  }

  // low severity: a choice, but a single point of failure
  const P = platforms(nodes), hosted = nodes.filter(n => n.kind !== 'external' && n.kind !== 'client' && n.platform);
  if (P.length === 1 && hosted.length >= 2) {
    out.push({ id: 'platform', severity: 1, tone: 'muted', title: `Everything runs on ${P[0]}`,
      text: `All ${hosted.length} hosted components are on one platform, so an outage there takes all of them down.`, nodes: hosted.map(n => n.id), edges: [] });
  }

  return out.map((f, k) => ({ f, k })).sort((a, b) => b.f.severity - a.f.severity || a.k - b.k).slice(0, 5).map(x => x.f);
}
