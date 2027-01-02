import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { chromePath } from './chrome.mjs';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const file = execFileSync(process.execPath, ['dist/stackscape.mjs', 'test/fixtures/flows', '--flows', '--no-open', '-q'], {
  encoding: 'utf8',
}).trim();
const browser = await chromium.launch({ executablePath: chromePath(), args: ['--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.goto(pathToFileURL(file).href);
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  await page.locator('canvas').waitFor();
  const choice = page.getByLabel('Entry point');
  const choose = async (name) =>
    choice.selectOption(await choice.locator('option').filter({ hasText: name }).getAttribute('value'));
  const cards = page.locator('.packet-card');
  const card = (kind) => page.locator('.packet-card[data-kind="' + kind + '"]');
  const slider = page.getByLabel('Operation', { exact: true });
  const scrub = async (value) =>
    slider.evaluate((el, v) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
  const point = (kind) =>
    card(kind).evaluate((el) => {
      const t = new DOMMatrix(getComputedStyle(el.previousElementSibling).transform);
      return { x: t.e, y: t.f };
    });
  const settled = () =>
    page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const visible = async () => {
    const boxes = await cards.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
    assert.ok(boxes.length);
    const side = (await page.locator('.insp').count()) ? await page.locator('.insp').boundingBox() : null;
    for (const rect of boxes) {
      assert.ok(rect.left >= 0 && rect.right <= 1360 && rect.top > 108 && rect.bottom < 760);

      if (side) assert.ok(rect.right <= side.x);
    }
    const [a, b] = boxes;
    if (b) assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
  };
  await choose('POST /orders');
  await page.getByText('Simulated · Input', { exact: true }).waitFor();
  assert.equal(await page.locator('.insp').count(), 0);
  await page.waitForTimeout(1350);
  for (const mode of ['3D', '2D']) {
    await click(mode);
    if (mode === '2D') {
      await click('Switch to dark');
      await page.waitForTimeout(1300);
    }
    await click('Next');
    await card('query')
      .getByText(/SELECT id/)
      .waitFor();
    await card('cache').waitFor();
    assert.equal(await cards.count(), 2);
    await visible();
    await scrub(1.15);
    await settled();
    const start = await point('query'),
      cacheStart = await point('cache');
    await click('Play');
    await page.waitForTimeout(500);
    await click('Pause');
    await settled();
    const paused = await point('query');
    assert.ok(Math.hypot(paused.x - start.x, paused.y - start.y) > 5);
    await page.waitForTimeout(200);
    assert.deepEqual(await point('query'), paused);
    await scrub(1.72);
    await settled();
    const end = await point('query'),
      cacheEnd = await point('cache');
    assert.ok(Math.hypot(cacheEnd.x - cacheStart.x, cacheEnd.y - cacheStart.y) > 40);
    assert.ok(Math.hypot(end.x - start.x, end.y - start.y) > 40);
    await scrub(2.13);
    await card('result')
      .getByText(/Columns/)
      .waitFor();
    await settled();
    const back = await point('result');
    assert.ok(Math.hypot(back.x - end.x, back.y - end.y) < 4);
    await scrub(2.7);
    await settled();
    const returned = await point('result');
    assert.ok(Math.hypot(returned.x - start.x, returned.y - start.y) < 4);
    await visible();
    await scrub(1.42);
    await settled();
    const packet = await point('query');
    await page.mouse.click(packet.x, packet.y);
    await card('query').locator('footer').waitFor();
    await click('Inspector');
    await page.locator('#operation pre').filter({ hasText: 'SELECT id' }).waitFor();
    assert.doesNotMatch(await page.locator('.flow-list').innerText(), /Promise.all|condition|try/);
    await page.getByText('Sequence & export').click();
    await page.getByRole('img', { name: 'Sequence in exploration order' }).waitFor();
    await page.waitForTimeout(1250);
    await visible();
    await click('Close');
    await page.mouse.move(400, 150);
    await card('query').getByLabel('Pin preview').click();
    await click('Next');
    await card('query').getByLabel('Pin preview').click();
    await click('Next');
    await card('event')
      .getByText(/body.id/)
      .waitFor();
    await click('Next');
    await card('local').getByText('renamed').waitFor();
    await click('Restart');
    await page.waitForTimeout(1300);
  }
  await click('Lab');
  const lab = page.getByLabel('Flow lab');
  await lab.getByRole('checkbox', { name: 'enabled' }).check();
  await lab.getByRole('spinbutton').fill('27');
  await click('Apply request');
  await click('Next');
  await card('query')
    .getByText(/"id":27/)
    .waitFor();
  await click('body.id');
  await lab.getByText(/id · db.query/).waitFor();
  await click('Timeout');
  await click('Next');
  await click('Next');
  await card('error')
    .getByText(/recovery unknown/)
    .waitFor();
  await click('Clear interruption');
  await click('Close');
  await click('Inspector');
  await click('Details');
  await page
    .locator('.flow-list')
    .getByText(/Promise.all/)
    .waitFor();
  await click('Details');
  await click('Close');
  await page.getByText('Branches', { exact: true }).click();
  await page.getByLabel('Branch 1', { exact: true }).selectOption('else');
  await page.getByText('Branches', { exact: true }).click();
  await click('Next');
  await card('local').getByText('Payload unknown').waitFor();
  await choose('GET /relay');
  await click('Next');
  await card('request').getByText('Simulated · Item').waitFor();
  await click('Payload previews');
  assert.equal(await cards.count(), 0);
  await click('Payload previews');
  await click('Follow flow');
  await click('Restart');
  await page.getByLabel('Playback speed').selectOption('2');
  await click('Play');
  await card('request').getByText('Simulated · Item').waitFor();
  await click('Pause');
  await click('Flows');
  await page.getByLabel('Inspector', { exact: true }).waitFor();
  await click('Ask');
  await click('Highlight matches');
  await page.locator('.workbench summary').first().click();
  await click('Explore inside');
  await page.locator('.workbench summary').filter({ hasText: 'POST /orders' }).click();
  await click('Follow flow');
  await card('request').getByText('POST /orders', { exact: true }).waitFor();
  await page.getByTitle('View options').click();
  await page.getByText('Minimap', { exact: true }).click();
  await page.locator('.mini circle').first().waitFor();
  const live = spawn(process.execPath, ['dist/stackscape.mjs', 'test/fixtures/flows', '--live', '--no-open', '-q']);
  try {
    const [data] = await Promise.race([
      once(live.stdout, 'data'),
      once(live, 'exit').then(() => {
        throw new Error('Cannot start test receiver on port 4318');
      }),
    ]);
    const url = data.toString().trim();
    await page.goto(url);
    const payload = {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: 'a'.repeat(32),
                  spanId: 'b'.repeat(16),
                  name: 'live-check',
                  startTimeUnixNano: '1',
                  endTimeUnixNano: '3000001',
                },
              ],
            },
          ],
        },
      ],
    };
    const response = await fetch(url + 'v1/traces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(response.status, 200);
    await click('Inspector');
    await page.locator('#operation strong').filter({ hasText: 'live-check' }).waitFor();
    await page.locator('#operation dt').filter({ hasText: 'durationMs' }).waitFor();
    await click('Lab');
    await page.getByText(/p95 3 ms/).waitFor();
  } finally {
    live.kill();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
