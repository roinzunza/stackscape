import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'stackscape-install-'));
const npm = (args, cwd) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, encoding: 'utf8' });
try {
  // npm 10 can still run prepare with --ignore-scripts. Keep build logs off JSON stdout.
  const [pack] = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--foreground-scripts=false', '--pack-destination', dir]));
  assert.deepEqual(pack.files.map(f => f.path).sort(), ['LICENSE', 'README.md', 'dist/stackscape.mjs', 'dist/viewer.html', 'package.json']);
  npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', './' + pack.filename], dir);
  const bin = join(dir, 'node_modules', 'stackscape', 'dist', 'stackscape.mjs');
  assert.ok(readFileSync(bin, 'utf8').startsWith('#!/usr/bin/env node\n'));
  const windows = process.platform === 'win32';
  if (!windows) assert.ok(statSync(bin).mode & 0o111);
  const cli = (...args) => execFileSync(windows ? 'cmd.exe' : './node_modules/.bin/stackscape',
    windows ? ['/d', '/c', 'node_modules\\.bin\\stackscape.cmd', ...args] : args,
    { cwd: dir, encoding: 'utf8', env: { ...process.env, CI: 'true' } }).trim();
  assert.equal(cli('--version'), pack.version);
  cpSync('test/fixtures/shop', join(dir, 'shop'), { recursive: true });
  cli('shop', '--no-open', '-q', '-o', 'map.html', '--json', 'scan.json');
  const graph = JSON.parse(readFileSync(join(dir, 'scan.json')));
  assert.ok(graph.edges.some(e => e.from === 'c:orders' && e.to === 'c:db'));
  assert.match(readFileSync(join(dir, 'map.html'), 'utf8'), /"label":"Stripe"/);
  assert.match(cli('diff', 'scan.json', 'scan.json'), /no changes/);
  if (process.env.STACKSCAPE_KEEP_PACK === "1") cpSync(join(dir, pack.filename), pack.filename, { force: false, errorOnExist: true });
  console.log(`Installed ${pack.filename} and verified the CLI (${pack.size} bytes packed, ${pack.unpackedSize} unpacked).`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
