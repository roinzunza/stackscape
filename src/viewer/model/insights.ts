import { explore, schemaFor, simulate, type Flow } from '../../shared/flow.ts';
import type { SystemGraph, Entity } from '../../shared/system.ts';
import type { Beat } from './playback.ts';

export type Sample = Record<string, string | number | boolean>;
export function requestFields(g: SystemGraph, entry: Entity): Sample {
  return simulate(schemaFor(g, entry, entry.details?.request))?.value ?? {};
}
// Only compare direct properties of a typed inline request within the route.
export function evaluateRequest(g: SystemGraph, entry: Entity, input: Sample) {
  const choices: Record<string, string> = {};
  const shape = requestFields(g, entry),
    arg = entry.details?.parameters?.split(',')[0],
    source = entry.evidence[0];
  if (!arg || !source?.line || !source.endLine || entry.provenance === 'observed') return choices;
  for (const n of explore(g, entry.id).steps) {
    const d = n.details,
      e = n.evidence[0];
    if (
      d?.control !== 'branch' ||
      !d.field?.startsWith(arg + '.') ||
      e?.file !== source.file ||
      !e.line ||
      e.line < source.line ||
      e.line > source.endLine
    )
      continue;
    const field = d.field.slice(arg.length + 1);
    if (!Object.hasOwn(shape, field) || !Object.hasOwn(input, field)) continue;
    const a = input[field],
      b = /^(true|false)$/.test(d.value) ? d.value === 'true' : Number(d.value);
    if (typeof a !== typeof shape[field] || (typeof a === 'number' && !Number.isFinite(a))) continue;
    let ok: boolean;
    switch (d.operator) {
      case 'truthy':
        ok = !!a;
        break;
      case 'falsy':
        ok = !a;
        break;
      case '===':
        ok = a === b;
        break;
      case '!==':
        ok = a !== b;
        break;
      default:
        if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(b) || !['<', '>', '<=', '>='].includes(d.operator))
          continue;
        ok = d.operator === '<' ? a < b : d.operator === '>' ? a > b : d.operator === '>=' ? a >= b : a <= b;
    }
    choices[n.id] = ok ? 'then' : 'else';
  }
  return choices;
}

// Follow argument positions only over resolved calls. Keep aliases scoped to
// the callee body and record evidence at each use, including object projections.
export function uses(flow: Flow, field: string, file: string) {
  const found = new Map<Entity, string>();
  const byId = new Map(flow.steps.map((n) => [n.id, n]));
  const pending = [{ field, file, lo: 0, hi: Infinity }];
  const seen = new Set<string>();
  while (pending.length && seen.size < 64) {
    const q = pending.pop()!,
      key = JSON.stringify(q);
    if (seen.has(key)) continue;
    seen.add(key);
    for (const n of flow.steps) {
      const e = n.evidence[0];
      if (e?.file !== q.file || !e.line || e.line < q.lo || e.line > q.hi) continue;
      const args = n.details?.arguments?.split(' · ') ?? [];
      const outputs = Object.entries(n.mapping ?? {})
        .filter(([, v]) => v === q.field)
        .map(([k]) => k);
      if (outputs.length || args.some((v) => v.split(', ').includes(q.field)) || n.details?.field === q.field)
        found.set(n, q.field + (outputs.length ? ' → ' + outputs.join(', ') : ''));
      for (const edge of flow.outgoing.get(n.id) ?? []) {
        if (edge.kind !== 'calls') continue;
        const callee = byId.get(edge.to),
          site = callee?.evidence[0];
        if (!site?.line || !site.endLine) continue;
        const names = callee?.details?.parameters?.split(',') ?? [];
        args.forEach((v, i) => {
          const alias = names[i];
          if (v === q.field && alias && alias !== '?')
            pending.push({ field: alias, file: site.file, lo: site.line!, hi: site.endLine! });
        });
      }
    }
  }
  return flow.steps.filter((n) => found.has(n)).map((n) => ({ n, expression: found.get(n)! }));
}

export interface Fault {
  id: string;
  reason: string;
}
export function interrupt(beats: Beat[], fault?: Fault): Beat[] {
  if (!fault) return beats;
  const i = beats.findIndex((b) => b.some((t) => t.op.id === fault.id && !t.simulated));
  if (i < 0) return beats;
  const t = beats[i].find((t) => t.op.id === fault.id)!;
  return [
    ...beats.slice(0, i + 1),
    [{ op: t.op, from: t.to ?? t.from, kind: 'error', simulated: true, title: fault.reason + ' · recovery unknown' }],
  ];
}

export function dependents(g: SystemGraph, id: string) {
  return g.walk(id, { reverse: true, accept: (e) => e.kind === 'dependsOn', limit: 150 });
}
export function metrics(g: SystemGraph) {
  const groups = new Map<string, { count: number; errors: number; times: number[]; events: [number, number][]; slow: Entity }>();
  for (const n of g.nodes.values()) {
    const d = n.details;
    if (n.provenance !== 'observed' || !d || d.direction === 'response') continue;
    const t = Number(d.startMs),
      ms = Number(d.durationMs);
    if (!Number.isFinite(t) || !Number.isFinite(ms) || ms < 0) continue;
    const name = d.service ?? 'Unmapped';
    const row = groups.get(name) ?? { count: 0, errors: 0, times: [] as number[], events: [] as [number, number][], slow: n };
    row.count++;
    if (d.error === 'true') row.errors++;
    row.times.push(ms);
    if (ms > Number(row.slow.details?.durationMs)) row.slow = n;
    if (ms > 0) row.events.push([t, 1], [t + ms, -1]);
    groups.set(name, row);
  }
  return Array.from(groups, ([name, r]) => {
    let active = 0,
      peak = 0;
    for (const [, v] of r.events.sort(([a, x], [b, y]) => a - b || x - y)) peak = Math.max(peak, (active += v));
    return {
      name,
      count: r.count,
      errors: r.errors,
      peak,
      p95: r.times.sort((a, b) => a - b)[Math.ceil(0.95 * r.count) - 1],
      slow: r.slow,
    };
  });
}
