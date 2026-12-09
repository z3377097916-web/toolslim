# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :---: |
| `1.x` | ✅ |

## Security Architecture

ToolSlim is designed for paranoid local-first security:

1. **Declarative Policy Firewall (`src/core/policy.js`)**:
   - Supports explicit `deny` patterns (highest precedence), `read-only-mode` (automatically blocking destructive tool names matching `delete|drop|destroy|rm|rmdir|remove|purge|wipe|truncate|exec|shell|eval|terminate|kill|force_push` plus MCP `annotations.destructiveHint: true`), and optional `allow` whitelists.
2. **Secret Redaction Firewall (`redactSecrets` / `redactDeep`)**:
   - Automatically masks OpenAI, Anthropic, GitHub, Google, AWS, Slack, Stripe keys, `Authorization: Bearer` tokens, database URI passwords, sensitive KV secrets, and PEM private keys before returning outputs or recording telemetry events.
3. **Zero Shell Injection (`src/proxy/spawn-util.js`)**:
   - Every downstream MCP server is spawned with `shell: false` using explicit argument arrays. On Windows, `.cmd`/`.bat` shims invoke `cmd.exe /d /s /c` with `windowsVerbatimArguments: true` and strict escaping (`escapeWinCmdArg`).
4. **Hardened Local Web Dashboard (`src/ui/server.js`)**:
   - Binds strictly to `127.0.0.1`.
   - Protects all `/api/*` endpoints with a fresh 256-bit cryptographically random Bearer token verified via `crypto.timingSafeEqual`.
   - Rejects cross-origin `Origin` headers with `403 Forbidden` (CSRF protection) and sets restrictive `Content-Security-Policy` headers.
   - Exposes zero unauthenticated HTTP routes inside DeepSeek Harness (DSH).
5. **Zero Runtime Dependencies**:
   - `package.json` contains no runtime `dependencies`, eliminating transitive npm supply-chain risk.

## Reporting a Vulnerability

If you discover a security vulnerability, please **do not** open a public issue with exploit details. Report it via [GitHub Security Advisories](https://github.com/z3377097916-web/toolslim/security/advisories/new) with reproduction steps and affected versions. We aim to acknowledge reports within 48 hours.
