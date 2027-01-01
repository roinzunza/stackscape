#!/usr/bin/env node
// Record the README demo GIF: node scripts/readme-gif/record.mjs <graph.json | map.html> [docs/demo.gif]  (npm run gif)
// Bundles promo.tsx, plays it in headless Chromium while driving the real map, and turns Chrome's screencast into a GIF.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import gifenc from 'gifenc';
import pngjs from 'pngjs';
import { chromePath } from '../chrome.mjs';

const { GIFEncoder, applyPalette, quantize } = gifenc;
const { PNG } = pngjs;

const [input, out = 'docs/demo.gif'] = process.argv.slice(2);
if (!input) { console.error('usage: node scripts/readme-gif/record.mjs <graph.json | map.html> [out.gif]'); process.exit(1); }
const here = path.dirname(fileURLToPath(import.meta.url));
const work = mkdtempSync(path.join(os.tmpdir(), 'stackscape-gif-'));
process.once('exit', () => rmSync(work, { recursive: true, force: true }));

const W = 1280, H = 800, FPS = 12, OUT_W = 960;

// 1. the promo page, next to a copy of the map
await build({
  entryPoints: [path.join(here, 'promo.tsx')], bundle: true, outfile: path.join(work, 'promo.js'), jsx: 'automatic',
  loader: { '.woff2': 'dataurl', '.woff': 'dataurl' }, define: { 'process.env.NODE_ENV': '"production"' }, minify: true, logLevel: 'warning',
});
writeFileSync(path.join(work, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="promo.css"><style>body{margin:0}</style><div id="root"></div><script src="promo.js"></script>');
const mapFile = path.join(work, 'map.html');
if (input.endsWith('.json')) execFileSync(process.execPath, ['dist/stackscape.mjs', 'render', input, '-o', mapFile, '--no-open', '-q'], { stdio: 'inherit' });
else copyFileSync(input, mapFile);
const graph = JSON.parse(readFileSync(mapFile, 'utf8').match(/<script id="stackscape-data" type="application\/json">([\s\S]*?)<\/script>/)[1].replace(/\\u003c/g, '<'));
const query = new URLSearchParams({ map: 'map.html', files: String(graph.stats?.files ?? ''), nodes: String(graph.nodes.length), edges: String(graph.edges.filter(e => e.kind !== 'deploy').length) });

// 2. play it
const browser = await chromium.launch({ executablePath: chromePath(), args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: W, height: H } });
await page.goto('file://' + path.join(work, 'index.html') + '?' + query);
const map = page.frameLocator('#map');
await map.locator('canvas').waitFor();
await page.waitForTimeout(3000);

const wait = ms => page.waitForTimeout(ms);
const set = p => page.evaluate(p => window.promo.set(p), p);
const point = async (loc, dx = 0.5, dy = 0.5) => {
  const b = await loc.boundingBox();
  await page.evaluate(([x, y]) => window.promo.cursor(x, y), [b.x + b.width * dx, b.y + b.height * dy]);
  await wait(700);
  return b;
};
const click = async (loc, dx, dy) => { await point(loc, dx, dy); await page.evaluate(() => window.promo.tap()); await loc.click(); };

// every painted frame, already scaled down, with its timestamp
const cdp = await page.context().newCDPSession(page);
const shots = [];
cdp.on('Page.screencastFrame', f => { shots.push({ t: f.metadata.timestamp, data: f.data }); cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); });
await cdp.send('Page.startScreencast', { format: 'png', maxWidth: OUT_W, maxHeight: Math.round(OUT_W * H / W) });
const start = Date.now() / 1000;
await set({ scene: 'end' });
await wait(2600);
await set({ scene: 'terminal' });
await wait(3600);
await set({ scene: 'map', caption: 'Your whole system, mapped from code' });
await wait(3000);

await set({ caption: 'Find anything and see what it talks to' });
const search = map.getByPlaceholder(/Find a component/);
await click(search, 0.3);
await search.pressSequentially('api', { delay: 140 });
await wait(500);
await search.press('Enter');
await wait(2400);

await set({ caption: 'Every connection backed by the file and line' });
const why = map.getByText("Why it's on the map").first();
await why.evaluate(el => el.scrollIntoView({ behavior: 'smooth', block: 'start' }));
await wait(600);
await point(why, 0.5, 2.6);
await wait(2600);

await set({ caption: 'Light or dark, 3D or 2D' });
await click(map.getByRole('button', { name: /Switch to dark/ }));
await wait(1400);
await click(map.getByRole('button', { name: '2D', exact: true }));
await wait(2000);

await set({ scene: 'end', caption: '' });
await page.evaluate(() => window.promo.set({ cursor: { x: 1300, y: 900, on: false, tap: 0 } }));
await wait(2600);
const end = Date.now() / 1000;
await cdp.send('Page.stopScreencast');
await browser.close();

// resample to a steady frame rate: at each tick, the last frame painted before it
const ticks = Math.floor((end - start) * FPS);
const decoded = new Map();
const frames = [];
for (let k = 0, j = 0; k < ticks; k++) {
  const t = start + k / FPS;
  while (j + 1 < shots.length && shots[j + 1].t <= t) j++;
  if (!decoded.has(j)) decoded.set(j, PNG.sync.read(Buffer.from(shots[j].data, 'base64')));
  frames.push(decoded.get(j));
}
const { width, height } = frames[0];
if (process.env.PREVIEW) frames.forEach((f, i) => i % (FPS * 2) === 0 && writeFileSync(path.join(work, `preview-${String(i).padStart(3, '0')}.png`), PNG.sync.write(f)));
const picked = frames.filter((_, i) => i % 4 === 0);
const sample = new Uint8Array(picked.length * picked[0].data.length);
picked.forEach((f, i) => sample.set(f.data, i * f.data.length));
// 255 colors plus one transparent slot: each frame only stores the pixels that changed
const palette = quantize(sample, 255);
const CLEAR = palette.length;
palette.push([0, 0, 0]);
const gif = GIFEncoder();
let prev;
for (const f of frames) {
  const idx = applyPalette(f.data, palette.slice(0, CLEAR));
  if (prev) { const same = idx.slice(); for (let i = 0; i < idx.length; i++) if (idx[i] === prev[i]) same[i] = CLEAR; gif.writeFrame(same, width, height, { palette, delay: Math.round(1000 / FPS), transparent: true, transparentIndex: CLEAR, dispose: 1 }); }
  else gif.writeFrame(idx, width, height, { palette, delay: Math.round(1000 / FPS) });
  prev = idx;
}
gif.finish();
mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
writeFileSync(out, gif.bytes());
console.log(`${out}: ${frames.length} frames, ${width}x${height}, ${(statSync(out).size / 1e6).toFixed(1)} MB`);
