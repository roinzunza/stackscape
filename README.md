# stackscape

[![npm version](https://img.shields.io/npm/v/stackscape)](https://www.npmjs.com/package/stackscape)
[![CI](https://github.com/roinzunza/stackscape/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/roinzunza/stackscape/actions/workflows/ci.yml)
[![Coverage](https://codecov.io/gh/roinzunza/stackscape/branch/main/graph/badge.svg)](https://codecov.io/gh/roinzunza/stackscape)
[![License](https://img.shields.io/npm/l/stackscape)](LICENSE)

See your architecture. Follow your data. Understand your system.

Stackscape turns source code, package manifests and deployment config into a searchable 3D or 2D architecture map. Trace a request from an app to its backend, see which services share a database, and inspect the files and lines behind a connection.

![stackscape running in a terminal, then the map it opens: searching for a component, the file and line behind each connection, dark mode and 2D](docs/demo.gif)

## Quick start

Run this inside a project with Node.js 20 or newer. Git is optional for evidence links.

```bash
npx stackscape
```

The map opens in your browser. Click a component to inspect its dependencies or use **Trace from here** to follow a path. To install the command globally, run `npm install -g stackscape`.

## Flow Explorer

Run `npx stackscape --flows` or choose **Flows** on a map with entry points. Choose a route, consumer or job above the canvas and press **Play** below it. Packets move along discovered connections with previews for SQL, HTTP, cache operations, messages and field mappings. Select a packet to pause and expand its card. **Branches** picks a path, **Follow** controls the camera, and **Inspect** opens the optional sidebar with evidence, a sequence diagram and JSON or Mermaid export.

To try the included example from a checkout, run `npm run build` and then `node dist/stackscape.mjs test/fixtures/flows --flows`. Choose **POST /orders** to see concurrent database and cache operations, or **GET /relay** to follow a service call.

Static playback illustrates possible paths. Its order and speed do not measure execution. **Simulated** examples use declared primitive fields. **Observed** spans come only from an explicitly imported trace or local receiver. Unknown payloads stay unknown.

Open **Lab** to edit synthetic request fields, follow their possible uses, simulate a failed transfer or inspect recorded span metrics. Double-click a service to explore its entries and source evidence. **Ask** highlights matching components and compares saved architecture scans locally.

Execution discovery covers selected JavaScript, TypeScript and Python patterns, plus [literal routes in seven more languages](docs/flows.md). The [Flow Explorer guide](docs/flows.md) covers branch semantics, local traces, privacy, detector extensions and limits.

## CLI

| Command | Result |
|---|---|
| `stackscape [scan] [dir]` | Scan a directory, defaulting to the current one |
| `stackscape render graph.json` | Rebuild a map from a saved scan |
| `stackscape diff before.json after.json` | Print a Markdown summary of architecture changes |

| Option | Purpose |
|---|---|
| `-o, --out <file>` | Save a standalone HTML map at a specific path |
| `--flows` | Open Flow Explorer |
| `--replay trace.json` | Import OTLP JSON metadata into the output map |
| `--live` | Serve the viewer and receive OTLP HTTP JSON on 127.0.0.1 port 4318 |
| `--retention <count>` | Retain 1–5000 spans for live or replay, default 500 |
| `--json <file>` | Save graph data alongside the map |
| `--no-open` | Skip launching the browser, automatic in CI |
| `--name <name>` | Override the scanned folder's title |
| `--repo-url <url>`, `--ref <ref>` | Override the Git web URL and branch or commit for evidence |
| `--look <look>` | Choose `clay` (default), `minimal` or `bauhaus` |
| `-q, --quiet` | Print only the map path for scan or render |
| `-h, --help`, `-v, --version` | Show usage or version |

Compare two checkouts and recreate a map later without rescanning.

```bash
stackscape ../base --no-open -o base.html --json before.json
stackscape . --no-open -o architecture.html --json after.json
stackscape diff before.json after.json > changes.md
stackscape render after.json --look minimal -o review.html
```

## What it finds

- **Apps and services** from JavaScript and TypeScript, Python, Go, Java and Kotlin, Rust, Ruby, PHP, C#, Elixir, Scala, Clojure, Dart, C and C++, iOS and Android. Frameworks include Express, Next.js, React, FastAPI, Django, Rails, Spring Boot and Flutter.
- **Connections** from dependencies, environment variable names, URLs, routes and config references. Examples include PostgreSQL, Redis, Kafka, S3, Stripe and incoming webhooks.
- **Deployment** from Dockerfiles, Compose, Kubernetes, Helm, Terraform, CloudFormation, CDK, Pulumi, GitHub Actions, Railway, Cloudflare, Vercel and Fly.io.

Static analysis can miss runtime URLs, generated resources and dashboard-only configuration. Dashed connections are inferences. Inspect their evidence before relying on them. See [supported stacks and limits](docs/supported.md).

## Privacy and local files

The default scanner runs locally without telemetry, a server or cloud inference. Only `--live` starts a receiver. Local processes can read the live map and send spans. Stop it with Ctrl-C. Replay embeds filtered trace metadata in HTML and any requested JSON. The map includes the viewer and fonts. Installing with npm or npx can contact the registry. Opening an evidence link visits the repository host.

**Treat HTML, JSON and diffs as private.** They can contain paths, hostnames, repository URLs and source snippets. Masking is best effort. Review outputs before sharing. Without `-o`, the map remains in a unique temporary directory so the browser can reopen it. Delete it when finished.

This source revision accepts the former `--ai` flag for compatibility and skips remote analysis. Older releases may send data when that flag is supplied.

## Troubleshooting

- **Nothing to map** — scan the project root with its manifests and deploy files. Empty scans warn and exit successfully. Invalid arguments, unreadable inputs and failed writes exit with code 1.
- **Browser didn't open** — use `--no-open -o map.html` and open the file in a WebGL-capable browser.
- **Missing evidence links** — set `--repo-url https://github.com/owner/repo --ref main`. Omit credentials and query strings.

[Usage and CI](docs/usage.md) · [How it works](docs/how-it-works.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
