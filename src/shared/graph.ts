import { validSystem, type SystemData } from "./system.ts";
// The architecture graph the scanner writes and the viewer reads. Every node and edge carries evidence (file + line).

export type NodeKind =
  | 'client'        // mobile app, web frontend, CLI
  | 'edge'          // DNS, CDN, ingress, load balancer, API gateway
  | 'service'
  | 'worker'        // background / queue consumer / cron
  | 'function'      // serverless function, edge worker
  | 'database'
  | 'cache'
  | 'queue'
  | 'storage'       // object / blob storage
  | 'external'      // third-party API or SaaS
  | 'pipeline'      // CI/CD (hidden by default in the viewer)
  | 'cluster';      // a collapsed group (viewer only)

export type EdgeKind = 'sync' | 'async' | 'data' | 'deploy';

export interface Evidence {
  file: string;          // repo-relative path
  line?: number;         // 1-based
  endLine?: number;
  symbol?: string;
  snippet?: string;
  extractor: string;
}

export interface ArchNode {
  id: string;
  label: string;
  kind: NodeKind;
  tech?: string;         // e.g. "PostgreSQL", "Node.js", "Expo"
  platform?: string;     // e.g. "Railway", "Cloudflare", "Kubernetes"
  group?: string;
  dir?: string;          // source directory for code units
  confidence: number;    // 0..1
  evidence: Evidence[];
  meta?: Record<string, unknown>;
}

export interface ArchEdge {
  id: string;
  from: string;
  to: string;
  kind: EdgeKind;
  protocol?: string;     // https, grpc, postgres, redis, amqp, webhook…
  label?: string;
  confidence: number;
  evidence: Evidence[];
}

export interface ArchGroup {
  id: string;
  label: string;
  platform?: string;
}

export interface ArchGraph {
  system?: SystemData;
  schema: 'stackscape/1' | 'archviz/1';
  repo: { name: string; url?: string; ref?: string };
  scannedAt: string;
  nodes: ArchNode[];
  edges: ArchEdge[];
  groups: ArchGroup[];
  stats: { files: number; ms: number; extractors: Record<string, number> };
}

/** Tier = left-to-right position in the system: who calls whom. */
export const TIER: Record<NodeKind, number> = {
  pipeline: 0, client: 0, edge: 1, service: 2, function: 2, worker: 2, cluster: 2,
  queue: 3, cache: 3, database: 3, storage: 3, external: 4,
};

export const KIND_LABEL: Record<NodeKind, string> = {
  client: 'Client', edge: 'Edge / DNS', service: 'Service', worker: 'Worker', function: 'Function',
  database: 'Database', cache: 'Cache', queue: 'Queue', storage: 'Storage', external: 'Third-party',
  pipeline: 'CI/CD', cluster: 'Group',
};

/** Check saved graphs before rendering, including the original archviz format. */
export function isGraph(g: any): g is ArchGraph {
  const evidence = (e: any) => typeof e?.file === 'string' && typeof e.extractor === 'string';
  const item = (x: any) => typeof x?.id === 'string' && Array.isArray(x.evidence) && x.evidence.every(evidence);
  return (g?.schema === 'stackscape/1' || g?.schema === 'archviz/1') &&
    (g.system === undefined || validSystem(g.system)) && typeof g.repo?.name === 'string' && typeof g.stats?.files === 'number' && typeof g.stats.ms === 'number' &&
    Array.isArray(g.groups) && g.groups.every((x: any) => typeof x?.id === 'string' && typeof x.label === 'string') &&
    Array.isArray(g.nodes) && g.nodes.every((n: any) => item(n) && typeof n.label === 'string' && Object.hasOwn(KIND_LABEL, n.kind)) &&
    Array.isArray(g.edges) && g.edges.every((e: any) => item(e) && typeof e.from === 'string' && typeof e.to === 'string' &&
      ['sync', 'async', 'data', 'deploy'].includes(e.kind));
}

/** Evidence links must not embed credentials, query tokens or executable URLs. */
export function repositoryUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
    return url.href.replace(/\/$/, '');
  } catch { return undefined; }
}
