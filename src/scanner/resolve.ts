// Turn per-unit signals (deps, env vars, URLs, webhooks, queues) into edges, then merge duplicates.
import type { ArchNode, Evidence, NodeKind } from '../shared/graph.ts';
import { TIER } from '../shared/graph.ts';
import { STRENGTH, norm, slug, type GraphBuilder } from './builder.ts';
import { ENV_PATTERNS, isIgnoredHost, matchDep, matchHost, MONGO, MSSQL, MYSQL, platformOfHost, POSTGRES, SAAS, SQL, SQLITE, type Target } from './catalog.ts';
import type { Ctx, Unit } from './units.ts';

const INFRA: NodeKind[] = ['database', 'cache', 'queue', 'storage'];
const RUNNABLE: NodeKind[] = ['service', 'worker', 'function'];
const targetId = (t: Target) => (INFRA.includes(t.kind) ? 'infer:' : 'x:') + t.key;

function addTarget(b: GraphBuilder, t: Target, conf: number, ev?: Evidence) {
  const group = t.platform ? b.group({ id: slug(t.platform), label: t.platform, platform: t.platform }) : undefined;
  return b.node({ id: targetId(t), label: t.label, kind: t.kind, tech: t.tech, platform: t.platform, group, confidence: conf, evidence: ev,
    meta: INFRA.includes(t.kind) ? { inferred: true } : undefined }, STRENGTH.code);
}
function link(b: GraphBuilder, from: string, t: Target, conf: number, ev?: Evidence, label?: string) {
  const to = addTarget(b, t, conf, ev);
  if (t.inbound) b.edge({ from: to, to: from, kind: 'async', protocol: 'webhook', label, confidence: conf, evidence: ev });
  else b.edge({ from, to, kind: t.edge ?? 'sync', protocol: t.protocol, label, confidence: conf, evidence: ev });
}
const SCHEME: Record<string, Target> = { postgres: POSTGRES, postgresql: POSTGRES, mysql: MYSQL, mongodb: MONGO, 'mongodb+srv': MONGO,
  redis: { ...SQL, key: 'redis', label: 'Redis', kind: 'cache', tech: 'Redis', protocol: 'redis', edge: 'data' },
  rediss: { ...SQL, key: 'redis', label: 'Redis', kind: 'cache', tech: 'Redis', protocol: 'redis', edge: 'data' },
  amqp: { key: 'rabbitmq', label: 'RabbitMQ', kind: 'queue', tech: 'RabbitMQ', protocol: 'amqp', edge: 'async' },
  amqps: { key: 'rabbitmq', label: 'RabbitMQ', kind: 'queue', tech: 'RabbitMQ', protocol: 'amqp', edge: 'async' } };
const ENGINE: Record<string, Target> = { postgresql: POSTGRES, postgres: POSTGRES, pg: POSTGRES, pgsql: POSTGRES, sqlsrv: MSSQL, sqlserver: MSSQL, cockroachdb: POSTGRES, mysql: MYSQL,
  sqlite: SQLITE, 'better-sqlite': SQLITE, mongodb: MONGO, turso: SQLITE };

/** Strip env-var noise to get the name of the thing it points at: EXPO_PUBLIC_API_URL -> "api". */
export function envToken(name: string) {
  return name.replace(/^(EXPO_PUBLIC|NEXT_PUBLIC|VITE|REACT_APP|PUBLIC|NUXT_PUBLIC|GATSBY)_/, '')
    .replace(/_(BASE_)?(URL|URI|HOST|HOSTNAME|ADDR|ADDRESS|ENDPOINT|ORIGIN|DOMAIN|PORT)$/, '').toLowerCase();
}
const SERVICE_REF = /_(URL|URI|HOST|HOSTNAME|ADDR|ADDRESS|ENDPOINT|ORIGIN|BASE_URL)$|^(EXPO_PUBLIC|NEXT_PUBLIC|VITE|REACT_APP)_.*(API|SERVER|BACKEND)/;
const API_WORDS = /^(api|backend|server|base|graphql|trpc|rest|app|gateway)$/;

function byName(nodes: ArchNode[], token: string, exclude: string): ArchNode | undefined {
  const t = norm(token); if (t.length < 3 && !API_WORDS.test(token)) return undefined;
  const cands = nodes.filter(n => n.id !== exclude && RUNNABLE.includes(n.kind));
  return cands.find(n => norm(n.label) === t || n.id === 'c:' + slug(token))
    ?? cands.find(n => t.length >= 4 && (norm(n.label).includes(t) || t.includes(norm(n.label))) && norm(n.label).length >= 3);
}
function backendFor(nodes: ArchNode[], token: string, exclude: string): ArchNode | undefined {
  const services = nodes.filter(n => n.id !== exclude && n.kind === 'service');
  if (!API_WORDS.test(token)) return undefined;
  return services.length === 1 ? services[0] : services.find(n => /api|server|backend|gateway/.test(n.label.toLowerCase()));
}
function isOwn(ctx: Ctx, host: string) {
  if (ctx.ownDomains.has(host)) return true;
  const root = host.split('.').slice(-2).join('.');
  for (const d of ctx.ownDomains) if (host.endsWith('.' + d) || d.endsWith('.' + host) || d.split('.').slice(-2).join('.') === root) return true;
  return false;
}

/** Inferred infra -> the declared instance of the same technology (by name when several are declared). */
function mergeInferred(b: GraphBuilder) {
  for (const n of b.all().filter(n => n.id.startsWith('infer:'))) {
    if (!b.nodes.has(n.id)) continue;
    const declared = b.all().filter(x => !x.id.startsWith('infer:') && x.kind === n.kind && (x.meta?.engine ?? x.tech) === n.tech && n.tech);
    const users = [...b.edges.values()].filter(e => b.resolve(e.to) === n.id).map(e => b.resolve(e.from));
    const used = declared.filter(x => [...b.edges.values()].some(e => b.resolve(e.to) === x.id && users.includes(b.resolve(e.from))));
    // several declared: the one with the same name, else one its users already connect to
    const same = declared.filter(x => norm(x.label) === norm(n.label));
    const pick = declared.length === 1 ? declared : same.length === 1 ? same : used.slice(0, 1);
    if (pick.length === 1) b.alias(n.id, pick[0].id);
  }
}

export function resolve(ctx: Ctx) {
  const { b } = ctx;
  for (const s of ctx.sqlEngines) {
    const t = ENGINE[s.engine.toLowerCase()]; if (!t) continue;
    b.node({ id: targetId(t), label: t.label, kind: t.kind, tech: t.tech, confidence: .9, evidence: s.ev,
      meta: { inferred: true, ...(s.models.length ? { tables: s.models.slice(0, 60) } : {}) } }, STRENGTH.manifest);
    const owner = ctx.units.find(u => s.ev.file.startsWith(u.dir ? u.dir + '/' : ''));
    if (owner && owner.role !== 'library') b.edge({ from: owner.id, to: targetId(t), kind: 'data', protocol: t.protocol, confidence: .85, evidence: s.ev });
  }

  const nodes = () => b.all();
  const runnable = ctx.units.filter(u => u.role !== 'library');

  for (const u of runnable) {
    for (const [dep, ev] of u.deps) { const t = matchDep(dep); if (t) link(b, u.id, t, .75, ev); }
    for (const r of u.refs) link(b, u.id, r.target, .8, r.ev);

    for (const [name, evs] of u.env) {
      const val = u.envValues.get(name)?.value ?? '';
      const ev = u.envValues.get(name)?.ev ?? evs[0];
      if (/^(DB_CONNECTION|DATABASE_ENGINE|DB_DRIVER)$/.test(name) && ENGINE[val.toLowerCase()]) { link(b, u.id, ENGINE[val.toLowerCase()], .8, ev); continue; }
      const scheme = val.match(/^([a-z+]+):\/\//)?.[1];
      if (scheme && SCHEME[scheme]) { link(b, u.id, SCHEME[scheme], .8, ev); continue; }
      const bare = name.replace(/^(EXPO_PUBLIC|NEXT_PUBLIC|VITE|REACT_APP|PUBLIC|NUXT_PUBLIC|GATSBY)_/, '');
      const pat = ENV_PATTERNS.find(([re]) => re.test(name) || re.test(bare));
      if (pat) { link(b, u.id, pat[1], .65, ev); continue; }
      if (!SERVICE_REF.test(name)) continue;
      const host = val.match(/^[a-z+]+:\/\/(?:[^@/]*@)?([a-z0-9.\-]+)/i)?.[1]?.toLowerCase();
      if (host && (matchHost(host) || platformOfHost(host) || isOwn(ctx, host))) { u.hosts.set(host, u.hosts.get(host) ?? { scheme: 'https', ev: [ev], call: true }); continue; }
      const token = envToken(name);
      const hit = byName(nodes(), host && !host.includes('.') ? host : token, u.id) ?? (u.role === 'mobile' || u.role === 'web' ? backendFor(nodes(), token, u.id) : undefined);
      if (hit) b.edge({ from: u.id, to: hit.id, kind: 'sync', protocol: hit.kind === 'function' ? 'https' : undefined, confidence: byName(nodes(), token, u.id) ? .7 : .55, evidence: ev, label: name });
      else (u.meta.unresolvedEnv as string[] | undefined ?? (u.meta.unresolvedEnv = [] as string[]) as string[]).push(name);
    }

    for (const [host, h] of u.hosts) {
      const ev = h.ev[0];
      if (SCHEME[h.scheme] && !host.includes('.')) {   // e.g. redis://cache:6379 in docker networks
        const hit = byName(nodes().filter(n => INFRA.includes(n.kind) || RUNNABLE.includes(n.kind)), host, u.id) ?? nodes().find(n => n.id === 'c:' + slug(host));
        if (hit) { b.edge({ from: u.id, to: hit.id, kind: SCHEME[h.scheme].edge ?? 'data', protocol: SCHEME[h.scheme].protocol, confidence: .85, evidence: ev }); continue; }
        link(b, u.id, SCHEME[h.scheme], .7, ev); continue;
      }
      if (host.includes('.') && isIgnoredHost(host) && !platformOfHost(host) && !isOwn(ctx, host)) continue;
      const t = matchHost(host);
      if (t) { link(b, u.id, t, .8, ev); continue; }
      const plat = platformOfHost(host);
      if (plat) { ctx.pendingLinks.push({ from: u.id, platform: plat, hostHint: host, ev }); continue; }
      if (!host.includes('.')) {
        const hit = nodes().find(n => n.id === 'c:' + slug(host) && n.id !== u.id);
        if (hit) b.edge({ from: u.id, to: hit.id, kind: INFRA.includes(hit.kind) ? 'data' : 'sync', protocol: h.scheme, confidence: .8, evidence: ev });
        continue;
      }
      if (isOwn(ctx, host)) {
        const eid = b.node({ id: 'edge:' + host, label: host, kind: 'edge', tech: 'Domain', confidence: .85, evidence: ev }, STRENGTH.code);
        b.edge({ from: u.id, to: eid, kind: 'sync', protocol: h.scheme.startsWith('ws') ? 'websocket' : 'https', confidence: .85, evidence: ev });
        continue;
      }
      if (h.call && !isIgnoredHost(host)) {
        const id = b.node({ id: 'x:host:' + host, label: host, kind: 'external', tech: 'HTTP API', confidence: .55, evidence: ev }, STRENGTH.heuristic);
        b.edge({ from: u.id, to: id, kind: 'sync', protocol: h.scheme.startsWith('ws') ? 'websocket' : 'https', confidence: .55, evidence: ev });
      }
    }

    for (const w of u.webhooks) {
      const t = (w.provider && (SAAS as Record<string, Target>)[w.provider]) || undefined;
      if (t) link(b, u.id, { ...t, inbound: true }, .8, w.ev, w.route);
    }

    for (const q of u.queues) {
      const qid = 'q:' + slug(q.name);
      b.node({ id: qid, label: `Queue · ${q.name}`, kind: 'queue', tech: 'BullMQ (Redis)', confidence: .85, evidence: q.ev }, STRENGTH.code);
      if (q.role === 'producer') b.edge({ from: u.id, to: qid, kind: 'async', protocol: 'enqueue', confidence: .85, evidence: q.ev });
      else b.edge({ from: qid, to: u.id, kind: 'async', protocol: 'consume', confidence: .85, evidence: q.ev });
    }

    // full-stack web frameworks imply a browser client
    const n = b.get(u.id);
    if (n?.tech === 'Next.js' && n.kind === 'service') {
      const cid = b.node({ id: 'client:web-' + slug(u.name), label: `${u.name} (browser)`, kind: 'client', tech: 'Web browser', confidence: .8,
        evidence: u.deps.get('next') }, STRENGTH.heuristic);
      b.edge({ from: cid, to: u.id, kind: 'sync', protocol: 'https', confidence: .8, evidence: u.deps.get('next') });
    }
  }

  // web export of an app: browser -> the Worker that serves it
  for (const w of ctx.pendingWeb) {
    b.edge({ from: w.web, to: w.worker, kind: 'sync', protocol: 'https', label: 'loads the web app', confidence: .9, evidence: w.ev });
    const app = b.get(w.app), web = b.get(w.web);
    if (app && web) web.label = `${app.label.split(' · ')[0]} · web app`;
  }

  for (const p of ctx.pendingLinks) {
    const cands = nodes().filter(n => n.platform === p.platform && RUNNABLE.includes(n.kind));
    const sub = p.hostHint.split('.')[0];
    const hit = cands.find(n => norm(sub).includes(norm(n.label)) || norm(n.label).includes(norm(sub))) ?? (cands.length === 1 ? cands[0] : undefined);
    if (hit) b.edge({ from: p.from, to: hit.id, kind: 'sync', protocol: 'https', confidence: .8, evidence: p.ev });
  }

  // after hosting links resolve: the web export makes the same calls as its app
  for (const w of ctx.pendingWeb) {
    for (const e of [...b.edges.values()]) {
      if (b.resolve(e.from) !== b.resolve(w.app)) continue;
      const t = b.get(e.to);
      if (!t || !['service', 'function', 'edge'].includes(t.kind)) continue;
      b.edge({ from: w.web, to: t.id, kind: e.kind, protocol: e.protocol, label: 'same code as the app', confidence: Math.min(e.confidence, .8), evidence: e.evidence });
    }
  }

  // domains with no outgoing edge: api.* -> the backend
  for (const n of nodes().filter(n => n.kind === 'edge')) {
    const out = [...b.edges.values()].some(e => b.resolve(e.from) === n.id);
    if (out) continue;
    const sub = n.label.split('.')[0];
    const hit = byName(nodes(), sub, n.id) ?? backendFor(nodes(), sub === n.label ? 'api' : sub, n.id)
      ?? (n.label.split('.').length === 2 ? nodes().find(x => x.kind === 'client' && x.tech !== 'Expo (React Native)' && x.tech !== 'React Native') : undefined);
    if (hit) b.edge({ from: n.id, to: hit.id, kind: 'sync', protocol: 'https', confidence: .5, evidence: n.evidence[0], label: 'inferred: no DNS config in repo' });
  }

  // Worker with a dashboard-set custom domain: link a referenced domain matching its name
  for (const wk of nodes().filter(n => (n.meta as any)?.customDomainOutsideRepo)) {
    const d = nodes().find(n => (n.kind === 'edge' || n.id.startsWith('x:host:')) && norm(n.label.split('.')[0]) === norm(wk.label));
    if (!d) continue;
    let did = d.id;
    if (d.id.startsWith('x:host:')) { did = b.node({ id: 'edge:' + d.label, label: d.label, kind: 'edge', tech: 'Domain', confidence: .6, evidence: d.evidence }, STRENGTH.code); b.alias(d.id, did); }
    b.edge({ from: did, to: wk.id, kind: 'sync', protocol: 'https', confidence: .6, evidence: d.evidence[0], label: 'inferred: domain matches Worker name; custom domain is set in Cloudflare, not in the repo' });
  }

  for (const d of ctx.pendingDeploys) {
    const dd = d.dir;
    const targets = dd ? nodes().filter(n => n.dir && (n.dir === dd || n.dir.startsWith(dd + '/') || dd.startsWith(n.dir + '/')) && n.dir !== '.')
      : d.platform === 'EAS' ? nodes().filter(n => n.kind === 'client' && /Expo|React Native/.test(n.tech ?? ''))
      : nodes().filter(n => n.platform === d.platform && RUNNABLE.includes(n.kind));
    for (const t of targets.slice(0, 20)) b.edge({ from: d.from, to: t.id, kind: 'deploy', label: `deploy · ${d.platform}`, confidence: .8, evidence: d.ev });
  }

  mergeInferred(b);
  // a generic ORM ("SQL database") is the specific engine found next to it
  for (const eng of ['postgres', 'mysql', 'sqlite', 'sqlserver', 'h2']) if (b.nodes.has('infer:sql') && b.get('infer:' + eng)) { b.alias('infer:sql', b.get('infer:' + eng)!.id); break; }
  // an S3 client pointed at R2 (R2_* config) is R2
  if (b.nodes.has('infer:s3') && b.get('infer:r2')) b.alias('infer:s3', b.get('infer:r2')!.id);
  const sql = b.get('infer:' + SQL.key);
  if (sql && sql.id === 'infer:sql') {
    const dbs = b.all().filter(x => x.kind === 'database' && x.id !== 'infer:sql' && /SQL|Postgre|MySQL|SQLite|RDS|Cloud SQL|D1|Neon|PlanetScale/i.test(`${x.tech} ${x.label}`));
    if (dbs.length === 1) b.alias('infer:sql', dbs[0].id);
  }

  mergeInferred(b);

  for (const e of b.edges.values()) {
    const to = b.get(e.to), from = b.get(e.from);
    if ((to?.meta as any)?.websocket && from?.kind === 'client' && e.kind === 'sync') e.protocol = 'https + websocket';
  }

  const ENV_ONLY = (ev: Evidence[]) => ev.length > 0 && ev.every(e => e.extractor === 'code:env' || e.extractor === 'env-file');
  const PROTO: Record<string, string> = { PostgreSQL: 'postgres', MySQL: 'mysql', SQLite: 'file', MongoDB: 'mongodb', Redis: 'redis' };
  const E = () => [...b.edges.entries()].map(([k, e]) => ({ k, e, from: b.resolve(e.from), to: b.resolve(e.to) }));
  for (const { e, to } of E()) if (e.protocol === 'sql') e.protocol = PROTO[b.get(to)?.tech ?? ''] ?? 'sql';
  for (const { k, e, from, to } of E()) {
    // unit -> X only from a secret env var while X -> unit webhook exists: webhook verification, not a call
    if (ENV_ONLY(e.evidence) && E().some(o => o.from === to && o.to === from && o.e.protocol === 'webhook')) { b.edges.delete(k); continue; }
    // env-guessed client -> service is redundant when client -> domain -> service is known
    if (b.get(from)?.kind === 'client' && ENV_ONLY(e.evidence) && e.confidence < .8 &&
        E().some(a => a.from === from && b.get(a.to)?.kind === 'edge' && E().some(c => c.from === a.to && c.to === to))) b.edges.delete(k);
  }

  // infra declared only in a local-dev compose file: the production instance lives with its consumers
  for (const n of b.all().filter(n => ['database', 'cache', 'queue', 'storage'].includes(n.kind) && n.group?.startsWith('compose:'))) {
    const grp = b.groups.get(n.group!); if (!grp || !/local dev/.test(grp.label)) continue;
    const cons = [...b.edges.values()].filter(e => b.resolve(e.to) === n.id).map(e => b.get(e.from)).filter((x): x is NonNullable<typeof x> => !!x && TIER[x.kind] === 2);
    const gs = new Set(cons.map(c => c.group));
    if (gs.size === 1 && cons[0]?.group && cons[0].group !== n.group) {
      n.group = cons[0].group; n.platform = cons[0].platform;
      n.meta = { ...(n.meta ?? {}), placement: `Declared in ${grp.label} for local development. The production instance isn't declared in the repo; shown beside the service that uses it on ${cons[0].platform ?? 'its platform'}.` };
    }
  }

  // inferred infra lives next to its consumers when they all share a platform
  for (const n of b.all().filter(n => n.id.startsWith('infer:') || n.id.startsWith('q:'))) {
    if (n.group) continue;
    const consumers = [...b.edges.values()].filter(e => b.resolve(e.to) === n.id || b.resolve(e.from) === n.id)
      .map(e => b.get(b.resolve(e.to) === n.id ? e.from : e.to)).filter((x): x is NonNullable<typeof x> => !!x && TIER[x.kind] === 2);
    const groups = new Set(consumers.map(c => c.group));
    if (groups.size === 1 && consumers[0]?.group) {
      n.group = consumers[0].group; n.platform ??= consumers[0].platform;
      n.meta = { ...(n.meta ?? {}), placement: `Not declared in the repo; shown beside its only consumer(s) on ${consumers[0].platform ?? 'the same platform'}.` };
    }
  }
}
export type { Unit };
