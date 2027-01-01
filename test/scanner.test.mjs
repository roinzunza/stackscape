import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scan } from '../src/scanner/scan.ts';
import { RepoFS } from '../src/scanner/files.ts';
import { GraphBuilder, redact, STRENGTH } from '../src/scanner/builder.ts';
import { diff } from '../src/scanner/diff.ts';
import { isGraph } from '../src/shared/graph.ts';

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'stackscape-scan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('Compose merges services with npm and TOML manifests and preserves evidence', async () => {
  const { graph } = await scan('test/fixtures/shop');
  assert.ok(isGraph(graph));
  const node = id => graph.nodes.find(n => n.id === id);
  assert.equal(node('c:orders').tech, 'Express');
  assert.equal(node('c:receipts').kind, 'worker');
  assert.equal(node('c:receipts').tech, 'Celery');
  assert.deepEqual(graph.nodes.filter(n => n.kind === 'database').map(n => n.tech), ['PostgreSQL']);
  assert.equal(node('c:cache').tech, 'Redis');
  const edge = (from, to) => graph.edges.find(e => e.from === from && e.to === to);
  assert.equal(edge('c:receipts', 'c:cache').kind, 'data');
  assert.equal(edge('c:orders', 'c:db').evidence[0].line, 5);
  assert.equal(edge('c:orders', 'x:stripe').evidence[0].file, 'api/server.js');
  assert.ok(graph.edges.every(e => node(e.from) && node(e.to) && e.from !== e.to));
  assert.ok(graph.nodes.every(n => graph.groups.some(g => g.id === n.group)));
});

test('walk skips private files, dependencies, binaries and oversized inputs', async t => {
  const dir = await folder(t);
  await mkdir(join(dir, 'node_modules'));
  for (const f of ['.env', '.env.development', 'secrets.yaml', 'node_modules/lib.js', '.env.example']) {
    await writeFile(join(dir, f), 'REDIS_URL=redis://cache');
  }
  await writeFile(join(dir, 'binary.js'), 'a\0b');
  await writeFile(join(dir, 'huge.js'), 'x'.repeat(768 * 1024 + 1));
  const fs = await new RepoFS(dir).walk();
  assert.deepEqual(fs.files, ['.env.example', 'binary.js', 'huge.js']);
  assert.match(await fs.text('.env.example'), /REDIS_URL/);
  for (const f of ['binary.js', 'huge.js', 'node_modules/lib.js', '.env']) assert.equal(await fs.text(f), '');
});

test('reads stay inside the walked tree even if a directory becomes a link', async t => {
  const dir = await folder(t);
  const root = join(dir, 'repo'), child = join(root, 'src');
  await mkdir(child, { recursive: true });
  await writeFile(join(dir, 'file.js'), 'outside');
  await writeFile(join(child, 'file.js'), 'inside');
  const fs = await new RepoFS(root).walk();
  await rm(child, { recursive: true });
  await symlink(dir, child, 'junction');
  assert.equal(await fs.text('../file.js'), '');
  assert.equal(await fs.text('src/file.js'), '');
  assert.deepEqual((await new RepoFS(root).walk()).files, []);
});

test('a malformed manifest does not hide independent infrastructure', async t => {
  const dir = await folder(t);
  await writeFile(join(dir, 'package.json'), '{bad');
  await writeFile(join(dir, 'compose.yml'), 'services: [');
  await writeFile(join(dir, 'main.tf'), 'resource "aws_s3_bucket" "reports" {\n  bucket = "reports"\n}\n');
  const { graph } = await scan(dir);
  assert.ok(graph.nodes.some(n => n.kind === 'storage' && n.evidence[0].file === 'main.tf'));
});

test('aliases preserve stronger fields and remove dangling or duplicate connections', () => {
  const b = new GraphBuilder();
  const add = (id, label, strength) => b.node({ id, label, kind: 'service', confidence: .8 }, strength);
  add('a', 'api'); add('b', 'old', STRENGTH.heuristic); add('c', 'orders', STRENGTH.config);
  for (const to of ['b', 'c', 'missing']) b.edge({ from: 'a', to, kind: 'sync', confidence: .7 });
  b.edge({ from: 'c', to: 'b', kind: 'sync', confidence: .8 });
  b.alias('c', 'b');
  const g = b.finalize({ name: 'demo' }, { files: 1, ms: 2 });
  assert.equal(g.nodes.find(n => n.id === 'b').label, 'orders');
  assert.deepEqual(g.edges.map(e => e.id), ['a|b|sync']);
  assert.equal(diff(g, { ...g, scannedAt: 'later' }).changes, 0);
  assert.match(diff({ ...g, edges: [] }, g).markdown, /api → orders/);
});

test('redaction masks URL credentials before truncation, tokens and bearer headers', () => {
  for (const s of ['password=privateValue', 'Authorization: Bearer privateValue', 'https://privateValue@host',
    'postgres://user:privateValue' + 'x'.repeat(200) + '@db']) assert.doesNotMatch(redact(s), /privateValue/);
});

test('viewer keeps paths across grouping modes and removes edges to hidden services', async () => {
  const { buildView, findPath } = await import('../src/viewer/model/view.ts');
  const { graph } = await scan('test/fixtures/shop');
  for (const groupBy of ['service', 'folder', 'platform']) {
    const filters = { groupBy, hiddenKinds: new Set(), collapsed: new Set(), minConfidence: 0, showDeploy: false };
    const view = buildView(graph, filters);
    assert.deepEqual(findPath(view, 'c:orders', 'c:db'), ['c:orders', 'c:db']);
    for (const node of view.nodes) assert.ok(view.pos.get(node.id).every(Number.isFinite));
    filters.hiddenKinds.add('database');
    const filtered = buildView(graph, filters);
    assert.ok(!filtered.index.has('c:db'));
    assert.equal(findPath(filtered, 'c:orders', 'c:db'), null);
  }
});
