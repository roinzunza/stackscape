// Translate the bounded execution graph to display beats. A beat can contain
// several independent transfers. Synthetic returns never enter the saved graph.
import { explore, type Flow } from '../../shared/flow.ts';
import type { Entity, SystemGraph } from '../../shared/system.ts';

export const tones = {
  request: '#7556dc',
  response: '#16876e',
  query: '#326cd6',
  result: '#078579',
  cache: '#c66b19',
  event: '#bb4387',
  error: '#d34247',
  local: '#70668e',
};
export interface Transfer {
  op: Entity;
  kind: keyof typeof tones;
  title: string;
  from?: string;
  to?: string;
  edge?: string;
  schema?: Entity;
  producer?: Entity;
  simulated?: boolean;
}
export type Beat = Transfer[];
const parallel = (label?: string) => label?.startsWith('parallel ');

export function selectPath(g: SystemGraph, entry: Entity, choices: Record<string, string>) {
  const selected: Record<string, string> = Object.create(null);
  const forks = [];
  const all = explore(g, entry.id);
  for (const n of all.steps) {
    const edges = all.outgoing.get(n.id) ?? [];
    const options = [...new Set(edges.flatMap((e) => (e.branch && !parallel(e.branch) ? [e.branch] : [])))];
    if (!options.length) continue;
    selected[n.id] = choices[n.id] ?? options.find((s) => s === 'then' || s === 'success') ?? options[0];
    forks.push({ n, options });
  }
  const flow = forks.length ? explore(g, entry.id, selected) : all;
  return { flow, selected, forks: forks.filter((f) => flow.steps.includes(f.n)) };
}

function zip(lanes: Beat[][]) {
  const beats: Beat[] = [];
  for (const lane of lanes) lane.forEach((beat, i) => (beats[i] ??= []).push(...beat));
  return beats;
}

export function present(g: SystemGraph, flow: Flow, detailed = false): Beat[] {
  const entry = flow.steps[0];
  if (!entry) return [];
  const label = (id?: string) => g.nodes.get(id ?? '')?.label;
  function transfer(
    op: Entity,
    kind: Transfer['kind'],
    title: string,
    reverse = false,
    simulated = false,
    schema?: Entity
  ): Transfer {
    const owner = op.owner;
    const target = op.target;
    const route = (from: string, to: string) => (g.out.get(from) ?? []).find((e) => e.kind === 'dependsOn' && e.to === to)?.id;
    const edge =
      target && owner
        ? (route(owner, target) ?? (op.details?.role === 'consumer' ? route(target, owner) : undefined))
        : undefined;
    return { op, kind, title, edge, from: reverse && target ? target : owner, to: reverse ? owner : target, simulated, schema };
  }
  function describe(n: Entity, context: Entity): Beat[] {
    const d = n.details ?? {};
    const target = label(n.target);
    const observed = n.provenance === 'observed';
    const replies = !observed && !!n.target;
    const call = (flow.outgoing.get(n.id) ?? []).find((e) => e.kind === 'calls');
    const handler = call && g.nodes.get(call.to);
    const one = (step: Transfer) => [[step]];
    if (d.direction === 'error' || d.error === 'true') return one(transfer(n, 'error', 'Handle error'));
    if (d.direction === 'response') return one(transfer(n, 'response', 'Return HTTP response', true, false, context));
    if (d.check) return one(transfer(n, 'local', 'Call ' + n.label + ' · possible ' + d.check));
    if (d.database || d.orm) {
      const write = (g.out.get(n.id) ?? []).some((e) => e.kind === 'writes');
      const beats = one(transfer(n, 'query', (write ? 'Write to ' : 'Query ') + (target ?? d.database ?? d.model)));
      if (replies) beats.push([transfer(n, 'result', 'Return database result', true, true)]);
      return beats;
    }
    if (d.cache) {
      const read = (g.out.get(n.id) ?? []).some((e) => e.kind === 'reads');
      const beats = one(
        transfer(n, 'cache', (read ? 'Read from ' : 'Run ' + d.cache.toUpperCase() + ' on ') + (target ?? 'cache'))
      );
      if (replies) beats.push([transfer(n, 'response', 'Return cache reply', true, true)]);
      return beats;
    }
    if (d.topic) {
      const consume = d.role === 'consumer';
      const event = transfer(n, 'event', (consume ? 'Consume ' : 'Publish ') + d.topic, consume);
      if (consume) {
        const topics = (g.incoming.get(n.id) ?? []).filter((e) => e.kind === 'consumes');
        const sources = topics.flatMap((topic) =>
          (g.incoming.get(topic.from) ?? []).filter((e) => e.kind === 'publishes' && flow.steps.includes(g.nodes.get(e.from)!))
        );
        if (sources.length === 1) event.producer = g.nodes.get(sources[0].from);
      }
      return one(event);
    }
    if (n.kind === 'endpoint') return one(transfer(n, 'request', 'Receive ' + n.label, false, false, n));
    if (d.http || d['rpc.method'] || d.method) {
      const dest = target ?? d.host ?? d['rpc.service'] ?? d.path ?? n.label;
      return one(transfer(n, 'request', 'Call ' + dest, false, false, handler?.kind === 'endpoint' ? handler : undefined));
    }
    if (n.kind === 'job') return one(transfer(n, 'local', 'Start scheduled job'));
    if (n.kind === 'transformation' || n.mapping) return one(transfer(n, 'local', 'Transform payload', false, false, context));
    if (
      observed ||
      n.entry ||
      n.provenance === 'unresolved' ||
      (n.kind === 'operation' && n.details && !call && !d.control && !d.direction)
    )
      return one(transfer(n, 'local', n.label));
    return [];
  }

  if (flow.provenance === 'observed') {
    // Only group recorded intervals with a shared overlap. Never infer overlap from presentation order.
    const result: Beat[] = [];
    let until = -Infinity;
    for (const n of flow.steps) {
      const start = Number(n.details?.startMs),
        duration = Number(n.details?.durationMs);
      const beat = describe(n, entry)[0];
      if (detailed || !(start < until && duration > 0)) {
        result.push([]);
        until = Infinity;
      }
      result.at(-1)!.push(...beat);
      until = Math.min(until, start + duration);
    }
    return result;
  }

  const seen = new Set<string>();
  const messages = new Set<Entity>();
  // A callee is explored before its caller's continuation. Parallel lanes run
  // up to their common join, including operations inside imported helpers.
  function visit(n: Entity, context: Entity, stop?: string): Beat[] {
    if (n.id === stop || seen.has(n.id)) return [];
    seen.add(n.id);
    if (n.entry) context = n;
    const links = flow.outgoing.get(n.id) ?? [];
    const lanes = links
      .filter((e) => parallel(e.branch))
      .sort((a, b) => a.branch!.localeCompare(b.branch!, undefined, { numeric: true }));
    const beats = describe(n, context);
    if (detailed && !beats.length) beats.push([transfer(n, 'local', n.label)]);
    if (lanes.length) {
      const join = linksToJoin(
        flow,
        lanes.map((e) => e.to),
        g
      );
      const branches = lanes.map((e) => visit(g.nodes.get(e.to)!, context, join?.id ?? stop));
      beats.push(...zip(branches));
      if (join && !branches.some((b) => b.at(-1)?.some((t) => t.kind === 'error'))) beats.push(...visit(join, context, stop));
      return beats;
    }
    const d = n.details;
    let endpoint: Entity | undefined;
    for (const e of links) {
      const child = g.nodes.get(e.to)!;
      if (e.kind === 'publishes') messages.add(child);
      if (e.kind !== 'calls') continue;
      if (child.kind === 'endpoint') endpoint = child;
      const sub = visit(child, context, stop);
      beats.push(...sub);
      if (sub.at(-1)?.some((t) => t.kind === 'error')) return beats;
    }
    if (n.target && (d?.http || d?.['rpc.method'])) {
      beats.push([transfer(n, 'response', 'Return ' + (d.http ? 'HTTP' : 'RPC') + ' response', true, true, endpoint)]);
    }
    if (
      d?.direction === 'return' &&
      n.mapping &&
      context.kind === 'endpoint' &&
      n.evidence[0]?.file === context.evidence[0]?.file &&
      (n.evidence[0]?.line ?? 0) <= (context.evidence[0]?.endLine ?? 0)
    ) {
      beats.push([transfer(n, 'response', 'Return response', false, false, context)]);
    }
    for (const e of links)
      if (e.kind !== 'calls' && e.kind !== 'publishes') beats.push(...visit(g.nodes.get(e.to)!, context, stop));
    return beats;
  }
  const result = visit(entry, entry);
  for (const topic of messages) {
    if (detailed) result.push([transfer(topic, 'local', topic.label)]);
    const consumers = (flow.outgoing.get(topic.id) ?? []).filter((e) => e.kind === 'consumes');
    result.push(...zip(consumers.map((e) => visit(g.nodes.get(e.to)!, topic))));
  }
  return result.length ? result : [[transfer(entry, 'local', entry.label)]];
}

// Find a shared downstream join without enumerating paths. Ignore calls and
// message delivery here, since joins live in the spawning scope.
function linksToJoin(flow: Flow, starts: string[], g: SystemGraph) {
  const counts = new Map<string, number>();
  for (const id of starts) {
    const todo = new Set([id]);
    for (const current of todo) {
      const n = g.nodes.get(current)!;
      if (n.details?.control === 'join' || (n.kind === 'operation' && !n.details && (g.incoming.get(n.id)?.length ?? 0) > 1)) {
        counts.set(current, (counts.get(current) ?? 0) + 1);
        if (counts.get(current) === starts.length) return n;
      }
      for (const e of flow.outgoing.get(current) ?? [])
        if (e.kind === 'flowsTo' || e.kind === 'transforms' || e.kind === 'returns') todo.add(e.to);
    }
  }
}
