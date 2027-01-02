// Code units: every app/service/worker in the repo, plus what its code and manifests reference.
import path from 'node:path';
import type { Evidence, NodeKind } from '../shared/graph.ts';
import { CODE_EXT, pool, type RepoFS } from './files.ts';
import { ev, gradleCatalog, isManifest, readManifest, type ManifestState } from './manifests.ts';
import { norm, STRENGTH, slug, type GraphBuilder } from './builder.ts';
import { CONFIG_KEYS, hasDep, matchImage, MOBILE_DEPS, prettyTech, SERVER_DEPS, WEB_CLIENT_DEPS, WORKER_DEPS, type Target } from './catalog.ts';

export type Role = 'mobile' | 'web' | 'service' | 'worker' | 'function' | 'library';

export interface Unit {
  id: string;
  name: string;
  dir: string;                       // '' = repo root
  role: Role;
  tech?: string;
  language?: string;
  deps: Map<string, Evidence>;
  workspaceDeps: Set<string>;
  pkgName?: string;
  env: Map<string, Evidence[]>;
  envValues: Map<string, { value: string; ev: Evidence }>;  // from .env.example etc.
  hosts: Map<string, { scheme: string; ev: Evidence[]; call: boolean }>;
  webhooks: { route: string; provider?: string; ev: Evidence }[];
  queues: { name: string; role: 'producer' | 'consumer'; ev: Evidence }[];
  refs: { target: Target; ev: Evidence }[];   // building blocks named directly in config files
  meta: Record<string, unknown>;
}

export interface Ctx {
  fs: RepoFS;
  b: GraphBuilder;
  repoName: string;
  units: Unit[];
  ownDomains: Set<string>;
  unitByDir(dir: string): Unit | undefined;
  deployTarget(dir: string): Unit | undefined;
  sqlEngines: { engine: string; models: string[]; ev: Evidence }[];
  pendingLinks: { from: string; platform: string; hostHint: string; ev: Evidence }[];
  pendingDeploys: { from: string; platform: string; dir?: string; ev: Evidence }[];
  pendingWeb: { web: string; worker: string; app: string; ev: Evidence }[];
}

const GENERIC = /^(src|source|app|code|main|cmd|server-src|project)$/i;

export async function discoverUnits(ctx: Ctx) {
  const { fs } = ctx;
  const gradleLibs = await gradleCatalog(fs);
  const byDir = new Map<string, string[]>();
  for (const f of fs.files) {
    const xcode = f.endsWith('.xcodeproj/project.pbxproj');
    if (!isManifest(f)) continue;
    const d0 = xcode ? path.posix.dirname(path.posix.dirname(f)) : path.posix.dirname(f);
    const dir = d0 === '.' ? '' : d0;
    if (/(^|\/)(examples?|fixtures?|test|tests|__tests__|docs|samples?|templates?)(\/|$)/.test(dir)) continue;
    (byDir.get(dir) ?? byDir.set(dir, []).get(dir)!).push(f);
  }
  // docker/php/Dockerfile and friends are runtime images for code that lives elsewhere, not units of their own
  for (const [dir, files] of byDir) if (/(^|\/)\.?docker(\/|$)/.test(dir) && files.every(f => /^Dockerfile/.test(path.posix.basename(f)))) byDir.delete(dir);

  for (const [dir, files] of byDir) {
    const parts = dir.split('/');
    const last = parts[parts.length - 1];
    const baseName = !dir ? ctx.repoName : !GENERIC.test(last) ? last : parts.length > 1 ? parts[parts.length - 2] : ctx.repoName;
    const u: Unit = {
      id: '', name: baseName, dir, role: 'library',
      deps: new Map(), workspaceDeps: new Set(), env: new Map(), envValues: new Map(), hosts: new Map(),
      webhooks: [], queues: [], refs: [], meta: {},
    };
    const st: ManifestState = { u, devDeps: new Set(), hasStart: false, isWorkspaceRoot: false, named: n => { if (!GENERIC.test(n)) u.name = n; } };
    for (const f of files) await readManifest(f, st, { fs, gradleLibs });
    const { devDeps, hasStart, isWorkspaceRoot, docker } = st;

    const deps = new Set(u.deps.keys());
    if ([...deps].some(d => d.startsWith('org.jetbrains.kotlin:'))) u.language = 'Kotlin';
    if (['socket.io', 'ws', 'websockets', 'channels', 'python-socketio', 'github.com/gorilla/websocket'].some(d => deps.has(d))) u.meta.websocket = true;
    const allDeps = new Set([...deps, ...devDeps]);
    const server = hasDep(deps, SERVER_DEPS);
    const infraImage = docker?.from && matchImage(docker.from);
    if (u.meta.xcode) {
      const swiftUI = fs.under(dir).some(f => f.endsWith('.swift'));
      u.role = 'mobile'; u.tech = swiftUI ? 'SwiftUI (native iOS)' : 'iOS (native)'; u.meta.native = true;
    } else if (deps.has('pub:flutter')) {
      u.role = 'mobile'; u.tech = 'Flutter';
    } else if (u.meta.android) {
      u.role = 'mobile'; u.tech = 'Android (native)'; u.meta.native = true;
    } else if (hasDep(deps, MOBILE_DEPS)) {
      u.role = 'mobile'; u.tech = deps.has('expo') ? 'Expo (React Native)' : 'React Native';
    } else if (deps.has('next')) {
      const apiRoutes = fs.files.some(f => f.startsWith((dir ? dir + '/' : '')) && /(^|\/)(pages\/api|app\/api|src\/app\/api|src\/pages\/api)\//.test(f.slice(dir ? dir.length + 1 : 0)));
      u.role = apiRoutes || server ? 'service' : 'web'; u.tech = 'Next.js'; u.meta.fullstack = apiRoutes;
    } else if (server) {
      u.role = hasDep(deps, WORKER_DEPS) && /worker|job|cron|consumer|queue/i.test(u.name) ? 'worker' : 'service';
      u.tech = prettyTech(server);
    } else if (hasDep(deps, WORKER_DEPS) || (/worker|jobs?|cron|consumer/i.test(u.name) && (hasStart || docker))) {
      u.role = 'worker'; u.tech = prettyTech(hasDep(deps, WORKER_DEPS));
    } else if (hasDep(allDeps, WEB_CLIENT_DEPS) && (allDeps.has('vite') || allDeps.has('react-scripts') || allDeps.has('@angular/cli') || allDeps.has('astro') || allDeps.has('nuxt') || allDeps.has('@sveltejs/kit'))) {
      u.role = 'web'; u.tech = prettyTech(hasDep(allDeps, ['astro', 'nuxt', '@sveltejs/kit', '@angular/core', 'vue', 'svelte', 'react-dom']));
    } else if (infraImage && !deps.size) {
      u.meta.infraImage = docker!.from;          // e.g. a custom postgres image: data, not a runnable unit
    } else if (docker) {
      u.role = docker.expose ? 'service' : 'worker'; u.meta.dockerOnly = true;
    } else if (hasStart && deps.size > 0 && !isWorkspaceRoot && dir !== '') {
      u.role = 'service';
    }
    if (isWorkspaceRoot && u.role === 'library' ) { u.meta.workspaceRoot = true; }
    if (docker?.from) u.meta.baseImage = docker.from;
    if (docker?.expose) u.meta.port = docker.expose;
    u.tech ??= docker?.from ? docker.from.split('@')[0].split(':')[0].split('/').pop() : u.language;
    u.id = 'c:' + slug(u.name);
    ctx.units.push(u);
  }

  // a cross-platform app's android/ and ios/ folders are build shells for the same app
  for (const app of ctx.units.filter(u => u.role === 'mobile' && !u.meta.native)) {
    const shell = new RegExp(`^${app.dir ? app.dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/' : ''}(android|ios|macos|windows|linux|web)(/|$)`);
    const keep = ctx.units.filter(u => !shell.test(u.dir));
    ctx.units.splice(0, ctx.units.length, ...keep);
  }

  // a build-only workspace root (Dockerfile + workspace manifest) hands its Docker metadata to its one server package
  for (const root of ctx.units) {
    if (!root.meta.dockerfile && !root.meta.workspaceMembers) continue;
    const inside = ctx.units.filter(u => u !== root && (root.dir === '' || u.dir.startsWith(root.dir + '/')));
    const servers = inside.filter(u => u.role === 'service');
    const runnables = inside.filter(u => u.role === 'service' || u.role === 'worker');
    const isRootish = root.meta.workspaceMembers || root.meta.dockerOnly || (root.role !== 'service' && root.role !== 'mobile' && root.role !== 'web');
    if (!isRootish || !(servers.length === 1 || (servers.length === 0 && runnables.length === 1))) continue;
    const target = servers[0] ?? runnables[0];
    for (const k of ['dockerfile', 'baseImage', 'port'] as const) if (root.meta[k] !== undefined && target.meta[k] === undefined) target.meta[k] = root.meta[k];
    if (root.meta.binaries) target.meta.binaries ??= root.meta.binaries;
    root.role = 'library'; root.meta.deploysAs = target.dir;
  }
  // a deploy config or build context that points at a folder means the unit that folder deploys as
  ctx.deployTarget = (d: string) => {
    const u = ctx.unitByDir(d);
    if (u?.meta.deploysAs !== undefined) return ctx.unitByDir(String(u.meta.deploysAs)) ?? u;
    return u;
  };

  const byPkg = new Map(ctx.units.filter(u => u.pkgName).map(u => [u.pkgName!, u]));
  for (const u of ctx.units) for (const d of u.deps.keys()) if (byPkg.has(d) && byPkg.get(d) !== u) { u.workspaceDeps.add(d); u.deps.delete(d); }
  const seen = new Map<string, number>();
  for (const u of ctx.units) seen.set(u.id, (seen.get(u.id) ?? 0) + 1);
  for (const u of ctx.units) if ((seen.get(u.id) ?? 0) > 1 && u.dir) u.id = 'c:' + slug(u.dir);
}

const KIND_OF_ROLE: Record<Exclude<Role, 'library'>, NodeKind> = { mobile: 'client', web: 'client', service: 'service', worker: 'worker', function: 'function' };

/** Add runnable units to the graph (libraries stay invisible but lend their signals). */
export function emitUnits(ctx: Ctx) {
  const runnable = ctx.units.filter(u => u.role !== 'library');
  const unitIds = new Set(ctx.units.map(u => u.id));
  for (const u of runnable) {
    const backend = u.role === 'service' || u.role === 'worker' || u.role === 'function';
    // a declared component (k8s/compose/platform) named after the unit's folder is the same thing
    const byDir = u.dir ? 'c:' + slug(u.dir.split('/').filter(p => !/^(src|source|app|code|main|cmd)$/i.test(p)).pop() ?? u.dir) : '';
    if (byDir && byDir !== u.id && ctx.b.nodes.has(byDir) && !ctx.units.some(o => o !== u && o.id === byDir)) {
      ctx.b.alias(u.id, byDir); u.id = byDir;
    }
    // a deployment declared elsewhere (k8s, compose) under the same name, or the only one when there's one unit
    const me = norm(u.name);
    const twins = !backend ? [] : ctx.b.all().filter(n => (n.kind === 'service' || n.kind === 'worker') && !unitIds.has(n.id) && norm(n.label).length >= 4
      && (norm(n.label) === me || (runnable.filter(r => r.role === 'service' || r.role === 'worker').length === 1 && (me.includes(norm(n.label)) || norm(n.label).includes(me)))));
    if (twins.length === 1 && !ctx.b.nodes.has(u.id)) ctx.b.alias(twins[0].id, u.id);
    const evs: Evidence[] = [];
    const first = [...u.deps.values()][0];
    if (u.meta.dockerfile) evs.push({ file: String(u.meta.dockerfile), extractor: 'manifest', snippet: u.meta.baseImage ? `FROM ${u.meta.baseImage}` : undefined });
    if (first) evs.push(first);
    ctx.b.node({
      id: u.id, label: u.role === 'mobile' ? `${u.name} (mobile app)` : u.name, kind: KIND_OF_ROLE[u.role as Exclude<Role, 'library'>],
      tech: u.tech, dir: u.dir || '.', confidence: 0.9, evidence: evs,
      meta: { language: u.language, role: u.role, ...(u.meta.port ? { port: u.meta.port } : {}), ...(u.meta.fullstack ? { fullstack: true } : {}),
        ...(u.meta.binaries ? { binaries: u.meta.binaries } : {}), ...(u.meta.websocket ? { websocket: true } : {}) },
    }, STRENGTH.manifest);
  }
}

const ENV_RES = [
  /process\.env\.([A-Z][A-Z0-9_]+)/g, /process\.env\[\s*['"`]([A-Z][A-Z0-9_]+)['"`]\s*\]/g, /import\.meta\.env\.([A-Z][A-Z0-9_]+)/g,
  /os\.environ(?:\.get)?\s*[\[(]\s*['"]([A-Z][A-Z0-9_]+)/g, /os\.getenv\(\s*['"]([A-Z][A-Z0-9_]+)/g, /os\.(?:Getenv|LookupEnv)\(\s*"([A-Z][A-Z0-9_]+)/g,
  /env::var\(\s*"([A-Z][A-Z0-9_]+)/g, /Deno\.env\.get\(\s*['"]([A-Z][A-Z0-9_]+)/g, /GetEnvironmentVariable\(\s*"([A-Z][A-Z0-9_]+)/g,
  /ENV\[\s*['"]([A-Z][A-Z0-9_]+)/g, /ENV\.fetch\(\s*['"]([A-Z][A-Z0-9_]+)/g, /System\.getenv\(\s*"([A-Z][A-Z0-9_]+)/g,
  /System\.(?:get_env|fetch_env!?)\(\s*"([A-Z][A-Z0-9_]+)/g, /System\/getenv\s+"([A-Z][A-Z0-9_]+)/g, /sys\.env(?:\.get|\.getOrElse)?\(\s*"([A-Z][A-Z0-9_]+)/g,
  /Platform\.environment\[\s*['"]([A-Z][A-Z0-9_]+)/g, /(?:String|bool|int)\.fromEnvironment\(\s*['"]([A-Z][A-Z0-9_]+)/g, /dotenv\.(?:env\[|get\()\s*['"]([A-Z][A-Z0-9_]+)/g,
  /(?<![\w.])(?:std::)?getenv\(\s*"([A-Z][A-Z0-9_]+)/g,
  /\benv\(\s*['"]([A-Z][A-Z0-9_]+)['"]/g, /Constants\.expoConfig\?*\.extra\?*\.(\w+)/g,
  // config helpers taking the key as their first argument: env_url("X", …), required("X"), getSetting("X")
  /\b\w*(?:env|var|config|secret|required|optional|setting)\w*\(\s*["']([A-Z][A-Z0-9_]{2,})["']/gi,
  /forInfoDictionaryKey:\s*"([A-Z][A-Z0-9_]+)"/g,
];
const URL_RE = /\b(https?|wss?|grpcs?|postgres(?:ql)?|redis|rediss|amqps?|mongodb(?:\+srv)?|mysql|nats|kafka):\/\/(?:[^@\s'"`/]*@)?([a-z0-9][a-z0-9.\-]*[a-z0-9])(?::(\d+))?/gi;
const CALL_HINT = /(\b(?:const|static|let)\s+[A-Z_]*(?:BASE|API|HOST|ENDPOINT|URL|PRODUCTION)\w*|fetch|axios|got\(|ky\.|request|http\.|https\.|get\(|post\(|put\(|baseURL|base_url|BASE_URL|endpoint|Url|URL|url|client|connect|createClient|WebSocket|io\()/;
const WEBHOOK_RE = /['"`](\/[\w\/:\-{}.]*webhooks?[\w\/:\-{}.]*)['"`]/i;
const PROVIDERS = ['stripe', 'revenuecat', 'easypost', 'github', 'clerk', 'twilio', 'slack', 'sendgrid', 'shopify', 'paddle', 'lemonsqueezy', 'resend', 'svix', 'apple', 'google'];
const QUEUE_RE = /new\s+(Queue|Worker)\s*\(\s*['"`]([\w:.\-]+)['"`]/;
const COMMENT = /^\s*(\/\/|#|\*|\/\*|<!--|--|;)/;

const CONFIG_FILE = /^(application|bootstrap)(-[\w]+)?\.(properties|ya?ml|conf)$|^database\.yml$|^(config|runtime|prod)\.exs$|^appsettings(\.[\w]+)?\.json$/;
const PLACEHOLDER = /\$\{\??([A-Z][A-Z0-9_]+)(?::[^}]*)?\}/g;
const ENV_FILE = /^\.env\.(example|sample|template|defaults|dist|development|local\.example)$|^env\.example$|^example\.env$|\.xcconfig$|^Info\.plist$/;
// never read values from real secret files, even if present
const SECRET_FILE = /^\.env(\.local|\.production|\.development\.local)?$|^Secrets\.xcconfig$|secrets?\.(json|ya?ml)$/i;

export async function scanSources(ctx: Ctx, detect?: (file: string, lines: string[], owner?: string) => void) {
  const { fs } = ctx;
  const dirs = ctx.units.map(u => u.dir).sort((a, b) => b.length - a.length);
  const owner = (f: string) => {
    for (const d of dirs) if (d === '' || f.startsWith(d + '/')) return ctx.unitByDir(d);
    return undefined;
  };
  if (detect) {
    const contracts = fs.files.filter(f => /\.(?:proto|graphql|gql)$|(?:^|\/)(?:openapi|swagger)\.json$/.test(f)
      && !/(^|\/)(tests?|fixtures?)\//.test(f));
    await pool(contracts, 8, async f => {
      const u = owner(f);
      detect(f, await fs.lines(f, false), u?.role === 'library' ? undefined : u?.id);
    });
  }
  const code = fs.files.filter(f => CODE_EXT.has(path.posix.extname(f)) && !/(\.test|\.spec|\.stories|\.d)\.[jt]sx?$|(^|\/)(tests?|__tests__|__mocks__|e2e|cypress|fixtures?)\//.test(f));
  await pool(code, 32, async f => {
    const u = owner(f);
    if (!u && !detect) return;
    const ls = await fs.lines(f, false);
    detect?.(f, ls, u?.role === 'library' ? undefined : u?.id);
    if (!u) return;
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i];
      if (l.length > 2000 || COMMENT.test(l)) continue;
      for (const re of ENV_RES) {
        re.lastIndex = 0; let m;
        while ((m = re.exec(l))) {
          const arr = u.env.get(m[1]) ?? u.env.set(m[1], []).get(m[1])!;
          if (arr.length < 3) arr.push(ev(f, i + 1, l, 'code:env'));
        }
      }
      if (l.includes('://')) {
        URL_RE.lastIndex = 0; let m;
        while ((m = URL_RE.exec(l))) {
          const host = m[2].toLowerCase();
          const h = u.hosts.get(host) ?? u.hosts.set(host, { scheme: m[1].toLowerCase(), ev: [], call: false }).get(host)!;
          h.call ||= CALL_HINT.test(l);
          if (h.ev.length < 3) h.ev.push(ev(f, i + 1, l, 'code:url'));
        }
      }
      if (/webhook/i.test(l)) {
        const m = l.match(WEBHOOK_RE);
        if (m) {
          const near = (ls.slice(Math.max(0, i - 2), i + 3).join(' ') + ' ' + m[1]).toLowerCase();
          u.webhooks.push({ route: m[1], provider: PROVIDERS.find(p => near.includes(p)), ev: ev(f, i + 1, l, 'code:route') });
        }
      }
      const q = l.match(QUEUE_RE);
      if (q) u.queues.push({ name: q[2], role: q[1] === 'Queue' ? 'producer' : 'consumer', ev: ev(f, i + 1, l, 'code:queue') });
    }
  });
  for (const f of fs.files.filter(f => CONFIG_FILE.test(path.posix.basename(f)) && !/(^|\/)tests?\//.test(f))) {
    const u = owner(f); if (!u || u.role === 'library') continue;
    for (const [i, l] of (await fs.lines(f)).entries()) {
      if (COMMENT.test(l)) continue;
      const e = ev(f, i + 1, l, 'config');
      for (const m of l.matchAll(PLACEHOLDER)) { const arr = u.env.get(m[1]) ?? u.env.set(m[1], []).get(m[1])!; if (arr.length < 3) arr.push(e); }
      for (const m of l.matchAll(URL_RE)) {
        const host = m[2].toLowerCase();
        const h = u.hosts.get(host) ?? u.hosts.set(host, { scheme: m[1].toLowerCase(), ev: [], call: true }).get(host)!;
        if (h.ev.length < 3) h.ev.push(e);
      }
      const key = CONFIG_KEYS.find(([re]) => re.test(l));
      if (key) u.refs.push({ target: key[1], ev: e });
    }
  }
  // env templates: keys are env reads, values reveal schemes/hosts; an unowned one (e.g. root .env.template) goes to the only service
  const services = ctx.units.filter(u => u.role === 'service');
  for (const f of fs.files.filter(f => ENV_FILE.test(path.posix.basename(f)) && !SECRET_FILE.test(path.posix.basename(f)))) {
    const u = owner(f) ?? (services.length === 1 ? services[0] : undefined); if (!u || u.role === 'library') continue;
    const ls = await fs.lines(f);
    const plist = f.endsWith('Info.plist');
    for (let i = 0; i < ls.length; i++) {
      let m: RegExpMatchArray | null;
      if (plist) {
        // <key>API_BASE_URL</key><string>$(API_BASE_URL)</string>: a build-time setting read at runtime
        const k = ls[i].match(/<key>([A-Z][A-Z0-9_]+)<\/key>/); if (!k) continue;
        m = [ls[i], k[1], ''] as unknown as RegExpMatchArray;
      } else {
        m = ls[i].replace(/\$\(DOUBLE_SLASH\)/g, '//').replace(/\$\(SLASH\)/g, '/')
          .match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]+)\s*=\s*["']?([^"'#\s]*)/);
      }
      if (!m) continue;
      const e = ev(f, i + 1, ls[i], 'env-file');
      const arr = u.env.get(m[1]) ?? u.env.set(m[1], []).get(m[1])!;
      if (arr.length < 3) arr.push(e);
      if (m[2]) u.envValues.set(m[1], { value: m[2], ev: e });
    }
  }
  // Laravel's stock config/*.php names every driver it supports; count only what the env template sets
  for (const u of ctx.units.filter(u => u.deps.has('laravel/framework'))) {
    const inConfig = (e: Evidence) => e.file.startsWith((u.dir ? u.dir + '/' : '') + 'config/');
    for (const [k, evs] of u.env) if (!u.envValues.has(k) && evs.every(inConfig)) u.env.delete(k);
    for (const [h, v] of u.hosts) if (v.ev.every(inConfig)) u.hosts.delete(h);
  }
  const byPkg = new Map(ctx.units.filter(u => u.pkgName).map(u => [u.pkgName!, u]));
  const lend = (u: Unit, seen = new Set<Unit>()) => {
    for (const p of u.workspaceDeps) {
      const lib = byPkg.get(p); if (!lib || seen.has(lib)) continue; seen.add(lib);
      if (lib.role !== 'library') continue;     // a dependency on another *service* is not a runtime call
      for (const [k, v] of lib.deps) if (!u.deps.has(k)) u.deps.set(k, v);
      for (const [k, v] of lib.env) if (!u.env.has(k)) u.env.set(k, v);
      for (const [k, v] of lib.envValues) if (!u.envValues.has(k)) u.envValues.set(k, v);
      for (const [k, v] of lib.hosts) if (!u.hosts.has(k)) u.hosts.set(k, v);
      u.webhooks.push(...lib.webhooks); u.queues.push(...lib.queues); u.refs.push(...lib.refs);
      lend(lib, seen);
    }
  };
  for (const u of ctx.units) if (u.role !== 'library') lend(u);
}
