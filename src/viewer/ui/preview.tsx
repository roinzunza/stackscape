import { useState } from 'react';
import type { ArchGraph } from '../../shared/graph.ts';
import type { Entity, SystemGraph } from '../../shared/system.ts';
import { schemaFor, simulate } from '../../shared/flow.ts';
import { tones } from '../model/playback.ts';
import type { Anchor } from '../state/store.ts';
import { I, Icon, evidenceUrl } from './parts.tsx';

export function Copy({ text }: { text: string }) {
  const [status, set] = useState('Copy');
  return (
    <button
      className="link"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          set('Copied');
        } catch {
          set('Clipboard unavailable');
        }
      }}
    >
      {status}
    </button>
  );
}

export function Preview({
  sample,
  a,
  g,
  graph,
  onPin,
  onToggle,
  expanded,
  pinned,
  selectField,
}: {
  a: Anchor;
  g: SystemGraph;
  graph: ArchGraph;
  onPin: () => void;
  onToggle: () => void;
  expanded: boolean;
  pinned: boolean;
  sample?: import('../model/insights.ts').Sample;
  selectField: (name: string, n: Entity) => void;
}) {
  const t = a.transfer,
    n = t.op,
    d = n.details ?? {};
  const response = t.kind === 'response' || t.kind === 'result';
  const endpoint = t.schema;
  const schema =
    t.kind === 'result'
      ? schemaFor(g, n, d.resultSchema)
      : endpoint && schemaFor(g, endpoint, endpoint.details?.[response ? 'response' : 'request']);
  const example = sample ?? simulate(schema)?.value;
  const from = g.nodes.get(t.from ?? '')?.label,
    to = g.nodes.get(t.to ?? '')?.label;
  const source = n.evidence[0],
    url = source && evidenceUrl(graph, source);
  const columns = d.sql?.match(/^\s*select\s+([\w.,\s]+?)\s+from\b/i)?.[1];
  const params = d.arguments
    ?.split(' · ')
    .filter((s) => s !== '?' && s)
    .join(', ');
  const mapped = t.producer ?? n;
  const pairs = Object.entries(mapped.mapping ?? {});
  const header =
    t.kind === 'query'
      ? (d.sql ?? d.orm ?? n.label)
      : t.kind === 'result'
        ? columns
          ? 'Columns · ' + columns
          : (d.model ?? d.table)
        : d.cache
          ? d.cache.toUpperCase() +
            ' · ' +
            (d.keyPattern ?? params ?? 'key unknown') +
            (d.ttlSeconds ? ' · ' + d.ttlSeconds + 's' : '')
          : d.topic
            ? 'Topic · ' + d.topic
            : response
              ? d.status
                ? 'HTTP ' + d.status
                : undefined
              : d.http
                ? [d.http, d.host, d.path].filter(Boolean).join(' ')
                : d.method
                  ? n.label
                  : (d['rpc.method'] ?? (t.kind === 'local' && pairs.length ? undefined : n.label));
  const content = example && t.kind !== 'local' ? JSON.stringify(example, null, 2) : undefined;
  const copy = t.kind === 'query' && d.sql ? d.sql : (content ?? JSON.stringify(mapped.mapping ?? d, null, 2));
  const showMap = pairs.length > 0 && !t.simulated;
  const input = endpoint && schemaFor(g, endpoint, endpoint.details?.request)?.fields;
  const output = endpoint && schemaFor(g, endpoint, endpoint.details?.response)?.fields;
  const removed =
    input && output
      ? Object.keys(input).filter((k) => !Object.hasOwn(output, k) && !pairs.some(([, v]) => v.split('.').at(-1) === k))
      : [];
  return (
    <div
      className="flow-callout"
      ref={(el) => {
        a.element = el;
      }}
      style={{ '--tone': tones[t.kind] } as React.CSSProperties}
    >
      <i className="leader" />
      <article className={'surface packet-card' + (expanded ? ' expanded' : '')} data-kind={t.kind} aria-label={t.title}>
        <header>
          <button className="preview-title" onClick={onToggle} title={t.title}>
            <i />
            {t.title}
          </button>
          <button aria-label="Pin preview" title="Pin preview" aria-pressed={pinned} onClick={onPin}>
            <Icon size={14} d="M8 3h8l-1 8 4 4H5l4-4zM12 15v6" />
          </button>
          <button
            aria-label={expanded ? 'Collapse preview' : 'Expand preview'}
            title={expanded ? 'Collapse preview' : 'Expand preview'}
            onClick={onToggle}
          >
            <Icon size={14} d={expanded ? I.x : I.chev} />
          </button>
        </header>
        <div className="packet-location">
          {[from, to !== from ? to : ''].filter(Boolean).join(' → ') || d.service || 'Location unknown'} ·{' '}
          {t.simulated && t.kind === 'error'
            ? 'simulated interruption'
            : t.simulated
              ? 'simulated return'
              : t.edge && n.provenance !== 'observed'
                ? 'inferred link'
                : n.provenance}
        </div>
        {!a.pinned && t.edge && (
          <small className="arrival">
            {to ?? 'Destination'} ·{' '}
            {t.kind === 'query'
              ? 'processing query'
              : t.kind === 'cache'
                ? 'processing command'
                : t.kind === 'event'
                  ? 'receiving event'
                  : 'receiving'}
          </small>
        )}
        {header && <pre title={header}>{header}</pre>}
        {params && !response && !d.cache && <div className="param">Arguments · {params}</div>}
        {d.topic && (
          <div className="param">
            {d.role} · {g.nodes.get(n.owner ?? '')?.label ?? 'unknown'}
          </div>
        )}
        {t.producer && <div className="param">Inferred from {g.nodes.get(t.producer.owner ?? '')?.label ?? 'producer'}</div>}
        {showMap && (
          <div className="field-map">
            {pairs.slice(0, expanded ? 40 : 3).map(([out, v]) => {
              const label =
                v === 'unknown'
                  ? 'unresolved'
                  : v.endsWith('(…)')
                    ? 'changed'
                    : v.split('.').at(-1) === out
                      ? 'direct'
                      : 'renamed';
              return (
                <button
                  key={out}
                  disabled={label === 'unresolved' || label === 'changed'}
                  onClick={() => selectField(v, mapped)}
                  title="Highlight possible field uses"
                >
                  <code>
                    {v} → {out}
                  </code>
                  <small>{label}</small>
                </button>
              );
            })}
            {t.kind === 'local' &&
              removed.slice(0, 4).map((k) => (
                <div key={k} className="removed">
                  − {k} · input only
                </div>
              ))}
            {t.kind === 'local' &&
              output &&
              input &&
              Object.keys(output)
                .filter((k) => !Object.hasOwn(input, k) && !Object.hasOwn(n.mapping!, k))
                .slice(0, 4)
                .map((k) => (
                  <div key={k} className="added">
                    + {k} · output only
                  </div>
                ))}
          </div>
        )}
        {content && (
          <>
            <small>Simulated · {sample && n !== endpoint ? 'possible fields' : (schema?.label ?? 'fields')}</small>
            <pre>{expanded ? content : JSON.stringify(example)}</pre>
          </>
        )}
        {!content && !showMap && t.kind !== 'query' && (
          <small>{t.kind === 'result' ? 'Rows unknown' : d.cache ? 'Value unknown' : 'Payload unknown'}</small>
        )}
        {source && !expanded && (
          <small className="hover-source">
            {source.file}:{source.line}
          </small>
        )}
        {expanded && (
          <footer>
            {source &&
              (url ? (
                <a href={url} target="_blank" rel="noreferrer">
                  {source.file}:{source.line}
                </a>
              ) : (
                <code>
                  {source.file}:{source.line}
                </code>
              ))}
            {source?.snippet && <pre>{source.snippet}</pre>}
            <Copy text={copy} />
          </footer>
        )}
      </article>
    </div>
  );
}
