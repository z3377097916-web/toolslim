# Contributing to ToolSlim

Thank you for contributing to **ToolSlim**!

## Core Engineering Principles

1. **Zero External Runtime Dependencies**: `package.json` must remain free of `dependencies`. Stick to Node.js `>=20.0.0` built-in ESM modules (`node:*`).
2. **Cross-Platform Safety (macOS / Linux / Windows)**:
   - Always use `shell: false` when spawning child processes (reuse `src/proxy/spawn-util.js`).
   - Keep `"test": "node --test"` bare without shell globs so Windows `cmd.exe` / PowerShell runs tests identically to POSIX shells.
3. **Security First**:
   - Never expose unauthenticated localhost HTTP endpoints or bypass `PolicyFirewall` / `Origin` checks.
   - Always sanitize or redact credentials in logs and outputs.
4. **Real Tests, Zero Stubs**:
   - Add automated tests under `test/` covering both happy paths and security/edge cases.

## Local Development

```bash
git clone https://github.com/z3377097916-web/toolslim.git
cd toolslim
npm test
node bin/toolslim.js demo
```

## Pull Request Checklist

- Verify `npm test` passes cleanly on Node `>=20`.
- Verify `node bin/toolslim.js demo --json` reports `ok: true` and `reductionPercent > 90`.
- Update `README.md` / `README.zh-CN.md` if CLI flags, MCP tools, or config keys change.
