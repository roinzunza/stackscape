// Declared runtime topology: docker-compose and Kubernetes manifests.
import path from 'node:path';
import YAML from 'yaml';
import type { EdgeKind, Evidence, NodeKind } from '../../shared/graph.ts';
import { STRENGTH, slug } from '../builder.ts';
import { matchImage } from '../catalog.ts';
import type { Ctx } from '../units.ts';

const TEST_SERVICE = /^(playwright|cypress|selenium|e2e|tests?)([-_].*)?$/i;
const dirOf = (f: string) => (path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f));
const DATA_KINDS = new Set<NodeKind>(['database', 'cache', 'storage']);
const edgeKindFor = (k?: NodeKind): EdgeKind => (k && DATA_KINDS.has(k) ? 'data' : k === 'queue' ? 'async' : 'sync');

/** Pull "host" tokens out of an env value: URLs, host:port pairs, k8s service DNS names. */
export function hostRefs(value: string, key = ''): { host: string; scheme?: string }[] {
  const out: { host: string; scheme?: string }[] = [];
  for (const m of value.matchAll(/([a-z][a-z0-9+.-]*):\/\/(?:[^@\s/]*@)?([a-z0-9][a-z0-9.\-_]*)/gi)) out.push({ host: m[2].toLowerCase(), scheme: m[1].toLowerCase() });
  if (!out.length) for (const m of value.matchAll(/(?:^|[\s,;=])([a-z][a-z0-9\-_.]*):(\d{2,5})\b/gi)) out.push({ host: m[1].toLowerCase() });
  // a bare name is a host only under a host-like key (DB_HOST=postgres, not POSTGRES_DB=app)
  if (!out.length && /HOST|ADDR|SERVER|ENDPOINT|BROKER|URL|URI|SERVICE/i.test(key) && /^[a-z][a-z0-9\-]*$/.test(value.trim())) out.push({ host: value.trim().toLowerCase() });
  return out.map(r => ({ ...r, host: r.host.replace(/\.svc(\.cluster\.local)?$/, '').split('.')[0] }));
}

/** The code unit a compose `build:` produces: the Dockerfile's folder when it names one, else the context. */
function buildUnit(ctx: Ctx, file: string, build: unknown) {
  if (!build) return undefined;
  const spec = typeof build === 'string' ? { context: build } : build as { context?: string; dockerfile?: string };
  const context = path.posix.join(dirOf(file), spec.context ?? '.');
  const clean = (d: string) => path.posix.normalize(d).replace(/^\.\/?$/, '');
  const fromDockerfile = spec.dockerfile ? ctx.unitByDir(clean(path.posix.dirname(path.posix.join(context, spec.dockerfile)))) : undefined;
  return fromDockerfile ?? ctx.deployTarget(clean(context));
}

/** A runtime container that mounts a code folder as its app dir (`../:/app`) runs that code. */
function mountedUnit(ctx: Ctx, file: string, volumes: unknown) {
  for (const v of Array.isArray(volumes) ? volumes : []) {
    const [src, dst] = String(typeof v === 'object' ? `${v.source}:${v.target}` : v).split(':');
    if (!src?.startsWith('.') || !/^\/(app|code|src|srv|var\/www|usr\/src\/app|opt\/app)(\/|$)/.test(dst ?? '')) continue;
    const u = ctx.deployTarget(path.posix.normalize(path.posix.join(dirOf(file), src)).replace(/^\.\/?$|\/$/g, ''));
    if (u) return u;
  }
  return undefined;
}

export async function compose(ctx: Ctx) {
  const { fs, b } = ctx;
  // base files first, so an override that only tweaks a service doesn't decide what it is
  const isOverride = (f: string) => /\.(override|dev|local)\./.test(path.posix.basename(f));
  const files = fs.named(/^(docker-)?compose(\.[\w-]+)?\.ya?ml$/).sort((a, b) => +isOverride(a) - +isOverride(b));
  for (const f of files) {
    let doc: any; try { doc = YAML.parse(await fs.text(f)); } catch { continue; }
    const services = doc?.services; if (!services || typeof services !== 'object') continue;
    const head = (await fs.lines(f)).slice(0, 6).join(' ');
    const local = /\b(local|dev|development)\b/i.test(head) || /(^|[.-])(dev|local|override)\b/.test(path.posix.basename(f));
    const g = b.group({ id: 'compose:' + slug(dirOf(f) || 'root'), label: 'Docker Compose' + (local ? ' (local dev)' : '') + (dirOf(f) ? ` · ${dirOf(f)}` : ''), platform: 'Docker Compose' });
    const ids = new Map<string, { id: string; kind?: NodeKind }>();
    const lines = await fs.lines(f);
    const lineOfSvc = (name: string) => { const i = lines.findIndex(l => new RegExp(`^\\s{2,4}${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*$`).test(l)); return i >= 0 ? i + 1 : undefined; };
    const ev = (name: string, needle?: string): Evidence => {
      if (needle) { const i = lines.findIndex(l => l.includes(needle)); if (i >= 0) return { file: f, line: i + 1, snippet: lines[i], extractor: 'compose' }; }
      const ln = lineOfSvc(name); return { file: f, line: ln, snippet: ln ? lines[ln - 1] : undefined, extractor: 'compose' };
    };

    for (const [name, svc] of Object.entries<any>(services)) {
      if (!svc || typeof svc !== 'object' || TEST_SERVICE.test(name)) continue;
      const img = svc.image ? String(svc.image) : undefined;
      // a database image that runs a script (migrate, seed, backup) is a job using that database, not another database
      const deps = Array.isArray(svc.depends_on) ? svc.depends_on : Object.keys(svc.depends_on ?? {});
      const job = !!(img && matchImage(img) && (svc.entrypoint || svc.command) && deps.length);
      const t = img && !job ? matchImage(img) : undefined;
      const unit = buildUnit(ctx, f, svc.build) ?? (t ? undefined : mountedUnit(ctx, f, svc.volumes));
      const id = 'c:' + slug(name);
      const partial = !img && !svc.build;
      const kind: NodeKind | undefined = t?.kind ?? (unit ? undefined : job ? 'worker' : 'service');
      const generic = t && (/^(db|database|cache|queue|mq|broker|store|storage|search|postgres|postgresql|mysql|mariadb|mongo|mongodb|redis|rabbitmq|kafka)$/i.test(name));
      b.node({ id, label: unit ? unit.name : generic ? t!.label : t ? `${t.label} · ${name}` : name, kind: kind as NodeKind, tech: t?.tech ?? (img && !unit ? img.split(':')[0].split('/').pop() : undefined),
        group: g, confidence: .95, evidence: ev(name), meta: img ? { image: img } : undefined }, partial ? STRENGTH.heuristic : STRENGTH.manifest);
      if (unit && unit.id !== id) { if (unit.role === 'library') unit.role = 'service'; b.alias(id, unit.id); }
      ids.set(name, { id: unit?.id ?? id, kind });
    }
    for (const [name, svc] of Object.entries<any>(services)) {
      const me = ids.get(name); if (!me) continue;
      const deps = Array.isArray(svc?.depends_on) ? svc.depends_on : Object.keys(svc?.depends_on ?? {});
      for (const d of [...deps, ...(Array.isArray(svc.links) ? svc.links : []).map((l: unknown) => String(l).split(':')[0])]) {
        const to = ids.get(d); if (to && to.kind !== 'worker') b.edge({ from: me.id, to: to.id, kind: edgeKindFor(to.kind), confidence: .85, evidence: ev(name, d) });
      }
      const env: [string, string][] = Array.isArray(svc?.environment)
        ? svc.environment.map(String).map((s: string) => { const i = s.indexOf('='); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; })
        : Object.entries(svc?.environment ?? {}).map(([k, v]) => [k, String(v ?? '')]);
      const u = ctx.units.find(x => x.id === me.id);
      for (const [k, v] of env) {
        const e = ev(name, k);
        if (u) { u.envValues.set(k, { value: v, ev: e }); if (!u.env.has(k)) u.env.set(k, [e]); }
        for (const r of hostRefs(v, k)) {
          const to = ids.get(r.host); if (!to || to.id === me.id) continue;
          b.edge({ from: me.id, to: to.id, kind: edgeKindFor(to.kind), protocol: r.scheme, confidence: .9, evidence: e });
        }
      }
    }
  }
}

function secretNames(spec: unknown): string[] {
  const out = new Set<string>();
  const seen = new WeakSet();
  const walk = (x: any, key?: string) => {
    if (!x || typeof x !== 'object' || seen.has(x)) return;
    seen.add(x);
    if (Array.isArray(x)) { for (const v of x) walk(v, key); return; }
    if (key === 'secretKeyRef' || key === 'secretRef' || key === 'secret') { const n = x.secretName ?? x.name; if (typeof n === 'string') out.add(n); }
    for (const [k, v] of Object.entries(x)) walk(v, k);
  };
  walk(spec);
  return [...out];
}

interface Chart { dir: string; name: string; values: any; deps: { name: string; alias: string; ev: Evidence; usedBy: string[] }[] }

/** Helm charts in the repo with their default values and enabled dependencies. */
async function helmCharts(ctx: Ctx): Promise<Chart[]> {
  const out: Chart[] = [];
  for (const f of ctx.fs.named(/^Chart\.ya?ml$/)) {
    let chart: any, values: any = {};
    try { chart = YAML.parse(await ctx.fs.text(f)); } catch { continue; }
    const dir = path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f) + '/';
    const vf = ctx.fs.files.find(x => x === dir + 'values.yaml' || x === dir + 'values.yml');
    if (vf) try { values = YAML.parse(await ctx.fs.text(vf)) ?? {}; } catch { /* keep defaults empty */ }
    const lines = await ctx.fs.lines(f);
    const name = String(chart?.name ?? path.posix.basename(dir));
    const deps = (chart?.dependencies ?? []).filter((d: any) => !d?.condition || lookup(values, String(d.condition).split(',')[0]) !== false).map((d: any) => {
      const i = lines.findIndex(l => new RegExp(`name:\\s*["']?${String(d.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\s*$`).test(l));
      return { name: String(d.name), alias: String(d.alias ?? d.name), ev: { file: f, line: i >= 0 ? i + 1 : undefined, snippet: i >= 0 ? lines[i] : undefined, extractor: 'helm' }, usedBy: [] as string[] };
    });
    out.push({ dir, name, values, deps });
  }
  // which templates mention a dependency (its host helper, its secret): those workloads use it
  for (const c of out) for (const f of ctx.fs.files.filter(f => f.startsWith(c.dir + 'templates/') && /\.ya?ml$/.test(f))) {
    const text = await ctx.fs.text(f);
    const workload = renderHelm(text, c).match(/^kind:\s*(Deployment|StatefulSet|Job|CronJob)[\s\S]*?^\s{2}name:\s*(\S+)/m)?.[2];
    if (workload) for (const d of c.deps) if (new RegExp(`\\b${d.alias}\\b`, 'i').test(text)) d.usedBy.push(workload);
  }
  return out;
}

const lookup = (obj: any, dotted: string) => dotted.replace(/^\.?Values\./, '').split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

/** Enough of Helm's template language to read names, images and env values; control flow is dropped. */
function renderHelm(text: string, chart: Chart): string {
  const evalExpr = (expr: string): string => {
    const e = expr.replace(/^-|-$/g, '').trim();
    const dep = chart.deps.find(d => new RegExp(`\\b${d.alias}\\b`, 'i').test(e) && /include|template/.test(e));
    if (dep) return `${chart.name}-${dep.alias}`;
    if (/^(include|template)\b/.test(e) || /\.(Release|Chart)\.Name/.test(e)) return chart.name;
    const v = e.match(/\.Values((?:\.[\w-]+)+)/)?.[1];
    if (v) {
      const val = lookup(chart.values, v.slice(1));
      const fallback = e.match(/default\s+"([^"]*)"/)?.[1];
      return val == null || typeof val === 'object' ? fallback ?? '' : String(val);
    }
    return e.match(/^"([^"]*)"$/)?.[1] ?? '';
  };
  return text.split('\n')
    .filter(l => !/^\s*\{\{-?\s*(if|else|end|with|range|define|block|\/\*|toYaml|include|tpl)\b[^}]*-?\}\}\s*$/.test(l) || /:\s*\{\{/.test(l))
    .map(l => l.replace(/\{\{(.*?)\}\}/g, (_m, x) => evalExpr(x)))
    .join('\n');
}

/** A kustomization's namespace applies to the files it lists. */
async function kustomizeNamespaces(ctx: Ctx) {
  const out = new Map<string, string>();
  for (const f of ctx.fs.named(/^kustomization\.ya?ml$/)) {
    let k: any; try { k = YAML.parse(await ctx.fs.text(f)); } catch { continue; }
    if (!k?.namespace) continue;
    for (const r of k.resources ?? []) if (/\.ya?ml$/.test(r)) out.set(path.posix.normalize(path.posix.join(path.posix.dirname(f), r)), String(k.namespace));
  }
  return out;
}

const WORKLOADS = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob', 'Rollout', 'DeploymentConfig']);

export async function kubernetes(ctx: Ctx) {
  const { fs, b } = ctx;
  const yamls = fs.files.filter(f => /\.ya?ml$/.test(f) && !/(^|\/)(docker-)?compose[\w.-]*\.ya?ml$/.test(f) && !f.startsWith('.github/'));
  interface W { id: string; ns: string; labels: Record<string, string>; env: { k: string; v: string; ev: Evidence }[]; secrets: { name: string; ev: Evidence }[]; kind?: NodeKind }
  const workloads: W[] = [];
  const services: { name: string; ns: string; selector: Record<string, string>; ports: string[]; type?: string; ev: Evidence }[] = [];
  const routes: { label: string; hosts: string[]; backends: string[]; ns: string; ev: Evidence; tech: string }[] = [];

  const charts = await helmCharts(ctx);
  const chartOf = (f: string) => charts.find(c => f.startsWith(c.dir + 'templates/'));
  const kustNs = await kustomizeNamespaces(ctx);

  for (const f of yamls) {
    const chart = chartOf(f);
    let text = await fs.text(f);
    if (chart) text = renderHelm(text, chart);
    if (!/^\s*kind:\s*\w+/m.test(text) || !/apiVersion:/.test(text) || text.includes('{{')) continue;
    const docs = YAML.parseAllDocuments(text).map(d => { try { return d.toJS(); } catch { return null; } });
    const lines = await fs.lines(f);
    const evFor = (name: string): Evidence => {
      const i = lines.findIndex(l => new RegExp(`^\\s*name:\\s*["']?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\s*$`).test(l));
      return { file: f, line: i >= 0 ? i + 1 : undefined, snippet: i >= 0 ? lines[i] : undefined, extractor: 'kubernetes' };
    };
    for (const d of docs) {
      if (!d || typeof d !== 'object' || !d.kind || !d.metadata?.name) continue;
      const name = String(d.metadata.name), ns = String(d.metadata.namespace ?? kustNs.get(f) ?? chart?.name ?? 'default');
      if (d.kind === 'HelmRelease') {
        // Flux: a release of a chart, which may itself be a database or cache
        const chartName = String(d.spec?.chart?.spec?.chart ?? d.spec?.chartRef?.name ?? name);
        const t = matchImage(chartName);
        const g = b.group({ id: 'k8s:' + slug(ns), label: `Kubernetes · ${ns}`, platform: 'Kubernetes' });
        const id = 'c:' + slug(name);
        b.node({ id, label: name, kind: t?.kind ?? 'service', tech: t?.tech ?? `Helm · ${chartName}`, platform: 'Kubernetes', group: g, confidence: .9, evidence: evFor(name), meta: { k8sKind: 'HelmRelease' } }, STRENGTH.config);
        workloads.push({ id, ns, labels: {}, env: [], secrets: [], kind: t?.kind ?? 'service' });
      } else if (WORKLOADS.has(d.kind)) {
        const pod = d.kind === 'CronJob' ? d.spec?.jobTemplate?.spec?.template : d.spec?.template;
        const containers: any[] = pod?.spec?.containers ?? [];
        const img = containers[0]?.image ? String(containers[0].image) : undefined;
        const t = img ? matchImage(img) : undefined;
        const kind: NodeKind = t?.kind ?? (d.kind === 'Job' || d.kind === 'CronJob' ? 'worker' : 'service');
        const g = b.group({ id: 'k8s:' + slug(ns), label: `Kubernetes · ${ns}`, platform: 'Kubernetes' });
        const id = 'c:' + slug(name);
        b.node({ id, label: name, kind, tech: t?.tech, platform: 'Kubernetes', group: g,
          confidence: .95, evidence: evFor(name), meta: { k8sKind: d.kind, ...(img ? { image: img } : {}), ...(d.kind === 'CronJob' ? { schedule: d.spec?.schedule } : {}) } }, STRENGTH.config);
        const env: W['env'] = [];
        for (const c of containers) for (const e of c.env ?? []) if (e?.value !== undefined) {
          const i = lines.findIndex(l => l.includes(String(e.name)));
          env.push({ k: String(e.name), v: String(e.value), ev: { file: f, line: i >= 0 ? i + 1 : undefined, snippet: i >= 0 ? `${lines[i].trim()} ${String(e.value)}` : undefined, extractor: 'kubernetes' } });
        }
        const secrets = secretNames(pod?.spec).map(s => {
          const i = lines.findLastIndex(l => new RegExp(`(secretName|name):\\s*["']?${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\s*$`).test(l));
          return { name: s, ev: { file: f, line: i >= 0 ? i + 1 : undefined, snippet: i >= 0 ? lines[i] : undefined, extractor: 'kubernetes' } };
        });
        workloads.push({ id, ns, labels: pod?.metadata?.labels ?? {}, env, secrets, kind });
      } else if (d.kind === 'Service') {
        services.push({ name, ns, selector: d.spec?.selector ?? {}, ports: (d.spec?.ports ?? []).map((p: any) => String(p.name ?? p.port)), type: d.spec?.type, ev: evFor(name) });
      } else if (d.kind === 'Ingress') {
        const backends: string[] = [];
        for (const r of d.spec?.rules ?? []) for (const p of r.http?.paths ?? []) backends.push(p.backend?.service?.name ?? p.backend?.serviceName);
        if (d.spec?.defaultBackend?.service?.name) backends.push(d.spec.defaultBackend.service.name);
        routes.push({ label: name, hosts: (d.spec?.rules ?? []).map((r: any) => r.host).filter((h: any) => h && !/\.svc(\.cluster\.local)?$|\.local$/.test(h)), backends: backends.filter(Boolean), ns, ev: evFor(name), tech: 'Ingress' });
      } else if (d.kind === 'HTTPRoute' || d.kind === 'GRPCRoute') {
        const backends: string[] = [];
        for (const r of d.spec?.rules ?? []) for (const br of r.backendRefs ?? []) backends.push(br.name);
        routes.push({ label: name, hosts: d.spec?.hostnames ?? [], backends, ns, ev: evFor(name), tech: 'Gateway API' });
      } else if (d.kind === 'VirtualService') {
        const backends: string[] = [];
        for (const h of d.spec?.http ?? []) for (const r of h.route ?? []) if (r.destination?.host) backends.push(String(r.destination.host).split('.')[0]);
        const hosts = (d.spec?.hosts ?? []).filter((h: string) => h.includes('.') && !/\.svc(\.cluster\.local)?$|\.local$|\.internal$/.test(h));
        if (hosts.length || (d.spec?.gateways ?? []).length) routes.push({ label: name, hosts, backends, ns, ev: evFor(name), tech: 'Istio VirtualService' });
      }
    }
  }

  // chart dependencies (bitnami/postgresql, redis): data the chart's workloads reach as <release>-<alias>
  for (const c of charts) for (const dep of c.deps) {
    const t = matchImage(dep.name); if (!t) continue;
    const id = 'c:' + slug(`${c.name}-${dep.alias}`);
    const g = b.group({ id: 'k8s:' + slug(c.name), label: `Kubernetes · ${c.name}`, platform: 'Kubernetes' });
    b.node({ id, label: `${t.label} · ${dep.alias}`, kind: t.kind, tech: t.tech, platform: 'Kubernetes', group: g, confidence: .9, evidence: dep.ev, meta: { helmDependency: dep.name } }, STRENGTH.config);
    workloads.push({ id, ns: c.name, labels: {}, env: [], secrets: [], kind: t.kind });
    // env set through helpers (_helpers.tpl) hides who uses it: then every app workload in the chart is assumed to
    const users = dep.usedBy.length ? dep.usedBy.map(u => 'c:' + slug(u)) : workloads.filter(w => w.ns === c.name && w.id !== id && (w.kind === 'service' || w.kind === 'worker')).map(w => w.id);
    for (const u of users) b.edge({ from: u, to: id, kind: edgeKindFor(t.kind), label: dep.usedBy.length ? undefined : 'chart dependency', confidence: dep.usedBy.length ? .75 : .6, evidence: dep.ev });
  }

  // Service name -> workload id (selector match)
  const svcTarget = new Map<string, string>();
  const svcProto = new Map<string, string>();
  for (const s of services) {
    const sel = Object.entries(s.selector);
    const w = workloads.find(w => w.ns === s.ns && sel.length && sel.every(([k, v]) => w.labels[k] === v)) ?? workloads.find(w => w.id === 'c:' + slug(s.name));
    if (w) {
      svcTarget.set(s.name, w.id);
      if (s.ports.some(p => /grpc/i.test(p))) svcProto.set(s.name, 'grpc');
      if (s.type === 'LoadBalancer' || s.type === 'NodePort') {
        const id = 'edge:lb:' + slug(s.name);
        b.node({ id, label: `Load balancer · ${s.name}`, kind: 'edge', tech: `Service (${s.type})`, platform: 'Kubernetes', group: 'k8s:' + slug(s.ns), confidence: .95, evidence: s.ev }, STRENGTH.config);
        b.edge({ from: id, to: w.id, kind: 'sync', protocol: 'tcp', confidence: .95, evidence: s.ev });
      }
    }
  }
  const target = (host: string) => svcTarget.get(host) ?? (workloads.some(w => w.id === 'c:' + slug(host)) ? 'c:' + slug(host) : undefined);
  for (const w of workloads) for (const e of w.env) for (const r of hostRefs(e.v, e.k)) {
    const to = target(r.host); if (!to || to === w.id) continue;
    const toKind = workloads.find(x => x.id === to)?.kind;
    b.edge({ from: w.id, to, kind: edgeKindFor(toKind), protocol: r.scheme ?? svcProto.get(r.host) ?? (toKind && DATA_KINDS.has(toKind) ? undefined : 'tcp'), confidence: .9, evidence: e.ev });
  }
  // a secret named after a database (service bindings) means the workload connects to it
  for (const w of workloads) for (const s of w.secrets) {
    const to = target(s.name); const toKind = workloads.find(x => x.id === to)?.kind;
    if (to && to !== w.id && toKind && DATA_KINDS.has(toKind)) b.edge({ from: w.id, to, kind: 'data', label: 'credentials from a shared secret', confidence: .7, evidence: s.ev });
  }
  for (const r of routes) {
    const id = 'edge:' + (r.hosts[0] ?? `${r.tech}-${r.label}`).toLowerCase().replace(/[^a-z0-9.\-]/g, '-');
    for (const h of r.hosts) if (h && !h.startsWith('*')) ctx.ownDomains.add(h);
    b.node({ id, label: r.hosts[0] ?? `${r.tech} · ${r.label}`, kind: 'edge', tech: r.tech, platform: 'Kubernetes', group: 'k8s:' + slug(r.ns), confidence: .95, evidence: r.ev }, STRENGTH.config);
    for (const be of r.backends) { const to = target(be); if (to) b.edge({ from: id, to, kind: 'sync', protocol: 'https', confidence: .95, evidence: r.ev }); }
  }
}
