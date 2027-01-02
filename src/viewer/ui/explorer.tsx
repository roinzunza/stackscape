import { useEffect, useMemo, useState, useRef } from 'react';
import type { ArchGraph } from '../../shared/graph.ts';
import { SystemGraph, systemData, validSystem, type SystemData, type Entity } from '../../shared/system.ts';
import { schemaFor, simulate, messages, sequence, type Flow } from '../../shared/flow.ts';
import { displayIdOf, type View } from '../model/view.ts';
import { ui, useUI, type Anchor } from '../state/store.ts';
import { Preview, Copy } from './preview.tsx';
import { I, Icon } from './parts.tsx';
import { selectPath, present, tones, type Transfer } from '../model/playback.ts';
import { Lab } from './lab.tsx';
import { uses, interrupt, evaluateRequest, requestFields, type Fault, type Sample } from '../model/insights.ts';
import { EvidenceList } from './inspector.tsx';

export function Explorer({ graph, view, sheet }: { graph: ArchGraph; view: View; sheet: boolean }) {
  const live = location.hostname === '127.0.0.1' && !!document.querySelector('meta[name="stackscape-live"]');
  const [observed, setObserved] = useState<SystemData>();
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    let tag = '',
      timer: number;
    const poll = async () => {
      try {
        const res = await fetch('/observations', { signal: controller.signal, headers: tag ? { 'If-None-Match': tag } : {} });
        if (res.status !== 304) {
          const data = await res.json();
          if (!validSystem(data)) throw new Error();
          setObserved(data);
          tag = res.headers.get('ETag') ?? '';
        }
        setOffline(false);
      } catch {
        setOffline(true);
      }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 1500);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [live]);
  const g = useMemo(() => {
    const data = systemData(graph);
    if (observed) {
      data.nodes.unshift(...observed.nodes);
      data.edges.unshift(...observed.edges);
    }
    return new SystemGraph(data);
  }, [graph, observed]);
  const entries = useMemo(
    () =>
      [...g.nodes.values()]
        .filter((n) => n.entry)
        .sort((a, b) => {
          const rank = (n: Entity) => (n.provenance === 'observed' ? 0 : n.kind === 'endpoint' ? 1 : 2);
          return (
            rank(a) - rank(b) ||
            (a.provenance === 'observed'
              ? 0
              : (a.evidence[0]?.file ?? '').localeCompare(b.evidence[0]?.file ?? '') ||
                (a.evidence[0]?.line ?? 0) - (b.evidence[0]?.line ?? 0))
          );
        }),
    [g]
  );
  const id = useUI((s) => s.entryId),
    lab = useUI((s) => s.tool === 'lab');
  const choose = (entryId: string) => ui.set({ entryId });
  const [choices, branch] = useState<Record<string, string>>({});
  const [revision, bump] = useState(0);
  const [request, edit] = useState<{ entry: Entity; value: Sample }>();
  const [fault, fail] = useState<Fault>();
  useEffect(() => {
    branch({});
    edit(undefined);
    fail(undefined);
  }, [id]);
  const entry =
    entries.find((n) => n.id === id) ?? (live ? entries.findLast((n) => n.provenance === 'observed') : undefined) ?? entries[0];
  const insets = useUI((s) => s.insets);
  const panel = useUI((s) => s.flowPanel);
  const [follow, setFollow] = useState(true),
    [cards, showCards] = useState(true),
    [detailed, details] = useState(false);
  const path = useMemo(() => entry && selectPath(g, entry, choices), [g, entry, choices]);
  return (
    <div className="flow-workspace" style={{ left: insets.l + 12, right: insets.r + 12 }}>
      <div className="flow-head surface">
        <span className="flow-badge">{live ? (offline ? 'Offline' : 'Live') : 'Flow'}</span>
        <select
          aria-label="Entry point"
          value={entry?.id ?? ''}
          onChange={(e) => {
            choose(e.target.value);
            branch({});
          }}
        >
          {!entry && <option>{live ? 'Waiting for spans…' : 'No supported entry points'}</option>}
          {entries.map((n) => (
            <option key={n.id} value={n.id}>
              {n.provenance === 'observed' ? 'Observed ' + n.details?.traceId?.slice(-6) + ' · ' : ''}
              {n.label} · {g.nodes.get(n.owner ?? '')?.label ?? n.evidence[0]?.file}
            </option>
          ))}
        </select>
        {live && (
          <button aria-pressed={!id} onClick={() => choose('')}>
            Latest
          </button>
        )}
        {!!path?.forks.length && (
          <details className="flow-options">
            <summary>Branches</summary>
            <div className="surface">
              {path.forks.map(({ n, options }, i) => (
                <label key={n.id}>
                  Path {i + 1} · {n.evidence[0]?.file}:{n.evidence[0]?.line}
                  <select
                    aria-label={'Branch ' + (i + 1)}
                    value={path.selected[n.id]}
                    onChange={(e) => {
                      edit(undefined);
                      fail(undefined);
                      branch({ ...choices, [n.id]: e.target.value });
                    }}
                  >
                    {options.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt === 'then'
                          ? 'True'
                          : opt === 'else'
                            ? 'False'
                            : opt === 'catch'
                              ? 'Error'
                              : opt === 'success'
                                ? 'Success'
                                : opt}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </details>
        )}
        <button
          aria-pressed={lab}
          disabled={!entry}
          title="Requests, failures, lineage and observed metrics"
          onClick={() => ui.set({ tool: lab ? null : 'lab' })}
        >
          Lab
        </button>
        <button title="Follow flow" aria-label="Follow flow" aria-pressed={follow} onClick={() => setFollow(!follow)}>
          <Icon d={I.fit} />
          <span>Follow</span>
        </button>
        <button title="Payload previews" aria-label="Payload previews" aria-pressed={cards} onClick={() => showCards(!cards)}>
          <Icon d={cards ? I.eye : I.eyeOff} />
          <span>Cards</span>
        </button>
        <button title="Inspector" aria-label="Inspector" aria-pressed={panel} onClick={() => ui.set({ flowPanel: !panel })}>
          <Icon d={I.outline} />
          <span>Inspect</span>
        </button>
      </div>
      {entry && path && (
        <Player
          key={entry.id + JSON.stringify([choices, fault, revision])}
          sample={request?.entry === entry ? request.value : undefined}
          lab={lab}
          fault={fault}
          fail={fail}
          apply={(value) => {
            bump((i) => i + 1);
            fail(undefined);
            edit(value ? { entry, value } : undefined);
            branch(value ? evaluateRequest(g, entry, value) : {});
          }}
          {...{ graph, g, entry, view, sheet, follow, cards, detailed, details, panel, flow: path.flow }}
        />
      )}
    </div>
  );
}

function Player({
  lab,
  sample,
  apply,
  fault,
  fail,
  graph,
  g,
  entry,
  view,
  sheet,
  follow,
  cards,
  detailed,
  details,
  panel,
  flow,
}: {
  lab: boolean;
  sample?: Sample;
  apply: (v?: Sample) => void;
  fault?: Fault;
  fail: (f?: Fault) => void;
  graph: ArchGraph;
  g: SystemGraph;
  entry: Entity;
  view: View;
  sheet: boolean;
  follow: boolean;
  cards: boolean;
  detailed: boolean;
  details: (v: boolean) => void;
  panel: boolean;
  flow: Flow;
}) {
  const all = useMemo(() => present(g, flow, detailed), [g, flow, detailed]);
  const beats = useMemo(() => interrupt(all, fault), [all, fault]);
  const [index, setIndex] = useState(0),
    [playing, play] = useState(
      entry.provenance === 'observed' &&
        !ui.get().entryId &&
        !!document.querySelector('meta[name="stackscape-live"]') &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
    ),
    [speed, setSpeed] = useState(1),
    [loop, repeat] = useState(false);
  const [selected, select] = useState<Transfer>(),
    [expanded, expand] = useState<Transfer>(),
    [pin, pinCard] = useState<Transfer>();
  const [field, highlight] = useState<{ name: string; file: string }>();
  const results = useMemo(() => {
    if (!field) return [];
    const found = uses(flow, field.name, field.file);
    if (!fault) return found;
    const before = new Set(
      interrupt(present(g, flow, true), fault)
        .flat()
        .map((t) => t.op)
    );
    return found.filter((r) => before.has(r.n));
  }, [flow, field, fault, g]);
  const matches = results.map((r) => r.n);
  const clock = useRef({ t: 0 }).current,
    slider = useRef<HTMLInputElement>(null);
  const beat = beats[index] ?? beats[0];
  const current = selected && (beat.includes(selected) || pin === selected) ? selected : beat[0];
  const op = current.op;
  useEffect(() => {
    document.querySelector('.flow-list [aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [current, panel]);
  const seek = (i: number, t = 0) => {
    play(false);
    clock.t = t;
    setIndex(i);
    select(undefined);
    expand(undefined);
    if (slider.current) slider.current.value = String(i + t);
  };
  const toggleDetails = () => {
    const next = interrupt(present(g, flow, !detailed), fault);
    seek(
      Math.max(
        0,
        next.findIndex((b) => b.some((t) => t.op === op))
      )
    );
    pinCard(undefined);
    details(!detailed);
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.altKey || e.metaKey || e.ctrlKey || (e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable]'))
        return;
      if (e.key === 'ArrowRight') seek(Math.min(index + 1, beats.length - 1));
      else if (e.key === 'ArrowLeft') seek(Math.max(index - 1, 0));
      else if (e.key.toLowerCase() === 'r') seek(0);
      else if (e.key === ' ' && !(e.target as HTMLElement)?.closest?.('button,summary'))
        document.querySelector<HTMLButtonElement>('.flow-controls .run')?.click();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });
  // The scene samples this clock directly. React only advances at beat boundaries.
  useEffect(() => {
    if (index >= beats.length) {
      seek(0);
      return;
    }
    if (!playing) return;
    let start = performance.now(),
      raf = 0;
    const tick = (now: number) => {
      clock.t += (Math.max(0, now - start) * speed) / 2800;
      start = now;
      if (clock.t >= 1) {
        if (index === beats.length - 1 && !loop) {
          seek(index, 1);
          return;
        }
        clock.t = 0;
        select(undefined);
        expand(undefined);
        setIndex((index + 1) % beats.length);
        if (beats.length > 1) return;
      }
      if (slider.current) slider.current.value = String(index + clock.t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, index, loop, speed, beats.length, clock]);
  const anchors = useMemo(() => {
    const visible = beat.slice(0, 8);
    if (pin && !visible.includes(pin)) visible.push(pin);
    return visible.map((transfer): Anchor => ({
      transfer,
      pinned: !beat.includes(transfer),
      from: transfer.from ? displayIdOf(view, transfer.from) : undefined,
      to: transfer.to ? displayIdOf(view, transfer.to) : undefined,
    }));
  }, [view, beat, pin]);
  useEffect(() => () => ui.set({ playback: null }), []);
  useEffect(() => {
    const nodes = new Set<string>(),
      edges = new Set<string>();
    for (const a of anchors) {
      if (a.from) nodes.add(a.from);
      if (a.to) nodes.add(a.to);
      if (a.transfer.edge) edges.add(a.transfer.edge);
    }
    const inspect = (a: Anchor) => {
      play(false);
      select(a.transfer);
      expand(a.transfer);
      if (!cards) ui.set({ flowPanel: true });
    };
    const spot = { key: entry.id, nodes: [...nodes], edges: [...edges] };
    // Maintain a stable frame across local processing, calls and replies on the same service.
    const frameNodes = new Set(nodes);
    for (const n of flow.steps) {
      if (!n.owner || !n.target || !nodes.has(n.owner)) continue;
      const start = view.pos.get(n.owner),
        end = view.pos.get(n.target);
      if (start && end && Math.hypot(end[0] - start[0], end[2] - start[2]) < 13) frameNodes.add(n.target);
    }
    ui.set({
      selected: null,
      path: null,
      playback: { spot, anchors, inspect, clock, frame: follow ? JSON.stringify([...frameNodes].sort()) : '' },
    });
  }, [anchors, entry, follow, cards, clock, flow, view]);
  const titles = beat.map((t) => t.title);
  const status =
    titles.length === 1 ? titles[0] : titles.slice(0, 2).join('  +  ') + (titles.length > 2 ? ' + ' + (titles.length - 2) : '');
  const waiting = beat.length > 1 && beat.every((t) => t.simulated);
  const selectField = (name: string, n: Entity) => {
    play(false);
    ui.set({ tool: 'lab' });
    highlight({ name, file: n.evidence[0]?.file ?? '' });
  };
  const fields = useMemo(
    () =>
      lab
        ? Object.keys(requestFields(g, entry)).map((k) => [entry.details?.parameters?.split(',')[0], k].filter(Boolean).join('.'))
        : [],
    [g, entry, lab]
  );
  const applied = useMemo(() => {
    const map = new Map<Entity, Sample>();
    if (!sample) return map;
    const base = entry.details?.parameters?.split(',')[0];
    map.set(entry, sample);
    for (const [k, v] of Object.entries(sample).slice(0, 32)) {
      for (const { n, expression } of uses(flow, base + '.' + k, entry.evidence[0].file)) {
        const [input, outputs] = expression.split(' → ');
        const keys = outputs?.split(', ') ?? [input];
        for (const name of keys)
          if (!/secret|password|token|auth|cookie|key|credential/i.test(name)) {
            map.set(n, { ...map.get(n), [name]: v });
          }
      }
    }
    return map;
  }, [entry, sample, flow]);
  const visual = sheet ? (panel ? 1 : 2) : 3;
  const visible = anchors.filter((a, i) => a.transfer === pin || a.transfer === expanded || i < visual);
  return (
    <>
      {lab && (
        <Lab
          {...{ entry, g, sample, apply, fault, fail, results }}
          beats={fault ? beats : all}
          fields={fields}
          trace={(name) => selectField(name, entry)}
          jump={(n) => {
            const next = interrupt(present(g, flow, true), fault);
            const i = next.findIndex((b) => b.some((t) => t.op === n));
            if (i >= 0) {
              pinCard(undefined);
              details(true);
              seek(i);
            }
          }}
        />
      )}
      {cards &&
        visible.map((a) => (
          <Preview
            key={a.transfer.op.id + a.transfer.kind}
            {...{ g, graph, a, selectField }}
            sample={a.transfer.simulated ? undefined : applied.get(a.transfer.producer ?? a.transfer.op)}
            expanded={expanded === a.transfer}
            pinned={pin === a.transfer}
            onPin={() => pinCard(pin === a.transfer ? undefined : a.transfer)}
            onToggle={() => {
              play(false);
              select(a.transfer);
              expand(expanded === a.transfer ? undefined : a.transfer);
            }}
          />
        ))}
      <section className="flow-dock surface" aria-label="Flow playback">
        <div className="flow-status" title={status}>
          <strong aria-live="polite">
            <i style={{ background: tones[beat[0].kind] }} />
            {status}
          </strong>
          {field ? (
            <button className="link active-field" onClick={() => highlight(undefined)}>
              {field.name} · {matches.length} possible uses ×
            </button>
          ) : (
            <small>
              {waiting ? 'Fan-in · ' : beat.length > 1 ? 'Parallel · ' : ''}
              {fault
                ? 'Simulation'
                : sample
                  ? 'Custom request · simulated'
                  : beat.some((t) => t.simulated)
                    ? 'Simulated return'
                    : flow.provenance === 'observed'
                      ? 'Observed'
                      : 'Inferred path'}
              {flow.cycle ? ' · cycle' : ''}
              {flow.limited || graph.system?.limited ? ' · limited' : ''}
            </small>
          )}
          <button aria-pressed={detailed} title="Show internal operations" onClick={toggleDetails}>
            Details
          </button>
        </div>

        <div className="flow-controls">
          <button title="Restart" aria-label="Restart" onClick={() => seek(0)}>
            <Icon d="M3 11a9 9 0 1 1 2 7M3 4v7h7" />
          </button>
          <button title="Previous" aria-label="Previous" disabled={!index} onClick={() => seek(index - 1)}>
            <Icon d="M5 5v14M18 5 8 12l10 7Z" />
          </button>
          <button
            className="run"
            aria-label={playing ? 'Pause' : 'Play'}
            onClick={() => {
              if (!playing && index === beats.length - 1 && clock.t >= 1) seek(0);
              play(!playing);
              expand(undefined);
            }}
          >
            <Icon size={19} d={playing ? 'M8 5v14M16 5v14' : 'M6 4v16l13-8Z'} />
          </button>
          <button title="Next" aria-label="Next" disabled={index === beats.length - 1} onClick={() => seek(index + 1)}>
            <Icon d="M19 5v14M6 5l10 7-10 7Z" />
          </button>
          <div className="flow-track">
            <input
              ref={slider}
              aria-label="Operation"
              type="range"
              min={0}
              max={beats.length}
              step={0.001}
              defaultValue={0}
              onChange={(e) => {
                const v = +e.target.value;
                const i = Math.min(Math.floor(v), beats.length - 1);
                seek(i, v - i);
              }}
            />
            <div>
              {beats.map((b, i) => (
                <button
                  key={i}
                  title={b.map((t) => t.title).join(' + ')}
                  aria-current={i === index ? 'step' : undefined}
                  style={{ background: b.some((t) => matches.includes(t.op)) ? 'var(--data)' : undefined }}
                  onClick={() => seek(i)}
                />
              ))}
            </div>
          </div>
          <small>
            {index + 1} / {beats.length}
          </small>
          <select aria-label="Playback speed" value={speed} onChange={(e) => setSpeed(+e.target.value)}>
            {[0.5, 1, 2, 4].map((v) => (
              <option key={v} value={v}>
                {v}×
              </option>
            ))}
          </select>
          <button title="Loop" aria-label="Loop" aria-pressed={loop} onClick={() => repeat(!loop)}>
            <Icon d="M16 2l4 4-4 4M20 6H7a4 4 0 0 0-4 4v1m5 11-4-4 4-4M4 18h13a4 4 0 0 0 4-4v-1" />
          </button>
        </div>
      </section>
      {panel && (
        <aside className={'insp explorer surface' + (sheet ? ' sheet' : '')} aria-label="Flow inspector">
          <div className="insp-b">
            <div className="flow-row">
              <h1>Flow inspector</h1>
              <button className="link" onClick={() => ui.set({ flowPanel: false })}>
                Close
              </button>
            </div>
            <section className="flow-list" aria-label="Timeline">
              {beats.flatMap((b, i) =>
                b.map((t) => (
                  <button
                    key={i + t.op.id}
                    className={matches.includes(t.op) ? 'field-hit' : undefined}
                    aria-current={t === current ? 'step' : undefined}
                    onClick={() => {
                      seek(i);
                      select(t);
                    }}
                  >
                    <span>{i + 1}</span>
                    {detailed ? t.op.label : t.title}
                    <small>{t.simulated ? 'simulated' : b.length > 1 ? 'parallel' : ''}</small>
                  </button>
                ))
              )}
            </section>
            <strong>
              {current.title}
              {current.simulated ? ' · simulated' : ''}
            </strong>
            <Operation key={op.id} {...{ graph, g, op }} />
            <Exports g={g} flow={flow} />
          </div>
        </aside>
      )}
    </>
  );
}
function Operation({ graph, g, op }: { graph: ArchGraph; g: SystemGraph; op: Entity }) {
  const d = op.details ?? {};
  const title =
    d.method || d.http
      ? 'HTTP'
      : d.database || d.orm
        ? 'Database'
        : d.cache
          ? 'Cache'
          : d.topic
            ? 'Messaging'
            : d['rpc.method']
              ? 'RPC'
              : op.kind;
  return (
    <section id="operation">
      <div className="flow-row">
        <h2>{title}</h2>
        <Copy text={JSON.stringify(op, null, 2)} />
      </div>
      <strong>{op.label}</strong>
      <div className="muted">
        {op.provenance} · {Math.round(op.confidence * 100)}% {op.target && '· inferred target ' + g.nodes.get(op.target)?.label}
      </div>
      {d.error && <span className="err">Recorded error</span>}
      <dl>
        {Object.entries(d)
          .filter(([k]) => k !== 'sql')
          .map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
      {d.sql && <pre>{d.sql.replace(/\s+(FROM|WHERE|ORDER BY|GROUP BY|LIMIT|JOIN)\b/gi, '\n$1')}</pre>}
      <SchemaChanges g={g} op={op} />
      {(['request', 'response'] as const).map((k) => {
        const schema = schemaFor(g, op, d[k]),
          example = simulate(schema);
        if (!schema) return null;
        return (
          <details key={k}>
            <summary>
              {k} · {schema.label}
            </summary>
            <pre>{JSON.stringify(schema.fields, null, 2)}</pre>
            {example && (
              <details>
                <summary>Simulated · supported fields</summary>
                <pre>{JSON.stringify(example.value, null, 2)}</pre>
                <Copy text={JSON.stringify(example.value, null, 2)} />
              </details>
            )}
          </details>
        );
      })}
      <p className="muted">Actual payload unknown</p>
      <EvidenceList graph={graph} ev={op.evidence} />
    </section>
  );
}

function Exports({ g, flow }: { g: SystemGraph; flow: Flow }) {
  const [open, set] = useState(false);
  const [format, choose] = useState('Mermaid');
  const text = useMemo(() => {
    if (!open) return '';
    return format === 'Mermaid'
      ? sequence(g, flow)
      : JSON.stringify(
          {
            nodes: flow.steps,
            edges: flow.edges,
            provenance: flow.provenance,
            confidence: flow.confidence,
            limited: flow.limited,
          },
          null,
          2
        );
  }, [open, format, g, flow]);
  return (
    <details onToggle={(e) => set(e.currentTarget.open)}>
      <summary>Sequence &amp; export</summary>
      {open && (
        <>
          <div className="flow-row">
            <select aria-label="Format" value={format} onChange={(e) => choose(e.target.value)}>
              <option>Mermaid</option>
              <option>Flow JSON</option>
            </select>
            <Copy text={text} />
          </div>
          <Diagram g={g} flow={flow} />
          <details>
            <summary>Preview {format}</summary>
            <pre>{text}</pre>
          </details>
        </>
      )}
    </details>
  );
}

function SchemaChanges({ g, op }: { g: SystemGraph; op: Entity }) {
  const request = schemaFor(g, op, op.details?.request)?.fields;
  const response = schemaFor(g, op, op.details?.response)?.fields;
  if (!request || !response) return null;
  const added = Object.keys(response).filter((k) => !Object.hasOwn(request, k));
  const removed = Object.keys(request).filter((k) => !Object.hasOwn(response, k));
  return (
    <details>
      <summary>Declared field differences</summary>
      {added.length > 0 && <div>Only in output · {added.join(', ')}</div>}
      {removed.length > 0 && <div>Only in input · {removed.join(', ')}</div>}
      {!removed.length && !added.length && 'Same field names'}
    </details>
  );
}

function Diagram({ g, flow }: { g: SystemGraph; flow: Flow }) {
  const rows = messages(flow);
  const ids = [...new Set(rows.flatMap((m) => [m.from, m.to]))];
  const x = (id: string) => 68 + ids.indexOf(id) * 134;
  const h = 36 + rows.length * 44;
  return (
    <div className="sequence">
      <svg role="img" aria-label="Sequence in exploration order" width={Math.max(300, ids.length * 134 + 68)} height={h}>
        {ids.map((id) => (
          <g key={id}>
            <text textAnchor="middle" x={x(id)} y={15}>
              {g.nodes.get(id)?.label.slice(0, 16)}
            </text>
            <path d={`M${x(id)} 24V${h}`} stroke="var(--line)" strokeDasharray="4 3" />
          </g>
        ))}
        {rows.map((m, i) => {
          const a = x(m.from),
            b = x(m.to),
            y = 54 + i * 44,
            dir = a <= b ? 1 : -1;
          return (
            <g key={i}>
              <title>{m.label}</title>
              <text x={Math.min(a, b) - 48} y={y - 6}>
                {m.label.slice(0, 26)}
              </text>
              <path
                d={a === b ? `M${a} ${y - 2}h40v10h-40` : `M${a} ${y}H${b}`}
                stroke={m.arrow === '-)' ? 'var(--hook)' : 'var(--accent)'}
                strokeDasharray={m.arrow === '-->>' ? '4 3' : undefined}
                fill="none"
              />
              <path d={`M${b} ${y + (a === b ? 8 : 0)}l${(a === b ? 1 : -dir) * 6} -3v6z`} fill="var(--accent)" />
            </g>
          );
        })}
      </svg>
    </div>
  );
}
