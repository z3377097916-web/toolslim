# DeepSeek Harness (DSH) Native Plugin Guide

ToolSlim ships a first-class native **Cordis** plugin (`src/dsh/plugin.js` + `cordis.patch.yml` + `package.json#dsh.bundle`) for **DeepSeek Harness (DSH)**.

## Installation

Install directly from GitHub via the `dsh` CLI:

```bash
dsh plugin --profile web add github:z3377097916-web/toolslim
```

Configure your downstream MCP servers in `~/.toolslim/config.json` (see [../examples/toolslim-config.json](../examples/toolslim-config.json)), then restart DSH.

## Native Tools Registered in DSH

The plugin exports `name = 'toolslim'`, `inject = ['tools']`, and registers **4 native tools** via `defineTool` from `@deepseek-ai/dsh-tools`:

1. `slim_search_tools` — BM25 + token-overlap search returning top-K compact signatures
2. `slim_inspect_tool` — Lazy schema inspection for one chosen `tool_id`
3. `slim_call_tool` — Policy-checked, secret-redacted routing to the owning downstream MCP server
4. `slim_budget_stats` — Live token savings, call telemetry, blocked counts & server health

## Electron `app.asar` & Lifecycle Safety

- **Dual module resolution (`loadHarnessModule`)**: Resolves `@deepseek-ai/dsh-tools` seamlessly in both standard `node_modules` installs and packaged Electron Desktop `app.asar` runtimes.
- **Zero unauthenticated HTTP routes**: The DSH plugin strictly registers tools only — it NEVER mounts unauthenticated HTTP routes inside the DSH host. (Use standalone `toolslim ui` when you want the 256-bit Bearer-authenticated local dashboard.)
- **Clean hot-reload & disposal**: Registers a `ctx.effect` cleanup hook that unregisters all 4 tools and gracefully shuts down any spawned downstream MCP child processes when disabled or reloaded.
