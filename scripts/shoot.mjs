#!/usr/bin/env node
// Screenshot the viewer (or the style lab) in headless Chromium, and report frame time and console errors.
//   node scripts/shoot.mjs <url> <out.png> [--wait 4000] [--size 1440x900] [--expand] [--measure 3000] [--key c] [--clip x,y,w,h] [--dpr 2]
import { chromium } from 'playwright-core';
import { chromePath } from './chrome.mjs';

const [url, out, ...rest] = process.argv.slice(2);
if (!url || !out) { console.error('usage: node scripts/shoot.mjs <url> <out.png> [--wait ms] [--size WxH] [--expand] [--measure ms] [--key k]'); process.exit(1); }
const opt = (k, d) => { const i = rest.indexOf('--' + k); return i >= 0 ? rest[i + 1] : d; };
const [W, H] = opt('size', '1440x900').split('x').map(Number);

const browser = await chromium.launch({
  executablePath: chromePath(),
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: +opt('dpr', 1) });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
// time the JS in every requestAnimationFrame callback
await page.addInitScript(() => {
  const f = (window.__frames = { js: [], dt: [], last: 0, on: false });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = cb => raf(t => {
    const s = performance.now(); cb(t); const e = performance.now();
    if (f.on) { f.js.push(e - s); if (f.last) f.dt.push(t - f.last); }
    f.last = t;
  });
});
await page.goto(url, { waitUntil: 'load' });
await page.waitForTimeout(+opt('wait', 4000));
if (rest.includes('--expand')) {
  await page.getByRole('button', { name: 'Expand all' }).click().catch(() => {});
  await page.waitForTimeout(+opt('wait', 4000));
}
const key = opt('key');
if (key) { await page.keyboard.press(key); await page.waitForTimeout(+opt('wait', 4000)); }
const measure = +opt('measure', 0);
if (measure) {
  await page.evaluate(() => Object.assign(window.__frames, { js: [], dt: [], last: 0, on: true }));
  await page.waitForTimeout(measure);
  const r = await page.evaluate(() => {
    const f = window.__frames; f.on = false;
    const s = a => [...a].sort((x, y) => x - y), q = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))] ?? 0;
    const mean = a => a.reduce((x, y) => x + y, 0) / (a.length || 1), js = s(f.js), dt = s(f.dt);
    return { frames: js.length, jsMean: +mean(js).toFixed(2), jsP95: +q(js, 0.95).toFixed(2), frameMean: +mean(dt).toFixed(2), frameP95: +q(dt, 0.95).toFixed(2) };
  });
  console.log(JSON.stringify(r));
}
const clip = opt('clip')?.split(',').map(Number);
await page.screenshot({ path: out, ...(clip ? { clip: { x: clip[0], y: clip[1], width: clip[2], height: clip[3] } } : {}) });
if (errors.length) console.log('console errors:\n  ' + [...new Set(errors)].slice(0, 10).join('\n  '));
await browser.close();
