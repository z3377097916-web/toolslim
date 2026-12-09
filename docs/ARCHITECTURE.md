# ToolSlim Architecture

## Design Philosophy

Modern AI coding agents connect to 5–10+ MCP servers (GitHub, PostgreSQL, Kubernetes, AWS, Slack, Jira, Playwright, Stripe, Filesystem). Because standard MCP clients inject **every tool schema from every server** into the prompt on turn 1, context windows quickly lose **15,000–60,000 tokens per turn** to unused JSON Schemas.

ToolSlim inserts a zero-dependency **Context Diet Proxy & Dynamic Tool Router** between the host LLM and all downstream MCP servers:

```text
Host LLM (Codex / Claude / Gemini / Cursor / Antigravity / DSH)
   │  Sees ONLY 4 meta-tools = 392 tokens total
   ▼
ToolSlim Proxy Engine (Pure ESM, 0 Runtime Dependencies)
   ├── 4-Meta-Tool MCP Server & Native DSH Cordis Plugin
   ├── Schema Compactor + Dual Token Estimator (chars/4 + JSON structural tokens)
   ├── BM25 + Token-Overlap Hybrid Search Index (camelCase / snake_case tokenizer)
   ├── Declarative Policy Firewall (allow / deny / read-only-mode) & Secret Redactor
   ├── Downstream UpstreamPool (lazy spawn, JSON-RPC 2.0 NDJSON & Content-Length)
   └── Live Token-Savings Dashboard (127.0.0.1 + 256-bit Bearer + Origin CSRF + SSE)
   │
   ▼  Real JSON-RPC 2.0 stdio (shell: false, cross-platform Win/macOS/Linux)
Downstream MCP Servers (GitHub, Postgres, K8s, AWS, Slack, Jira, Stripe, Custom…)
```

## Module Breakdown

### 1. Dual-Framing JSON-RPC 2.0 Transport (`src/mcp/protocol.js`)
Both the ToolSlim MCP server and `UpstreamMcpClient` share `StdioJsonRpcTransport`, which auto-detects and speaks:
- **NDJSON** (newline-delimited JSON-RPC, MCP 2025-03-26 standard)
- **Content-Length** (`Content-Length: <bytes>\r\n\r\n<payload>`, legacy LSP/MCP framing)

### 2. Downstream Multiplexing Client & Lazy Pool (`src/proxy/`)
- **`spawn-util.js`**: Cross-platform process spawning with `shell: false` everywhere. On Windows, `.cmd`/`.bat` shims (e.g. `npx.cmd`) are invoked via `cmd.exe /d /s /c` with `windowsVerbatimArguments: true` and strict argument escaping (`escapeWinCmdArg`), avoiding shell injection and Node.js `DEP0190`.
- **`upstream.js` (`UpstreamMcpClient`)**: Performs full MCP handshake (`initialize` -> `notifications/initialized`), paginated `tools/list` (`nextCursor`), `tools/call`, `ping`, per-call timeout cancellation (`UPSTREAM_TIMEOUT`), stderr capture, and graceful shutdown (`stdin.end()` -> `SIGTERM` -> `SIGKILL`).
- **`pool.js` (`UpstreamPool`)**: Supports `lazy: true` by default — after syncing catalogs (or loading optional disk cache in `~/.toolslim/cache/catalog.json`), idle lazy servers can close and respawn transparently on the first `slim_call_tool` targeting them.

### 3. Schema Compactor & Token Accounting (`src/core/compactor.js`)
- Strips verbose boilerplate (`$schema`, `$id`, `$comment`, `title`, `examples`, fenced code blocks, trailing `Examples:`/`Notes:` paragraphs, redundant `additionalProperties: true`) while preserving all execution-critical JSON Schema constraints (`type`, `properties`, `required`, `enum`, `items`, `format`, numeric/string bounds).
- Dual token estimation (`estimateTokens`): computes both `Math.ceil(chars / 4)` and structural JSON token estimation (`estimateJsonTokens`) to produce transparent, reproducible `originalTokens`, `compactTokens`, `savedTokens`, and `reductionPercent`.
- Generates 1-line typed function signatures (`server:tool(arg1*:string, arg2?:integer)`) so `slim_search_tools` uses minimal output tokens.

### 4. BM25 + Token-Overlap Hybrid Discovery (`src/core/search.js`)
- Tokenizes identifiers across `camelCase`, `PascalCase`, `snake_case`, `kebab-case`, and namespace delimiters while preserving short technical terms (`k8s`, `s3`, `sql`, `pr`, `v2`, `postgres`, `aws`).
- Indexes each tool across four weighted fields:
  - Tool name: `3.0x`
  - Downstream server name: `2.2x`
  - Input schema property names/types/enums: `1.4x`
  - Description prose: `1.0x`
- Combines Okapi BM25 (`k1=1.5`, `b=0.75`) with normalized token-overlap (including prefix recall), full-query coverage bonus, and exact ID/name boosts.

### 5. Policy Firewall & Secret Redactor (`src/core/policy.js`)
Evaluation order before every `slim_call_tool`:
1. **`deny` rules** (highest priority; supports `*`, `?` globs and `regex:` patterns) -> `POLICY_DENIED`
2. **`read-only-mode`** -> blocks destructive tool keywords (`delete`, `drop`, `destroy`, `rm`, `rmdir`, `remove`, `purge`, `wipe`, `truncate`, `exec`, `shell`, `eval`, `terminate`, `kill`, `force_push`) using identifier token boundaries (avoiding false positives on benign words like `normal`), plus MCP `annotations.destructiveHint: true` -> `POLICY_READ_ONLY_BLOCKED`
3. **`allow` rules** (when non-empty) -> blocks any tool not matching an allow rule -> `POLICY_NOT_ALLOWED`

After execution (and before writing logs/events), `redactDeep` recursively masks 11 high-confidence credential patterns (OpenAI, Anthropic, GitHub, Google, AWS, Slack, Stripe, Bearer headers, DB connection URI passwords, sensitive KV secrets, and PEM private keys).

### 6. Host Bloat Analyzer & Idempotent Installer (`src/installer/`)
- **`analyzer.js`**: Parses both JSON (`mcpServers`) and Codex TOML (`[mcp_servers.<id>]`) across 5 host clients without spawning third-party servers, estimating token overhead and projected ToolSlim savings.
- **`host-config.js`**: Idempotently edits Codex TOML (preserving all comments and non-ToolSlim sections) and JSON configs with timestamped backups in `~/.toolslim/backups/`.

### 7. Authenticated Live Savings Dashboard (`src/ui/`)
- Strictly binds `127.0.0.1` only.
- Generates a fresh 256-bit random Bearer token per launch (`randomBytes(32).toString('hex')`) checked via `crypto.timingSafeEqual`.
- Rejects cross-origin `Origin` headers with `403 Forbidden` to prevent browser CSRF against localhost.
- Streams real-time telemetry over Server-Sent Events (`/api/events`).
