import { notices } from "./notices.mjs";
import { appendFile, chmod } from 'node:fs/promises';
import { build } from 'esbuild';

const outfile = 'dist/stackscape.mjs';
const { metafile } = await build({
  metafile: true,
  entryPoints: ['src/cli.ts'], outfile, bundle: true, minify: true,
  platform: 'node', format: 'esm', target: 'node20',
  banner: { js: `#!/usr/bin/env node
import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);` },
});
const licenses = notices(Object.keys(metafile.inputs)).replaceAll('*/', '* /');
await appendFile(outfile, `\n/*!\n${licenses}\n*/\n`);
await chmod(outfile, 0o755);
