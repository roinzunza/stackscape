# Using stackscape

For the timeline, schema examples, exports and optional trace receiver, see [Flow Explorer](flows.md).

## Commands

| Command | What it does |
|---|---|
| `stackscape [dir]` | Map `dir` (the current folder by default) and open it |
| `stackscape -o map.html` | Save the map to a file instead of a temporary one |
| `stackscape --json graph.json` | Also save the raw graph |
| `stackscape diff a.json b.json` | List what was added or removed between two scans, as Markdown |
| `stackscape render graph.json` | Turn a saved graph back into a map |

Options: `-o, --out <file>`, `--json <file>`, `--no-open`, `--name <title>`, `--repo-url <url>` and `--ref <branch>` (read from git automatically, so evidence links open on GitHub), `--look <clay|minimal|bauhaus>`, `-q, --quiet`, `--help`, `--version`.

Without installing, use `npx stackscape` in place of `stackscape`. To update an install, run `npm install -g stackscape` again. To remove it, run `npm uninstall -g stackscape`.

## Reading the map

- **Top bar:** search (`⌘K` or `Ctrl+K`), 3D or 2D, light or dark, and a **View** menu for animation, low-confidence links, which kinds to show, and folding.
- **Stack outline** (left): every group and component with its number of connections.
- **Inspector** (right): what you're looking at and why it's there.

**Groups.** Choose how components are grouped at the top of the outline:

- **Service** puts each backend with the data only it uses. Shared data gets its own group.
- **Platform** groups by where things run: a Railway project, a Kubernetes namespace, an AWS account.
- **Folder** follows your repo's layout.

Third-party services sit on small shelves (Auth, Payments, Messaging, Monitoring, AI, Data & APIs) next to whatever calls them.

**Connections** flow from left to right: apps, then domains, then backends and their data. Between two groups you see one pipe, thicker the more calls it carries. Its color says what the calls are: requests, data access, or webhooks coming in.

**Focus.** Hover or click anything to see its real connections. Everything else fades.

**Findings.** With nothing selected, the Inspector summarizes the system, shows how a request flows through it, and points out things worth knowing, like the component most traffic goes through or connections that were guessed. Click **Show** to highlight one.

**Evidence.** Select a component to see what it depends on, what uses it, and the files and lines that put it on the map. **Trace from here** follows a request from that component. **Copy link** gives you a URL that opens the map on it.

**Shapes:** a cube is a service, stacked discs are a database, a phone is an app, a sphere is a third-party service. A connection marked `?` is inferred, and the map says what the guess was based on.

![The same map in dark mode, with the api component selected](example-dark.png)

## Getting a better map

You don't need to change anything, but these help:

- Commit an `.env.example` with your real variable names.
- Keep deploy and infrastructure config in the repo, not only in dashboards.
- Put base URLs in config or constants rather than building them at runtime.

## Use it in CI

[`examples/stackscape-pr.yml`](../examples/stackscape-pr.yml) compares the base commit with the proposed merge. It saves the HTML map and Markdown diff as a short-lived artifact. Check who can access Actions artifacts before enabling it. Review the pinned CLI version when updating the workflow.

Diff compares component identities, kinds, platforms and non-deploy connection identities. A change in evidence alone does not count. Both a change and no change exit with code 0.

## Local execution

Current source accepts `--ai` as a deprecated no-op. Older versions with remote enrichment could send raw source lines and graph details to Anthropic with this flag. Omit it on those versions.
