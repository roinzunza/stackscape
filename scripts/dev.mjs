#!/usr/bin/env node
// npm run dev -- [repo folder | graph.json] [--name Title]: viewer with hot reload on a live scan
import { createServer } from 'vite';
import path from 'node:path';
import { existsSync } from 'node:fs';
const args = process.argv.slice(2);
const ni = args.indexOf('--name');
if (ni >= 0) { process.env.STACKSCAPE_NAME = args[ni + 1]; args.splice(ni, 2); }
const target = path.resolve(args[0] ?? '.');
if (!existsSync(target)) { console.error(`No such folder or file: ${target}`); process.exit(1); }
process.env.STACKSCAPE_REPO = target;
const server = await createServer({ configFile: path.resolve('vite.config.ts') });
// Vite already closes on SIGTERM.
process.once('SIGINT', async () => { await server.close(); });
try { await server.listen(); }
catch (err) { await server.close(); throw err; }
server.printUrls();
console.log(`\n  map of ${target}\n  edit src/viewer/** → hot reload · edit src/scanner/** → re-scan\n`);
