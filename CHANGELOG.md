# Changelog

## Unreleased

- Added scanner, graph, viewer model and CLI tests, coverage, installed-package checks and cross-platform CI.
- Updated bundled parsers and development tools. The CLI build now works without a Unix shell and includes third-party notices.
- Restricted scanner reads, improved credential masking, isolated temporary maps and validated saved graphs and output paths.
- **Compatibility** — `--ai` still accepts existing invocations but skips remote enrichment. Real `.env.development` files are excluded. Use a sanitized `.env.example` for discovery. Extra positional arguments now fail.

## 0.2.0

- Initial npm CLI for local architecture discovery, standalone interactive HTML, JSON export, rendering and Markdown diffs.
