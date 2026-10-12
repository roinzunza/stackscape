# Contributing

## Run it from source

```bash
git clone https://github.com/roinzunza/stackscape.git && cd stackscape
npm install               # also builds dist/viewer.html and dist/stackscape.mjs
npm start -- ~/code/x     # run the CLI from source
npm run dev -- ~/code/x   # live viewer: viewer edits hot-reload, scanner edits re-scan
npm run typecheck
npm link                  # optional: use your local copy as `stackscape`
```

Try a large system:

```bash
npx tsx scripts/synth.ts 3000 big.json && npm start -- render big.json
node scripts/shoot.mjs "http://localhost:5199" out.png --measure 3000   # screenshot plus frame time
```

To re-record the README GIF (`docs/demo.gif`) after changing the viewer, run `npm run gif`. It plays `scripts/readme-gif/promo.tsx` (React and Motion) around the real map of a sample graph and encodes the result.

## Layout

```
src/cli.ts            the stackscape command
src/shared/graph.ts   the graph format: nodes, edges, groups, evidence
src/scanner/          units.ts and manifests.ts (code units), extractors/ (deploy config and IaC),
                      resolve.ts (turning clues into connections), catalog.ts, llm.ts (--ai), diff.ts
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

## Releasing

To publish to npm so people can run `npx stackscape`:

```bash
npm login
npm publish   # builds and type-checks first
```

The Minimal and Bauhaus looks are in the viewer but hidden. Open a map with `?look=minimal` or `?look=bauhaus` to try them.
