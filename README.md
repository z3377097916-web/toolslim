<div align="center">

<img src="docs/assets/banner.svg" alt="ToolSlim — Zero-dependency MCP Context Diet Proxy & Dynamic Tool Router" width="100%" />

<br />

**English** | [简体中文](README.zh-CN.md)

<br />

[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-64748B)](.github/workflows/ci.yml)
[![CI](https://github.com/z3377097916-web/toolslim/actions/workflows/ci.yml/badge.svg)](https://github.com/z3377097916-web/toolslim/actions/workflows/ci.yml)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Zero Dependencies](https://img.shields.io/badge/runtime%20dependencies-0-10B981)](package.json)
[![Token Savings](https://img.shields.io/badge/context%20savings-85%E2%80%9398%25-38BDF8)](docs/ARCHITECTURE.md)
[![MCP Compatible](https://img.shields.io/badge/MCP-2025--03--26-818CF8)](docs/ARCHITECTURE.md)
[![DSH Plugin](https://img.shields.io/badge/DSH-Native%20Plugin-F472B6)](docs/DSH_PLUGIN.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-34D399)](LICENSE)

<p>
  <strong>Stop paying 20,000–50,000 tokens per turn just to list MCP tool schemas.</strong><br />
  ToolSlim multiplexes all your downstream MCP servers behind <strong>4 ultra-compact meta-tools (392 tokens total)</strong> — powered by <strong>BM25 + token-overlap discovery</strong>, <strong>lossless schema compaction</strong>, a <strong>dangerous-tool policy firewall</strong>, <strong>secret redaction</strong>, and a <strong>live token-savings dashboard</strong>.
</p>

</div>

---

## Why ToolSlim?

Connect GitHub, Postgres, Kubernetes, AWS, Slack, Jira, Stripe, and Playwright MCP servers to Claude Code, Codex, Gemini CLI, Cursor, or DeepSeek Harness — and your prompt is instantly bloated with **150+ verbose JSON schemas** (often **20,000–60,000 tokens** on every single turn!) before you even ask a question:

- **Context budget burn**: Paying for dozens of unused tool schemas on every message inflates latency, degrades tool-selection accuracy, and hits context limits fast.
- **Cold-start & zombie processes**: Spawning 8 MCP servers eagerly wastes RAM and slows startup even when a conversation only touches 1 tool.
- **Unrestricted destructive tools**: Most MCP servers expose `delete_repository`, `drop_table`, `rm_file`, or `exec_shell` right alongside read tools with no firewall.
- **Secret leakage**: Downstream tool outputs often echo `sk-proj-...`, `ghp_...`, Bearer headers, or database URIs straight into model context and logs.

**ToolSlim solves all four in one zero-dependency ESM package** working simultaneously as:
1. A **4-Meta-Tool MCP Proxy Server** (`Codex`, `Claude Code`, `Gemini CLI`, `Cursor`, `Antigravity`, `Windsurf`, `Cline`)
2. A **Native DeepSeek Harness (`dsh`) Cordis Plugin** (`dsh plugin add`)
3. A **Standalone Bloat Analyzer, CLI & Live Savings Web Dashboard** (`toolslim`)

### Benchmark Comparison (Real 60-Tool Enterprise MCP Fixture)

| Metric | Direct MCP Servers | **ToolSlim Proxy** | Improvement |
| :--- | :---: | :---: | :---: |
| **Tools Loaded into Host Prompt** | 60 verbose schemas | **4 compact meta-tools** | **-93.3% tool clutter** |
| **Initial Context Overhead / Turn** | 24,103 tokens | **392 tokens** | **-98.37% (-23,711 tokens/turn)** |
| **Single-Tool Lazy Schema Inspect** | 523 raw tokens | **221 compacted tokens** | **-57.74% per schema** |
| **Downstream Server Spawning** | Eager (all at startup) | **Lazy on-demand spawn** | Zero idle processes |
| **Destructive Tool Guard** | None | **Declarative `allow` / `deny` / `read-only-mode`** | Hard-blocked before exec |
| **Secret Redaction** | None | **11 credential & PEM patterns** | Auto-masked in logs & outputs |
| **Runtime Dependencies** | 50–300 npm packages | **0 dependencies** | Zero supply-chain bloat |

---

## 30-Second Quick Start

### 1. Run the 5-Second Zero-Key Demo

Verify the full pipeline immediately — spawning a real 60-tool downstream MCP child process over JSON-RPC 2.0, compacting schemas, searching with BM25, redacting leaked secrets, and blocking `postgres_drop_table`:

```bash
git clone https://github.com/z3377097916-web/toolslim.git
cd toolslim
node bin/toolslim.js demo
```

Optional global link (no `npm install` needed because there are **0 runtime dependencies**):

```bash
npm link
toolslim analyze
```

### 2. Audit Your Existing MCP Context Bloat

Scan Codex (`~/.codex/config.toml`), Claude Code (`~/.claude.json`), Gemini CLI (`~/.gemini/settings.json`), Cursor (`~/.cursor/mcp.json`), and Antigravity (`~/.gemini/antigravity/mcp_config.json`):

```bash
toolslim analyze
```

### 3. Configure Downstream Servers & Connect All Hosts

Put your downstream MCP servers in `~/.toolslim/config.json` (see [examples/toolslim-config.json](examples/toolslim-config.json)), then idempotently install ToolSlim into all detected hosts with automatic backups under `~/.toolslim/backups/`:

```bash
# Preview changes without modifying any files
toolslim install --all --dry-run

# Apply to all supported hosts (or pick specific targets: --target codex,claude,cursor)
toolslim install --all

# Cleanly remove anytime
toolslim uninstall --all
```

### 4. Install as a Native DeepSeek Harness (DSH) Plugin

```bash
dsh plugin --profile web add github:z3377097916-web/toolslim
```

Restart DSH and your agent immediately gains 4 native `slim_*` tools (`slim_search_tools`, `slim_inspect_tool`, `slim_call_tool`, `slim_budget_stats`) with automatic `ctx.effect` lifecycle cleanup and zero unauthenticated HTTP routes inside DSH. See [docs/DSH_PLUGIN.md](docs/DSH_PLUGIN.md).

---

## Live Demo Output

<div align="center">
  <img src="docs/assets/terminal-demo.svg" alt="ToolSlim 60-Tool Terminal Demo" width="96%" />
</div>

---

## Architecture

<div align="center">
  <img src="docs/assets/architecture.svg" alt="ToolSlim Architecture" width="100%" />
</div>

Read the deep engineering breakdown in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## The 4 Meta-Tools (<900 Tokens Total — 392 Measured)

Regardless of how many downstream MCP servers you attach, ToolSlim exposes ONLY these 4 tools to your host LLM:

| Meta-Tool | Parameters | Purpose |
| :--- | :--- | :--- |
| `slim_search_tools` | `query`, `limit?`, `server?` | BM25 + token-overlap search across all indexed downstream tools; returns top-K ultra-compact signatures & policy status |
| `slim_inspect_tool` | `tool_id` | Lazily loads the compacted JSON Schema (stripped of verbose examples & metadata) for one chosen tool |
| `slim_call_tool` | `tool_id`, `arguments?` | Evaluates Policy Firewall -> spawns downstream MCP lazily if needed -> executes -> redacts secrets in output |
| `slim_budget_stats` | *(none)* | Returns live token savings (`rawCatalogTokens`, `metaToolsTokens`, `savedTokens`, `reductionPercent`), call metrics, policy blocks & server health |

---

## CLI Reference

```bash
toolslim demo [--json]                                   # 5-second zero-key 60-tool real MCP demo
toolslim analyze [--json]                                # Scan 5 host MCP configs and quantify token bloat
toolslim search [--demo] [--server <s>] [--limit 5] "…"  # BM25 search across downstream tool catalog
toolslim serve [--config path] [--read-only] [--demo]    # Start 4-Meta-Tool MCP stdio server (NDJSON & Content-Length)
toolslim ui [--port 4319] [--read-only] [--demo]         # Launch authenticated Live Token-Savings Web Dashboard
toolslim install [--target codex|...|all] [--dry-run]    # Idempotently wire ToolSlim into hosts with backups
toolslim uninstall [--target codex|...|all] [--dry-run]  # Cleanly remove ToolSlim from host configs
toolslim --version | --help                              # Print version or usage help
```

---

## Live Token-Savings Dashboard (`toolslim ui`)

Run `toolslim ui --demo` (or `toolslim ui` with your `~/.toolslim/config.json`) to open the built-in real-time Control Plane:

- **Token Reduction Gauge** — Live SVG radial meter showing exact raw vs. ToolSlim tokens and % context saved per turn
- **BM25 Catalog Explorer** — Search indexed tools across all downstream servers, inspect compacted schemas, and test calls interactively
- **Live Policy Firewall Toggles** — Toggle `read-only-mode` and Secret Redaction in real time
- **Real-Time SSE Event Stream** — Watch searches, schema inspections, routed executions, and blocked destructive calls live

---

## Security Model

ToolSlim is hardened for local-first developer workstations (see [SECURITY.md](SECURITY.md)):

1. **Declarative Policy Firewall**: Enforce `deny` (highest priority), `read-only-mode` (blocks `delete`, `drop`, `destroy`, `rm`, `exec`, `shell`, `eval`, `truncate`, `terminate`, plus MCP `annotations.destructiveHint`), and optional `allow` glob whitelists.
2. **Automatic Secret Redaction**: Masks OpenAI, Anthropic, GitHub, Google, AWS, Slack, Stripe keys, Bearer tokens, DB URI passwords, and PEM private keys across logs and downstream tool outputs.
3. **Zero Shell Injection**: Every downstream MCP process runs via `spawn(..., { shell: false })` — using `cmd.exe /d /s /c` + `windowsVerbatimArguments` with strict escaping for Windows `.cmd`/`.bat` shims.
4. **Hardened Local Web UI**: Strictly binds `127.0.0.1`, generates a 256-bit random Bearer token verified with `timingSafeEqual`, rejects cross-origin `Origin` headers (CSRF protection), and sets restrictive CSP headers.
5. **Zero Runtime Dependencies**: Zero `node_modules` required at runtime, eliminating third-party supply-chain exposure.

---

## Documentation & Links

- [Architecture & Protocol Details](docs/ARCHITECTURE.md)
- [DeepSeek Harness (DSH) Native Plugin Guide](docs/DSH_PLUGIN.md)
- [Example Multi-Server Configuration](examples/toolslim-config.json)
- [CI Workflow Reference](.github/workflows/ci.yml)
- [Security Policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

---

## License

Released under the [MIT License](LICENSE).
