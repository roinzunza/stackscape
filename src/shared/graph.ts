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
