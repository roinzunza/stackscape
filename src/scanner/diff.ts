// Architecture diff between two scans, as Markdown (for PR comments).
import type { ArchGraph } from '../shared/graph.ts';

export function diff(a: ArchGraph, b: ArchGraph) {
  const an = new Map(a.nodes.map(n => [n.id, n])), bn = new Map(b.nodes.map(n => [n.id, n]));
  const ae = new Map(a.edges.filter(e => e.kind !== 'deploy').map(e => [e.id, e])), be = new Map(b.edges.filter(e => e.kind !== 'deploy').map(e => [e.id, e]));
  const label = (id: string) => bn.get(id)?.label ?? an.get(id)?.label ?? id;
  const where = (ev?: { file: string; line?: number }[]) => ev?.[0] ? ` in \`${ev[0].file}${ev[0].line ? ':' + ev[0].line : ''}\`` : '';
  const addN = [...bn.values()].filter(n => !an.has(n.id)), delN = [...an.values()].filter(n => !bn.has(n.id));
  const addE = [...be.values()].filter(e => !ae.has(e.id)), delE = [...ae.values()].filter(e => !be.has(e.id));
  const changed = [...bn.values()].filter(n => an.has(n.id) && (an.get(n.id)!.kind !== n.kind || an.get(n.id)!.platform !== n.platform));
  if (!addN.length && !delN.length && !addE.length && !delE.length && !changed.length) return { markdown: '**Architecture:** no changes.', changes: 0 };
  const md = ['### Architecture changes', ''];
  for (const n of addN) md.push(`- ➕ **${n.label}** (${n.kind}${n.tech ? ', ' + n.tech : ''})${where(n.evidence)}`);
  for (const n of delN) md.push(`- ➖ **${n.label}** (${n.kind})`);
  for (const n of changed) md.push(`- ✏️ **${n.label}**: ${an.get(n.id)!.kind}/${an.get(n.id)!.platform ?? 'none'} → ${n.kind}/${n.platform ?? 'none'}`);
  for (const e of addE) md.push(`- ➕ ${label(e.from)} → ${label(e.to)} (${e.kind}${e.protocol ? ', ' + e.protocol : ''})${where(e.evidence)}`);
  for (const e of delE) md.push(`- ➖ ${label(e.from)} → ${label(e.to)} (${e.kind})`);
  return { markdown: md.join('\n'), changes: addN.length + delN.length + addE.length + delE.length + changed.length };
}
