import type { ArchGraph, Evidence, NodeKind } from './graph.ts';

export type EntityKind =
  | NodeKind
  | 'application'
  | 'method'
  | 'endpoint'
  | 'table'
  | 'topic'
  | 'job'
  | 'schema'
  | 'field'
  | 'operation'
  | 'transformation';
export type Relation =
  | 'calls'
  | 'reads'
  | 'writes'
  | 'publishes'
  | 'consumes'
  | 'returns'
  | 'transforms'
  | 'dependsOn'
  | 'exposes'
  | 'contains'
  | 'flowsTo';
export type Provenance = 'confirmed' | 'inferred' | 'simulated' | 'observed' | 'unresolved';
interface Finding {
  id: string;
  evidence: Evidence[];
  provenance: Provenance;
  confidence: number;
}
export interface Entity extends Finding {
  kind: EntityKind;
  label: string;
  owner?: string;
  target?: string;
  entry?: boolean;
  details?: Record<string, string>;
  fields?: Record<string, string>;
  mapping?: Record<string, string>;
}
export interface Link extends Finding {
  from: string;
  to: string;
  kind: Relation;
  branch?: string;
}
export interface SystemData {
  nodes: Entity[];
  edges: Link[];
  limited?: boolean;
}
export const key = (...parts: (string | number)[]) => JSON.stringify(parts);

export function systemData(g: ArchGraph): SystemData {
  return {
    nodes: [...g.nodes.map((n) => ({ ...n, provenance: 'inferred' as const })), ...(g.system?.nodes ?? [])],
    edges: [
      ...g.edges.map((e) => ({ ...e, kind: 'dependsOn' as const, provenance: 'inferred' as const })),
      ...(g.system?.edges ?? []),
    ],
  };
}

interface Limits {
  reverse?: boolean;
  depth?: number;
  limit?: number;
  budget?: number;
  accept?: (e: Link) => boolean;
}
export class SystemGraph {
  nodes = new Map<string, Entity>();
  out = new Map<string, Link[]>();
  incoming = new Map<string, Link[]>();
  constructor(readonly data: SystemData) {
    for (const n of data.nodes) this.nodes.set(n.id, n);
    for (const e of data.edges) {
      if (!this.nodes.has(e.from) || !this.nodes.has(e.to)) continue;
      for (const [index, id] of [
        [this.out, e.from],
        [this.incoming, e.to],
      ] as const) {
        if (!index.has(id)) index.set(id, []);
        index.get(id)!.push(e);
      }
    }
  }
  toJSON() {
    return this.data;
  }

  // BFS retains joins and back edges. Limits bound work even for dense or heavily filtered graphs.
  walk(start: string, { reverse, depth = 24, limit = 250, budget = 2000, accept }: Limits = {}) {
    const queue: string[] = [],
      edges: Link[] = [],
      distance = new Map<string, number>(),
      parent = new Map<string, string>();
    if (this.nodes.has(start) && limit > 0) {
      queue.push(start);
      distance.set(start, 0);
    }
    let limited = false;
    outer: for (const id of queue) {
      const d = distance.get(id)!;
      for (const e of (reverse ? this.incoming : this.out).get(id) ?? []) {
        if (--budget < 0) {
          limited = true;
          break outer;
        }
        if (accept && !accept(e)) continue;
        const next = reverse ? e.from : e.to;
        if (!distance.has(next)) {
          if (d >= depth || queue.length >= limit) {
            limited = true;
            continue;
          }
          queue.push(next);
          distance.set(next, d + 1);
          parent.set(next, id);
        }
        edges.push(e);
      }
    }
    // Kahn's algorithm distinguishes joins from cycles without recursive DFS.
    const degree = new Map(queue.map((id) => [id, 0]));
    const adj = new Map(queue.map((id) => [id, [] as string[]]));
    for (const e of edges) {
      adj.get(e.from)!.push(e.to);
      degree.set(e.to, degree.get(e.to)! + 1);
    }
    const roots = queue.filter((id) => !degree.get(id));
    for (const id of roots)
      for (const to of adj.get(id)!) {
        degree.set(to, degree.get(to)! - 1);
        if (!degree.get(to)) roots.push(to);
      }
    const path = (end: string) => {
      if (!distance.has(end)) return [];
      const ids = [end];
      while (parent.has(end)) ids.push((end = parent.get(end)!));
      return ids.reverse();
    };
    return { nodes: queue.map((id) => this.nodes.get(id)!), edges, limited, cycle: roots.length < queue.length, path };
  }
}

export function validSystem(s: any): s is SystemData {
  const finding = (x: any) =>
    typeof x?.id === 'string' &&
    typeof x.kind === 'string' &&
    typeof x.confidence === 'number' &&
    typeof x.provenance === 'string' &&
    Array.isArray(x.evidence) &&
    x.evidence.every(
      (e: any) =>
        typeof e?.file === 'string' &&
        typeof e.extractor === 'string' &&
        [e.line, e.endLine].every((v) => v === undefined || Number.isInteger(v)) &&
        (e.snippet === undefined || typeof e.snippet === 'string')
    );
  return (
    Array.isArray(s?.nodes) &&
    Array.isArray(s.edges) &&
    s.nodes.every(
      (n: any) =>
        finding(n) &&
        typeof n.label === 'string' &&
        [n.owner, n.target].every((v) => v === undefined || typeof v === 'string') &&
        [n.details, n.fields, n.mapping].every(
          (v) =>
            v === undefined ||
            (v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string'))
        )
    ) &&
    s.edges.every(
      (e: any) =>
        finding(e) &&
        typeof e.from === 'string' &&
        typeof e.to === 'string' &&
        (e.branch === undefined || typeof e.branch === 'string')
    )
  );
}
