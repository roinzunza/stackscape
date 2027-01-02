import { Discovery, type DiscoveryCache } from './execution.ts';
// Orchestrates a scan: walk -> discover units -> extractors -> source signals -> resolve -> graph.
import path from 'node:path';
import type { ArchGraph } from '../shared/graph.ts';
import { GraphBuilder } from './builder.ts';
import { RepoFS } from './files.ts';
import { platforms } from './extractors/platforms.ts';
import { compose, kubernetes } from './extractors/containers.ts';
import { ci, schemas } from './extractors/infra.ts';
import { cdk, cloudformation, pulumi, terraform } from './extractors/iac.ts';
import { discoverUnits, emitUnits, scanSources, type Ctx } from './units.ts';
import { resolve } from './resolve.ts';

export async function scan(root: string, opts: { cache?: DiscoveryCache; name?: string; url?: string; ref?: string } = {}): Promise<{ graph: ArchGraph; fs: RepoFS }> {
  const t0 = performance.now();
  const fs = await new RepoFS(path.resolve(root)).walk();
  const b = new GraphBuilder();
  const units: Ctx['units'] = [];
  const ctx: Ctx = {
    fs, b, repoName: opts.name ?? path.basename(path.resolve(root)), units, ownDomains: new Set(),
    unitByDir: (d: string) => units.find(u => u.dir === d.replace(/^\.\/?|\/$/g, '')),
    deployTarget: (d: string) => units.find(u => u.dir === d.replace(/^\.\/?|\/$/g, '')),
    sqlEngines: [], pendingLinks: [], pendingDeploys: [], pendingWeb: [],
  };
  await discoverUnits(ctx);
  await platforms(ctx);
  await compose(ctx);
  await kubernetes(ctx);
  await terraform(ctx);
  await cloudformation(ctx);
  await cdk(ctx);
  await pulumi(ctx);
  await schemas(ctx);
  await ci(ctx);
  emitUnits(ctx);
  const discovery = new Discovery(opts.cache);
  await scanSources(ctx, discovery.scan.bind(discovery));
  resolve(ctx);
  const graph = b.finalize({ name: ctx.repoName, url: opts.url, ref: opts.ref }, { files: fs.files.length, ms: Math.round(performance.now() - t0) });
  discovery.finish(graph);
  graph.stats.ms = Math.round(performance.now() - t0);
  return { graph, fs };
}
