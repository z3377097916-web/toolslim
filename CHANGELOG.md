# Changelog

All notable changes to **ToolSlim** are documented in this file.

## [1.0.0] - 2026-12-09

### Added
- **Real Downstream MCP Multiplexing Client & Lazy Pool** (`src/proxy/upstream.js`, `src/proxy/pool.js`, `src/proxy/spawn-util.js`):
  - JSON-RPC 2.0 stdio client auto-handling NDJSON and `Content-Length` framing, paginated `tools/list`, lazy spawning, disk/memory catalog caching, timeout cancellation, graceful teardown, and cross-platform safe spawning (`shell: false`, Windows `.cmd/.bat` verbatim escaping).
  - Built-in realistic **60-tool** enterprise downstream MCP server fixture (`src/proxy/mock-upstream-server.js`) across GitHub, PostgreSQL, Kubernetes, AWS, Slack, Filesystem, Jira, and Stripe domains.
- **BM25 + Token-Overlap Hybrid Tool Discovery & Schema Compactor** (`src/core/search.js`, `src/core/compactor.js`):
  - Weighted multi-field Okapi BM25 + token-overlap ranking with camelCase/snake_case/kebab-case tokenizer and prefix recall.
  - Lossless JSON Schema compactor with dual token estimator (`chars/4` + JSON structural tokenizer) proving **98.37% context token reduction** (24,103 → 392 tokens/turn across 60 tools).
- **4-Meta-Tool MCP stdio Server** (`src/mcp/server.js`, `src/mcp/tools.js`):
  - Exposes only `slim_search_tools`, `slim_inspect_tool`, `slim_call_tool`, and `slim_budget_stats` (**392 tokens total**, well under 900 tokens).
- **Dangerous-Tool Policy Firewall & Secret Redactor** (`src/core/policy.js`):
  - Declarative `allow`, `deny`, and `read-only-mode` firewall blocking destructive operations (`delete|drop|destroy|rm|exec|shell|eval|...` + `destructiveHint`) plus 11 credential & PEM redaction rules.
- **Host MCP Bloat Analyzer & Idempotent Auto-Installer** (`src/installer/analyzer.js`, `src/installer/host-config.js`):
  - Scans Codex (`~/.codex/config.toml`), Claude (`~/.claude.json`), Gemini (`~/.gemini/settings.json`), Cursor (`~/.cursor/mcp.json`), and Antigravity (`~/.gemini/antigravity/mcp_config.json`), quantifies context bloat, and installs/uninstalls idempotently with automatic backups under `~/.toolslim/backups/`.
- **Native DeepSeek Harness (DSH) Cordis Plugin** (`src/dsh/plugin.js`, `cordis.patch.yml`):
  - Registers 4 native `slim_*` tools via `loadHarnessModule('@deepseek-ai/dsh-tools')` (supporting npm & Electron `app.asar`) with `ctx.effect` lifecycle cleanup and zero unauthenticated HTTP routes.
- **Live Token-Savings Web Dashboard** (`src/ui/server.js`, `src/ui/dashboard.html`):
  - Strict `127.0.0.1` loopback binding, 256-bit Bearer token (`timingSafeEqual`), strict `Origin` CSRF rejection, SSE real-time feed, SVG savings gauge, interactive BM25 explorer, and live policy toggles.
- **CLI** (`bin/toolslim.js`, `src/cli/main.js`):
  - `serve`, `ui`, `analyze`, `search`, `demo`, `install`, `uninstall`, `--version`, `--help`.
- **Tests & Docs**:
  - 27 automated tests (`node --test`), custom SVG artwork + 180×180 PNG icon, TypeScript declarations (`types/index.d.ts`), and bilingual English / Simplified Chinese documentation.
