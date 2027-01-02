import { defineConfig, type Plugin, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { notices } from './scripts/notices.mjs';
import { appendFileSync, existsSync, readFileSync, renameSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/** Dev only: serves /graph.json from STACKSCAPE_REPO (scans a folder or reads a .json); loading the scanner via Vite makes edits re-scan on reload. */
function devGraph(): Plugin {
  const scanner = resolve('src/scanner');
  let cache: import('./src/scanner/execution.ts').DiscoveryCache | undefined;
  return {
    name: 'stackscape-dev-graph',
    apply: 'serve',
    configureServer(server: ViteDevServer) {
      server.watcher.add(scanner);
      server.watcher.on('change', file => {
        if (file.startsWith(scanner)) { cache = undefined; server.ws.send({ type: 'full-reload' }); }
      });
      server.middlewares.use('/graph.json', async (_req, res) => {
        const target = resolve(process.env.STACKSCAPE_REPO ?? '.');
        try {
          let json: string;
          if (statSync(target).isFile()) json = readFileSync(target, 'utf8');
          else {
            const { scan } = await server.ssrLoadModule(resolve(scanner, 'scan.ts'));
            const { DiscoveryCache } = await server.ssrLoadModule(resolve(scanner, 'execution.ts'));
            cache ??= new DiscoveryCache();
            const t0 = Date.now();
            // git remote + branch like the CLI, so evidence links work in dev too
            const git = (...a: string[]) => { try { return execFileSync('git', ['-C', target, ...a], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return ''; } };
            const remote = git('remote', 'get-url', 'origin'), m = remote.match(/^(?:git@|ssh:\/\/git@)([^:/]+)[:/](.+?)(?:\.git)?$/) ?? remote.match(/^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?$/);
            const ref = git('rev-parse', '--abbrev-ref', 'HEAD');
            const { graph } = await scan(target, { cache, name: process.env.STACKSCAPE_NAME, url: m && /github|gitlab|bitbucket/.test(m[1]) ? `https://${m[1]}/${m[2]}` : undefined, ref: ref && ref !== 'HEAD' ? ref : undefined });
            server.config.logger.info(`  scanned ${target}: ${graph.nodes.length} components, ${graph.edges.length} connections (${Date.now() - t0} ms)`, { timestamp: true });
            json = JSON.stringify(graph);
          }
          res.setHeader('content-type', 'application/json');
          res.setHeader('cache-control', 'no-store');
          res.end(json);
        } catch (e) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e), target }));
        }
      });
    },
  };
}

// Production: one self-contained dist/viewer.html that the CLI fills with graph data.
let licenses = '';
export default defineConfig({
  root: 'src/viewer',
  plugins: [react(), {
    name: 'viewer-notices',
    apply: 'build',
    generateBundle(_, bundle) {
      licenses = notices(Object.values(bundle).flatMap(o => o.type === 'chunk' ? Object.keys(o.modules) : []));
    },
  }, viteSingleFile(), devGraph(), {
    name: 'rename-template',
    apply: 'build',
    closeBundle() {
      if (!existsSync(resolve('dist/index.html'))) return;
      const file = resolve('dist/viewer.html');
      renameSync(resolve('dist/index.html'), file);
      appendFileSync(file, `\n<!--\n${licenses.replaceAll('-->', '-- >')}\n-->\n`);
    },
  }],
  build: { outDir: resolve('dist'), emptyOutDir: false, target: 'es2022', chunkSizeWarningLimit: 4000, reportCompressedSize: false },
  server: { host: '127.0.0.1', cors: false, port: 5199, open: true },
});
