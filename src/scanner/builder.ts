// Accumulates findings from every extractor and merges them into one consistent graph.
import type { ArchEdge, ArchGraph, ArchGroup, ArchNode, EdgeKind, Evidence, NodeKind } from '../shared/graph.ts';
import { TIER } from '../shared/graph.ts';

/** How authoritative a source is. Higher wins when two sources disagree on a field. */
export const STRENGTH = { heuristic: 1, code: 2, manifest: 3, config: 4 } as const;
type Strength = typeof STRENGTH[keyof typeof STRENGTH];

export const slug = (s: string) => s.toLowerCase().replace(/^@[^/]+\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const SECRETISH = /(secret|password|passwd|token|api[_-]?key|private[_-]?key|credential|auth)/i;
/** Never let a credential value end up in the map. */
export function redact(line: string): string {
  let s = line.trim();
  if (/(?:authorization|cookie|password|passwd|credential|secret|token|api[_-]?key|private[_-]?key)[\w."']*\s*[:=]|\b(?:select|update|insert|delete)\b.*['"]/i.test(s)) return '•••';
  // Mask before clipping so a long URL cannot expose a partial credential.
  s = s.replace(/(\bBearer\s+)[^\s"',}]+/gi, '$1•••');
  s = s.replace(/(\w+:\/\/)[^/\s@]+@/g, '$1•••@');
  // KEY=value / key: value / "key": "value" where the key looks secret
  s = s.replace(/(["']?[A-Za-z0-9_.-]*(?:secret|password|passwd|token|api[_-]?key|private[_-]?key|credential)[A-Za-z0-9_.-]*["']?\s*[:=]\s*)(["']?)([^"'\s,}]+)/gi,
    (_m, k, q) => `${k}${q}•••`);
  // long opaque strings (keys, JWTs)
  s = s.replace(/\b(sk|pk|rk|whsec|appl|goog|ghp|xox[abp])_[A-Za-z0-9_]{8,}\b/g, '$1_•••');
  s = s.replace(/\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '•••');
  return s.length > 160 ? s.slice(0, 157) + '…' : s;
}
export const isSecretKey = (k: string) => SECRETISH.test(k);

interface NodeIn {
  id: string; label: string; kind: NodeKind; tech?: string; platform?: string; group?: string; dir?: string;
  confidence: number; evidence?: Evidence | Evidence[]; meta?: Record<string, unknown>;
}
interface EdgeIn {
  from: string; to: string; kind: EdgeKind; protocol?: string; label?: string;
  confidence: number; evidence?: Evidence | Evidence[];
}

const MAX_EVIDENCE = 12;

export class GraphBuilder {
  nodes = new Map<string, ArchNode & { _s: Record<string, number> }>();
  edges = new Map<string, ArchEdge>();
  groups = new Map<string, ArchGroup>();
  aliases = new Map<string, string>();
  extractorHits: Record<string, number> = {};

  resolve(id: string): string {
    const seen = new Set<string>();
    while (this.aliases.has(id) && !seen.has(id)) { seen.add(id); id = this.aliases.get(id)!; }
    return id;
  }
  /** Make `from` an alias of `to` (merging anything already recorded under `from`). */
  alias(from: string, to: string) {
    from = this.resolve(from); to = this.resolve(to);
    if (from === to) return;
    this.aliases.set(from, to);
    const a = this.nodes.get(from);
    if (a) {
      this.nodes.delete(from);
      const { _s, ...rest } = a;
      const b = this.nodes.get(to);
      if (b) {
        // fold a into b, keeping whichever field had the stronger source
        for (const f of ['label', 'kind', 'tech', 'platform', 'group', 'dir'] as const) {
          if (rest[f] !== undefined && ((_s[f] ?? 0) > (b._s[f] ?? 0) || b[f] === undefined)) { (b as any)[f] = rest[f]; b._s[f] = _s[f] ?? 0; }
        }
        b.confidence = Math.max(b.confidence, rest.confidence);
        this.addEvidence(b, rest.evidence);
        b.meta = { ...(rest.meta ?? {}), ...(b.meta ?? {}) };
      } else {
        this.nodes.set(to, { ...rest, id: to, _s });
      }
    }
  }

  private addEvidence(n: { evidence: Evidence[] }, ev?: Evidence | Evidence[]) {
    if (!ev) return;
    for (const e of Array.isArray(ev) ? ev : [ev]) {
      this.extractorHits[e.extractor] = (this.extractorHits[e.extractor] ?? 0) + 1;
      if (n.evidence.length >= MAX_EVIDENCE) return;
      if (n.evidence.some(x => x.file === e.file && x.line === e.line)) continue;
      n.evidence.push({ ...e, snippet: e.snippet ? redact(e.snippet) : undefined });
    }
  }

  node(n: NodeIn, strength: Strength = STRENGTH.code): string {
    const id = this.resolve(n.id);
    let cur = this.nodes.get(id);
    if (!cur) {
      cur = { id, label: n.label, kind: n.kind, confidence: n.confidence, evidence: [], _s: {} };
      for (const f of ['label', 'kind', 'tech', 'platform', 'group', 'dir'] as const) {
        if (n[f] !== undefined) { (cur as any)[f] = n[f]; cur._s[f] = strength; }
      }
      if (n.meta) cur.meta = { ...n.meta };
      this.nodes.set(id, cur);
    } else {
      for (const f of ['label', 'kind', 'tech', 'platform', 'group', 'dir'] as const) {
        if (n[f] === undefined) continue;
        if (cur[f] === undefined || strength > (cur._s[f] ?? 0)) { (cur as any)[f] = n[f]; cur._s[f] = strength; }
      }
      cur.confidence = Math.max(cur.confidence, n.confidence);
      if (n.meta) cur.meta = { ...(cur.meta ?? {}), ...n.meta };
    }
    this.addEvidence(cur, n.evidence);
    return id;
  }

  edge(e: EdgeIn) {
    const from = this.resolve(e.from), to = this.resolve(e.to);
    if (from === to) return;
    const key = `${from}|${to}|${e.kind}`;
    const cur = this.edges.get(key);
    if (cur) {
      cur.confidence = Math.max(cur.confidence, e.confidence);
      cur.protocol ??= e.protocol; cur.label ??= e.label;
      this.addEvidence(cur, e.evidence);
    } else {
      const ne: ArchEdge = { id: key, from, to, kind: e.kind, protocol: e.protocol, label: e.label, confidence: e.confidence, evidence: [] };
      this.addEvidence(ne, e.evidence);
      this.edges.set(key, ne);
    }
  }

  group(g: ArchGroup) { if (!this.groups.has(g.id)) this.groups.set(g.id, g); return g.id; }

  get(id: string) { return this.nodes.get(this.resolve(id)); }
  all() { return [...this.nodes.values()]; }

  finalize(repo: ArchGraph['repo'], stats: Omit<ArchGraph['stats'], 'extractors'>): ArchGraph {
    // re-key edges through aliases created after they were added
    const edges = new Map<string, ArchEdge>();
    for (const e of this.edges.values()) {
      const from = this.resolve(e.from), to = this.resolve(e.to);
      if (from === to || !this.nodes.has(from) || !this.nodes.has(to)) continue;
      const key = `${from}|${to}|${e.kind}`;
      const cur = edges.get(key);
      if (cur) { cur.confidence = Math.max(cur.confidence, e.confidence); for (const ev of e.evidence) if (cur.evidence.length < MAX_EVIDENCE) cur.evidence.push(ev); }
      else edges.set(key, { ...e, id: key, from, to });
    }
    // implicit groups so every node lives on an island
    const nodes: ArchNode[] = [];
    for (const { _s, ...n } of this.nodes.values()) {
      if (!n.group || !this.groups.has(n.group)) {
        if (n.kind === 'client') n.group = this.group({ id: 'clients', label: 'Clients' });
        else if (n.kind === 'external') n.group = this.group({ id: 'third-party', label: 'Third-party services' });
        else if (n.kind === 'pipeline') n.group = this.group({ id: 'ci', label: 'CI / CD' });
        else if (n.kind === 'edge') n.group = this.group({ id: 'edge', label: 'Edge & DNS' });
        else if (TIER[n.kind] === 3) n.group = this.group({ id: 'data', label: 'Data (hosting not declared)' });
        else n.group = this.group({ id: 'app', label: 'Application' });
      }
      nodes.push(n);
    }
    const usedGroups = new Set(nodes.map(n => n.group));
    return {
      schema: 'stackscape/1', repo, scannedAt: new Date().toISOString(),
      nodes: nodes.sort((a, b) => a.id.localeCompare(b.id)),
      edges: [...edges.values()].sort((a, b) => a.id.localeCompare(b.id)),
      groups: [...this.groups.values()].filter(g => usedGroups.has(g.id)),
      stats: { ...stats, extractors: this.extractorHits },
    };
  }
}
