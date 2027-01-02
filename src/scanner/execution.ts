import { contracts, patterns } from './patterns.ts';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ArchGraph, Evidence } from '../shared/graph.ts';
import { key, type Entity, type Link, type Relation, type SystemData } from '../shared/system.ts';
import { redact } from './builder.ts';
import { javascript } from './javascript.ts';

const moduleName = (file: string) => file.replace(/\.[cm]?[jt]sx?$/, '');
const symbol = (file: string, name: string) => key(moduleName(file), name);
const safePath = (value: string) => /^\/[\w/:.{}*-]{0,160}$/.test(value);

const digest = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24);
const MAX_NODES = 30000,
  MAX_LINKS = 60000;

// Repeated scans can reuse normalized file findings. Keep source and ASTs out of the cache.
// Serialized copies isolate mutable resolution (owners, targets, cross-file calls) between scans.
export class DiscoveryCache {
  private files = new Map<string, string>();
  private bytes = 0;
  hits = 0;
  get(id: string) {
    const json = this.files.get(id);
    if (!json) return;
    this.hits++;
    return JSON.parse(json) as { data: SystemData; pending: [number, string, Evidence][] };
  }
  put(id: string, part: Discovery) {
    const indices = new Map(part.data.nodes.map((n, i) => [n, i]));
    const json = JSON.stringify({ data: part.data, pending: part.pending.map(([n, s, e]) => [indices.get(n), s, e]) });
    if (json.length > 1_000_000) return;
    this.files.set(id, json);
    this.bytes += json.length;
    while (this.bytes > 8_000_000 || this.files.size > 2048) {
      const first = this.files.keys().next().value!;
      this.bytes -= this.files.get(first)!.length;
      this.files.delete(first);
    }
  }
}

export class Discovery {
  constructor(private cache?: DiscoveryCache) {}
  data: SystemData = { nodes: [], edges: [] };
  symbols = new Map<string, Entity | null>();
  pending: [Entity, string, Evidence][] = [];
  imports = new Map<string, string>();
  private counts = new Map<string, number>();
  private topics = new Map<string, Entity>();

  add(kind: Entity['kind'], label: string, ev: Evidence, owner?: string, scope = ''): Entity {
    if (label.length > 256 || scope.length > 256) throw new RangeError('Symbol limit');
    const base = key(kind === 'topic' ? '' : ev.file, kind, scope, label);
    const ordinal = this.counts.get(base) ?? 0;
    if (this.data.nodes.length >= MAX_NODES) {
      this.data.limited = true;
      throw new RangeError('Discovery limit');
    }
    this.counts.set(base, ordinal + 1);
    const n: Entity = {
      id: kind + ':' + digest(base + ordinal),
      label,
      owner,
      kind,
      evidence: [ev],
      confidence: 1,
      provenance: 'confirmed',
    };
    this.data.nodes.push(n);
    if (kind === 'function' || kind === 'method' || kind === 'schema') {
      const k = symbol(ev.file, label);
      this.symbols.set(k, this.symbols.has(k) ? null : n);
    }
    if (owner && (n.kind === 'endpoint' || kind === 'function' || kind === 'job' || kind === 'worker'))
      this.link(owner, n, kind === 'endpoint' ? 'exposes' : 'contains', ev);
    return n;
  }
  link(from: Entity | string, to: Entity, kind: Relation, ev = to.evidence[0], branch?: string) {
    const source = typeof from === 'string' ? from : from.id;
    const edge: Link = {
      id: digest(key(source, to.id, kind, branch ?? '')),
      from: source,
      to: to.id,
      kind,
      branch,
      evidence: [ev],
      confidence: 0.75,
      provenance: 'inferred',
    };
    if (this.data.edges.length < MAX_LINKS) this.data.edges.push(edge);
    else this.data.limited = true;
  }
  reference(n: Entity, name: string, ev = n.evidence[0]) {
    const [root, ...rest] = name.split('.');
    const imported = this.imports.get(symbol(ev.file, root));
    if (imported && rest.length) {
      const [file, label] = JSON.parse(imported);
      this.pending.push([n, symbol(file, [label, ...rest].join('.')), ev]);
      return;
    }
    const local = symbol(ev.file, name);
    this.pending.push([n, this.imports.get(local) ?? local, ev]);
  }
  import(file: string, local: string, source: string, name: string) {
    if (source.startsWith('.'))
      this.imports.set(symbol(file, local), symbol(path.posix.join(path.posix.dirname(file), source), name));
  }
  schema(name: string, fields: [string, string, Evidence][], ev: Evidence, owner?: string) {
    const n = this.add('schema', name, ev, owner);
    n.fields = Object.fromEntries(fields.map(([k, v]) => [k, v]));
    for (const [k, v, e] of fields) {
      const f = this.add('field', k, e, owner, name);
      f.details = { type: v };
      this.link(n, f, 'contains');
    }
  }
  message(n: Entity, topic: string, consume: boolean) {
    if (!/^[\w.-]{1,80}$/.test(topic)) return;
    const t = this.topics.get(topic) ?? this.add('topic', topic, n.evidence[0]);
    this.topics.set(topic, t);
    n.details = { ...n.details, topic, role: consume ? 'consumer' : 'producer' };
    if (consume) this.link(t, n, 'consumes');
    else this.link(n, t, 'publishes', n.evidence[0]);
  }
  operation(name: string, arg: string | undefined, ev: Evidence, owner?: string, scope?: string) {
    const n = this.add('operation', name, ev, owner, scope);
    const d: Record<string, string> = (n.details = {});
    if (/^(db|pool|client|cursor|session|connection)\.(query|execute|fetchall|fetchone)$/.test(name)) {
      d.database = name;
      // Only retain a single simple SQL statement. Drop comments, quoted values and numbers.
      if (
        arg &&
        /^(select|insert|update|delete)\b/i.test(arg.trim()) &&
        arg.length <= 1200 &&
        !/--|\/\*|\$\w*\$|\\|["`]/.test(arg)
      ) {
        const sql = arg.replace(/'(?:''|[^'])*'/g, '?').replace(/(?<!\$)\b\d+(?:\.\d+)?\b/g, '?');
        if (!sql.includes("'") && !/;\s*\S/.test(sql)) {
          d.sql = sql;
          const table = sql.match(/\b(?:from|into|update)\s+([\w.]+)/i)?.[1];
          if (table) {
            d.table = table;
            const t = this.add('table', table, ev, owner);
            this.link(n, t, /^\s*select/i.test(sql) ? 'reads' : 'writes', ev);
          }
        }
      }
    } else if (/^prisma\.\w+\.(find\w+|create\w*|update\w*|delete\w*|upsert|count)$/.test(name)) {
      d.orm = name;
      d.model = name.split('.')[1];
    } else if (/^(redis|cache)\.(get|set|setex|del|hget|hset)$/i.test(name)) {
      d.cache = name.split('.')[1];
      if (arg) d.keyPattern = 'literal (hidden)';
    } else if (/^(fetch|(?:axios|requests|httpx)\.(get|post|put|patch|delete))$/.test(name)) {
      d.http = name === 'fetch' ? 'unknown' : name.split('.')[1].toUpperCase();
      if (arg && /^https?:\/\//.test(arg)) {
        try {
          const url = new URL(arg);
          d.host = url.hostname;
          if (safePath(url.pathname)) d.path = url.pathname;
        } catch {
          /* dynamic URL */
        }
      } else if (arg && safePath(arg)) d.path = arg;
    } else if (/\.(publish|sendToQueue|emit)$/.test(name) && arg) this.message(n, arg, false);
    else if (/^(res|reply)\.(json|send)$/.test(name)) d.direction = 'response';
    else if (/^JSON\.(parse|stringify)$/.test(name)) n.kind = 'transformation';
    else if (!name.includes('.')) this.reference(n, name);
    else {
      n.provenance = 'unresolved';
      n.confidence = 0.35;
    }
    return n;
  }
  scan(file: string, lines: string[], owner?: string) {
    if (this.data.limited || !lines.length || !/\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|rb|php|proto|graphql|gql|json)$/.test(file))
      return;
    if (this.cache) {
      const id = digest(key(file, owner ?? '', digest(lines.join('\n'))));
      const hit = this.cache.get(id);
      const part = new Discovery();
      if (hit) {
        part.data = hit.data;
        part.pending = hit.pending.map(([i, s, e]) => [part.data.nodes[i], s, e]);
      } else {
        part.scan(file, lines, owner);
        this.cache.put(id, part);
      }
      if (
        this.data.nodes.length + part.data.nodes.length > MAX_NODES ||
        this.data.edges.length + part.data.edges.length > MAX_LINKS
      ) {
        this.data.limited = true;
        return;
      }
      for (const n of part.data.nodes) {
        if (n.kind === 'topic') {
          if (this.topics.has(n.label)) continue;
          this.topics.set(n.label, n);
        }
        if (n.kind === 'function' || n.kind === 'method' || n.kind === 'schema') {
          const k = symbol(file, n.label);
          this.symbols.set(k, this.symbols.has(k) ? null : n);
        }
        this.data.nodes.push(n);
      }
      for (const e of part.data.edges) this.data.edges.push(e);
      for (const ref of part.pending) this.pending.push(ref);
      if (part.data.limited) this.data.limited = true;
      return;
    }
    try {
      if (/\.[cm]?[jt]sx?$/.test(file)) javascript(this, file, lines, owner);
      else if (file.endsWith('.py')) python(this, file, lines, owner);
      else if (/\.(json|proto|graphql|gql)$/.test(file)) contracts(this, file, lines, owner);
      else patterns(this, file, lines, owner);
    } catch (e) {
      if (!(e instanceof SyntaxError || e instanceof RangeError)) throw e;
      if (e instanceof RangeError) this.data.limited = true;
    }
  }
  finish(graph: ArchGraph) {
    for (const [n, s, e] of this.pending) {
      const fn = this.symbols.get(s);
      if (fn?.kind === 'function' || fn?.kind === 'method') {
        this.link(n, fn, 'calls', e);
        if (n.entry && fn.details?.request) n.details = { ...n.details, ...fn.details };
        if (n.provenance === 'unresolved') {
          n.provenance = 'inferred';
          n.confidence = 0.75;
        }
      } else {
        n.provenance = 'unresolved';
        n.confidence = 0.35;
      }
    }
    const arch = new Map(graph.nodes.map((n) => [n.id, n]));
    const deps = new Map<string, Set<string>>();
    for (const e of graph.edges) {
      if (!deps.has(e.from)) deps.set(e.from, new Set());
      deps.get(e.from)!.add(e.to);
    }
    const inboundQueues = new Map<string, Set<string>>();
    for (const edge of graph.edges) {
      if (arch.get(edge.from)?.kind !== 'queue') continue;
      if (!inboundQueues.has(edge.to)) inboundQueues.set(edge.to, new Set());
      inboundQueues.get(edge.to)!.add(edge.from);
    }
    const routes = new Map<string, Entity[]>();
    for (const n of this.data.nodes)
      if (n.entry && n.owner) {
        const k = key(n.owner, n.label);
        if (!routes.has(k)) routes.set(k, []);
        routes.get(k)!.push(n);
      }
    for (const n of this.data.nodes) {
      const d = n.details;
      if (!d || !n.owner) continue;
      const kind = d.database || d.orm ? 'database' : d.cache ? 'cache' : d.topic ? 'queue' : undefined;
      if (!kind && !d.host) continue;
      const candidates = new Set(deps.get(n.owner));
      if (d.role === 'consumer') for (const id of inboundQueues.get(n.owner) ?? []) candidates.add(id);
      const matches = [...candidates]
        .map((id) => arch.get(id)!)
        .filter((a) => (kind ? a?.kind === kind : a && [a.label.toLowerCase(), a.id.slice(2)].includes(d.host)));
      if (matches.length !== 1) continue;
      const a = matches[0];
      n.target = a.id;
      const relation = d.cache
        ? /get/i.test(d.cache)
          ? 'reads'
          : 'writes'
        : d.orm
          ? /\.(find|count)/.test(d.orm)
            ? 'reads'
            : 'writes'
          : d.sql
            ? /^\s*select/i.test(d.sql)
              ? 'reads'
              : 'writes'
            : 'dependsOn';
      this.link(n, { ...a, provenance: 'inferred' }, relation, n.evidence[0]);
      if (kind === 'database' && a.tech) d.inferredEngine = a.tech;
      if (d.host && d.path) {
        const targets = routes.get(key(a.id, d.http + ' ' + d.path));
        if (targets?.length === 1) this.link(n, targets[0], 'calls', n.evidence[0]);
      }
    }
    this.data.nodes.sort((a, b) => a.id.localeCompare(b.id));
    this.data.edges.sort((a, b) => a.id.localeCompare(b.id));
    if (this.data.nodes.length || this.data.limited) graph.system = this.data;
  }
}

export function evidence(file: string, lines: string[], line: number, endLine: number, symbol: string): Evidence {
  const raw = lines[line - 1] ?? '';
  const snippet = /['"`]|secret|auth|password|token|cookie|key|credential|\.env|\d{5}|#|\/\//i.test(raw)
    ? undefined
    : redact(raw);
  return { file, line, endLine, symbol, snippet, extractor: file.endsWith('.py') ? 'python:pattern' : 'javascript:ast' };
}

function python(g: Discovery, file: string, lines: string[], owner?: string) {
  let entry: Entity | undefined, last: Entity | undefined, model: string | undefined;
  let fields: [string, string, Evidence][] = [],
    start = 0;
  for (let i = 0; i <= lines.length; i++) {
    const line = lines[i] ?? 'EOF';
    if (line.length > 2000 || /^\s*(#|$)/.test(line)) continue;
    const ev = (s: string) => evidence(file, lines, i + 1, i + 1, s);
    if (/^\S/.test(line)) {
      if (model) g.schema(model, fields, evidence(file, lines, start, i, model), owner);
      model = line.match(/^class (\w+)\(BaseModel\):/)?.[1];
      fields = [];
      start = i + 1;
      last = undefined;
      const route = line.match(/^@(?:app|router)\.(get|post|put|delete|patch)\(['"](\/[\w/{}.-]*)['"]/);
      const flask = line.match(
        /^@(?:app|router)\.route\(['"](\/[\w/{}.-]*)['"]\s*(?:,\s*methods\s*=\s*\[['"](GET|POST|PUT|DELETE|PATCH)['"]\])?\s*\)/
      );
      const fn = line.match(/^(?:async )?def (\w+)\(([^)]*)\)/);
      if (fn) {
        last = g.add('function', fn[1], ev(fn[1]), owner);
        if (entry) {
          g.link(entry, last, 'calls');
          const request = fn[2].match(/\w+:\s*([A-Z]\w*)/)?.[1];
          if (request) entry.details!.request = request;
        }
      }
      entry = undefined;
      if (route || flask) {
        const path = route?.[2] ?? flask![1];
        const method = (route?.[1] ?? flask?.[2] ?? 'GET').toUpperCase();
        entry = g.add('endpoint', method + ' ' + path, ev(method), owner);
        entry.entry = true;
        entry.details = { method, path };
        const response = line.match(/response_model\s*=\s*(\w+)/)?.[1];
        if (response) entry.details.response = response;
      }
    } else if (model) {
      const f = line.match(/^\s+(\w+):\s*(\w+)/);
      if (f) fields.push([f[1], f[2], ev(f[1])]);
    } else if (last) {
      const call = line.match(/^    (?:return |\w+\s*=\s*)?(?:await )?([\w.]+)\(\s*(?:['"]([^'"]*)['"])?/);
      if (!call) continue;
      const n = g.operation(call[1], call[2], ev(call[1]), owner);
      g.link(last, n, 'flowsTo');
      last = n;
    }
  }
}
