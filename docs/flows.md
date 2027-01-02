# Flow Explorer

The architecture map still opens by default. The scanner reads supported source files during its regular code pass. It never runs the application, queries a database or sends source to an analysis service.

```sh
npx stackscape --flows
npx stackscape --json scan.json --no-open
npx stackscape render scan.json --flows
```

## Follow one request

1. Choose **Flows** next to **2D** and **3D**, then pick an entry point above the canvas. Older maps need a fresh scan to discover execution. From a source checkout, try `node dist/stackscape.mjs test/fixtures/flows --flows` after building. Pick **POST /orders** and press **Play**.
2. The lower controls pause, restart, step, scrub, loop and change speed. Click a segment to jump to a specific operation. **Branches** selects one alternative per decision, initially the true or success branch where available. **Details** includes control flow and helper calls. Diagram and JSON exports use the selected execution graph and omit synthetic return animations.
3. A packet follows a visible mapped connection. Multiple packets share a step for recognized parallel work, including work in imported helpers. Local activity pulses near its service. Hidden or collapsed endpoints can prevent an animation. If no caller or broker was found, Stackscape does not add one to complete a path.
4. Select a packet to pause and expand its card. Pin a card to keep it while stepping, copy SQL or JSON, or open a repository link if configured. Select a direct mapping to highlight possible uses on the timeline. Matching starts with direct expressions in the same file and follows positional arguments into resolved function bodies. Shadowed variables and multiple calls to a helper can produce ambiguous matches. Field differences describe declared input and output shapes.
5. Use **Follow** to toggle camera tracking, **Cards** to hide previews, and **Inspect** to toggle the optional inspector without stopping playback. On compact screens the controls use icons. The inspector includes operation evidence and **Sequence & export**. Choose **Flows** again for the architecture inspector and **Dependency impact**. The CLI `diff` still compares infrastructure only.

The canvas prioritizes up to eight simultaneous packets and three current cards, or up to two current cards on narrow screens. A selected or pinned card can also be shown. Placement avoids visible labels, nodes and panels where space permits. Reduced motion holds packets still. Playback speed is illustrative even when recorded durations are known.

Static calls to a mapped database, cache, RPC or HTTP service can have a **simulated return**. A result card can show simple projected SQL column names. Unknown row counts, values and status codes stay unknown. Default examples illustrate schema fields independently of branch selection. Use **Apply request** to evaluate supported conditions. The walkthrough groups recognized parallel lanes through their join and follows asynchronous consumers separately. Their playback position does not establish runtime order. Observed spans with overlapping intervals may share a step. Detailed mode separates them.

## Flow lab

Open **Lab** beside the route selector. On the included **POST /orders** fixture, set the numeric ID, check the Boolean field and select **Apply request**. Step forward to see a simulated parameter on the SQL card. Uncheck the field and apply again to see the alternative. Use synthetic values only. The editor keeps changes in the viewer and does not modify the repository or exported graph.

- The evaluator checks direct properties of a typed inline JS or TS handler parameter for truthiness, negation or strict equality, inequality and numeric comparisons against Boolean or number literals. It never evaluates source text. Other decisions retain default choices and can be selected manually in **Branches**. Changing a branch clears the custom request.
- Select a field for possible uses. The timeline highlights matching operations. Select a result to jump to its evidence in detailed playback. Only direct mappings and simple positional calls are linked. Propagated samples are limited to the first 32 request fields. There is no general alias, mutation or taint analysis.
- Pick a transfer and an interruption such as a timeout. Playback stops after that transfer with a simulated interruption and potential upstream dependencies. Stackscape does not guess recovery, retry timing, a fallback or a response. Clear the scenario to explore a discovered error branch.
- Space toggles playback with the canvas focused. The arrow keys step, R restarts and Escape closes the tool. **View** offers a desktop minimap and fullscreen on supported browsers.

## Inspect the architecture

Double-click a component or choose **Explore inside** from its inspector. **Entries** opens flows. **Implementation** lists detected symbols and operations with evidence. **Data** lists discovered tables and contracts. Double-clicking a folded group still unfolds it.

Choose **Ask** or **View → Ask the graph** for fixed, local queries about writes, cache reads, events, authorization references, HTTP calls, shared dependencies and upstream impact. Filter results and choose **Highlight matches** to locate them on the map. Authorization names are hints, never proof of access control. For **What changed since a scan?**, choose an earlier Stackscape JSON graph up to 16 MiB. The report compares architecture nodes and links and highlights added components. It excludes execution changes.

## What discovery understands

| Input | Supported patterns |
| --- | --- |
| JavaScript and TypeScript | Babel syntax trees for top-level functions, arrow assignments, class method bodies, simple calls and named relative imports. Literal routes on app, router, server and fastify with inline or named handlers. Named middleware, literal NestJS-style Controller and verb decorators, and selected this-method and constructor-injected calls. Top-level cron.schedule and subscribe, consume or on callbacks. |
| JS and TS control flow | Simple statement order, if/else, conditional expressions, try/catch, return, throw, Promise.all array fan-out and join. Calls can link to a callee and a continuation. The continuation does not guarantee the callee completed. |
| Python | Line patterns for Flask-style route decorators with a single method and app or router HTTP decorators directly above top-level functions, simple four-space-indented calls, annotated parameters, response_model and simple BaseModel fields. Multiline strings and decorators can mislead this detector. |
| Literal routes only | Go verb calls and method-prefixed HandleFunc, Rust verb attributes and simple route calls, Java and Kotlin Spring method mappings, C# MapGet-style minimal APIs, Ruby verb statements and PHP Route methods. These are inferred, single-line route fragments with unresolved handlers and unknown mount prefixes. |
| Operations | Selected fetch, axios, requests and httpx calls, common query/execute receivers, Prisma model calls, Redis/cache methods, simple named events and object property projections. Masked single-statement SQL can expose the first referenced table. Cache key literals are hidden. |
| Schemas | Flat TypeScript interfaces and object type aliases, Python BaseModel classes, simple multiline GraphQL and Protobuf declarations, and direct properties in openapi.json or swagger.json definitions. Contracts do not automatically link to routes. A simple db.query&lt;Row&gt; type can supply a simulated result. Simulation uses only same-file named schemas and supported primitive fields. Unsupported and sensitive-looking fields are omitted. |

These patterns infer framework use from syntax. They cannot generally resolve middleware, computed routes, dynamic dispatch, indirect callbacks, loops, imported types, arbitrary SQL or nested control flow. A literal HTTP host must match a unique existing dependency and a matching method/path to follow a service boundary. Topic matching uses literal names, so unrelated brokers can collide. Database and cache associations require a unique candidate of that kind. Unsupported syntax can leave only infrastructure evidence. Other languages retain their existing [architecture coverage](supported.md).

**Confirmed** describes an explicit source construct. **Inferred** describes a static relationship or possible path. **Unresolved** means a call target could not be identified. Scores are heuristic, with the weakest operation or link setting the flow score. **Simulated** examples are deterministic illustrations. **Observed** describes recorded span metadata. Matching a span to source or infrastructure is still an inference.

## Recorded and live traces

```sh
npx stackscape --replay trace.json --retention 500
npx stackscape --live --retention 500
```

Use one mode at a time. Replay accepts one uncompressed [OTLP JSON](https://opentelemetry.io/docs/specs/otlp/) export request with resourceSpans → scopeSpans → spans. Live accepts the same envelope via POST to `http://127.0.0.1:4318/v1/traces` with Content-Type `application/json`. Configure an existing exporter for HTTP JSON. Stackscape installs no instrumentation. Protobuf, gRPC transport, compression, JSON lines and vendor-specific trace dumps are unsupported.

Each span needs a name, a 32-digit hexadecimal traceId, a 16-digit hexadecimal spanId and decimal string startTimeUnixNano and endTimeUnixNano. Parent links use parentSpanId within the same trace. Missing parents leave partial roots. Spans sort by start time. The inspector shows durations and supported HTTP status, method, database, RPC and error metadata. A status creates a response event at span end. Matching uses service.name and exact entry labels. The viewer checks for batches every 1.5 seconds while open. Select an entry to pin it or choose **Latest**. New live roots automatically play when following latest unless reduced motion is enabled. **Lab** aggregates retained spans by service, including error counts, peak overlapping spans, nearest-rank p95 and a link to the slowest span’s trace. These are span statistics, not end-to-end request rates. Eviction and partial traces affect results.

- The receiver binds only to IPv4 loopback. No authentication is provided. Use a trusted machine. Other local processes can read the map or submit synthetic observations. Ctrl-C stops the listener.
- The limit is 1 MiB and 1,000 spans per request or replay file. The buffer evicts the oldest arrivals above the retention count. Live observations stay in memory. Replay embeds filtered metadata in generated files.
- No raw capture switch is provided. Bodies, headers, SQL statements from traces, rows and arbitrary attributes are discarded. Names, IDs, paths and source snippets can still be sensitive. Review artifacts and exporter naming before sharing. See [security guidance](../SECURITY.md).

## Implementation and limits

The optional `system` section extends the existing graph JSON. `systemData` combines it with infrastructure for indexed forward and reverse traversal. Execution traversal stops at depth 64, 300 entities or 1,500 examined links. The scanner caps additional findings at 30,000 nodes and 60,000 links. The developer server reuses normalized findings for unchanged file contents, paths and owners in a bounded memory cache. It still walks files and resolves dependencies again. Standalone CLI runs do not share a cache.

Add a detector in `src/scanner/execution.ts` through `Discovery.scan`. Consume the existing file lines and optional owner, emit entities and links with relative evidence and defer symbol resolution to `finish`. Keep renderer-specific choices outside the detector. Add a small fixture and tests for ambiguous and unsupported input.

Run `npm test` with loopback available. Run `npm run build` then `node scripts/test-flows.mjs` with Chromium available and port 4318 free. Run `node --import tsx scripts/bench-flows.mjs` to measure a generated 20-service repository.

Future work includes more language and schema adapters, reliable interprocedural lineage, sensitivity analysis, broader message and RPC correlation, trace-clock replay, row inspection, and incremental infrastructure analysis.
