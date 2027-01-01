# Security

Report problems affecting the latest npm release or main branch through [GitHub private vulnerability reporting](https://github.com/roinzunza/stackscape/security/advisories/new). If unavailable, open an issue asking the maintainer to enable private reporting. Keep all details private until a reporting channel is available.

Include the Stackscape and Node versions, OS, exact command, expected boundary and a minimal synthetic fixture. For file access bugs, include the directory and link layout. For viewer bugs, describe whether the input was a saved graph or a fresh scan. Never attach real credentials, private maps or repository archives.

## Handling scans

- Treat repositories and saved graphs as untrusted inputs. Scan a static checkout with limited filesystem permissions. Stackscape does not sandbox parsers or protect a directory being modified concurrently.
- Review HTML, JSON, Markdown and CI artifacts before sharing. File names, snippets and infrastructure details can be sensitive even after masking. Delete temporary maps when finished.
- On releases with cloud enrichment, omit `--ai`. Current source disables the remote pass. If a credential was exposed, revoke or rotate it and remove shared artifacts.
- Keep the Vite development server on loopback. Only load standalone HTML from trusted sources, since it contains executable JavaScript.
