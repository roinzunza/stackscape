import { SystemGraph, type Entity, type Link } from './system.ts';

const execution = new Set(['calls', 'returns', 'publishes', 'consumes', 'transforms', 'flowsTo']);
export function explore(graph: SystemGraph, entry: string, choices: Record<string, string> = {}) {
  const result = graph.walk(entry, {
    depth: 64,
    limit: 300,
    budget: 1500,
    accept: (e) => execution.has(e.kind) && (!e.branch || !choices[e.from] || choices[e.from] === e.branch),
  });
  const outgoing = new Map<string, Link[]>();
  const incoming = new Map<string, number>();
  for (const e of result.edges) {
    if (!outgoing.has(e.from)) outgoing.set(e.from, []);
    outgoing.get(e.from)!.push(e);
    incoming.set(e.to, (incoming.get(e.to) ?? 0) + 1);
  }
  // A presentation order only. Visit callees before continuations and defer joins until all reachable parents appear.
  const steps: Entity[] = [],
    seen = new Set<string>();
  const pending = [entry];
  for (const root of result.nodes) {
    if (!seen.has(root.id) && !pending.length) pending.push(root.id);
    while (pending.length) {
      const id = pending.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      steps.push(graph.nodes.get(id)!);
      const links = outgoing.get(id) ?? [];
      for (const e of links.sort((a, b) => Number(a.kind === 'calls') - Number(b.kind === 'calls'))) {
        incoming.set(e.to, incoming.get(e.to)! - 1);
        if (!incoming.get(e.to)) pending.push(e.to);
      }
    }
  }
  const observed = steps.length > 0 && steps.every((n) => n.provenance === 'observed');
  if (observed) steps.sort((a, b) => Number(a.details?.startMs) - Number(b.details?.startMs));
  return {
    ...result,
    steps,
    outgoing,
    provenance: observed ? 'observed' : 'inferred',
    confidence: Math.min(...steps.map((s) => s.confidence), ...result.edges.map((e) => e.confidence)),
  };
}
export type Flow = ReturnType<typeof explore>;

export function schemaFor(g: SystemGraph, entry: Entity, name?: string) {
  if (!name) return;
  const matches = [...g.nodes.values()].filter(
    (n) => n.kind === 'schema' && n.label === name && n.evidence[0]?.file === entry.evidence[0]?.file
  );
  if (matches.length === 1) return matches[0];
}

export function simulate(schema?: Entity) {
  if (!schema?.fields) return;
  const examples = new Map<string, string | number | boolean>([
    ['string', 'example'],
    ['str', 'example'],
    ['int', 1],
    ['float', 1],
    ['number', 1],
    ['boolean', false],
    ['bool', false],
  ]);
  const entries = Object.entries(schema.fields).filter(
    ([k, v]) => !/secret|password|token|auth|cookie|key|credential/i.test(k) && examples.has(v)
  );
  if (entries.length)
    return {
      provenance: 'simulated',
      confidence: schema.confidence,
      value: Object.fromEntries(entries.map(([k, v]) => [k, examples.get(v)!])),
    };
}

// Only compare direct property expressions. Equal field names across modules do not establish identity.
export function lineage(flow: Flow, field: string, file: string) {
  return flow.steps.filter(
    (n) =>
      n.evidence[0]?.file === file &&
      (Object.values(n.mapping ?? {}).includes(field) || n.details?.arguments?.split(/, | · /).includes(field))
  );
}

export function messages(flow: Flow) {
  const nodes = new Map(flow.steps.map((n) => [n.id, n]));
  return flow.steps.map((n) => {
    const parent = flow.edges.find((e) => e.to === n.id);
    const source = parent && nodes.get(parent.from);
    const from = source?.target ?? source?.owner ?? source?.id ?? n.owner ?? n.id;
    const caller = n.owner ?? from;
    const response = n.details?.direction === 'response' && n.target;
    const async = parent?.kind === 'publishes' || parent?.kind === 'consumes';
    return {
      from: response ? n.target! : async || (parent?.kind === 'calls' && !n.target) ? from : caller,
      to: response ? caller : (n.target ?? n.owner ?? n.id),
      arrow: parent?.kind === 'returns' ? '-->>' : async ? '-)' : '->>',
      label: [parent?.branch, n.label].filter(Boolean).join(' '),
    };
  });
}

export function sequence(g: SystemGraph, flow: Flow) {
  const actors = new Map<string, string>();
  const actor = (id: string) => {
    if (!actors.has(id)) actors.set(id, 'P' + actors.size);
    return actors.get(id)!;
  };
  const safe = (s: string) =>
    s
      .replace(/[^a-zA-Z0-9 ./_-]/g, ' ')
      .slice(0, 100)
      .replace(/\bend\b/gi, '(end)');
  const lines = messages(flow).map((m) => '  ' + actor(m.from) + m.arrow + actor(m.to) + ': ' + safe(m.label));
  return [
    'sequenceDiagram',
    '  %% ' + flow.provenance + ' exploration order',
    ...Array.from(actors, ([id, alias]) => '  participant ' + alias + ' as ' + safe(g.nodes.get(id)?.label ?? 'unknown')),
    ...lines,
  ].join('\n');
}
