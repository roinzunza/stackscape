import test from 'node:test';
import assert from 'node:assert/strict';
import { SystemGraph, key, systemData } from '../src/shared/system.ts';

test('stable keys, reverse paths, joins, cycles and hard budgets', () => {
  assert.notEqual(key('a:b', 'c'), key('a', 'b:c'));
  const nodes = [...'abcd'].map((id) => ({ id }));
  const edges = ['ab', 'ac', 'bd', 'cd'].map(([from, to]) => ({ from, to }));
  const g = new SystemGraph({ nodes, edges });
  assert.deepEqual(g.walk('d', { reverse: true }).path('a'), ['d', 'b', 'a']);
  assert.equal(g.walk('a').cycle, false);
  assert.equal(g.walk('a', { limit: 2 }).nodes.length, 2);
  assert.equal(g.walk('a', { depth: 1 }).limited, true);
  assert.equal(g.walk('a', { budget: 1, accept: () => false }).limited, true);
  const copy = JSON.parse(JSON.stringify(g));
  copy.edges.push({ from: 'd', to: 'a' });
  assert.ok(new SystemGraph(copy).walk('a').cycle);
  assert.deepEqual(systemData({ nodes: [], edges: [] }), { nodes: [], edges: [] });
});

import { scan } from '../src/scanner/scan.ts';
import { isGraph } from '../src/shared/graph.ts';
const fixture = 'test/fixtures/flows';
test('typed routes, Python models, relative import alias, ORM and SQL with sanitized literals', async () => {
  const { graph } = await scan(fixture);
  assert.ok(isGraph(graph));
  const { nodes, edges } = graph.system;
  const get = (label) => nodes.find((n) => n.label === label);
  assert.equal(get('POST /webhook').details.request, 'Item');
  assert.equal(get('Item').fields.quantity, 'int');
  assert.equal(get('POST /orders').details.response, 'Output');
  assert.equal(get('Input').fields.enabled, 'boolean');
  assert.ok(edges.some((e) => e.from === get('find').id && e.to === get('lookup').id));
  assert.equal(get('db.query').details.table, 'orders');
  assert.equal(get('prisma.order.create').details.model, 'order');
  assert.equal(get('unknown.send').provenance, 'unresolved');
  assert.doesNotMatch(JSON.stringify(graph.system), /privateValue|secret-key/);
  assert.deepEqual(
    nodes.map((n) => n.id),
    (await scan(fixture)).graph.system.nodes.map((n) => n.id)
  );
});

import { explore, schemaFor, simulate } from '../src/shared/flow.ts';
test('branches, fan-in, messaging, recursion and deterministic simulation', async () => {
  const { graph } = await scan(fixture);
  const g = new SystemGraph(systemData(graph));
  const entry = graph.system.nodes.find((n) => n.label === 'POST /orders');
  const flow = explore(g, entry.id);
  const labels = flow.steps.map((n) => n.label);
  assert.ok(labels.includes('prisma.order.create'));
  assert.ok(labels.includes('throw'));
  assert.equal(flow.edges.filter((e) => e.branch?.startsWith('parallel')).length, 2);
  assert.ok(labels.indexOf('redis.get') < labels.indexOf('join'));
  assert.ok(labels.indexOf('db.query') < labels.indexOf('join'));
  const gate = flow.steps.find((n) => n.label === 'condition');
  assert.ok(!explore(g, entry.id, { [gate.id]: 'else' }).steps.some((n) => n.label === 'db.query'));
  assert.ok(explore(g, graph.system.nodes.find((n) => n.kind === 'job').id).cycle);
  const schema = schemaFor(g, entry, entry.details.request);
  assert.deepEqual(simulate(schema).value, { id: 1, enabled: false });
  assert.deepEqual(simulate(schema), simulate(schema));
  assert.equal(simulate(), undefined);
});

import { lineage, sequence } from '../src/shared/flow.ts';
test('field uses stay local and sequence export separates asynchronous messages', async () => {
  const { graph } = await scan(fixture);
  const g = new SystemGraph(systemData(graph));
  const flow = explore(g, graph.system.nodes.find((n) => n.label === 'POST /orders').id);
  assert.deepEqual(
    lineage(flow, 'body.id', 'api/routes.ts')
      .map((n) => n.label)
      .sort(),
    ['bus.publish', 'find', 'return', 'unknown.send']
  );
  assert.match(sequence(g, flow), /-\)P\d+: created/);
});

import { normalize, SpanBuffer, receiver, MAX_TRACE } from '../src/scanner/traces.ts';
import { once } from 'node:events';
const attr = (key, stringValue) => ({ key, value: { stringValue } });
const span = {
  name: 'POST /orders',
  traceId: '1'.repeat(32),
  spanId: '2'.repeat(16),
  startTimeUnixNano: '1000000',
  endTimeUnixNano: '9000000',
  attributes: [attr('http.request.method', 'POST'), attr('authorization', 'privateValue'), attr('db.statement', 'privateValue')],
};
function batch(...spans) {
  return JSON.stringify({
    resourceSpans: [{ resource: { attributes: [attr('service.name', 'gateway')] }, scopeSpans: [{ spans }] }],
  });
}
test('OTLP allowlist, correlation, parent across batches, timing, eviction and malformed input', async () => {
  const { graph } = await scan(fixture);
  const buffer = new SpanBuffer(2);
  const child = { ...span, parentSpanId: span.spanId, spanId: '3'.repeat(16), name: 'Bearer privateValue', status: { code: 2 } };
  buffer.append(normalize(batch(child), graph));
  assert.ok(buffer.snapshot().nodes[0].entry);
  buffer.append(normalize(batch(span), graph));
  const data = buffer.snapshot();
  assert.equal(data.edges.length, 1);
  assert.equal(data.nodes[0].details.error, 'true');
  assert.equal(data.nodes[1].details.durationMs, '8');
  assert.equal(data.nodes[1].owner, 'c:gateway');
  assert.equal(data.nodes[1].evidence[0].file, 'api/routes.ts');
  assert.doesNotMatch(JSON.stringify(data), /privateValue/);
  buffer.append(normalize(batch({ ...span, spanId: '4'.repeat(16) }), graph));
  assert.equal(buffer.snapshot().nodes.length, 2);
  for (const input of [
    '{',
    '{}',
    batch(span, span),
    batch({ ...span, traceId: 'x' }),
    batch({ ...span, endTimeUnixNano: '0' }),
    ' '.repeat(MAX_TRACE + 1),
  ])
    assert.throws(() => normalize(input, graph));
  assert.throws(() => new SpanBuffer(0));
});
test('loopback OTLP JSON enforces origin, content type, size and retention', async (t) => {
  const server = receiver({ nodes: [] }, 'viewer', 1);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const post = async (body, headers = {}) =>
    (await fetch(url + '/v1/traces', { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...headers } }))
      .status;
  assert.equal(await post(batch(span), { Origin: 'https://example.invalid' }), 403);
  assert.equal(await post('{}', { 'Content-Type': 'text/plain' }), 415);
  assert.equal(await post('x'.repeat(MAX_TRACE + 1)), 413);
  assert.equal(await post('{}'), 400);
  assert.equal(await post(batch(span)), 200);
  const res = await fetch(url + '/observations');
  assert.equal((await res.json()).nodes.length, 1);
  assert.equal((await fetch(url + '/observations', { headers: { 'If-None-Match': res.headers.get('etag') } })).status, 304);
});

import { DiscoveryCache, Discovery } from '../src/scanner/execution.ts';
import { redact } from '../src/scanner/builder.ts';
test('incremental file findings preserve cross-service resolution and invalidate on edits', async () => {
  const cache = new DiscoveryCache();
  const first = await scan(fixture, { cache });
  const { graph } = await scan(fixture, { cache });
  assert.equal(cache.hits, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(first.graph.system)), JSON.parse(JSON.stringify(graph.system)));
  const flow = explore(new SystemGraph(systemData(graph)), graph.system.nodes.find((n) => n.label === 'GET /relay').id);
  assert.ok(flow.steps.some((n) => n.label === 'POST /webhook'));
  const scanFile = (s) => {
    const d = new Discovery(cache);
    d.scan('app.js', [s]);
    return d.data.nodes;
  };
  assert.equal(scanFile("app.get('/a', ()=> {})")[0].label, 'GET /a');
  assert.equal(scanFile("app.get('/b', ()=> {})")[0].label, 'GET /b');
  assert.equal(scanFile('app.get(').length, 0);
  for (const s of ['Authorization: Basic privateValue', 'cookie: abc=privateValue', 'password = "long privateValue"'])
    assert.doesNotMatch(redact(s), /privateValue/);
});

test('cross-service observed response belongs to the same trace and retains no body', async () => {
  const { graph } = await scan(fixture);
  const roots = JSON.parse(batch(span));
  const child = {
    ...span,
    spanId: 'a'.repeat(16),
    parentSpanId: span.spanId,
    startTimeUnixNano: '3000000',
    endTimeUnixNano: '6000000',
    attributes: [attr('http.response.status_code', '201'), attr('http.response.body', 'privateValue')],
  };
  roots.resourceSpans.push({ resource: { attributes: [attr('service.name', 'worker')] }, scopeSpans: [{ spans: [child] }] });
  const buffer = new SpanBuffer();
  buffer.append(normalize(JSON.stringify(roots), graph));
  const data = buffer.snapshot();
  assert.equal(data.nodes[1].target, 'c:worker');
  assert.equal(data.nodes[2].details.direction, 'response');
  assert.equal(data.edges[1].kind, 'returns');
  assert.equal(explore(new SystemGraph(data), data.nodes[0].id).provenance, 'observed');
  assert.doesNotMatch(JSON.stringify(data), /privateValue/);
});

test('JS ignores comments and strings, preserves IDs across blank lines and leaves missing handlers unresolved', () => {
  const code = [
    "// app.post('/fake', ignored)",
    'const sample = "app.get(\'/fake\', ignored)";',
    "router.post('/messages', absent);",
    "router.get('/items', async (req, res) => {",
    "  await redis.setex('hidden', 30, req.body);",
    '  res.json({ id: req.body.item });',
    '});',
  ];
  const read = (lines) => {
    const d = new Discovery();
    d.scan('server.js', lines);
    d.finish({ nodes: [], edges: [] });
    return d.data.nodes;
  };
  const nodes = read(code);
  assert.equal(nodes.filter((n) => n.entry).length, 2);
  assert.equal(nodes.find((n) => n.label === 'POST /messages').provenance, 'unresolved');
  assert.equal(nodes.find((n) => n.label === 'redis.setex').details.ttlSeconds, '30');
  assert.deepEqual(nodes.find((n) => n.label === 'res.json').mapping, { id: 'req.body.item' });
  assert.deepEqual(
    nodes.map((n) => n.id),
    read(['', ...code]).map((n) => n.id)
  );
});

import { present, selectPath } from '../src/viewer/model/playback.ts';

test('semantic playback preserves imported parallel work, reverse links and exclusive outcomes', async () => {
  const { graph } = await scan(fixture);
  const g = new SystemGraph(systemData(graph));
  const entry = graph.system.nodes.find((n) => n.label === 'POST /orders');
  const { flow, forks } = selectPath(g, entry, {});
  const beats = present(g, flow);
  const transfers = beats.flat();
  const parallel = beats.find((b) => b.some((t) => t.kind === 'query'));
  assert.deepEqual(parallel.map((t) => t.kind).sort(), ['cache', 'query']);
  assert.ok(!transfers.some((t) => ['condition', 'try', 'throw', 'Promise.all', 'unknown.send'].includes(t.op.label)));
  assert.ok(
    present(g, flow, true)
      .flat()
      .some((t) => t.op.label === 'try')
  );
  const replies = beats[beats.indexOf(parallel) + 1];
  for (const call of parallel) {
    const response = replies.find((t) => t.op === call.op);
    assert.ok(call.edge && response.simulated);
    assert.equal(response.to, call.from);
    assert.equal(response.from, call.to);
  }
  const events = transfers.filter((t) => t.kind === 'event');
  assert.equal(events.length, 2);
  assert.ok(events[0].edge);
  assert.equal(events[1].from, events[0].to);
  assert.ok(transfers.find((t) => t.kind === 'local').op.mapping);
  assert.equal(transfers[0].edge, undefined);
  const path = (choice) =>
    present(g, selectPath(g, entry, { [forks.find((f) => f.options.includes(choice)).n.id]: choice }).flow).flat();
  assert.ok(!path('else').some((t) => t.kind === 'query'));
  assert.ok(path('catch').some((t) => t.kind === 'error'));
  assert.ok(!path('catch').some((t) => t.kind === 'event'));
  assert.ok(!graph.system.nodes.some((n) => n.provenance === 'simulated'));
});

test('semantic HTTP uses matched service schemas and returns after downstream work', async () => {
  const { graph } = await scan(fixture);
  const g = new SystemGraph(systemData(graph));
  const entry = graph.system.nodes.find((n) => n.label === 'GET /relay');
  const transfers = present(g, selectPath(g, entry, {}).flow).flat();
  const call = transfers.find((t) => t.op.label === 'fetch');
  const response = transfers.find((t) => t.op === call.op && t.simulated);
  assert.equal(call.schema.details.request, 'Item');
  assert.equal(response.from, call.to);
  assert.ok(transfers.indexOf(response) > transfers.findIndex((t) => t.op.label === 'requests.post'));
});

test('literal route adapters retain uncertainty and contract sources omit defaults', () => {
  const d = new Discovery();
  for (const [ext, line] of Object.entries({
    go: 'r.GET("/go", serve)',
    rs: '#\u005bget("/rs")]',
    java: '@GetMapping("/java")',
    kt: '@GetMapping("/kt")',
    cs: 'app.MapGet("/cs", handler);',
    rb: "get '/rb'",
    php: "Route::get('/php', handler);",
  })) {
    d.scan('server.' + ext, [line], 'svc');
    const n = d.data.nodes.find((n) => n.label === 'GET /' + ext);
    assert.equal(n?.details.handler, 'unresolved', ext);
  }
  d.scan('app.py', ["@app.route('/test', methods=['POST'])", 'def create():', '  pass'], 'svc');
  d.scan('app.proto', ['message Item {', 'int32 count = 1;', '}'], 'svc');
  d.scan('app.graphql', ['type User {', 'name: String!', '}'], 'svc');
  d.scan(
    'openapi.json',
    [
      JSON.stringify({
        openapi: '3',
        components: { schemas: { Product: { properties: { price: { type: 'number', default: 'privateValue' } } } } },
      }),
    ],
    'svc'
  );
  assert.ok(d.data.nodes.some((n) => n.label === 'POST /test'));
  assert.deepEqual(
    d.data.nodes.filter((n) => n.kind === 'schema').map((n) => simulate(n).value),
    [{ count: 1 }, { name: 'example' }, { price: 1 }]
  );
  assert.doesNotMatch(JSON.stringify(d.data), /privateValue/);
});
test('controller routes resolve imported injected methods and typed database result', () => {
  const d = new Discovery();
  d.scan('repo.ts', ['export class Repo { list(){return db.query<Row>("SELECT id FROM items");} }'], 'svc');
  d.scan(
    'api.ts',
    [
      "import {Repo} from './repo';",
      "@Controller('items') class Api { constructor(private repo:Repo){} @Get() list(){return this.repo.list()} }",
    ],
    'svc'
  );
  d.finish({ nodes: [], edges: [] });
  const flow = explore(new SystemGraph(d.data), d.data.nodes.find((n) => n.label === 'GET /items').id);
  assert.equal(flow.steps.find((n) => n.label === 'db.query')?.details.resultSchema, 'Row');
});

import { evaluateRequest, requestFields, interrupt, uses, metrics } from '../src/viewer/model/insights.ts';
test('Flow Lab limits inputs to known keys, follows imported arguments and stops at faults', async () => {
  const { graph } = await scan(fixture);
  const g = new SystemGraph(systemData(graph));
  const entry = graph.system.nodes.find((n) => n.label === 'POST /orders');
  const input = requestFields(g, entry);
  assert.deepEqual(input, { id: 1, enabled: false });
  assert.deepEqual(Object.values(evaluateRequest(g, entry, input)), ['else']);
  assert.deepEqual(Object.values(evaluateRequest(g, entry, { enabled: 'false' })), []);
  const choices = evaluateRequest(g, entry, { ...input, enabled: true });
  assert.deepEqual(Object.values(choices), ['then']);
  const { flow } = selectPath(g, entry, choices);
  const matches = uses(flow, 'body.id', entry.evidence[0].file);
  const query = matches.find((m) => m.n.label === 'db.query');
  assert.equal(query?.expression, 'id');
  assert.ok(matches.some((m) => m.expression === 'body.id → orderId'));
  const beats = present(g, flow);
  const stopped = interrupt(beats, { id: query.n.id, reason: 'Timeout' });
  assert.equal(stopped.at(-1)[0].kind, 'error');
  assert.equal(stopped.at(-1)[0].simulated, true);
  assert.ok(stopped.at(-2).length === 2 && stopped.length < beats.length);
});
test('retained metrics count spans once and respect half-open intervals', () => {
  const nodes = [0, 1, 3, 4].map((startMs, id) => ({
    id,
    provenance: 'observed',
    details: {
      service: 'svc',
      startMs,
      durationMs: 2,
      error: id === 1 ? 'true' : undefined,
      direction: id === 3 ? 'response' : undefined,
    },
  }));
  const [row] = metrics(new SystemGraph({ nodes, edges: [] }));
  assert.deepEqual([row.count, row.errors, row.peak, row.p95], [3, 1, 2, 2]);
});

test('request comparisons stay typed and do not retain sensitive literal tests', () => {
  const d = new Discovery();
  d.scan(
    'handler.ts',
    [
      'interface Body { amount:number; password:number; ready:boolean }',
      "router.post('/payment', (body:Body)=>{",
      'if(body.amount>=4){ run(); }else{ reject(); }',
      'if(!body.ready){ wait(); }',
      'if(body.password===987654){ audit(); }',
      'if(check(body)){ retry(); }',
      '});',
    ],
    'svc'
  );
  d.finish({ nodes: [], edges: [] });
  assert.doesNotMatch(JSON.stringify(d.data), /987654/);
  const g = new SystemGraph(d.data);
  const entry = d.data.nodes.find((n) => n.entry);
  assert.deepEqual(Object.values(evaluateRequest(g, entry, { amount: 4, ready: false, password: 0 })), ['then', 'then']);
  assert.deepEqual(Object.values(evaluateRequest(g, entry, { amount: 3, ready: true })), ['else', 'else']);
});

test('named middleware and named route handler keep independent call evidence', () => {
  const d = new Discovery();
  d.scan(
    'routes.ts',
    ['function requireAuth(){verifyToken()}', 'function handle(){redis.get(key)}', "app.get('/private',requireAuth,handle);"],
    'svc'
  );
  d.finish({ nodes: [], edges: [] });
  const g = new SystemGraph(d.data),
    entry = d.data.nodes.find((n) => n.entry);
  const steps = explore(g, entry.id).steps;
  assert.equal(steps.find((n) => n.details?.middleware)?.details.check, 'authorization');
  assert.ok(steps.findIndex((n) => n.label === 'verifyToken') >= 0);
  assert.ok(steps.findIndex((n) => n.label === 'redis.get') > steps.findIndex((n) => n.label === 'verifyToken'));
});
