// stackscape: scan a repo and render its system design as an interactive 3D map.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { lstat, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchGraph } from './shared/graph.ts';
import { KIND_LABEL, isGraph, repositoryUrl } from './shared/graph.ts';
import { receiver, replay } from './scanner/traces.ts';
import { scan } from './scanner/scan.ts';
import { diff } from './scanner/diff.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// bundled: dist/stackscape.mjs next to dist/viewer.html; from source: src/cli.ts -> ../dist/viewer.html
const TEMPLATE = [path.join(HERE, 'viewer.html'), path.join(HERE, '..', 'dist', 'viewer.html')].find(existsSync);
const VERSION = (() => {
  for (const p of [path.join(HERE, '..', 'package.json'), path.join(HERE, 'package.json')]) {
    try { return JSON.parse(readFileSync(p, 'utf8')).version as string; } catch { /* next */ }
  }
  return '0.0.0';
})();

const tty = process.stderr.isTTY && !process.env.NO_COLOR;
const c = (code: number) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = c(1), dim = c(2), green = c(32), cyan = c(36), yellow = c(33);

const HELP = `${bold('stackscape')} ${dim('v' + VERSION)}: map a repo's system design in 3D

${bold('Usage')}
  stackscape [dir]                 scan dir (default: current folder) and open the map
  stackscape diff <a.json> <b.json>   what changed between two scans (Markdown)
  stackscape render <graph.json>   turn a saved scan back into a map

${bold('Options')}
  -o, --out <file>      where to write the map (default: a temp file, opened in your browser)
  --json <file>         also save the raw graph (for diff / CI)
  --live                serve the map and receive OTLP HTTP JSON on 127.0.0.1:4318
  --replay <file>       include recorded OTLP JSON spans in the map (1 MiB max)
  --retention <count>   retain the latest 1–5000 spans (default 500)
  --flows               open Flow Explorer after scanning
  --no-open             don't open the browser
  --name <name>         title for the map (default: folder name)
  --look <look>         clay (default), or the preview looks minimal / bauhaus
  --repo-url <url>      make evidence clickable (auto-detected from git remote)
  --ref <branch>        branch/commit for evidence links (auto-detected)
  --ai                  deprecated, runs the local scanner only
  -q, --quiet           only print the output path
  -v, --version · -h, --help

${bold('Examples')}
  stackscape
  stackscape ~/code/my-app -o architecture.html
  stackscape --json base.json --no-open
  stackscape render graph.json --look bauhaus
`;

const LOOKS = ['clay', 'minimal', 'bauhaus'] as const;
type Look = typeof LOOKS[number];

interface Opts { live?:boolean; replay?:string; retention?:number; flows?: boolean; out?: string; json?: string; open: boolean; name?: string; look?: Look; 'repo-url'?: string; ref?: string; ai: boolean; quiet: boolean; help: boolean; version: boolean }
function parseArgs(argv: string[]) {
  const pos: string[] = [];
  const o: Opts = { open: true, ai: false, quiet: false, help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (!v || v.startsWith('-')) throw new Error(`${a} needs a value`); return v; };
    if (a === '-o' || a === '--out') o.out = val();
    else if (a === '--live') o.live=true;
    else if (a === '--replay') o.replay=val();
    else if (a === '--retention') o.retention=Number(val());
    else if (a === '--flows') o.flows = true;
    else if (a === '--json') o.json = val();
    else if (a === '--name') o.name = val();
    else if (a === '--look') {
      const v = val();
      if (!(LOOKS as readonly string[]).includes(v)) throw new Error(`--look must be one of ${LOOKS.join(', ')} (got "${v}")`);
      o.look = v as Look;
    }
    else if (a === '--repo-url') o['repo-url'] = val();
    else if (a === '--ref') o.ref = val();
    else if (a === '--no-open') o.open = false;
    else if (a === '--ai') o.ai = true;
    else if (a === '-q' || a === '--quiet') o.quiet = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else if (a === '-v' || a === '--version') o.version = true;
    else if (a.startsWith('-')) throw new Error(`Unknown option ${a}. Run stackscape --help`);
    else pos.push(a);
  }
  return { pos, o };
}

/** GitHub/GitLab web URL + current branch, so evidence links open the right line. */
function gitInfo(dir: string): { url?: string; ref?: string } {
  const git = (...a: string[]) => { try { return execFileSync('git', ['-C', dir, ...a], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return ''; } };
  const remote = git('remote', 'get-url', 'origin');
  let url: string | undefined;
  const m = remote.match(/^(?:git@|ssh:\/\/git@)([^:/]+)[:/](.+?)(?:\.git)?$/) ?? remote.match(/^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?$/);
  if (m && /github|gitlab|bitbucket/.test(m[1])) url = repositoryUrl(`https://${m[1]}/${m[2]}`);
  const ref = git('rev-parse', '--abbrev-ref', 'HEAD');
  return { url, ref: ref && ref !== 'HEAD' ? ref : git('rev-parse', '--short', 'HEAD') || undefined };
}

/** Viewer settings embedded next to the graph (the graph schema stays untouched). */
export interface ViewerOptions { flows?: boolean; look?: Look }

const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, ch => '\\u' + ch.charCodeAt(0).toString(16));

export async function renderHtml(graph: ArchGraph, out: string, options: ViewerOptions = {}) {
  if (!TEMPLATE) throw new Error('Viewer not built. Run: npm run build');
  const tpl = await readFile(TEMPLATE, 'utf8');
  const marker = '<script id="stackscape-data" type="application/json">null</script>';
  const optMarker = '<script id="stackscape-options" type="application/json">null</script>';
  if (!tpl.includes(marker)) throw new Error('Viewer template is missing the data slot.');
  if (!tpl.includes(optMarker)) throw new Error('Viewer template is out of date (no options slot). Run: npm run build');
  const html = tpl.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="connect-src 'none'; object-src 'none'; base-uri 'none'; img-src data: blob:; font-src data:">`)
    .replace(marker, () => `<script id="stackscape-data" type="application/json">${scriptJson(graph)}</script>`)
    .replace(optMarker, () => `<script id="stackscape-options" type="application/json">${scriptJson(options)}</script>`)
    .replace(/<title>[^<]*<\/title>/, () => `<title>${graph.repo.name.replace(/[<&]/g, '')} · Architecture</title>`);
  await save(out, html);
}

async function readGraph(file: string): Promise<ArchGraph> {
  const raw = await readFile(file, 'utf8');
  let graph;
  try { graph = JSON.parse(raw); } catch { throw new Error(`Invalid JSON in ${file}`); }
  if (!isGraph(graph)) throw new Error(`Invalid Stackscape graph in ${file}`);
  if (graph.repo.url && !repositoryUrl(graph.repo.url)) throw new Error(`Invalid repository URL in ${file}`);
  return graph;
}

async function save(file: string, data: string) {
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const existing = await lstat(file).catch(err => {
    if (err.code !== 'ENOENT') throw err;
  });
  if (existing && !existing.isFile()) throw new Error(`Expected a regular output file: ${file}`);
  await writeFile(file, data, { mode: 0o600, flag: existing ? 'w' : 'wx' });
}

function openInBrowser(file: string) {
  const cmd = process.platform === 'darwin' ? ['open', [file]] : process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', file]] : ['xdg-open', [file]];
  try { spawn(cmd[0] as string, cmd[1] as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); return true; } catch { return false; }
}

function summary(g: ArchGraph) {
  const counts = new Map<string, number>();
  for (const n of g.nodes) if (n.kind !== 'pipeline') counts.set(KIND_LABEL[n.kind], (counts.get(KIND_LABEL[n.kind]) ?? 0) + 1);
  const plural = (k: string, v: number) => (v === 1 || /Storage|Third-party|DNS/.test(k) ? k : k + 's').toLowerCase();
  const parts = [...counts].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${plural(k, v)}`);
  const platforms = [...new Set(g.nodes.map(n => n.platform).filter(Boolean))];
  const inferred = g.edges.filter(e => e.confidence < 0.6 && e.kind !== 'deploy').length;
  return [
    `${bold(g.repo.name)}  ${g.nodes.length} components · ${g.edges.filter(e => e.kind !== 'deploy').length} connections ${dim(`(${g.stats.files} files, ${g.stats.ms} ms)`)}`,
    `  ${parts.join(' · ')}`,
    platforms.length ? `  ${dim('runs on')} ${platforms.join(', ')}` : '',
    inferred ? `  ${yellow(`${inferred} connection${inferred > 1 ? 's are' : ' is'} inferred`)} ${dim('(dashed in the map; click to see why)')}` : '',
  ].filter(Boolean).join('\n');
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] === 'scan' || argv[0] === 'diff' || argv[0] === 'render' || argv[0] === 'help' ? argv.shift()! : 'scan';
  const { pos, o } = parseArgs(argv);
  const log = (s: string) => { if (!o.quiet) console.error(s); };
  if (o.version) { console.log(VERSION); return; }
  if (o.help || cmd === 'help') { console.log(HELP); return; }

  if (o.live && o.replay) throw new Error('Choose either --live or --replay');
  if (o.retention !== undefined && (!Number.isInteger(o.retention) || o.retention<1 || o.retention>5000 || !(o.live || o.replay))) throw new Error('--retention requires --live or --replay and 1 to 5000 spans');
  if (cmd === 'diff') {
    if (o.live || o.replay || o.flows) throw new Error('Flow options require scan or render');
    if (pos.length !== 2) throw new Error('Usage: stackscape diff <before.json> <after.json>');
    const [a, b] = await Promise.all(pos.map(readGraph));
    console.log(diff(a, b).markdown);
    return;
  }

  let graph: ArchGraph;
  let dir = '.';
  if (cmd === 'render') {
    if (pos.length !== 1) throw new Error('Usage: stackscape render <graph.json>');
    graph = await readGraph(pos[0]);
  } else {
    if (pos.length > 1) throw new Error('Usage: stackscape [dir]');
    if (o['repo-url'] && !repositoryUrl(o['repo-url'])) throw new Error('Expected an HTTP(S) repository URL without credentials, query or fragment');
    dir = path.resolve(pos[0] ?? '.');
    if (!existsSync(dir)) throw new Error(`No such folder: ${dir}`);
    if (!(await stat(dir)).isDirectory()) throw new Error(`Not a directory: ${dir}`);
    const git = gitInfo(dir);
    log(dim(`scanning ${dir} …`));
    const res = await scan(dir, { name: o.name, url: o['repo-url'] ?? git.url, ref: o.ref ?? git.ref });
    graph = res.graph;
    if (o.ai) log(yellow('--ai is disabled for privacy. Only local analysis was used.'));
    if (!graph.nodes.length) {
      log(yellow('Found nothing to map. stackscape looks for package.json, Cargo.toml, go.mod, requirements.txt, Dockerfiles,\n' +
        'docker-compose, Kubernetes, Terraform and deploy configs. Is this the right folder?'));
    }
  }
  const limit = o.retention ?? 500;
  if (o.replay) {
    if ([o.json,o.out].some(f=>f && path.resolve(f)===path.resolve(o.replay!))) throw new Error('Choose an output path different from the trace file');
    const spans = await replay(o.replay,graph,limit);
    graph.system = { nodes:[...spans.nodes,...graph.system?.nodes ?? []], edges:[...spans.edges,...graph.system?.edges ?? []], limited:graph.system?.limited };
  }
  if (o.json && o.out && path.relative(o.json, o.out) === '') throw new Error('--out and --json need different paths');
  if (o.json) await save(o.json, JSON.stringify(graph, null, 2));
  const slug = graph.repo.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'repo';
  const temp = o.out ? undefined : await mkdtemp(path.join(os.tmpdir(), 'stackscape-'));
  const out = path.resolve(o.out ?? path.join(temp!, `${slug.slice(0, 100)}.html`));
  try { await renderHtml(graph, out, { look: o.look, flows: o.flows || o.live || !!o.replay }); }
  catch (err) {
    if (temp) await rm(temp, { recursive: true, force: true });
    throw err;
  }

  if (o.live) {
    const html = (await readFile(out,'utf8')).replace("connect-src 'none'", "connect-src 'self'").replace('<head>','<head><meta name="stackscape-live" content="1">');
    const server = receiver(graph,html,limit);
    await new Promise<void>((resolve,reject)=>{
      server.once('error',reject);
      server.listen(4318,'127.0.0.1',resolve);
    });
    const url='http://127.0.0.1:4318/';
    console.log(url);
    log('Listening for OTLP JSON at '+url+'v1/traces · Ctrl-C to stop');
    if (o.open && !process.env.CI) openInBrowser(url);
    return;
  }
  if (o.quiet) { console.log(out); }
  else {
    log(summary(graph));
    log(`\n${green('✓')} map  ${cyan(out)}` + (o.json ? `\n${green('✓')} json ${cyan(path.resolve(o.json))}` : ''));
    if (!o.out) log(dim('  (temp file — use -o architecture.html to keep it)'));
  }
  if (o.open && !process.env.CI) { if (openInBrowser(out)) log(dim('  opening in your browser…')); }
}

main().catch(e => { console.error(`stackscape: ${e instanceof Error ? e.message : e}`); process.exitCode = 1; });
