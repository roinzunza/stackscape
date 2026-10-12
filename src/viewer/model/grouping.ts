// How components are grouped into islands. The map, outline, tabs, pipes, folding and Inspector all key off this id.
//   service   each backend with the stores only it uses; stores used by several backends get a shared group
//   platform  where things run, as the scanner found it
//   folder    repo folders, at the depth that gives a readable number of groups
// Clients, edge/DNS, CI/CD and third-party category shelves keep their own groups in every mode.
import type { ArchGraph, ArchNode, NodeKind } from '../../shared/graph.ts';

export type GroupBy = 'service' | 'platform' | 'folder';
export const GROUP_BY: GroupBy[] = ['service', 'platform', 'folder'];
export const GROUP_BY_LABEL: Record<GroupBy, string> = { service: 'Service', platform: 'Platform', folder: 'Folder' };

export type Category = 'payments' | 'auth' | 'messaging' | 'monitoring' | 'ai' | 'data';
export const CATEGORY_LABEL: Record<Category, string> = { payments: 'Payments', auth: 'Auth', messaging: 'Messaging', monitoring: 'Monitoring', ai: 'AI', data: 'Data & APIs' };
export const CATEGORY_ORDER: Category[] = ['auth', 'payments', 'messaging', 'monitoring', 'ai', 'data'];
const CATEGORY_RE: [Category, RegExp][] = [
  ['payments', /stripe|revenuecat|paddle|braintree|paypal|adyen|lemon ?squeezy|chargebee|recurly|square|checkout\.com|mollie/],
  ['auth', /sign[- ]?in|signin|auth0|clerk|cognito|okta|oauth|\blogin\b|firebase auth|supabase auth|workos|stytch|magic\.link/],
  ['messaging', /resend|sendgrid|twilio|trumpia|expo[- ]?push|onesignal|mailgun|postmark|mailchimp|\bses\b|pusher|\bfcm\b|\bapns\b|\bsms\b|vonage|slack|discord/],
  ['monitoring', /sentry|datadog|posthog|mixpanel|amplitude|segment|new ?relic|bugsnag|logrocket|honeycomb|rollbar|grafana|logtail|axiom/],
  ['ai', /openai|anthropic|claude|gemini|mistral|cohere|replicate|hugging ?face|groq|perplexity/],
];
export function categoryOf(n: { id: string; label: string; tech?: string }): Category {
  const t = `${n.id} ${n.label} ${n.tech ?? ''}`.toLowerCase();
  return CATEGORY_RE.find(([, re]) => re.test(t))?.[0] ?? 'data';
}
export const THIRD_PARTY = 'third-party';

/** Decides a group's glyph, color and whether it's a shelf. */
export type GroupRole = 'clients' | 'edge' | 'service' | 'shared' | 'platform' | 'folder' | 'thirdparty' | 'ci';
export interface GroupMeta { id: string; label: string; role: GroupRole; platform?: string; category?: Category; title?: string }
export interface Grouping {
  /** `effective` is platform when service/folder grouping falls back. */
  mode: GroupBy; effective: GroupBy;
  of: Map<string, string>;               // node id -> group id
  meta: Map<string, GroupMeta>;
}

const COMPUTE: NodeKind[] = ['service', 'worker', 'function'];
const STORES: NodeKind[] = ['database', 'cache', 'queue', 'storage'];
/** Above this many service groups, fall back to the scanner's platform groups. */
export const MAX_SERVICE_GROUPS = 24;
/** Folder mode uses the deepest level with at most this many groups. */
export const MAX_FOLDER_GROUPS = 16;

const cache = new WeakMap<ArchGraph, Map<GroupBy, Grouping>>();
/** Cached per graph and mode. */
export function assignGroups(g: ArchGraph, mode: GroupBy): Grouping {
  const hit = cache.get(g)?.get(mode); if (hit) return hit;
  let out = mode === 'platform' ? byPlatform(g) : mode === 'service' ? byService(g) : byFolder(g);
  if (!out) out = { ...byPlatform(g), mode };
  (cache.get(g) ?? cache.set(g, new Map()).get(g)!).set(mode, out);
  return out;
}

/** Groups every mode shares. */
function common(g: ArchGraph) {
  const meta = new Map<string, GroupMeta>(), of = new Map<string, string>();
  const ext = g.nodes.filter(n => n.kind === 'external');
  const split = ext.length > 4;
  const put = (n: ArchNode, m: GroupMeta) => { of.set(n.id, m.id); if (!meta.has(m.id)) meta.set(m.id, m); };
  const scannerLabel = new Map(g.groups.map(x => [x.id, x.label]));
  for (const n of g.nodes) {
    if (n.kind === 'external') {
      if (split) { const c = categoryOf(n); put(n, { id: `${THIRD_PARTY}:${c}`, label: CATEGORY_LABEL[c], role: 'thirdparty', category: c }); }
      else put(n, { id: THIRD_PARTY, label: scannerLabel.get(THIRD_PARTY) ?? 'Third-party services', role: 'thirdparty' });
    } else if (n.kind === 'client') put(n, { id: 'clients', label: 'Clients', role: 'clients' });
    else if (n.kind === 'edge') put(n, { id: 'edge', label: scannerLabel.get('edge') ?? 'Edge & DNS', role: 'edge' });
    else if (n.kind === 'pipeline') put(n, { id: 'ci', label: 'CI/CD', role: 'ci' });
  }
  return { meta, of };
}

/** The scanner's groups (third parties split into category shelves when more than 4). */
function byPlatform(g: ArchGraph): Grouping {
  const meta = new Map<string, GroupMeta>(), of = new Map<string, string>();
  const scanner = new Map(g.groups.map(x => [x.id, x]));
  const ext = g.nodes.filter(n => n.group === THIRD_PARTY).length > 4;
  for (const n of g.nodes) {
    const gid = n.group ?? 'app', sg = scanner.get(gid);
    if (ext && gid === THIRD_PARTY) {
      const c = categoryOf(n), id = `${THIRD_PARTY}:${c}`; of.set(n.id, id);
      if (!meta.has(id)) meta.set(id, { id, label: CATEGORY_LABEL[c], role: 'thirdparty', category: c });
      continue;
    }
    of.set(n.id, gid);
    if (!meta.has(gid)) {
      const role: GroupRole = n.kind === 'external' ? 'thirdparty' : gid === 'clients' ? 'clients' : gid === 'edge' ? 'edge' : 'platform';
      meta.set(gid, { id: gid, label: sg?.label ?? gid, role, platform: sg?.platform || undefined });
    }
  }
  return { mode: 'platform', effective: 'platform', of, meta };
}

/** Data store id -> backends that touch it (any edge except deploy). */
function storeUsers(g: ArchGraph) {
  const byId = new Map(g.nodes.map(n => [n.id, n]));
  const users = new Map<string, Set<string>>();
  for (const e of g.edges) {
    if (e.kind === 'deploy') continue;
    const a = byId.get(e.from), b = byId.get(e.to); if (!a || !b) continue;
    for (const [u, s] of [[a, b], [b, a]] as const) if (COMPUTE.includes(u.kind) && STORES.includes(s.kind)) (users.get(s.id) ?? users.set(s.id, new Set()).get(s.id)!).add(u.id);
  }
  return users;
}
const names = (ids: string[], g: ArchGraph) => { const l = ids.map(id => g.nodes.find(n => n.id === id)?.label ?? id); return l.length <= 2 ? l.join(' & ') : `${l.length} services`; };

function byService(g: ArchGraph): Grouping | null {
  const { meta, of } = common(g);
  const users = storeUsers(g), plat = byPlatform(g);
  const units = g.nodes.filter(n => COMPUTE.includes(n.kind));
  for (const u of units) { const id = 'svc:' + u.id; of.set(u.id, id); meta.set(id, { id, label: u.label, role: 'service', platform: u.platform }); }
  for (const s of g.nodes.filter(n => STORES.includes(n.kind))) {
    const us = [...(users.get(s.id) ?? [])].sort();
    if (us.length === 1) { of.set(s.id, 'svc:' + us[0]); continue; }
    if (us.length > 1) {
      const id = 'shared:' + us.join('+'); of.set(s.id, id);
      if (!meta.has(id)) meta.set(id, { id, label: `Shared by ${names(us, g)}`, role: 'shared', platform: s.platform });
      continue;
    }
    // a store no backend touches stays in its scanner group
    const pid = plat.of.get(s.id)!; of.set(s.id, pid); if (!meta.has(pid)) meta.set(pid, plat.meta.get(pid)!);
  }
  for (const n of g.nodes) if (!of.has(n.id)) { const pid = plat.of.get(n.id)!; of.set(n.id, pid); if (!meta.has(pid)) meta.set(pid, plat.meta.get(pid)!); }
  const serviceGroups = [...meta.values()].filter(m => m.role === 'service' || m.role === 'shared').length;
  if (serviceGroups > MAX_SERVICE_GROUPS) return null;
  return { mode: 'service', effective: 'service', of, meta };
}

function folderOf(n: ArchNode): string[] | null {
  const dir = n.dir && n.dir !== '.' ? n.dir : n.evidence[0]?.file.split('/').slice(0, -1).join('/');
  return dir ? dir.split('/').filter(Boolean) : null;
}
/** Deepest folder level with a readable group count; null (use platform) when one folder dominates a big repo. */
function byFolder(g: ArchGraph): Grouping | null {
  const { meta, of } = common(g);
  const code = g.nodes.filter(n => !of.has(n.id) && !STORES.includes(n.kind));
  const paths = new Map(code.map(n => [n.id, folderOf(n)]));
  const keyAt = (d: number, p: string[] | null) => (p && p.length ? p.slice(0, d).join('/') : '');
  let depth = 1;
  const count = (d: number) => new Set(code.map(n => keyAt(d, paths.get(n.id)!))).size;
  // go deeper while there are too few groups or deeper only renames (nothing splits), until the count gets unreadable
  while (depth < 6 && count(depth + 1) <= MAX_FOLDER_GROUPS && (count(depth) < 3 || count(depth + 1) === count(depth))) depth++;
  const sizes = new Map<string, number>(); for (const n of code) { const k = keyAt(depth, paths.get(n.id)!); sizes.set(k, (sizes.get(k) ?? 0) + 1); }
  if (code.length > 60 && Math.max(...sizes.values()) > code.length * 0.6) return null;
  const put = (id: string, label: string, title?: string) => { if (!meta.has(id)) meta.set(id, { id, label, role: 'folder', title }); return id; };
  for (const n of code) {
    const key = keyAt(depth, paths.get(n.id)!);
    of.set(n.id, key ? put('dir:' + key, key.split('/').slice(-2).join('/') + '/', key + '/') : put('dir:', 'Repo root'));
  }
  // stores join their users' folder (shared ones get a shared group)
  const users = storeUsers(g);
  for (const s of g.nodes.filter(n => STORES.includes(n.kind))) {
    const fs = [...new Set([...(users.get(s.id) ?? [])].map(u => of.get(u)!))].sort();
    if (fs.length === 1) of.set(s.id, fs[0]);
    else if (fs.length > 1) { const id = 'shared:' + fs.join('+'); of.set(s.id, id); if (!meta.has(id)) meta.set(id, { id, label: 'Shared data', role: 'shared' }); }
    else { const p = folderOf(s); of.set(s.id, p ? put('dir:' + keyAt(depth, p), keyAt(depth, p).split('/').slice(-2).join('/') + '/', keyAt(depth, p) + '/') : put('data', 'Data', undefined)); }
  }
  return { mode: 'folder', effective: 'folder', of, meta };
}
