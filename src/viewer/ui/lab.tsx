import { useState, useMemo } from 'react';
import type { Entity, SystemGraph } from '../../shared/system.ts';
import { dependents, metrics, requestFields, type Sample, type Fault, type uses } from '../model/insights.ts';
import type { Beat } from '../model/playback.ts';
import { ui } from '../state/store.ts';

export function Lab({
  entry,
  g,
  sample,
  apply,
  beats,
  fault,
  fail,
  fields,
  trace,
  results,
  jump,
}: {
  entry: Entity;
  g: SystemGraph;
  sample?: Sample;
  apply: (s?: Sample) => void;
  beats: Beat[];
  fault?: Fault;
  fail: (f?: Fault) => void;
  fields: string[];
  trace: (name: string) => void;
  results: ReturnType<typeof uses>;
  jump: (n: Entity) => void;
}) {
  const [values, set] = useState(() => sample ?? requestFields(g, entry));
  const targets = beats
    .flat()
    .filter((t) => !t.simulated && !t.op.entry && ['query', 'cache', 'event', 'request'].includes(t.kind));
  const [id, pick] = useState(fault?.id);
  const target = targets.find((t) => t.op.id === id) ?? targets[0];
  const stats = useMemo(() => metrics(g), [g]);
  const affected = fault && target?.to ? dependents(g, target.to) : undefined;
  return (
    <aside className="workbench surface" aria-label="Flow lab">
      <div className="flow-row">
        <strong>Flow lab</strong>
        <button className="link" onClick={() => ui.set({ tool: null })}>
          Close
        </button>
      </div>
      {entry.provenance !== 'observed' && (
        <>
          <section>
            <h2>Simulated request</h2>
            {Object.keys(values).length ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  apply(values);
                }}
              >
                {Object.entries(values).map(([key, v]) => (
                  <label key={key}>
                    {key}
                    {typeof v === 'boolean' ? (
                      <input type="checkbox" checked={v} onChange={(e) => set({ ...values, [key]: e.target.checked })} />
                    ) : (
                      <input
                        required
                        maxLength={80}
                        type={typeof v === 'number' ? 'number' : 'text'}
                        step="any"
                        value={Number.isNaN(v) ? '' : String(v)}
                        onChange={(e) =>
                          set({ ...values, [key]: typeof v === 'number' ? e.target.valueAsNumber : e.target.value })
                        }
                      />
                    )}
                  </label>
                ))}
                <small>Use synthetic values only. Applies supported comparisons locally.</small>
                <button className="action">Apply request</button>{' '}
                {sample && (
                  <button
                    className="link"
                    type="button"
                    onClick={() => {
                      set(requestFields(g, entry));
                      apply();
                    }}
                  >
                    Reset
                  </button>
                )}
              </form>
            ) : (
              'No supported request fields'
            )}
          </section>
          <section>
            <h2>Simulate interruption</h2>
            {target ? (
              <>
                <select
                  aria-label="Failure location"
                  value={target.op.id}
                  disabled={!!fault}
                  onChange={(e) => pick(e.target.value)}
                >
                  {targets.map((t) => (
                    <option key={t.op.id} value={t.op.id}>
                      {t.title}
                    </option>
                  ))}
                </select>
                {fault ? (
                  <>
                    <p>{fault.reason} · recovery unknown</p>
                    {affected && (
                      <small>
                        Potential upstream impact ·{' '}
                        {affected.nodes
                          .slice(1, 12)
                          .map((n) => n.label)
                          .join(', ') || 'unknown'}
                      </small>
                    )}
                    <button className="action" onClick={() => fail()}>
                      Clear interruption
                    </button>
                  </>
                ) : (
                  <>
                    {[
                      'Timeout',
                      'Unavailable',
                      ...(target.kind === 'cache' && target.op.details?.cache === 'get'
                        ? ['Cache miss']
                        : target.kind === 'event'
                          ? ['Delayed delivery']
                          : target.kind === 'request'
                            ? ['Rate limit']
                            : ['Rejected']),
                    ].map((reason) => (
                      <button className="chip" key={reason} onClick={() => fail({ id: target.op.id, reason })}>
                        {reason}
                      </button>
                    ))}
                    <small>Stops playback at this operation. Select an error branch separately to explore known handlers.</small>
                  </>
                )}
              </>
            ) : (
              'No supported transfer'
            )}
          </section>
          <section>
            <h2>Field lineage</h2>
            {fields.length
              ? fields.map((v) => (
                  <button className="chip" key={v} onClick={() => trace(v)}>
                    {v}
                  </button>
                ))
              : 'Select a mapping on a card.'}
            {results.map(({ n, expression }) => (
              <button className="result" key={n.id} onClick={() => jump(n)}>
                {expression} · {n.label}
                <small>
                  {n.evidence[0]?.file}:{n.evidence[0]?.line}
                </small>
              </button>
            ))}
            <small>Possible uses on this path, including resolved arguments. Jumping to internal steps enables Details.</small>
          </section>
        </>
      )}
      <section>
        <h2>Observed spans</h2>
        {!stats.length && <small>Import a trace or use --live to see retained spans.</small>}
        {stats.map((r) => (
          <div key={r.name}>
            <b>{r.name}</b>
            <p>
              {r.count} spans · {r.errors} errors · peak {r.peak} concurrent
            </p>
            <small>
              p95 {Number(r.p95.toFixed(3))} ms · slowest {r.slow.label} ({r.slow.details?.durationMs} ms)
            </small>
            <button
              className="link"
              onClick={() => {
                const root = [...g.nodes.values()].find((n) => n.entry && n.details?.traceId === r.slow.details?.traceId);
                if (root) ui.set({ entryId: root.id });
              }}
            >
              Open trace
            </button>
          </div>
        ))}
      </section>
      <small>Space play / pause · ← → step · R restart</small>
    </aside>
  );
}
