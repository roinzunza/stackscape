// Run with node --import tsx scripts/bench-flows.mjs
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scan } from '../src/scanner/scan.ts';
import { DiscoveryCache } from '../src/scanner/execution.ts';
import { SystemGraph, systemData } from '../src/shared/system.ts';
import { explore } from '../src/shared/flow.ts';

const root = await mkdtemp(join(tmpdir(), 'stackscape-bench-'));
try {
  for (let i = 0; i < 20; i++) {
    const dir = join(root, 'api-' + i);
    await mkdir(dir);
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'api-' + i, dependencies: { express: '5', pg: '8', redis: '4' } })
    );
    for (let j = 0; j < 25; j++)
      await writeFile(
        join(dir, j + '.ts'),
        `
      interface RequestBody { id: number; active: boolean }
      app.post('/items/${j}', async (input: RequestBody) => {
        if (input.active) await Promise.all([db.query('SELECT id FROM items WHERE id=$1',[input.id]), redis.get(input.id)]);
        return { itemId: input.id };
      });
    `
      );
  }
  const cache = new DiscoveryCache();
  for (const mode of ['default', 'populate', 'reuse']) {
    const { graph } = await scan(root, mode === 'default' ? {} : { cache });
    const start = performance.now();
    const g = new SystemGraph(systemData(graph));
    const indexed = performance.now();
    const entries = g.data.nodes.filter((n) => n.entry);
    for (const e of entries) explore(g, e.id);
    console.log(mode, {
      files: graph.stats.files,
      ms: graph.stats.ms,
      hits: cache.hits,
      nodes: g.nodes.size,
      edges: g.data.edges.length,
      indexMs: Math.round(indexed - start),
      flows: entries.length,
      exploreMs: Math.round(performance.now() - indexed),
      bytes: Buffer.byteLength(JSON.stringify(graph)),
    });
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
