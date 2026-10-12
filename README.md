# stackscape

See how your system fits together, drawn from your repo.

stackscape reads your code and config, works out what runs where and what talks to what, and opens an interactive map in your browser. Every connection links to the file and line it came from. No account, no setup, and nothing leaves your machine.

![stackscape running in a terminal, then the map it opens: searching for a component, the file and line behind each connection, dark mode and 2D](docs/demo.gif)

## Quick start

You need [Node.js](https://nodejs.org) 20 or newer and git. Inside the repo you want to map, run:

```bash
npx github:roinzunza/stackscape
```

The first run takes about a minute to download and build. After that it starts in seconds.

To install it as a command:

```bash
npm install -g github:roinzunza/stackscape

stackscape                        # map this folder
stackscape ~/code/my-app          # map another folder
stackscape -o architecture.html   # save the map as one file you can share
```

## What it understands

Most backends and apps: JavaScript and TypeScript, Python, Go, Java and Kotlin, Rust, Ruby, PHP, C#, Elixir, Scala, Clojure, Dart and Flutter, C and C++, and native iOS and Android.

Where they run: Docker Compose, Kubernetes, Helm, Terraform, CloudFormation, CDK, Pulumi, Railway, Cloudflare, Vercel, Fly.io and more.

See the full list and known limits in [Supported stacks](docs/supported.md).

## Docs

- [Using stackscape](docs/usage.md): commands, reading the map, getting a better map, CI
- [Supported stacks](docs/supported.md): languages, frameworks, platforms and limits
- [How it works](docs/how-it-works.md): what it reads and how it builds the map
- [Contributing](CONTRIBUTING.md): run it from source and add support for new services

## License

[MIT](LICENSE)
