# Contributing

## Run it from source

```bash
git clone https://github.com/roinzunza/stackscape.git && cd stackscape
npm ci                    # also builds dist/viewer.html and dist/stackscape.mjs
npm start -- ~/code/x     # run the CLI from source
npm run dev -- ~/code/x   # live viewer: viewer edits hot-reload, scanner edits re-scan
npm run typecheck
npm link                  # optional: use your local copy as `stackscape`
```

Try a large system:

```bash
npx tsx scripts/synth.ts 3000 big.json && npm start -- render big.json
node scripts/shoot.mjs "http://127.0.0.1:5199" out.png --measure 3000   # screenshot plus frame time
```

To re-record the README GIF (`docs/demo.gif`) after changing the viewer, run `npm run gif`. It plays `scripts/readme-gif/promo.tsx` (React and Motion) around the real map of a sample graph and encodes the result.

## Layout

```
src/cli.ts            the stackscape command
src/shared/graph.ts   the graph format: nodes, edges, groups, evidence
src/scanner/          units.ts and manifests.ts (code units), extractors/ (deploy config and IaC),
                      resolve.ts (turning clues into connections), catalog.ts, diff.ts
src/viewer/model/     filtering, folding, layout, grouping and findings
src/viewer/scene/     the 3D scene: camera, labels, slabs, components and pipes
src/viewer/state/     the UI store and themes
src/viewer/ui/        top bar, Stack outline, Inspector
scripts/              dev server, screenshot tool, synthetic graph generator
```

## Adding support

- **A library, env var or hostname** for a service: one line in `src/scanner/catalog.ts`.
- **A manifest format:** a parser in `src/scanner/manifests.ts`.
- **A deploy or IaC tool:** an extractor in `src/scanner/extractors/`.

When you add support for something, scan a real public project that uses it and check the map.

## Checks and pull requests

Use a current Node.js 24 installation for development. The CLI supports Node 20+. Stop the loopback development server with Ctrl+C.

```bash
npm run build
npm run lint
npm run typecheck
npm test
npm run coverage
npm pack --dry-run --ignore-scripts
npm run test:pack
```

Coverage includes all source TypeScript and writes `coverage/lcov.info` plus an HTML report. CI sends the main branch report to Codecov using OIDC. Enable the repository in Codecov for the badge.

For scanner changes, add a small synthetic repository under `test/fixtures` or build it in a temporary directory. Check the resulting services, connections and evidence lines. Include a negative case for false positives. Use invented hostnames and credentials. For viewer changes, check a saved graph in both 2D and 3D and attach a screenshot using synthetic data.

The public interface is the CLI and saved graph format. Preserve existing flags, exit codes and support for old graphs. Keep runtime dependencies empty. Report private data leaks via [SECURITY.md](SECURITY.md).

## Releasing

1. Review the changelog, choose a version explicitly and update both package manifests. Run the checks above and `npm audit`. Review the tarball and all platform jobs.
2. Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for `roinzunza/stackscape`, workflow `publish.yml`, environment `npm`. Protect that GitHub environment with required reviewers and restrict release tags. No npm token is needed.
3. With maintainer approval, publish a non-prerelease GitHub release tagged `vX.Y.Z` matching the package version. The workflow builds and installs the tarball, then publishes that tested artifact with provenance after environment approval. Never reuse a version.
4. Check npm provenance and run `npx stackscape@X.Y.Z --version` from a clean directory.
