import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Keep attribution with each standalone artifact, including the embedded fonts.
export function notices(inputs) {
  const packages = new Set();
  for (const file of inputs) {
    const match = file.split('node_modules/').pop().match(/^(@[^/]+\/)?[^/]+/);
    if (file.includes('node_modules/') && match) packages.add(match[0]);
  }
  return [...packages].sort().map(name => {
    const dir = join('node_modules', name);
    const file = readdirSync(dir).find(f => /^licen[sc]e(\..*)?$/i.test(f));
    if (file) return name + '\n' + readFileSync(join(dir, file), 'utf8').trim();
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json')));
    return [name, pkg.author, pkg.license].join('\n');
  }).join('\n\n');
}
