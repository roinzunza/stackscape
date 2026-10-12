// Prisma/ORM schemas and CI/CD pipelines.
import YAML from 'yaml';
import type { Evidence } from '../../shared/graph.ts';
import { STRENGTH } from '../builder.ts';
import type { Ctx } from '../units.ts';

// Prisma / Drizzle schemas: the real SQL engine
export async function schemas(ctx: Ctx) {
  const { fs } = ctx;
  for (const f of fs.named(/\.prisma$/)) {
    const txt = await fs.text(f);
    const provider = txt.match(/datasource\s+\w+\s*\{[^}]*provider\s*=\s*"(\w+)"/)?.[1];
    if (!provider) continue;
    const models = [...txt.matchAll(/^\s*model\s+(\w+)/gm)].map(m => m[1]);
    const { line, snippet } = await fs.lineOf(f, /provider\s*=/);
    ctx.sqlEngines.push({ engine: provider, models, ev: { file: f, line, snippet, extractor: 'prisma' } });
  }
  for (const f of fs.named(/^drizzle\.config\.(ts|js|mjs)$/)) {
    const txt = await fs.text(f);
    const d = txt.match(/(?:dialect|driver)\s*:\s*['"](\w+)['"]/)?.[1]; if (!d) continue;
    const { line, snippet } = await fs.lineOf(f, /dialect|driver/);
    ctx.sqlEngines.push({ engine: d, models: [], ev: { file: f, line, snippet, extractor: 'drizzle' } });
  }
}

const DEPLOY: [RegExp, string][] = [
  [/railway(\/cli)?\s+up|railwayapp\/|bervProject\/railway-deploy/i, 'Railway'], [/wrangler(-action)?|wrangler\s+(deploy|publish)|cloudflare\/pages-action/i, 'Cloudflare'],
  [/vercel(-action)?\b|vercel\s+deploy|amondnet\/vercel/i, 'Vercel'], [/flyctl|superfly\//i, 'Fly.io'], [/\beas\s+(build|submit|update)|expo\/expo-github-action/i, 'EAS'],
  [/kubectl\s+apply|helm\s+(upgrade|install)|skaffold|kustomize\s+build/i, 'Kubernetes'], [/terraform\s+apply|setup-terraform/i, 'Terraform'],
  [/aws-actions\/|sam\s+deploy|cdk\s+deploy|serverless\s+deploy|aws\s+(ecs|lambda|s3)\b/i, 'AWS'],
  [/gcloud\s+(run|app|functions)\s+deploy|google-github-actions\/deploy/i, 'GCP'], [/render\.com\/deploy|render-deploy/i, 'Render'],
];

export async function ci(ctx: Ctx) {
  const { fs, b } = ctx;
  for (const f of fs.files.filter(f => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f))) {
    let wf: any; try { wf = YAML.parse(await fs.text(f)); } catch { continue; }
    const lines = await fs.lines(f);
    for (const job of Object.values<any>(wf?.jobs ?? {})) {
      const wd = job?.defaults?.run?.['working-directory'];
      for (const step of job?.steps ?? []) {
        const text = `${step?.uses ?? ''} ${step?.run ?? ''}`;
        const hit = DEPLOY.find(([re]) => re.test(text)); if (!hit) continue;
        const platform = hit[1];
        const needle = (step?.uses ?? String(step?.run ?? '').split('\n')[0]).trim();
        const i = lines.findIndex(l => needle && l.includes(needle.slice(0, 40)));
        const ev: Evidence = { file: f, line: i >= 0 ? i + 1 : undefined, snippet: i >= 0 ? lines[i] : undefined, extractor: 'ci' };
        const ci = b.node({ id: 'ci:github-actions', label: 'GitHub Actions', kind: 'pipeline', tech: 'GitHub Actions', group: b.group({ id: 'ci', label: 'CI / CD' }), confidence: .95, evidence: ev }, STRENGTH.config);
        const dir = (step?.['working-directory'] ?? wd ?? String(step?.run ?? '').match(/cd\s+([\w./-]+)/)?.[1])?.replace(/^\.\/|\/$/g, '');
        ctx.pendingDeploys.push({ from: ci, platform, dir, ev });
      }
    }
  }
}
