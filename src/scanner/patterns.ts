// Literal route syntax for stacks without an AST adapter. Do not infer a
// handler body from adjacency alone. Unresolved endpoints remain inspectable.
import type { Discovery } from './execution.ts';

const routes: Record<string, RegExp> = {
  go: /\b\w+\.(GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete)\(\s*"(\/[^"]*)"/,
  rs: /(?:#\[|\bweb::)(get|post|put|patch|delete)\(\s*"(\/[^"]*)"/,
  java: /@(Get|Post|Put|Patch|Delete)Mapping\(\s*(?:(?:value|path)\s*=\s*)?"(\/[^"]*)"/,
  cs: /\b\w+\.Map(Get|Post|Put|Patch|Delete)\(\s*"(\/[^"]*)"/,
  rb: /^\s*(get|post|put|patch|delete)\s+['"](\/[^'"]*)['"]/,
  php: /\bRoute::(get|post|put|patch|delete)\(\s*['"](\/[^'"]*)['"]/,
};
routes.kt = routes.java;
export function patterns(g: Discovery, file: string, lines: string[], owner?: string) {
  const ext = file.split('.').pop()!;
  const rule = routes[ext];
  if (!rule) return;
  for (const [i, line] of lines.entries()) {
    if (line.length > 1500 || /^\s*(?:\/\/|\/\*|\*|#(?!\[))/.test(line)) continue;
    let m = line.match(rule);
    if (!m && ext === 'go') m = line.match(/\bHandleFunc\("(GET|POST|PUT|DELETE|PATCH) (\/[^"]*)"/);
    const reverse = ext === 'rs' && line.match(/\.route\("(\/[^"]*)",\s*(?:web::)?(get|post|put|delete|patch)\(/);
    const path = m?.[2] || (reverse ? reverse[1] : '');
    const method = (m?.[1] || (reverse ? reverse[2] : '')).toUpperCase();
    if (!method || !/^\/[\w/:.{}*-]{0,160}$/.test(path)) continue;
    const label = method + ' ' + path;
    const n = g.add('endpoint', label, { file, line: i + 1, endLine: i + 1, symbol: method, extractor: ext + ':route' }, owner);
    n.entry = true;
    n.provenance = 'inferred';
    n.confidence = 0.7;
    n.details = { method, path, handler: 'unresolved', mount: 'unknown' };
  }
}

// Field-only contracts. Defaults, examples and connection values are never copied.
export function contracts(g: Discovery, file: string, lines: string[], owner?: string) {
  const ev = (symbol: string, line: number) => ({ file, symbol, line, endLine: line, extractor: 'contract' });
  if (file.endsWith('.json')) {
    const doc = JSON.parse(lines.join('\n'));
    const schemas = doc?.components?.schemas ?? doc?.definitions;
    if ((!doc?.openapi && !doc?.swagger) || !schemas || typeof schemas !== 'object') return;
    for (const [name, raw] of Object.entries(schemas)) {
      const props = (raw as { properties?: unknown })?.properties;
      if (!/^\w{1,100}$/.test(name) || !props || typeof props !== 'object') continue;
      const fields = Object.entries(props)
        .filter(([k]) => /^\w{1,100}$/.test(k))
        .map(([k, v]) => {
          const t = (v as { type?: unknown })?.type;
          return [
            k,
            typeof t === 'string' && ['string', 'boolean', 'number', 'integer'].includes(t)
              ? t === 'integer'
                ? 'int'
                : t
              : 'unknown',
            { file, symbol: k, extractor: 'openapi' },
          ] as [string, string, import('../shared/graph.ts').Evidence];
        });
      g.schema(name, fields, { file, symbol: name, extractor: 'openapi' }, owner);
    }
    return;
  }
  let current = '',
    start = 0;
  let fields: [string, string, ReturnType<typeof ev>][] = [];
  const proto = file.endsWith('.proto');
  for (const [i, line] of lines.entries()) {
    if (line.length > 1500) continue;
    if (!current) {
      const m = line.match(proto ? /^\s*message\s+(\w+)\s*\{\s*$/ : /^\s*(?:input|type)\s+(\w+)\s*\{\s*$/);
      if (m) {
        current = m[1];
        start = i + 1;
        fields = [];
      }
    } else if (/^\s*}/.test(line)) {
      g.schema(current, fields, { ...ev(current, start), endLine: i + 1 }, owner);
      current = '';
    } else {
      const m = line.match(proto ? /^\s*(\w+)\s+(\w+)\s*=\s*\d+/ : /^\s*(\w+)\s*:\s*(\w+)/);
      if (!m) continue;
      const k = m[proto ? 2 : 1],
        type = m[proto ? 1 : 2].toLowerCase();
      fields.push([k, /^u?int(32|64)$/.test(type) ? 'int' : type, ev(k, i + 1)]);
    }
  }
}
