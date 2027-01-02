import { useState, useMemo } from 'react';
import { isGraph, type ArchGraph } from '../../shared/graph.ts';
import { systemData, SystemGraph, type Entity } from '../../shared/system.ts';
import { diff } from '../../scanner/diff.ts';
import { dependents } from '../model/insights.ts';
import type { View } from '../model/view.ts';
import { ui, useUI } from '../state/store.ts';
import { EvidenceList } from './inspector.tsx';

const questions = [
  'Where is data written?',
  'Who reads from a cache?',
  'Which events are published?',
  'Where are authorization checks referenced?',
  'Where are HTTP requests made?',
  'What infrastructure is shared?',
  'Who depends on this component?',
  'What changed since a scan?',
];
function answer(g: SystemGraph, graph: ArchGraph, q: number, id: string) {
  if (q === 6) return dependents(g, id).nodes.slice(1);
  if (q === 5)
    return graph.nodes
      .map((n) => g.nodes.get(n.id)!)
      .filter(
        (n) =>
          new Set(
            g.incoming
              .get(n.id)
              ?.filter((e) => e.kind === 'dependsOn')
              .map((e) => e.from)
          ).size > 1
      );
  return (graph.system?.nodes ?? []).filter((n) => {
    const d = n.details;
    switch (q) {
      case 0:
        return !!g.out.get(n.id)?.some((e) => e.kind === 'writes');
      case 1:
        return /get/i.test(d?.cache ?? '');
      case 2:
        return d?.role === 'producer';
      case 3:
        return d?.check === 'authorization';
      case 4:
        return !!d?.http;
      default:
        return false;
    }
  });
}
export function Architecture({ graph, inside }: { graph: ArchGraph; inside: boolean }) {
  const g = useMemo(() => new SystemGraph(systemData(graph)), [graph]);
  const service = useUI((s) => s.serviceId);
  const [id, pick] = useState(ui.get().selected ?? graph.nodes[0]?.id ?? '');
  const [q, ask] = useState(0),
    [search, filter] = useState(''),
    [report, compare] = useState('');
  const groups = ['Entries', 'Implementation', 'Data'];
  const [level, enter] = useState(0);
  const results = useMemo(
    () =>
      inside
        ? (graph.system?.nodes ?? []).filter(
            (n) =>
              n.owner === service &&
              (level === 0
                ? n.entry
                : level === 1
                  ? !n.entry && ['function', 'method', 'operation', 'transformation'].includes(n.kind)
                  : ['table', 'schema'].includes(n.kind))
          )
        : answer(g, graph, q, id),
    [g, graph, q, id, inside, service, level]
  );
  const rows = results.filter((n) =>
    [
      n.label,
      n.details?.table,
      n.details?.model,
      n.details?.topic,
      n.details?.host,
      n.evidence[0]?.file,
      g.nodes.get(n.owner ?? '')?.label,
    ]
      .join(' ')
      .toLowerCase()
      .includes(search.toLowerCase())
  );
  function highlight(nodes: Entity[]) {
    const ids = new Set(nodes.flatMap((n) => [n.owner ?? n.id, n.target ?? '']));
    if (q === 6) ids.add(id);
    const edges = graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
    const visible = [...ids].filter(Boolean);
    ui.set({
      selected: null,
      path: null,
      spot: visible.length ? { key: 'ask', nodes: visible, edges: edges.map((e) => e.id) } : null,
    });
  }
  async function read(file: File) {
    if (file.size > 16 * 1024 * 1024) {
      compare('Choose a graph under 16 MiB.');
      return;
    }
    try {
      const old = JSON.parse(await file.text());
      if (!isGraph(old)) throw new Error();
      compare(diff(old, graph).markdown);
      const before = new Set(old.nodes.map((n) => n.id));
      highlight(graph.nodes.filter((n) => !before.has(n.id)).map((n) => g.nodes.get(n.id)!));
    } catch {
      compare('Choose a saved Stackscape graph JSON file.');
    }
  }
  return (
    <aside className="workbench surface" aria-label={inside ? 'Service detail' : 'Architecture questions'}>
      <div className="flow-row">
        <strong>{inside ? g.nodes.get(service)?.label : 'Ask the graph'}</strong>
        <button className="link" onClick={() => ui.set({ tool: null, spot: null })}>
          Close
        </button>
      </div>
      {inside ? (
        <div className="seg">
          {groups.map((v, i) => (
            <button
              key={v}
              aria-pressed={i === level}
              onClick={() => {
                enter(i);
                filter('');
              }}
            >
              {v}
            </button>
          ))}
        </div>
      ) : (
        <>
          <select
            aria-label="Architecture question"
            value={q}
            onChange={(e) => {
              ask(+e.target.value);
              filter('');
              ui.set({ spot: null });
            }}
          >
            {questions.map((v, i) => (
              <option key={v} value={i}>
                {v}
              </option>
            ))}
          </select>
          {q === 6 && (
            <select
              aria-label="Component"
              value={id}
              onChange={(e) => {
                pick(e.target.value);
                ui.set({ spot: null });
              }}
            >
              {graph.nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label}
                </option>
              ))}
            </select>
          )}
        </>
      )}
      {!inside && q === 7 ? (
        <>
          <label>
            Earlier graph
            <input
              type="file"
              accept=".json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void read(f);
              }}
            />
          </label>
          <pre>{report}</pre>
        </>
      ) : (
        <>
          <input
            aria-label="Filter results"
            placeholder="Filter by symbol, file or resource"
            value={search}
            onChange={(e) => {
              filter(e.target.value);
              ui.set({ spot: null });
            }}
          />
          <small>
            {rows.length} matches · {rows.length > 100 ? 'first 100 shown · ' : ''}bounded discovery
          </small>
          {!inside && !!rows.length && (
            <button className="action" onClick={() => highlight(rows)}>
              Highlight matches
            </button>
          )}
          {rows.slice(0, 100).map((n) => (
            <details key={n.id}>
              <summary>
                {n.label}
                <small>
                  {g.nodes.get(n.owner ?? '')?.label ?? n.kind} · {n.details?.table ?? n.details?.model ?? n.evidence[0]?.file}
                </small>
              </summary>
              {n.entry && (
                <button
                  className="action"
                  onClick={() => ui.set({ explorer: true, entryId: n.id, tool: null, selected: null, spot: null, path: null })}
                >
                  Follow flow
                </button>
              )}
              {!inside && (
                <button
                  className="link"
                  onClick={() =>
                    ui.set((s) => ({
                      tool: 'service',
                      serviceId: n.owner ?? n.id,
                      selected: n.owner ?? n.id,
                      focusTick: s.focusTick + 1,
                      spot: null,
                    }))
                  }
                >
                  Explore inside
                </button>
              )}
              {n.fields && <pre>{JSON.stringify(n.fields, null, 2)}</pre>}
              {n.details?.sql && <pre>{n.details.sql}</pre>}
              <small>{n.provenance}</small>
              <EvidenceList graph={graph} ev={n.evidence} />
            </details>
          ))}
        </>
      )}
    </aside>
  );
}
export function Minimap({ view }: { view: View }) {
  const left = useUI((s) => s.insets.l);
  const active = useUI((s) => s.playback?.spot ?? s.spot);
  const { x0, z0, x1, z1 } = view.bounds;
  const coords = (id: string) => {
    const [x, , z] = view.pos.get(id)!;
    return [7 + ((x - x0) * 122) / Math.max(1, x1 - x0), 7 + ((z - z0) * 70) / Math.max(1, z1 - z0)];
  };
  const visible = new Set(view.nodes.slice(0, 500).map((n) => n.id));
  for (const id of active?.nodes ?? []) if (view.index.has(id)) visible.add(id);
  return (
    <svg style={{ left: left + 12 }} className="mini surface" viewBox="0 0 136 84" aria-label="Architecture minimap">
      {view.edges
        .slice(0, 800)
        .map(
          (e) =>
            visible.has(e.from) &&
            visible.has(e.to) && (
              <path
                key={e.id}
                d={'M' + coords(e.from) + 'L' + coords(e.to)}
                stroke={active?.edges.includes(e.id) ? 'var(--accent)' : 'var(--line)'}
              />
            )
        )}
      {[...visible].map((id) => {
        const [x, y] = coords(id);
        return (
          <circle
            key={id}
            cx={x}
            cy={y}
            r={active?.nodes.includes(id) ? 4 : 2.5}
            fill={active?.nodes.includes(id) ? 'var(--accent)' : 'var(--muted)'}
            onClick={() => ui.set((s) => ({ selected: id, focusTick: s.focusTick + 1 }))}
          >
            <title>{view.labels.get(id)}</title>
          </circle>
        );
      })}
    </svg>
  );
}
