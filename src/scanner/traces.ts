import { createServer } from 'node:http';
import { open } from 'node:fs/promises';
import type { ArchGraph } from '../shared/graph.ts';
import { key, type Entity, type SystemData } from '../shared/system.ts';
import { redact } from './builder.ts';

export const MAX_TRACE = 1024 * 1024;
function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Expected OTLP JSON resourceSpans with valid hex IDs and nanosecond timestamps');
}
function list(v: unknown): any[] {
  check(Array.isArray(v));
  return v;
}
function id(value: unknown, size: number) {
  check(typeof value === 'string' && value.length === size && /^[a-f\d]+$/i.test(value) && !/^0+$/.test(value));
  return value.toLowerCase();
}
function time(v: unknown) {
  check(typeof v === 'string' && /^\d{1,20}$/.test(v));
  const ns = BigInt(v);
  check(ns <= 18446744073709551615n);
  return ns;
}
function safe(v: unknown) {
  if (
    typeof v !== 'string' ||
    !/^[\w./:{} *-]{1,120}$/.test(v) ||
    /authorization|secret|token|cookie|password|api.key|bearer|credential|:\/\/|\b(select|insert|update|delete)\s+.*\s+/i.test(v)
  )
    return;
  if (redact(v) === v) return v;
}
function attributes(raw: unknown) {
  const attrs = new Map<string, string>();
  for (const a of list(raw ?? [])) {
    check(typeof a?.key === 'string');
    const value = safe(a.value?.stringValue ?? String(a.value?.intValue ?? ''));
    if (value) attrs.set(a.key, value);
  }
  return attrs;
}

export function normalize(raw: string, graph: ArchGraph): Entity[] {
  check(Buffer.byteLength(raw) <= MAX_TRACE);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('Invalid trace JSON');
  }
  const routes = new Map<string, Entity | null>();
  for (const n of graph.system?.nodes ?? []) {
    if (!n.entry || !n.owner || n.provenance === 'observed') continue;
    const k = key(n.owner, n.label);
    routes.set(k, routes.has(k) ? null : n);
  }
  const nodes: Entity[] = [];
  const ids = new Set<string>();
  for (const resource of list(data?.resourceSpans)) {
    const service = attributes(resource?.resource?.attributes).get('service.name');
    const candidates = service ? graph.nodes.filter((n) => n.label === service || n.id === 'c:' + service) : [];
    const owner = candidates.length === 1 ? candidates[0].id : undefined;
    for (const scope of list(resource?.scopeSpans))
      for (const span of list(scope?.spans)) {
        const traceId = id(span?.traceId, 32),
          spanId = id(span.spanId, 16);
        const uid = key(traceId, spanId);
        check(!ids.has(uid) && nodes.length < 1000);
        ids.add(uid);
        const start = time(span.startTimeUnixNano),
          end = time(span.endTimeUnixNano);
        check(end >= start && typeof span.name === 'string');
        const attrs = attributes(span.attributes);
        const d: Record<string, string> = {
          traceId,
          spanId,
          startMs: String(Number(start) / 1e6),
          durationMs: String(Number(end - start) / 1e6),
        };
        if (service) d.service = service;
        if (span.parentSpanId !== undefined && span.parentSpanId !== '') {
          d.parentSpanId = id(span.parentSpanId, 16);
          check(d.parentSpanId !== spanId);
        }
        if (span.status?.code === 2) d.error = 'true';
        for (const [k, v] of attrs) {
          if (k === 'http.request.method' && /^(GET|POST|PUT|PATCH|OPTIONS|HEAD|DELETE)$/.test(v)) d.method = v;
          if (k === 'http.response.status_code' && /^[1-5]\d\d$/.test(v)) d.status = v;
          if (k === 'db.system.name' || k === 'db.system') d.database = v;
          if (k === 'db.operation.name' && /^[A-Z]{2,16}$/.test(v)) d.command = v;
          if (k === 'rpc.method' || k === 'rpc.service') d[k] = v;
        }
        const label = safe(span.name) ?? 'span';
        const evidence = owner ? (routes.get(key(owner, label))?.evidence ?? []) : [];
        if (evidence.length) d.sourceMatch = 'inferred by service and name';
        nodes.push({ id: uid, kind: 'operation', label, owner, details: d, provenance: 'observed', confidence: 1, evidence });
      }
  }
  check(nodes.length);
  return nodes;
}

// Rebuild parents across batches. Eviction or an absent parent leaves a visible partial trace.
export class SpanBuffer {
  private spans = new Map<string, Entity>();
  constructor(readonly limit = 500) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw new Error('Use --retention with 1 to 5000 spans');
  }
  append(batch: Entity[]) {
    for (const n of batch) {
      this.spans.delete(n.id);
      this.spans.set(n.id, n);
      if (this.spans.size > this.limit) this.spans.delete(this.spans.keys().next().value!);
    }
  }
  snapshot(): SystemData {
    const data: SystemData = { nodes: [], edges: [] };
    for (const span of this.spans.values()) {
      const d = span.details!;
      const parent = this.spans.get(key(d.traceId, d.parentSpanId));
      const node = { ...span, entry: !parent };
      if (parent) {
        data.edges.push({
          id: key(parent.id, node.id),
          from: parent.id,
          to: node.id,
          kind: 'calls',
          confidence: 1,
          provenance: 'observed',
          evidence: [],
        });
        if (parent.owner && node.owner && parent.owner !== node.owner) {
          node.target = node.owner;
          node.owner = parent.owner;
        }
      } else if (d.parentSpanId) node.details = { ...d, partial: 'parent unavailable' };
      data.nodes.push(node);
      // A response status is evidence of a response, even when the body was never recorded.
      if (d.status) {
        const response: Entity = {
          ...node,
          id: key(span.id, 'response'),
          label: 'HTTP ' + d.status,
          entry: false,
          details: {
            traceId: d.traceId,
            spanId: d.spanId,
            status: d.status,
            direction: 'response',
            startMs: String(Number(d.startMs) + Number(d.durationMs)),
          },
        };
        data.nodes.push(response);
        data.edges.push({
          id: key(node.id, response.id),
          from: node.id,
          to: response.id,
          kind: 'returns',
          confidence: 1,
          provenance: 'observed',
          evidence: [],
        });
      }
    }
    return data;
  }
}

export async function replay(file: string, graph: ArchGraph, limit: number) {
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_TRACE) throw new Error('Expected a regular OTLP JSON file up to 1 MiB');
    const buffer = new SpanBuffer(limit);
    const bytes = Buffer.alloc(MAX_TRACE + 1);
    const { bytesRead } = await handle.read(bytes);
    buffer.append(normalize(bytes.toString('utf8', 0, bytesRead), graph));
    return buffer.snapshot();
  } finally {
    await handle.close();
  }
}

export function receiver(graph: ArchGraph, html: string, limit: number) {
  const buffer = new SpanBuffer(limit);
  let revision = 0;
  const server = createServer({ requestTimeout: 10000 }, async (req, res) => {
    const host = '127.0.0.1:' + req.socket.localPort;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host))
      return res.writeHead(403).end();
    if (req.method === 'GET' && req.url === '/')
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY' }).end(html);
    if (req.method === 'GET' && req.url === '/observations') {
      if (req.headers['if-none-match'] === '"' + revision + '"') return res.writeHead(304).end();
      return res
        .writeHead(200, { 'Content-Type': 'application/json', ETag: '"' + revision + '"' })
        .end(JSON.stringify(buffer.snapshot()));
    }
    if (req.method !== 'POST' || req.url !== '/v1/traces') return res.writeHead(404).end();
    if (req.headers['content-type']?.split(';')[0] !== 'application/json' || req.headers['content-encoding'])
      return res.writeHead(415).end();
    if (Number(req.headers['content-length']) > MAX_TRACE) return res.writeHead(413).end();
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_TRACE) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      buffer.append(normalize(Buffer.concat(chunks).toString('utf8'), graph));
      revision++;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    } catch {
      res.writeHead(400).end();
    }
  });
  server.headersTimeout = 5000;
  server.maxConnections = 12;
  return server;
}
