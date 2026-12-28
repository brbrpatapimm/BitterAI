<div align="center">

<img src="./docs/assets/bitter-logo.png" alt="Bitter AI" width="68" />

# Bitter AI

A Windows desktop coding agent that edits repositories safely, indexes code locally with SQLite, and runs verification checks before finishing.

<a href="https://github.com/brbrpatapimm/BitterAI/releases/latest"><img src="https://img.shields.io/github/v/release/brbrpatapimm/BitterAI?style=flat-square&color=111114&labelColor=26262b" alt="Release" /></a>
<a href="https://github.com/brbrpatapimm/BitterAI/releases/latest"><img src="https://img.shields.io/badge/platform-Windows%20x64-111114?style=flat-square&labelColor=26262b" alt="Platform" /></a>
<a href="https://github.com/brbrpatapimm/BitterAI/actions"><img src="https://img.shields.io/github/actions/workflow/status/brbrpatapimm/BitterAI/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>

[Download](https://github.com/brbrpatapimm/BitterAI/releases/latest) · [Changelog](./CHANGELOG.md) · [Issues](https://github.com/brbrpatapimm/BitterAI/issues)

</div>

## Quick Start

Download the Windows installer from [Releases](https://github.com/brbrpatapimm/BitterAI/releases/latest), or run from source on Windows with Node.js 26:

```powershell
git clone https://github.com/brbrpatapimm/BitterAI.git
cd BitterAI
Copy-Item .env.example .env.local
npm ci
npm --prefix packages/cli ci
npm run build:cli
npm run dev
```

For the native desktop shell (`src-tauri/`), install the Rust toolchain and run `npm run tauri:dev`. See [Contributing](./CONTRIBUTING.md) for environment notes.

## What It Does

- **Checkpointed file edits and rollback:** Writes files atomically with SHA verification, conflict detection, and per-turn checkpoints you can preview and undo.
- **Local code indexing:** Builds an incremental SQLite code graph with TypeScript diagnostics and optional language server presets for Python (`basedpyright-langserver`, `pyright-langserver`, `ruff`), Rust (`rust-analyzer`), and Go (`gopls`).
- **Pre-completion checks:** Enforces loop guards, explicit user edit constraints, and verification runs before marking coding work complete.
- **Multi-provider, MCP, and OAuth routing:** Connects to local CLI agents (Antigravity, Codex, Claude), OpenAI-compatible gateways, and MCP tool servers from one workspace. Built-in OAuth 2.0 (PKCE S256, dynamic registration, auto-refresh) stores tokens in an encrypted local vault (`AES-256-GCM`) and opens an in-app sign-in window on desktop.
- **Auto-synced session memory:** Keeps a per-conversation `memory.md` updated from modified files, passing checks, and explicit user preferences so context carries across turns without manual notes.

## Verification

```powershell
npm run lint
npm exec -- next typegen; npm exec -- tsc --noEmit
npm test                    # Core regression suite + static hygiene guards
npm run test:unit           # Full Vitest suite
npm run eval:arena          # Deterministic harness scenarios
npm run test:optimizer      # Token-optimizer profile checks
npm run eval:initiative     # Initiative & prompt-hygiene checks
```

## Limitations

- Desktop builds (`NSIS` installer), OS automation, and the in-app OAuth sign-in window target Windows x64; outside the desktop shell, OAuth sign-in falls back to a browser popup.
- Direct local filesystem edits and CLI/MCP execution require the desktop runtime; browser-only sessions do not mutate host workspaces.
- Code graph, semantic search, and session memory require Node.js with built-in `node:sqlite` and degrade gracefully when unavailable.

## Documentation

- [Architecture](./docs/ARCHITECTURE.md)
- [Harness Contributing Guide](./docs/CONTRIBUTING_HARNESS.md)
- [Privacy & Data Flow](./docs/PRIVACY-DATA-FLOW.md)
- [Troubleshooting](./docs/TROUBLESHOOTING.md)
- [Contributing](./CONTRIBUTING.md)
- [Security](./SECURITY.md)
- [Benchmarks](./docs/benchmarks/v0.15.0-comparison.md)

## License

[MIT](./LICENSE)
