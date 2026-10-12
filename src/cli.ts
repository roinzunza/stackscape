// stackscape: scan a repo and render its system design as an interactive 3D map.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchGraph } from './shared/graph.ts';
import { KIND_LABEL } from './shared/graph.ts';
import { scan } from './scanner/scan.ts';
import { diff } from './scanner/diff.ts';
import { enrich } from './scanner/llm.ts';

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
  --no-open             don't open the browser
  --name <name>         title for the map (default: folder name)
  --look <look>         clay (default), or the preview looks minimal / bauhaus
  --repo-url <url>      make evidence clickable (auto-detected from git remote)
  --ref <branch>        branch/commit for evidence links (auto-detected)
  --ai                  ask Claude to propose connections the parsers missed
                        (needs ANTHROPIC_API_KEY; unverifiable proposals are dropped)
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

interface Opts { out?: string; json?: string; open: boolean; name?: string; look?: Look; 'repo-url'?: string; ref?: string; ai: boolean; quiet: boolean; help: boolean; version: boolean }
function parseArgs(argv: string[]) {
  const pos: string[] = [];
  const o: Opts = { open: true, ai: false, quiet: false, help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value`); return v; };
    if (a === '-o' || a === '--out') o.out = val();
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
  if (m && /github|gitlab|bitbucket/.test(m[1])) url = `https://${m[1]}/${m[2]}`;
  const ref = git('rev-parse', '--abbrev-ref', 'HEAD');
  return { url, ref: ref && ref !== 'HEAD' ? ref : git('rev-parse', '--short', 'HEAD') || undefined };
}

/** Viewer settings embedded next to the graph (the graph schema stays untouched). */
export interface ViewerOptions { look?: Look }

const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, ch => '\\u' + ch.charCodeAt(0).toString(16));

export async function renderHtml(graph: ArchGraph, out: string, options: ViewerOptions = {}) {
  if (!TEMPLATE) throw new Error('Viewer not built. Run: npm run build');
  const tpl = await readFile(TEMPLATE, 'utf8');
  const marker = '<script id="stackscape-data" type="application/json">null</script>';
  const optMarker = '<script id="stackscape-options" type="application/json">null</script>';
  if (!tpl.includes(marker)) throw new Error('Viewer template is missing the data slot.');
  if (!tpl.includes(optMarker)) throw new Error('Viewer template is out of date (no options slot). Run: npm run build');
  const html = tpl.replace(marker, () => `<script id="stackscape-data" type="application/json">${scriptJson(graph)}</script>`)
    .replace(optMarker, () => `<script id="stackscape-options" type="application/json">${scriptJson(options)}</script>`)
    .replace(/<title>[^<]*<\/title>/, () => `<title>${graph.repo.name.replace(/[<&]/g, '')} · Architecture</title>`);
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  await writeFile(out, html);
}

function openInBrowser(file: string) {
  const cmd = process.platform === 'darwin' ? ['open', [file]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', file]] : ['xdg-open', [file]];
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

  if (cmd === 'diff') {
    if (pos.length < 2) throw new Error('Usage: stackscape diff <before.json> <after.json>');
    const [a, b] = await Promise.all(pos.slice(0, 2).map(async p => JSON.parse(await readFile(p, 'utf8')) as ArchGraph));
    console.log(diff(a, b).markdown);
    return;
  }

  let graph: ArchGraph;
  let dir = '.';
  if (cmd === 'render') {
    if (!pos[0]) throw new Error('Usage: stackscape render <graph.json>');
    graph = JSON.parse(await readFile(pos[0], 'utf8'));
  } else {
    dir = path.resolve(pos[0] ?? '.');
    if (!existsSync(dir)) throw new Error(`No such folder: ${dir}`);
    const git = gitInfo(dir);
    log(dim(`scanning ${dir} …`));
    const res = await scan(dir, { name: o.name, url: o['repo-url'] ?? git.url, ref: o.ref ?? git.ref });
    graph = res.graph;
    if (o.ai) {
      const key = process.env.ANTHROPIC_API_KEY;
      if (!key) log(yellow('--ai skipped: set ANTHROPIC_API_KEY first'));
      else {
        try {
          const r = await enrich(graph, res.fs, { apiKey: key, model: process.env.STACKSCAPE_MODEL ?? 'claude-sonnet-5-5' });
          log(`AI pass: ${r.added} connection(s) added, ${r.rejected} rejected for lacking verifiable evidence`);
        } catch (e) { log(yellow(`AI pass skipped: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`)); }
      }
    }
    if (!graph.nodes.length) {
      log(yellow('Found nothing to map. stackscape looks for package.json, Cargo.toml, go.mod, requirements.txt, Dockerfiles,\n' +
        'docker-compose, Kubernetes, Terraform and deploy configs. Is this the right folder?'));
    }
  }
  if (o.json) await writeFile(o.json, JSON.stringify(graph, null, 2));
  const slug = graph.repo.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'repo';
  const out = path.resolve(o.out ?? path.join(os.tmpdir(), 'stackscape', `${slug}.html`));
  await renderHtml(graph, out, { look: o.look });

  if (o.quiet) { console.log(out); }
  else {
    log(summary(graph));
    log(`\n${green('✓')} map  ${cyan(out)}` + (o.json ? `\n${green('✓')} json ${cyan(path.resolve(o.json))}` : ''));
    if (!o.out) log(dim('  (temp file — use -o architecture.html to keep it)'));
  }
  if (o.open && !process.env.CI) { if (openInBrowser(out)) log(dim('  opening in your browser…')); }
}

main().catch(e => { console.error(`stackscape: ${e instanceof Error ? e.message : e}`); process.exitCode = 1; });
