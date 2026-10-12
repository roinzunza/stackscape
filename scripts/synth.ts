// Synthetic large system for scale testing: npx tsx scripts/synth.ts <services> <out.json>
import { writeFileSync } from 'node:fs';
import type { ArchGraph, ArchNode, ArchEdge, NodeKind } from '../src/shared/graph.ts';
const N = Number(process.argv[2] ?? 2000), out = process.argv[3] ?? 'synth.json';
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
const platforms = ['Kubernetes', 'AWS', 'GCP', 'Cloudflare', 'Railway'];
const G = Math.max(4, Math.round(N / 45));
const groups = Array.from({ length: G }, (_, i) => ({ id: `team-${i}`, label: `Domain ${i + 1}`, platform: pick(platforms) }));
const nodes: ArchNode[] = [], edges: ArchEdge[] = [];
const ev = (i: number) => [{ file: `services/svc-${i}/main.go`, line: 1 + (i % 90), extractor: 'synthetic' }];
const kinds: NodeKind[] = ['service', 'service', 'service', 'worker', 'function', 'database', 'cache', 'queue', 'storage'];
for (let i = 0; i < N; i++) {
  const g = groups[i % G], kind = i < 6 ? 'client' : pick(kinds);
  nodes.push({ id: `n${i}`, label: `${kind}-${i}`, kind, platform: g.platform, group: kind === 'client' ? 'clients' : g.id, confidence: 0.6 + rnd() * 0.4, evidence: ev(i) });
}
for (let i = 0; i < 40; i++) nodes.push({ id: `x${i}`, label: `saas-${i}`, kind: 'external', group: 'third-party', confidence: 0.8, evidence: ev(i) });
for (let i = 0; i < 12; i++) nodes.push({ id: `e${i}`, label: `edge-${i}.example.app`, kind: 'edge', group: 'edge', confidence: 0.9, evidence: ev(i) });
groups.push({ id: 'clients', label: 'Clients', platform: '' }, { id: 'third-party', label: 'Third-party services', platform: '' }, { id: 'edge', label: 'Edge & DNS', platform: '' });
const svc = nodes.filter(n => ['service', 'worker', 'function'].includes(n.kind));
const data = nodes.filter(n => ['database', 'cache', 'queue', 'storage'].includes(n.kind));
const seen = new Set<string>();
const add = (a: string, b: string, kind: ArchEdge['kind']) => { const id = `${a}|${b}|${kind}`; if (a === b || seen.has(id)) return; seen.add(id); edges.push({ id, from: a, to: b, kind, confidence: 0.5 + rnd() * 0.5, evidence: ev(edges.length) }); };
for (const s of svc) {
  const local = svc.filter(x => x.group === s.group);
  for (let k = 0; k < 2; k++) add(s.id, pick(local).id, 'sync');
  if (rnd() < 0.15) add(s.id, pick(svc).id, 'sync');
  const ld = data.filter(x => x.group === s.group); if (ld.length) add(s.id, pick(ld).id, pick(['data', 'data', 'async']) as ArchEdge['kind']);
  if (rnd() < 0.2) add(s.id, `x${Math.floor(rnd() * 40)}`, 'sync');
}
for (let i = 0; i < 6; i++) add(`n${i}`, `e${i % 12}`, 'sync');
for (let i = 0; i < 12; i++) add(`e${i}`, pick(svc).id, 'sync');
const g: ArchGraph = { schema: 'stackscape/1', repo: { name: `synthetic-${N}` }, scannedAt: new Date().toISOString(), nodes, edges, groups, stats: { files: 0, ms: 0, extractors: {} } };
writeFileSync(out, JSON.stringify(g));
console.log(`${nodes.length} nodes, ${edges.length} edges, ${groups.length} groups`);
