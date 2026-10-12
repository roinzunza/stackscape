# Supported stacks

stackscape reads manifests and config files, so it works best with the stacks below. Anything else still shows up if it has a Dockerfile, with less detail. If yours is missing, [open an issue](https://github.com/roinzunza/stackscape/issues).

## Backends

| Language | Files it reads | Frameworks |
|---|---|---|
| JavaScript / TypeScript | `package.json` | Express, Fastify, Koa, Hono, NestJS, tRPC, Apollo, GraphQL Yoga, hapi, Elysia, Nitro, Next.js |
| Python | `pyproject.toml`, `requirements*.txt` | FastAPI, Flask, Django, Starlette, aiohttp, Sanic, Litestar, Celery, RQ, Dramatiq |
| Go | `go.mod` | Gin, Echo, Fiber, chi, gorilla/mux, gRPC |
| Java / Kotlin | `pom.xml`, `build.gradle(.kts)`, `libs.versions.toml`, `application.properties` / `.yml` | Spring Boot, Ktor, Micronaut, Quarkus, Javalin, Vert.x |
| Rust | `Cargo.toml` | Axum, Actix Web, Rocket, warp, Poem, tonic |
| Ruby | `Gemfile`, `config/database.yml` | Rails, Sinatra, Hanami, Roda, Grape, Sidekiq, Resque |
| PHP | `composer.json`, `.env.example` | Laravel, Symfony, Slim |
| C# / .NET | `*.csproj`, `appsettings.json` | ASP.NET Core, .NET Worker Service |
| Elixir | `mix.exs`, `config/*.exs` | Phoenix, Plug, Bandit, Broadway |
| Scala | `build.sbt`, `application.conf` | Play, http4s, Tapir, Akka HTTP, Pekko HTTP, ZIO HTTP, Cask |
| Clojure | `deps.edn`, `project.clj` | Ring, http-kit, Aleph, Pedestal |
| Dart | `pubspec.yaml` | Shelf, Dart Frog, Serverpod |
| C / C++ | `CMakeLists.txt`, `vcpkg.json`, `conanfile`, `meson.build` | Drogon, Crow, Pistache, Oat++, cpp-httplib, gRPC, userver |

## Frontends and apps

React, Vue, Svelte and SvelteKit, Angular, Solid, Preact, Astro, Remix, Nuxt, Next.js, Expo and React Native, Flutter, native iOS (Xcode, Swift Package Manager) and native Android (Gradle).

## Data and services

Postgres, MySQL and MariaDB, SQLite, SQL Server, H2, MongoDB, ClickHouse, Cassandra, Redis, Memcached, RabbitMQ, Kafka, NATS, Elasticsearch, S3, SQS, DynamoDB and Cloudflare R2, found through client libraries, connection URLs and environment variable names. Common third-party services (Stripe, Sentry, Auth0, Clerk, Firebase, Supabase, Twilio, SendGrid, OpenAI, Anthropic and more) are found the same way.

## Where it runs

- **Containers:** Docker Compose, Kubernetes manifests, Helm charts, Kustomize, Flux HelmReleases
- **Infrastructure as code:** Terraform (resources and common registry modules), CloudFormation and SAM, AWS CDK (TypeScript, JavaScript, Python, Java), Pulumi (TypeScript, Python, Go, YAML)
- **Platforms:** Railway, Cloudflare Workers and Pages, Vercel, Netlify, Fly.io, Render, Serverless Framework, Expo EAS
- **CI:** GitHub Actions deploy steps

Cloud resources (databases, caches, queues, buckets, functions, services, load balancers, API gateways) on AWS, GCP, Azure and Cloudflare become components, and references between them become connections. A Lambda or container whose code is in the repo is matched to that code.

## Tested on

full-stack-fastapi-template, spring-petclinic, the RealWorld example apps (Go, Rails, Laravel, ASP.NET Core, Kotlin, Rust, Phoenix), Bootzooka (Scala), a Drogon service, a Flutter app, the Langfuse Helm chart, a Flux repo, and Pulumi, CDK, SAM and Terraform samples.

## Limits

- Helm templates are read without running Helm. Names, images and values come through, but logic inside helpers and loops is skipped.
- Kustomize overlays aren't merged. Base manifests are read as they are.
- CDK and Pulumi programs are read as code, not run, so resources built in loops or helper functions may be missed.
- Elixir, Scala, Clojure, Dart and C++ have been tested on fewer projects than the others.
- Anything that only exists in a dashboard (a database added in a hosting UI, a custom domain set in Cloudflare) can't be seen.
- Calls to URLs built at runtime, or service names read from a secrets manager, may be missed or shown as guesses.
