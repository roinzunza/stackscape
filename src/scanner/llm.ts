// Optional AI pass for unresolved connections; every proposal must cite a line we sent or it is dropped.
import path from 'node:path';
import type { ArchGraph, EdgeKind, NodeKind } from '../shared/graph.ts';
import { CODE_EXT, type RepoFS } from './files.ts';

const CALLISH = /(fetch\(|axios|got\(|ky\.|grpc|\.publish\(|\.subscribe\(|\.emit\(|\.send\(|createClient|\.connect\(|new \w+Client\(|\.(get|post|put|patch|delete)\(\s*['"`]|WebSocket|EventSource|invoke\(|sendMessage|enqueue|dispatch)/;
const KINDS: NodeKind[] = ['client', 'edge', 'service', 'worker', 'function', 'database', 'cache', 'queue', 'storage', 'external'];
const EDGE_KINDS: EdgeKind[] = ['sync', 'async', 'data'];

export async function enrich(graph: ArchGraph, fs: RepoFS, opts: { apiKey: string; model: string; maxLines?: number }) {
  const units = graph.nodes.filter(n => n.dir && n.dir !== undefined);
  const lines: { key: string; file: string; line: number; text: string; owner: string }[] = [];
  const max = opts.maxLines ?? 400;
  for (const u of units) {
    const dir = u.dir === '.' ? '' : u.dir!;
    for (const f of fs.under(dir).filter(f => CODE_EXT.has(path.posix.extname(f)))) {
      if (lines.length >= max) break;
      const ls = await fs.lines(f, false);
      ls.forEach((t, i) => { if (lines.length < max && CALLISH.test(t) && t.length < 300) lines.push({ key: `${f}:${i + 1}`, file: f, line: i + 1, text: t.trim(), owner: u.id }); });
    }
  }
  const context = {
    nodes: graph.nodes.map(n => ({ id: n.id, label: n.label, kind: n.kind, tech: n.tech, platform: n.platform, unresolvedEnv: (n.meta as any)?.unresolvedEnv })),
    edges: graph.edges.filter(e => e.kind !== 'deploy').map(e => ({ from: e.from, to: e.to, kind: e.kind })),
    callSites: lines.map(l => ({ ref: l.key, owner: l.owner, code: l.text })),
  };
  const body = {
    model: opts.model, max_tokens: 4000,
    system: 'You map software architecture. You receive a graph extracted from a repository and code call sites. Propose ONLY connections that a specific call site proves. Cite call-site refs exactly as given. Never invent nodes except third-party APIs clearly named in the code. If unsure, propose nothing.',
    tools: [{
      name: 'propose', description: 'Propose missing edges and corrections, each backed by call-site refs.',
      input_schema: {
        type: 'object', properties: {
          edges: { type: 'array', items: { type: 'object', required: ['from', 'to', 'kind', 'refs', 'reason'], properties: {
            from: { type: 'string' }, to: { type: 'string' }, kind: { enum: EDGE_KINDS }, protocol: { type: 'string' },
            refs: { type: 'array', items: { type: 'string' } }, reason: { type: 'string' } } } },
          newExternal: { type: 'array', items: { type: 'object', required: ['id', 'label', 'refs'], properties: {
            id: { type: 'string' }, label: { type: 'string' }, refs: { type: 'array', items: { type: 'string' } } } } },
          relabel: { type: 'array', items: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, label: { type: 'string' }, kind: { enum: KINDS } } } },
        }, required: ['edges'],
      },
    }],
    tool_choice: { type: 'tool', name: 'propose' },
    messages: [{ role: 'user', content: `Graph and call sites:\n${JSON.stringify(context)}` }],
  };
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': opts.apiKey, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`AI pass failed: ${res.status} ${await res.text()}`);
  const out: any = (await res.json()).content?.find((c: any) => c.type === 'tool_use')?.input ?? {};

  const byKey = new Map(lines.map(l => [l.key, l]));
  const ids = new Set(graph.nodes.map(n => n.id));
  let added = 0, rejected = 0;
  for (const x of out.newExternal ?? []) {
    const refs = (x.refs ?? []).map((r: string) => byKey.get(r)).filter(Boolean);
    if (!refs.length || ids.has(x.id)) { rejected++; continue; }
    const id = 'x:ai:' + String(x.id).toLowerCase().replace(/[^a-z0-9]+/g, '-');
    graph.nodes.push({ id, label: String(x.label).slice(0, 60), kind: 'external', confidence: .55, group: 'third-party',
      evidence: refs.map((r: any) => ({ file: r.file, line: r.line, snippet: r.text, extractor: 'llm' })) });
    ids.add(id); ids.add(x.id);
    for (const e of out.edges ?? []) { if (e.to === x.id) e.to = id; if (e.from === x.id) e.from = id; }
  }
  for (const e of out.edges ?? []) {
    const refs = (e.refs ?? []).map((r: string) => byKey.get(r)).filter(Boolean);
    if (!ids.has(e.from) || !ids.has(e.to) || !refs.length || !EDGE_KINDS.includes(e.kind) || e.from === e.to) { rejected++; continue; }
    const id = `${e.from}|${e.to}|${e.kind}`;
    if (graph.edges.some(x => x.id === id)) continue;
    graph.edges.push({ id, from: e.from, to: e.to, kind: e.kind, protocol: e.protocol, label: 'AI-inferred', confidence: .6,
      evidence: refs.map((r: any) => ({ file: r.file, line: r.line, snippet: `${r.text}  — ${String(e.reason).slice(0, 120)}`, extractor: 'llm' })) });
    added++;
  }
  for (const r of out.relabel ?? []) {
    const n = graph.nodes.find(n => n.id === r.id); if (!n) continue;
    if (r.label && r.label.length <= 60) n.label = r.label;
    if (r.kind && KINDS.includes(r.kind)) n.kind = r.kind;
  }
  if (!graph.groups.some(g => g.id === 'third-party') && graph.nodes.some(n => n.group === 'third-party')) graph.groups.push({ id: 'third-party', label: 'Third-party services' });
  return { added, rejected };
}
