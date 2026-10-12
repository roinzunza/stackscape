// Find a Chromium for Playwright without downloading one.
import { chromium } from 'playwright-core';
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Playwright's Chromium, else any already cached one (never downloads). */
export function chromePath() {
  if (process.env.CHROME) return process.env.CHROME;
  if (existsSync(chromium.executablePath())) return undefined;
  const cache = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Caches/ms-playwright')
    : process.platform === 'win32' ? path.join(os.homedir(), 'AppData/Local/ms-playwright') : path.join(os.homedir(), '.cache/ms-playwright');
  const bins = {
    darwin: ['chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'],
    linux: ['chrome-linux/chrome', 'chrome-linux64/chrome'], win32: ['chrome-win/chrome.exe', 'chrome-win64/chrome.exe'],
  }[process.platform] ?? [];
  const dirs = existsSync(cache) ? readdirSync(cache).filter(d => /^chromium-\d+$/.test(d)).sort().reverse() : [];
  for (const d of dirs) for (const b of bins) { const p = path.join(cache, d, b); if (existsSync(p)) return p; }
  throw new Error('No Chromium found. Run `npx playwright-core install chromium` or set CHROME=/path/to/chrome.');
}
