// Hosting platform configs: Railway, Cloudflare Workers, Vercel, Fly.io, Netlify, Render, Serverless, Expo/EAS.
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import YAML from 'yaml';
import type { Evidence } from '../../shared/graph.ts';
import { STRENGTH, slug } from '../builder.ts';
import { stripJsonComments } from '../files.ts';
import { POSTGRES, REDIS } from '../catalog.ts';
import type { Ctx, Unit } from '../units.ts';

const dirOf = (f: string) => (path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f));

async function evAt(ctx: Ctx, file: string, needle: string | RegExp, extractor: string): Promise<Evidence> {
  const { line, snippet } = await ctx.fs.lineOf(file, needle);
  return { file, line: line ?? 1, snippet, extractor };
}

/** The unit a config file belongs to: same dir, else the only runnable unit, else none. */
function unitFor(ctx: Ctx, file: string): Unit | undefined {
  const d = dirOf(file);
  const u = ctx.deployTarget(d);
  if (u) return u;
  if (d === '') {
    const runnable = ctx.units.filter(x => x.role !== 'library' && x.role !== 'mobile' && x.role !== 'web');
    if (runnable.length === 1) return runnable[0];
  }
  return undefined;
}

function place(ctx: Ctx, u: Unit | undefined, fallbackName: string, platform: string, groupId: string, groupLabel: string, ev: Evidence, kind?: 'service' | 'worker' | 'function', tech?: string) {
  const g = ctx.b.group({ id: groupId, label: groupLabel, platform });
  if (u && u.role === 'library') u.role = kind ?? 'service';
  const id = u?.id ?? 'c:' + slug(fallbackName);
  ctx.b.node({ id, label: u?.name ?? fallbackName, kind: kind ?? (u ? undefined as any : 'service'), tech, platform, group: g,
    dir: u?.dir, confidence: 0.95, evidence: ev }, STRENGTH.config);
  if (kind) ctx.b.node({ id, label: u?.name ?? fallbackName, kind, confidence: 0.95 }, STRENGTH.config);
  return id;
}

export async function platforms(ctx: Ctx) {
  const { fs, b } = ctx;

  for (const f of fs.named(/^railway\.(json|toml)$/)) {
    let cfg: any = {};
    try { cfg = f.endsWith('.json') ? JSON.parse(stripJsonComments(await fs.text(f))) : parseToml(await fs.text(f)); } catch {}
    const cron = cfg?.deploy?.cronSchedule;
    const u = unitFor(ctx, f);
    place(ctx, u, path.posix.basename(dirOf(f)) || ctx.repoName, 'Railway', 'railway', 'Railway', await evAt(ctx, f, /./, 'railway'), cron ? 'worker' : undefined);
    if (cron && u) b.node({ id: u.id, label: u.name, kind: 'worker', confidence: .95, meta: { cron } }, STRENGTH.config);
  }

  for (const f of fs.named(/^wrangler\.(toml|json|jsonc)$/)) {
    let w: any;
    try { w = f.endsWith('.toml') ? parseToml(await fs.text(f)) : JSON.parse(stripJsonComments(await fs.text(f))); } catch { continue; }
    let u = unitFor(ctx, f);
    const nameEv = await evAt(ctx, f, /^\s*"?name"?\s*[=:]/, 'wrangler');
    if (u && (u.role === 'mobile' || u.role === 'web')) {
      // an app folder that also deploys a Worker (e.g. an Expo web export): the Worker is its own component, the app stays a client
      const app = u;
      const main = typeof w.main === 'string' ? path.posix.join(dirOf(f), path.posix.dirname(w.main)) : dirOf(f);
      const wname = String(w.name ?? app.name + '-worker');
      const id0 = 'c:' + slug(wname);
      u = {
        id: ctx.units.some(x => x.id === id0) ? id0 + '-worker' : id0, name: wname, dir: main === dirOf(f) ? main + '/__worker__' : main, role: 'function',
        deps: new Map(), workspaceDeps: new Set(), env: new Map(), envValues: new Map(), hosts: new Map(), webhooks: [], queues: [], refs: [], meta: {},
      };
      ctx.units.push(u);
      if (w.assets) {
        const label = `${app.name.replace(/\s*\(.*$/, '')} web app`;
        const webId = b.node({ id: 'client:web-' + slug(app.name), label, kind: 'client', tech: `${app.tech ?? 'Web'} · web export`, confidence: .85,
          evidence: await evAt(ctx, f, /"?assets"?\s*[:=]/, 'wrangler'), meta: { sameCodeAs: app.id, note: `Same codebase as ${app.name}; served as static files by the ${wname} Worker.` } }, STRENGTH.config);
        ctx.pendingWeb.push({ web: webId, worker: u.id, app: app.id, ev: await evAt(ctx, f, /"?assets"?\s*[:=]/, 'wrangler') });
      }
    } else if (u) u.role = 'function';
    const id = place(ctx, u, w.name ?? 'worker', 'Cloudflare', 'cloudflare', 'Cloudflare', nameEv, 'function', w.assets ? 'Cloudflare Worker + static assets' : 'Cloudflare Worker');
    if (!w.routes && !w.route && w.workers_dev === false) b.node({ id, label: u?.name ?? w.name, kind: 'function', confidence: .95, meta: { customDomainOutsideRepo: true } }, STRENGTH.heuristic);
    const binding = async (key: string, label: string, kind: 'storage' | 'database' | 'queue', tech: string, needle: string, edgeKind: 'data' | 'async' = 'data', proto = 'binding') => {
      const nid = `cf:${slug(tech)}:${slug(key)}`;
      b.node({ id: nid, label, kind, tech, platform: 'Cloudflare', group: 'cloudflare', confidence: .95, evidence: await evAt(ctx, f, needle, 'wrangler') }, STRENGTH.config);
      b.edge({ from: id, to: nid, kind: edgeKind, protocol: proto, confidence: .95, evidence: await evAt(ctx, f, needle, 'wrangler') });
      return nid;
    };
    for (const kv of w.kv_namespaces ?? []) await binding(kv.binding, `KV · ${kv.binding}`, 'storage', 'Workers KV', kv.binding);
    for (const d of w.d1_databases ?? []) await binding(d.database_name ?? d.binding, `D1 · ${d.database_name ?? d.binding}`, 'database', 'D1', d.binding);
    for (const r of w.r2_buckets ?? []) await binding(r.bucket_name ?? r.binding, `R2 · ${r.bucket_name ?? r.binding}`, 'storage', 'R2', r.binding);
    for (const d of w.durable_objects?.bindings ?? []) await binding(d.class_name ?? d.name, `Durable Object · ${d.class_name ?? d.name}`, 'storage', 'Durable Objects', d.name);
    for (const v of w.vectorize ?? []) await binding(v.index_name ?? v.binding, `Vectorize · ${v.index_name ?? v.binding}`, 'database', 'Vectorize', v.binding);
    for (const p of w.queues?.producers ?? []) await binding(p.queue, `Queue · ${p.queue}`, 'queue', 'Cloudflare Queues', p.queue, 'async', 'queue');
    for (const c of w.queues?.consumers ?? []) {
      const nid = `cf:cloudflare-queues:${slug(c.queue)}`;
      b.node({ id: nid, label: `Queue · ${c.queue}`, kind: 'queue', tech: 'Cloudflare Queues', platform: 'Cloudflare', group: 'cloudflare', confidence: .95 }, STRENGTH.config);
      b.edge({ from: nid, to: id, kind: 'async', protocol: 'queue', label: 'consumes', confidence: .95, evidence: await evAt(ctx, f, c.queue, 'wrangler') });
    }
    for (const h of w.hyperdrive ?? []) {
      const pg = 'infer:' + POSTGRES.key;
      b.node({ id: pg, label: POSTGRES.label, kind: 'database', tech: 'PostgreSQL', confidence: .8 }, STRENGTH.code);
      b.edge({ from: id, to: pg, kind: 'data', protocol: 'postgres (Hyperdrive)', confidence: .85, evidence: await evAt(ctx, f, h.binding, 'wrangler') });
    }
    for (const s of w.services ?? []) {
      const sid = 'c:' + slug(s.service);
      b.node({ id: sid, label: s.service, kind: 'function', platform: 'Cloudflare', group: 'cloudflare', confidence: .7 }, STRENGTH.heuristic);
      b.edge({ from: id, to: sid, kind: 'sync', protocol: 'service binding', confidence: .95, evidence: await evAt(ctx, f, s.service, 'wrangler') });
    }
    if (w.ai) {
      b.node({ id: 'x:workers-ai', label: 'Workers AI', kind: 'external', platform: 'Cloudflare', confidence: .9 }, STRENGTH.config);
      b.edge({ from: id, to: 'x:workers-ai', kind: 'sync', protocol: 'binding', confidence: .9, evidence: await evAt(ctx, f, /\bai\b/, 'wrangler') });
    }
    const routes = [w.route, ...(w.routes ?? [])].filter(Boolean).map((r: any) => typeof r === 'string' ? r : (r.pattern ?? r.custom_domain));
    for (const r of routes) {
      const host = String(r).replace(/^https?:\/\//, '').split('/')[0].replace(/^\*\.?/, '');
      if (!host.includes('.')) continue;
      ctx.ownDomains.add(host);
      const eid = 'edge:' + host;
      b.node({ id: eid, label: host, kind: 'edge', tech: 'Cloudflare route', platform: 'Cloudflare', group: 'cloudflare', confidence: .95, evidence: await evAt(ctx, f, host, 'wrangler') }, STRENGTH.config);
      b.edge({ from: eid, to: id, kind: 'sync', protocol: 'https', confidence: .95, evidence: await evAt(ctx, f, host, 'wrangler') });
    }
    if (u) for (const [k, v] of Object.entries(w.vars ?? {})) u.envValues.set(k, { value: String(v), ev: await evAt(ctx, f, k, 'wrangler') });
  }

  for (const [re, platform, gid] of [[/^vercel\.json$/, 'Vercel', 'vercel'], [/^fly\.toml$/, 'Fly.io', 'fly'], [/^netlify\.toml$/, 'Netlify', 'netlify']] as const) {
    for (const f of fs.named(re)) {
      const u = unitFor(ctx, f);
      let name = u?.name ?? (path.posix.basename(dirOf(f)) || ctx.repoName);
      if (platform === 'Fly.io') { try { name = (parseToml(await fs.text(f)) as any).app ?? name; } catch {} }
      place(ctx, u, name, platform, gid, platform, await evAt(ctx, f, /./, gid));
    }
  }

  for (const f of fs.named(/^render\.ya?ml$/)) {
    let r: any; try { r = YAML.parse(await fs.text(f)); } catch { continue; }
    const g = b.group({ id: 'render', label: 'Render', platform: 'Render' });
    const ids = new Map<string, string>();
    for (const s of r?.services ?? []) {
      const kind = s.type === 'worker' || s.type === 'cron' ? 'worker' : (s.type === 'redis' || s.type === 'keyvalue') ? 'cache' : 'service';
      const u = s.rootDir ? ctx.unitByDir(s.rootDir.replace(/^\.\/?|\/$/g, '')) : undefined;
      const id = u?.id ?? 'c:' + slug(s.name);
      b.node({ id, label: s.name, kind, tech: kind === 'cache' ? 'Redis' : s.runtime ?? s.env, platform: 'Render', group: g, confidence: .95, evidence: await evAt(ctx, f, s.name, 'render') }, STRENGTH.config);
      ids.set(s.name, id);
      for (const d of s.domains ?? []) ctx.ownDomains.add(d);
    }
    for (const d of r?.databases ?? []) {
      const id = 'c:' + slug(d.name);
      b.node({ id, label: d.name, kind: 'database', tech: 'PostgreSQL', platform: 'Render', group: g, confidence: .95, evidence: await evAt(ctx, f, d.name, 'render') }, STRENGTH.config);
      ids.set(d.name, id);
    }
    for (const s of r?.services ?? []) for (const e of s.envVars ?? []) {
      const ref = e.fromDatabase?.name ?? e.fromService?.name;
      if (ref && ids.has(ref) && ids.has(s.name)) b.edge({ from: ids.get(s.name)!, to: ids.get(ref)!, kind: e.fromDatabase ? 'data' : (e.fromService?.type === 'redis' || e.fromService?.type === 'keyvalue' ? 'data' : 'sync'), confidence: .95, evidence: await evAt(ctx, f, e.key, 'render') });
    }
  }

  for (const f of fs.named(/^serverless\.ya?ml$/)) {
    let s: any; try { s = YAML.parse(await fs.text(f).then(t => t.replace(/\$\{[^}]*\}/g, 'x'))); } catch { continue; }
    const provider = s?.provider?.name ?? 'aws';
    const g = b.group({ id: 'serverless:' + slug(s?.service ?? 'app'), label: `Serverless · ${s?.service ?? 'app'}`, platform: provider === 'aws' ? 'AWS Lambda' : provider });
    let gw: string | undefined;
    for (const [name, fn] of Object.entries<any>(s?.functions ?? {})) {
      const id = 'fn:' + slug(name);
      b.node({ id, label: name, kind: 'function', tech: provider === 'aws' ? 'Lambda' : 'Function', platform: provider, group: g, dir: dirOf(f), confidence: .95, evidence: await evAt(ctx, f, name + ':', 'serverless') }, STRENGTH.config);
      for (const e of fn?.events ?? []) {
        if (e.http || e.httpApi) {
          gw ??= b.node({ id: 'edge:apigw:' + slug(s?.service ?? 'app'), label: 'API Gateway', kind: 'edge', tech: 'API Gateway', platform: provider, group: g, confidence: .9, evidence: await evAt(ctx, f, /http(Api)?:/, 'serverless') }, STRENGTH.config);
          b.edge({ from: gw, to: id, kind: 'sync', protocol: 'https', confidence: .9, evidence: await evAt(ctx, f, name + ':', 'serverless') });
        }
        if (e.sqs) {
          const q = 'q:' + slug(typeof e.sqs === 'string' ? e.sqs.split(':').pop() : (e.sqs.arn?.split?.(':').pop() ?? name + '-queue'));
          b.node({ id: q, label: q.slice(2), kind: 'queue', tech: 'SQS', platform: provider, group: g, confidence: .85 }, STRENGTH.config);
          b.edge({ from: q, to: id, kind: 'async', protocol: 'sqs', confidence: .9, evidence: await evAt(ctx, f, 'sqs', 'serverless') });
        }
        if (e.schedule) b.node({ id, label: name, kind: 'worker', confidence: .9, meta: { schedule: e.schedule } }, STRENGTH.config);
      }
    }
  }

  // Expo app config: domains + distribution
  for (const f of fs.named(/^app\.(json|config\.(js|ts|mjs|cjs))$/)) {
    const u = ctx.unitByDir(dirOf(f)); if (!u || u.role !== 'mobile') continue;
    const txt = await fs.text(f);
    for (const m of txt.matchAll(/applinks:([a-z0-9.\-]+)/gi)) ctx.ownDomains.add(m[1].toLowerCase());
    const name = txt.match(/"name"\s*:\s*"([^"]+)"/)?.[1] ?? txt.match(/\bname\s*:\s*['"]([^'"]+)['"]/)?.[1];
    if (name) { u.name = name; b.node({ id: u.id, label: `${name} · Expo app`, kind: 'client', tech: 'Expo (React Native) · iOS / Android', confidence: .95, evidence: await evAt(ctx, f, /"?name"?\s*:/, 'expo') }, STRENGTH.config); }
  }
  for (const f of fs.files.filter(f => f.endsWith('.entitlements'))) {
    for (const m of (await fs.text(f)).matchAll(/applinks:([a-z0-9.\-]+)/gi)) ctx.ownDomains.add(m[1].toLowerCase());
  }
  for (const u of ctx.units.filter(u => u.meta.native)) {
    b.node({ id: u.id, label: `${u.name} · native iOS app`, kind: 'client', tech: u.tech, confidence: .95,
      evidence: { file: String(u.meta.xcode), line: 1, extractor: 'xcode' }, meta: { distribution: ['App Store'] } }, STRENGTH.config);
  }
  for (const f of fs.named(/^eas\.json$/)) {
    const u = ctx.unitByDir(dirOf(f)); if (!u) continue;
    let e: any; try { e = JSON.parse(stripJsonComments(await fs.text(f))); } catch { continue; }
    const stores = new Set<string>();
    for (const p of Object.values<any>(e?.submit ?? {})) { if (p?.ios) stores.add('App Store'); if (p?.android) stores.add('Google Play'); }
    b.node({ id: u.id, label: u.name, kind: 'client', confidence: .95, meta: { distribution: [...stores], eas: true } }, STRENGTH.heuristic);
  }

  // own domains from manifests
  for (const u of ctx.units) {
    try {
      const pj = u.dir !== undefined ? JSON.parse(await fs.text((u.dir ? u.dir + '/' : '') + 'package.json')) : null;
      const h = pj?.homepage && String(pj.homepage).match(/^https?:\/\/([^/]+)/)?.[1];
      if (h) ctx.ownDomains.add(h.toLowerCase());
    } catch {}
  }
  for (const f of fs.named(/^CNAME$/)) { const d = (await fs.text(f)).trim(); if (/^[a-z0-9.\-]+\.[a-z]+$/i.test(d)) ctx.ownDomains.add(d.toLowerCase()); }
  void REDIS;
}
