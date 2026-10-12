// One parser per manifest type: each fills in a unit's dependencies, name and language.
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import YAML from 'yaml';
import type { Evidence } from '../shared/graph.ts';
import type { RepoFS } from './files.ts';
import type { Unit } from './units.ts';

export interface ManifestState {
  u: Unit;
  devDeps: Set<string>;
  hasStart: boolean;
  isWorkspaceRoot: boolean;
  docker?: { expose?: string; from?: string };
  named(n: string): void;
}
interface Env { fs: RepoFS; gradleLibs: Map<string, string> }
type Parser = (f: string, s: ManifestState, env: Env) => Promise<void>;

export const ev = (file: string, line: number | undefined, snippet: string | undefined, extractor: string): Evidence =>
  ({ file, line, snippet, extractor });
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

async function depLine(fs: RepoFS, file: string, name: string) {
  const { line, snippet } = await fs.lineOf(file, new RegExp(`["'\\s]${esc(name)}["'\\s=<>~!\\[;@:]|^${esc(name)}\\b`));
  return ev(file, line, snippet, 'manifest');
}
/** Every line matching `re`, as [match, evidence]. */
async function eachLine(fs: RepoFS, f: string, re: RegExp, fn: (m: RegExpMatchArray, e: Evidence) => void) {
  for (const [i, l] of (await fs.lines(f)).entries()) { const m = l.match(re); if (m) fn(m, ev(f, i + 1, l, 'manifest')); }
}

/** Gradle version catalog aliases (libs.spring.boot.web) -> "group:artifact". */
export async function gradleCatalog(fs: RepoFS) {
  const out = new Map<string, string>();
  for (const f of fs.named(/^libs\.versions\.toml$/)) {
    try {
      const libs: Record<string, any> = (parseToml(await fs.text(f)) as any).libraries ?? {};
      for (const [alias, v] of Object.entries(libs)) {
        const coord = typeof v === 'string' ? v : v.module ?? (v.group && v.name ? `${v.group}:${v.name}` : undefined);
        if (coord) out.set(alias.replace(/[-_]/g, '.'), coord.split(':').slice(0, 2).join(':'));
      }
    } catch { /* malformed catalog */ }
  }
  return out;
}

const GRADLE_DEP = /^\s*(?:implementation|api|runtimeOnly|compileOnly|compile|runtime)\s*\(?\s*(?:['"]([\w.-]+:[\w.-]+)|(libs(?:\.[\w]+)+))/;
const ANDROID_APP = /com\.android\.application|plugins\.android\.application/;

const node: Parser = async (f, s, { fs }) => {
  const pj = JSON.parse(await fs.text(f));
  if (pj.name) { s.u.pkgName = pj.name; s.u.name = String(pj.name).replace(/^@[^/]+\//, ''); }
  if (pj.workspaces) s.isWorkspaceRoot = true;
  for (const d of Object.keys(pj.dependencies ?? {})) s.u.deps.set(d, await depLine(fs, f, d));
  for (const d of Object.keys(pj.devDependencies ?? {})) s.devDeps.add(d);
  s.hasStart ||= !!(pj.scripts?.start || pj.scripts?.serve);
  s.u.language ??= 'typescript' in { ...pj.dependencies, ...pj.devDependencies } ? 'TypeScript' : 'JavaScript';
};

const requirements: Parser = async (f, s, { fs }) => {
  for (const l of await fs.lines(f)) {
    const m = l.trim().match(/^([A-Za-z0-9_.\-]+)/);
    if (m && !/^[#-]/.test(l.trim())) s.u.deps.set(m[1].toLowerCase(), await depLine(fs, f, m[1]));
  }
  s.u.language = 'Python';
};

const pyproject: Parser = async (f, s, { fs }) => {
  const t: any = parseToml(await fs.text(f));
  const list: string[] = [...(t.project?.dependencies ?? []), ...Object.keys(t.tool?.poetry?.dependencies ?? {})];
  for (const d of list) { const n = String(d).match(/^([A-Za-z0-9_.\-]+)/)?.[1]; if (n && n !== 'python') s.u.deps.set(n.toLowerCase(), await depLine(fs, f, n)); }
  if (t.project?.name) s.named(t.project.name);
  s.u.language = 'Python';
};

const gomod: Parser = async (f, s, { fs }) => {
  for (const [i, l] of (await fs.lines(f)).entries()) {
    const m = l.match(/^\s*(?:require\s+)?([a-z0-9.\-]+\.[a-z]+\/[^\s]+)\s+v/);
    if (m && !l.includes('// indirect')) s.u.deps.set(m[1], ev(f, i + 1, l, 'manifest'));
    const mod = l.match(/^module\s+(\S+)/); if (mod) s.named(mod[1].split('/').pop()!);
  }
  s.u.language = 'Go';
};

const cargo: Parser = async (f, s, { fs }) => {
  const t: any = parseToml(await fs.text(f));
  const u = s.u;
  for (const [d, spec] of Object.entries<any>(t.dependencies ?? {})) {
    const e = await depLine(fs, f, d);
    u.deps.set(d, e);
    // ORM / driver features reveal the SQL engine (sea-orm "sqlx-postgres", sqlx "postgres", diesel "postgres")
    const feats: string[] = Array.isArray(spec?.features) ? spec.features : [];
    if ((d === 'axum' || d === 'actix-web' || d === 'warp' || d === 'poem') && feats.includes('ws')) u.meta.websocket = true;
    if (d === 'tokio-tungstenite' || d === 'actix-ws') u.meta.websocket = true;
    if (feats.some(x => /postgres/.test(x))) u.deps.set('tokio-postgres', e);
    else if (feats.some(x => /mysql/.test(x))) u.deps.set('mysql', e);
    else if (feats.some(x => /sqlite/.test(x))) u.deps.set('sqlite3', e);
  }
  if (t.package?.name) s.named(t.package.name);
  if (t.workspace && !t.package) { s.isWorkspaceRoot = true; u.meta.workspaceMembers = t.workspace.members ?? []; }
  if (Array.isArray(t.bin)) u.meta.binaries = t.bin.map((b: any) => b.name).filter(Boolean);
  u.language = 'Rust';
};

const xcode: Parser = async (f, s, { fs }) => {
  const txt = await fs.text(f);
  s.u.meta.xcode = f;
  for (const [, url] of txt.matchAll(/repositoryURL\s*=\s*"?([^";]+)"?;/g)) {
    const name = url.replace(/\.git$/, '').split('/').pop()!.toLowerCase();
    s.u.deps.set('spm:' + name, await depLine(fs, f, name));
  }
  const disp = txt.match(/INFOPLIST_KEY_CFBundleDisplayName = "?([^";]+)"?;/g)?.map(x => x.replace(/.*= "?|"?;$/g, ''));
  s.u.name = disp?.find(d => !/widget|extension|collection value/i.test(d)) ?? path.posix.basename(path.posix.dirname(f)).replace(/\.xcodeproj$/, '');
  s.u.language = 'Swift';
};

const gemfile: Parser = async (f, s, { fs }) => {
  await eachLine(fs, f, /^\s*gem\s+['"]([\w-]+)/, (m, e) => s.u.deps.set(m[1], e));
  s.u.language = 'Ruby';
};

const csproj: Parser = async (f, s, { fs }) => {
  if (!s.u.pkgName) s.u.name = path.posix.basename(f).replace(/\.csproj$/, '').toLowerCase();
  await eachLine(fs, f, /<Project\s+Sdk="Microsoft\.NET\.Sdk\.(Web|Worker)"/, (m, e) => s.u.deps.set(m[1] === 'Web' ? 'sdk:web' : 'sdk:worker', e));
  await eachLine(fs, f, /PackageReference\s+Include="([^"]+)"/, (m, e) => s.u.deps.set(m[1], e));
  s.u.language = 'C#';
};

/** Runtime dependencies of a pom.xml as "group:artifact" (test scope, plugins and BOM imports skipped). */
const pom: Parser = async (f, s, { fs }) => {
  const txt = (await fs.text(f)).replace(/<!--[\s\S]*?-->|<dependencyManagement>[\s\S]*?<\/dependencyManagement>|<build>[\s\S]*?<\/build>/g, '');
  for (const [, body] of txt.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const tag = (t: string) => body.match(new RegExp(`<${t}>\\s*([^<\\s]+)\\s*</${t}>`))?.[1];
    const group = tag('groupId'), artifact = tag('artifactId');
    if (!group || !artifact || tag('scope') === 'test') continue;
    const { line, snippet } = await fs.lineOf(f, `<artifactId>${artifact}</artifactId>`);
    s.u.deps.set(`${group}:${artifact}`, ev(f, line, snippet, 'manifest'));
  }
  s.u.language ??= 'Java';
};

const gradle: Parser = async (f, s, { fs, gradleLibs }) => {
  for (const [i, l] of (await fs.lines(f)).entries()) {
    const m = l.match(GRADLE_DEP);
    const key = m?.[1] ?? (m?.[2] && gradleLibs.get(m[2].slice(5)));
    if (key) s.u.deps.set(key, ev(f, i + 1, l, 'manifest'));
    if (ANDROID_APP.test(l)) s.u.meta.android = f;
  }
  if (s.u.meta.android) {
    // app/build.gradle: the project's name lives in the settings file next to the root build
    for (const d of [path.posix.dirname(f), path.posix.dirname(path.posix.dirname(f))]) {
      const settings = fs.files.find(x => /^settings\.gradle(\.kts)?$/.test(path.posix.basename(x)) && path.posix.dirname(x) === d);
      const name = settings && (await fs.text(settings)).match(/rootProject\.name\s*=\s*["']([^"']+)/)?.[1];
      if (name) { s.named(name); break; }
    }
  }
  s.u.language ??= f.endsWith('.kts') ? 'Kotlin' : 'Java';
};

const dockerfile: Parser = async (f, s, { fs }) => {
  const docker: NonNullable<ManifestState['docker']> = {};
  for (const l of await fs.lines(f)) {
    const from = l.match(/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)/i); if (from) docker.from = from[1];
    const exp = l.match(/^\s*EXPOSE\s+(\d+)/i); if (exp) docker.expose = exp[1];
  }
  s.docker = docker;
  s.u.meta.dockerfile = f;
};

const composer: Parser = async (f, s, { fs }) => {
  const cj = JSON.parse(await fs.text(f));
  for (const d of Object.keys(cj.require ?? {})) if (d.includes('/')) s.u.deps.set(d, await depLine(fs, f, d));
  s.u.language = 'PHP';
};

/** Elixir: `{:phoenix, "~> 1.7"}` entries, skipping dev and test only deps. */
const mix: Parser = async (f, s, { fs }) => {
  await eachLine(fs, f, /^\s*\{\s*:([a-z0-9_]+)\s*,/, (m, e) => {
    const only = e.snippet?.match(/only:\s*(\[[^\]]*\]|:\w+)/)?.[1];
    if (!only || only.includes(':prod')) s.u.deps.set('hex:' + m[1], e);
  });
  const app = (await fs.text(f)).match(/\bapp:\s*:([a-z0-9_]+)/)?.[1]; if (app) s.named(app);
  s.u.language = 'Elixir';
};

/** Scala: `"org.http4s" %% "http4s-ember-server" % v`, as "group:artifact" without the Scala version suffix. */
const sbt: Parser = async (f, s, { fs }) => {
  for (const [i, l] of (await fs.lines(f)).entries()) {
    for (const m of l.matchAll(/"([\w.\-]+)"\s*%%?%?\s*"([\w.\-]+)"\s*%\s*[\w."$-]+(\s*%\s*"?(Test|test|it|IntegrationTest)"?)?/g)) {
      if (!m[3]) s.u.deps.set(`${m[1]}:${m[2].replace(/_(2\.1[0-3]|3)$/, '')}`, ev(f, i + 1, l, 'manifest'));
    }
    if (/enablePlugins\([^)]*Play(Scala|Java)/.test(l)) s.u.deps.set('play:framework', ev(f, i + 1, l, 'manifest'));
  }
  const name = (await fs.text(f)).match(/\bname\s*:=\s*"([^"]+)"/)?.[1]; if (name) s.named(name);
  s.u.language = 'Scala';
};

/** Clojure deps.edn / project.clj: `org.postgresql/postgresql` becomes "org.postgresql:postgresql", `ring` becomes "ring:ring". */
const clojure: Parser = async (f, s, { fs }) => {
  const lines = await fs.lines(f);
  const stop = lines.findIndex(l => /:(aliases|profiles)\b/.test(l));
  const re = f.endsWith('.edn') ? /([\w.\-]+(?:\/[\w.\-]+)?)\s+\{\s*:(?:mvn\/version|git\/(?:url|sha|tag)|local\/root)/g : /\[([\w.\-]+(?:\/[\w.\-]+)?)\s+"[^"]+"/g;
  for (const [i, l] of lines.entries()) {
    if (stop >= 0 && i >= stop) break;
    for (const m of l.matchAll(re)) {
      const [g, a] = m[1].includes('/') ? m[1].split('/') : [m[1], m[1]];
      if (g !== 'org.clojure') s.u.deps.set(`${g}:${a}`, ev(f, i + 1, l, 'manifest'));
    }
    const proj = l.match(/^\s*\(defproject\s+([\w.\-/]+)/)?.[1]; if (proj) s.named(proj.split('/').pop()!);
  }
  s.u.language = 'Clojure';
};

/** Dart / Flutter pubspec.yaml. */
const pubspec: Parser = async (f, s, { fs }) => {
  const doc: any = YAML.parse(await fs.text(f)) ?? {};
  const lines = await fs.lines(f);
  for (const [d, spec] of Object.entries<any>(doc.dependencies ?? {})) {
    const i = lines.findIndex(l => new RegExp(`^\\s+${esc(d)}\\s*:`).test(l));
    s.u.deps.set(d === 'flutter' && spec?.sdk === 'flutter' ? 'pub:flutter' : 'pub:' + d, ev(f, i >= 0 ? i + 1 : undefined, i >= 0 ? lines[i] : undefined, 'manifest'));
  }
  if (doc.name) s.named(String(doc.name));
  s.u.language = 'Dart';
};

const cpp = (key: string) => 'cpp:' + key.toLowerCase();
const cmake: Parser = async (f, s, { fs }) => {
  await eachLine(fs, f, /^\s*(?:find_package|pkg_check_modules|FetchContent_Declare)\s*\(\s*(?:\w+\s+(?:REQUIRED\s+)?)?([\w+\-]+)/i, (m, e) => s.u.deps.set(cpp(m[1]), e));
  await eachLine(fs, f, /^\s*target_link_libraries\s*\(\s*\S+\s+(?:PUBLIC|PRIVATE|INTERFACE)?\s*([^)]*)/i, (m, e) => {
    for (const lib of m[1].split(/\s+/)) { const k = lib.split('::').pop(); if (k && /^[\w+\-]+$/.test(k)) s.u.deps.set(cpp(k), e); }
  });
  const name = (await fs.text(f)).match(/^\s*project\s*\(\s*([\w\-]+)/im)?.[1]; if (name) s.named(name);
  s.u.language ??= 'C++';
};
const vcpkg: Parser = async (f, s, { fs }) => {
  const j = JSON.parse(await fs.text(f));
  for (const d of j.dependencies ?? []) { const n = typeof d === 'string' ? d : d?.name; if (n) s.u.deps.set(cpp(n), await depLine(fs, f, n)); }
  if (j.name) s.named(j.name);
  s.u.language ??= 'C++';
};
const conan: Parser = async (f, s, { fs }) => {
  await eachLine(fs, f, /^\s*([\w+\-.]+)\/[\w.\-]+(@|\s*$)/, (m, e) => s.u.deps.set(cpp(m[1]), e));
  await eachLine(fs, f, /requires\s*(?:=|\()\s*["']([\w+\-.]+)\//, (m, e) => s.u.deps.set(cpp(m[1]), e));
  s.u.language ??= 'C++';
};
const meson: Parser = async (f, s, { fs }) => {
  await eachLine(fs, f, /dependency\s*\(\s*['"]([\w+\-.]+)['"]/, (m, e) => s.u.deps.set(cpp(m[1]), e));
  const name = (await fs.text(f)).match(/^\s*project\s*\(\s*['"]([\w\-]+)/m)?.[1]; if (name) s.named(name);
  s.u.language ??= /\blanguage\s*:\s*['"]?c['"]?\b|project\([^)]*'c'\s*\)/.test(await fs.text(f)) ? 'C' : 'C++';
};

const PARSERS: [RegExp, Parser][] = [
  [/^package\.json$/, node], [/^requirements(-[\w]+)?\.txt$/, requirements], [/^pyproject\.toml$/, pyproject], [/^Pipfile$/, async (_f, s) => { s.u.language = 'Python'; }],
  [/^go\.mod$/, gomod], [/^Cargo\.toml$/, cargo], [/^project\.pbxproj$/, xcode], [/^Gemfile$/, gemfile], [/\.csproj$/, csproj],
  [/^pom\.xml$/, pom], [/^build\.gradle(\.kts)?$/, gradle], [/^Dockerfile(\.[\w-]+)?$/, dockerfile], [/^composer\.json$/, composer],
  [/^mix\.exs$/, mix], [/^build\.sbt$/, sbt], [/^(deps\.edn|project\.clj)$/, clojure], [/^pubspec\.yaml$/, pubspec],
  [/^CMakeLists\.txt$/, cmake], [/^vcpkg\.json$/, vcpkg], [/^conanfile\.(txt|py)$/, conan], [/^meson\.build$/, meson],
];

export const isManifest = (file: string) => file.endsWith('.xcodeproj/project.pbxproj') || PARSERS.some(([re]) => re.test(path.posix.basename(file)) && !/^project\.pbxproj$/.test(path.posix.basename(file)));

export async function readManifest(f: string, s: ManifestState, env: Env) {
  const parse = PARSERS.find(([re]) => re.test(path.posix.basename(f)))?.[1];
  try { await parse?.(f, s, env); } catch { /* malformed manifest */ }
}
