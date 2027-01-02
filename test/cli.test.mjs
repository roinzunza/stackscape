import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';

function run(args, status = 0) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    encoding: 'utf8', env: { ...process.env, CI: 'true', NODE_NO_WARNINGS: '1', ANTHROPIC_API_KEY: 'unused-test-key' },
  });
  assert.equal(result.status, status, result.stderr);
  return result;
}
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'stackscape cli '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('help and version are available without scanning', () => {
  assert.match(run(['--help']).stdout, /stackscape diff.*\n.*stackscape render/);
  assert.equal(run(['-v']).stdout.trim(), JSON.parse(readFileSync('package.json')).version);
});

test('invalid arguments, paths and saved graphs fail cleanly', t => {
  const dir = folder(t);
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, '{"schema":"stackscape/1","nodes":[null]}');
  for (const [args, expected] of [
    [['--wat'], /Unknown option/], [['--look', 'other'], /--look must/], [['-o', '--quiet'], /needs a value/],
    [['a', 'b'], /Usage/], [['diff', bad], /Usage/], [['render', bad], /Invalid Stackscape graph/],
    [[bad], /Not a directory/], [[join(dir, 'missing')], /No such folder/],
    [['--repo-url', 'https:\/\/user:private@example.org/repo'], /without credentials/],
    [[dir, '-o', bad, '--json', bad], /different paths/], [[dir, '-o', dir], /regular output file/],
  ]) {
    const { stderr, stdout } = run(args, 1);
    assert.match(stderr, expected);
    assert.doesNotMatch(stderr, /private|\n\s+at /);
    assert.equal(stdout, '');
  }
  writeFileSync(bad, '{invalid');
  assert.match(run(['diff', bad, bad], 1).stderr, /Invalid JSON/);
});

test('empty scans warn, leave a readable private map and use distinct paths', t => {
  const dir = folder(t);
  const paths = [];
  for (let i = 0; i < 2; i++) {
    const { stderr } = run([dir, '--no-open', '--ai']);
    assert.match(stderr, /Found nothing/);
    assert.match(stderr, /disabled for privacy/);
    const file = stderr.match(/✓ map\s+(.+)/)[1];
    t.after(() => rmSync(dirname(file), { recursive: true, force: true }));
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o077, 0);
    assert.match(readFileSync(file, 'utf8'), /"nodes":\[\]/);
    paths.push(file);
  }
  assert.notEqual(...paths);
});

test('scan, render and diff work with spaces and safely embed untrusted titles', t => {
  const dir = folder(t);
  const json = join(dir, 'nested', 'graph.json'), out = join(dir, 'map.html');
  const title = '</script><script>fail()</script>';
  const result = run(['scan', 'test/fixtures/shop', '--name', title, '-q', '--no-open', '--json', json, '-o', out]);
  assert.equal(result.stdout.trim(), out);
  assert.equal(result.stderr, '');
  const graph = JSON.parse(readFileSync(json));
  assert.equal(graph.repo.name, title);
  assert.ok(graph.edges.length);
  run(['render', json, '-o', out, '--look', 'minimal']);
  const html = readFileSync(out, 'utf8');
  assert.ok(!html.includes(title));
  assert.match(html, /"look":"minimal"/);
  assert.deepEqual(JSON.parse(html.match(/<script id="stackscape-data" type="application\/json">(.*?)<\/script>/s)[1]), graph);
  assert.match(run(['diff', json, json]).stdout, /no changes/);
  graph.repo.url = 'javascript:alert(1)';
  writeFileSync(json, JSON.stringify(graph));
  assert.match(run(['render', json], 1).stderr, /Invalid repository URL/);
});

test('refuses to overwrite a symlink target', { skip: process.platform === 'win32' }, t => {
  const dir = folder(t), target = join(dir, 'target'), link = join(dir, 'link');
  writeFileSync(target, 'keep');
  symlinkSync(target, link);
  assert.match(run([dir, '-o', link], 1).stderr, /regular output file/);
  assert.equal(readFileSync(target, 'utf8'), 'keep');
});

test('replay opens Flow Explorer with sanitized metadata and validates options', t=>{
  const dir=folder(t), file=join(dir,'trace.json'), out=join(dir,'map.html'), json=join(dir,'map.json');
  writeFileSync(file,JSON.stringify({resourceSpans:[{scopeSpans:[{spans:[{
    traceId:'a'.repeat(32),spanId:'b'.repeat(16),name:'work',startTimeUnixNano:'1',endTimeUnixNano:'2',
    attributes:[{key:'http.request.body',value:{stringValue:'privateValue'}}]
  }]}]}]}));
  run(['test/fixtures/flows','--replay',file,'--retention','1','-o',out,'--json',json]);
  assert.equal(JSON.parse(readFileSync(json)).system.nodes[0].provenance,'observed');
  assert.match(readFileSync(out,'utf8'),/"flows":true/);
  assert.doesNotMatch(readFileSync(json,'utf8'),/privateValue/);
  assert.match(run(['--live','--replay',file],1).stderr,/either/);
  assert.match(run(['--live','--retention','0'],1).stderr,/5000/);
});
