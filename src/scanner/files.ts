// Repo file access: one walk, ignore the usual junk, read lazily, never load huge or binary files.
import fg from 'fast-glob';
import { readFile, lstat, realpath, access } from 'node:fs/promises';
import path from 'node:path';

export const IGNORE = [
  '**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/out/**', '**/.next/**', '**/.expo/**',
  '**/.turbo/**', '**/.cache/**', '**/coverage/**', '**/vendor/**', '**/Pods/**', '**/target/**', '**/.venv/**',
  '**/venv/**', '**/__pycache__/**', '**/.terraform/**', '**/ios/build/**', '**/android/build/**', '**/android/app/build/**',
  '**/*.min.js', '**/*.map', '**/*.lock', '**/package-lock.json', '**/pnpm-lock.yaml', '**/yarn.lock',
  '**/_build/**', '**/third_party/**', '**/third-party/**', '**/3rdparty/**', '**/cmake-build-*/**', '**/cdk.out/**',
  '**/.stackscape/**', '**/stackscape*.html', '**/.archviz*', '**/archviz*.html',
];
export const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.rb', '.java', '.kt', '.cs', '.php', '.swift', '.ex', '.exs',
  '.scala', '.sc', '.clj', '.cljs', '.cljc', '.dart', '.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp']);
// hidden folders (.devcontainer, .vscode, .idea) are tooling, except CI config in .github
const HIDDEN_DIR = /(^|\/)\.(?!github\/)[^/]+\//;
const MAX_BYTES = 768 * 1024;

export class RepoFS {
  files: string[] = [];
  private allowed = new Set<string>();
  private cache = new Map<string, string[] | null>();
  constructor(public root: string) {}

  async walk() {
    this.root = await realpath(this.root);
    await access(this.root, 4);
    this.files = (await fg('**/*', { cwd: this.root, ignore: IGNORE, dot: true, onlyFiles: true, followSymbolicLinks: false, suppressErrors: true }))
      .filter(f => !HIDDEN_DIR.test(f) && !/(^|\/)(?:\.env(?:\.(?!(?:example|sample|template|defaults|dist|local\.example)$).*)?|secrets?\.(?:xcconfig|json|ya?ml))$/i.test(f))
      .sort();
    // Elixir keeps fetched dependency source in deps/ next to mix.exs
    const mixDeps = this.files.filter(f => /(^|\/)mix\.exs$/.test(f)).map(f => f.replace(/mix\.exs$/, 'deps/'));
    if (mixDeps.length) this.files = this.files.filter(f => !mixDeps.some(d => f.startsWith(d)));
    this.allowed = new Set(this.files);
    this.cache.clear();
    return this;
  }

  named(re: RegExp) { return this.files.filter(f => re.test(path.posix.basename(f))); }
  under(dir: string) { return dir ? this.files.filter(f => f.startsWith(dir + '/')) : this.files; }

  async lines(rel: string, keep = true): Promise<string[]> {
    if (!this.allowed.has(rel)) return [];
    if (this.cache.has(rel)) return this.cache.get(rel) ?? [];
    let out: string[] | null = null;
    try {
      const abs = path.join(this.root, rel);
      const st = await lstat(abs);
      if (st.isFile() && st.size <= MAX_BYTES && path.relative(this.root, await realpath(abs)) === path.normalize(rel)) {
        const buf = await readFile(abs);
        if (!buf.subarray(0, 4096).includes(0)) out = buf.toString('utf8').split(/\r?\n/);
      }
    } catch { /* unreadable */ }
    if (keep) this.cache.set(rel, out);
    return out ?? [];
  }
  async text(rel: string) { return (await this.lines(rel)).join('\n'); }

  /** 1-based line of the first match, for evidence. */
  async lineOf(rel: string, needle: string | RegExp): Promise<{ line?: number; snippet?: string }> {
    const ls = await this.lines(rel);
    const i = ls.findIndex(l => typeof needle === 'string' ? l.includes(needle) : needle.test(l));
    return i >= 0 ? { line: i + 1, snippet: ls[i] } : {};
  }
}

export async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const x = items[i++]; await fn(x); }
  }));
}

export function stripJsonComments(s: string) {
  return s.replace(/("(?:[^"\\]|\\.)*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m, str) => str ?? '').replace(/,(\s*[}\]])/g, '$1');
}
