/**
 * ToolSlim 命令行入口（零外部依赖）。
 *
 * 支持子命令：
 * - serve      启动 4-Meta-Tool MCP stdio 服务器（支持 --config / --read-only / --demo）
 * - ui         启动带 256-bit Bearer Token + Origin CSRF 校验的实时 Token 节省仪表盘
 * - analyze    扫描 Codex / Claude / Gemini / Cursor / Antigravity MCP 配置并量化上下文膨胀
 * - search     使用 BM25 + Token-Overlap 检索已配置（或 --demo）下游 MCP 工具
 * - demo       5 秒零密钥全链路实测（真实拉起 60 工具下游 MCP Server，实证 >90% Token 瘦身 + 策略拦截 + 密钥脱敏）
 * - install    幂等将 ToolSlim MCP 写入宿主配置并自动备份到 ~/.toolslim/backups/
 * - uninstall  从宿主配置无痕移除 ToolSlim
 * - --version / --help
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ToolSlimEngine } from '../core/engine.js'
import { analyzeHostBloat } from '../installer/analyzer.js'
import {
  installIntoHost,
  inspectHostConfigs,
  SUPPORTED_HOSTS,
  uninstallFromHost,
} from '../installer/host-config.js'
import { startMcpServer } from '../mcp/server.js'
import { META_TOOLS, META_TOOLS_TOKEN_ESTIMATE } from '../mcp/tools.js'
import { startDashboardServer } from '../ui/server.js'
import { createStyler, renderBar } from './format.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PKG_PATH = resolve(__dirname, '../../package.json')
const MOCK_UPSTREAM_ENTRY = resolve(__dirname, '../proxy/mock-upstream-server.js')

function readVersion() {
  try {
    return JSON.parse(readFileSync(PKG_PATH, 'utf8')).version || '1.0.0'
  } catch {
    return '1.0.0'
  }
}

export const VERSION = readVersion()

function parseArgs(argv = []) {
  const positionals = []
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=')
      if (eqIdx > 2) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1)
      } else {
        const key = token.slice(2)
        const next = argv[i + 1]
        if (next && !next.startsWith('-') && !['json', 'dry-run', 'all', 'demo', 'read-only', 'help', 'version', 'npx'].includes(key)) {
          flags[key] = next
          i += 1
        } else {
          flags[key] = true
        }
      }
    } else if (token === '-h') {
      flags.help = true
    } else if (token === '-v' || token === '-V') {
      flags.version = true
    } else {
      positionals.push(token)
    }
  }
  return { command: positionals[0] || '', args: positionals.slice(1), flags }
}

function buildDemoServerConfig() {
  return {
    enterprise: {
      command: process.execPath,
      args: [MOCK_UPSTREAM_ENTRY],
      lazy: true,
      description: 'Built-in 60-tool enterprise MCP fixture (GitHub, Postgres, K8s, AWS, Slack, FS, Jira, Stripe)',
    },
  }
}

function printHelp(stdout) {
  const text = `
ToolSlim v${VERSION} — Zero-dependency MCP Context Diet Proxy & Dynamic Tool Router

Usage:
  toolslim <command> [options]

Commands:
  serve       Start the 4-Meta-Tool MCP stdio server (<900 tokens total)
  ui          Launch Live Token-Savings Dashboard (127.0.0.1 + 256-bit Bearer token + SSE)
  analyze     Scan Codex / Claude / Gemini / Cursor / Antigravity MCP configs for context bloat
  search      BM25 + token-overlap search across indexed downstream tools
  demo        5-second zero-key end-to-end demo spawning a real 60-tool downstream MCP server
  install     Idempotently add ToolSlim to host MCP configs (auto-backups in ~/.toolslim/backups/)
  uninstall   Cleanly remove ToolSlim from host MCP configs

Options:
  --config <path>          Path to toolslim JSON config (default: ~/.toolslim/config.json)
  --read-only              Enable read-only-mode policy firewall (blocks delete/drop/rm/exec/shell/eval)
  --demo                   Attach the built-in 60-tool downstream MCP server fixture
  --port <n>               Port for \`toolslim ui\` (default: 4319)
  --target <hosts|all>     Host list for install/uninstall (${SUPPORTED_HOSTS.join(',')}|all)
  --all                    Apply install/uninstall to all supported hosts
  --dry-run                Preview install/uninstall without writing files
  --limit <n>              Max search results (default: 5)
  --server <name>          Filter search results by downstream server name
  --json                   Output machine-readable JSON
  -v, --version            Show version
  -h, --help               Show this help

Examples:
  toolslim demo
  toolslim analyze
  toolslim search --demo "postgres slow query"
  toolslim install --all --dry-run
  toolslim ui --demo --port 4319
  toolslim serve --read-only
`.trimStart()
  stdout.write(text)
}

async function handleDemo({ flags, stdout }) {
  const s = createStyler(stdout)
  const engine = new ToolSlimEngine({
    persistEvents: false,
    configOverrides: {
      servers: buildDemoServerConfig(),
      policy: {
        readOnlyMode: true,
        redactSecrets: true,
      },
    },
  })

  try {
    const syncRes = await engine.syncCatalog({ force: true, keepAlive: true })
    const searchPr = await engine.searchTools({ query: 'github pull request review diff', limit: 3 })
    const searchSql = await engine.searchTools({ query: 'postgres slow sql query', limit: 3 })
    const inspectRes = await engine.inspectTool('enterprise:github_get_pull_request')
    const callOk = await engine.callTool('enterprise:postgres_query_sql', {
      sql: 'SELECT id, service, p99_ms FROM latency_metrics LIMIT 2',
      max_rows: 10,
    })
    const callRedact = await engine.callTool('enterprise:fs_get_diagnostics_bundle', {
      include_env_sample: true,
    })
    const callBlocked = await engine.callTool('enterprise:postgres_drop_table', {
      schema: 'public',
      table: 'users',
      cascade: true,
    })
    const budget = await engine.getBudgetStats()

    const payload = {
      ok: true,
      version: VERSION,
      downstreamToolsIndexed: budget.diet.toolCount,
      exposedMetaTools: META_TOOLS.map((t) => t.name),
      metaToolsTokens: META_TOOLS_TOKEN_ESTIMATE.tokens,
      rawCatalogTokens: budget.diet.rawCatalogTokens,
      compactedCatalogTokens: budget.diet.compactedCatalogTokens,
      savedTokensPerTurn: budget.diet.savedTokens,
      reductionPercent: budget.diet.reductionPercent,
      syncDurationMs: syncRes.durationMs,
      bm25SearchSample: {
        pullRequestTopHit: searchPr.tools[0] || null,
        postgresTopHit: searchSql.tools[0] || null,
      },
      lazyInspectSample: inspectRes.ok ? {
        tool_id: inspectRes.tool.tool_id,
        originalTokens: inspectRes.tokenStats.originalTokens,
        compactTokens: inspectRes.tokenStats.compactTokens,
        schemaReductionPercent: inspectRes.tokenStats.reductionPercent,
      } : null,
      safeCallSample: {
        ok: callOk.ok,
        tool_id: callOk.tool_id,
        durationMs: callOk.durationMs,
      },
      secretRedactionSample: {
        ok: callRedact.ok,
        tool_id: callRedact.tool_id,
        redactedSecrets: callRedact.redactedSecrets,
      },
      policyFirewallBlockSample: {
        blocked: Boolean(callBlocked.blocked),
        code: callBlocked.code,
        tool_id: callBlocked.tool_id,
        rule: callBlocked.rule,
        reason: callBlocked.error,
      },
      metrics: budget.metrics,
    }

    if (flags.json) {
      stdout.write(JSON.stringify(payload, null, 2) + '\n')
      return 0
    }

    stdout.write(`\n${s.bold(s.cyan(`ToolSlim v${VERSION} — Live 60-Tool MCP Context Diet Demo`))}\n`)
    stdout.write(`${s.dim('Real child-process downstream MCP server · Zero API keys · Zero runtime deps')}\n\n`)

    stdout.write(`${s.bold('1. Context Diet & Schema Compaction')}\n`)
    stdout.write(`   Downstream Catalog : ${s.bold(String(budget.diet.toolCount))} enterprise MCP tools (synced in ${syncRes.durationMs}ms)\n`)
    stdout.write(`   Raw Context Cost   : ${s.red(`${budget.diet.rawCatalogTokens.toLocaleString()} tokens/turn`)}\n`)
    stdout.write(`   ToolSlim 4 Tools   : ${s.green(`${budget.diet.metaToolsTokens.toLocaleString()} tokens/turn`)} (${META_TOOLS.map((t) => t.name).join(', ')})\n`)
    stdout.write(`   Token Reduction    : ${s.bold(s.green(renderBar(budget.diet.reductionPercent)))} (${s.green(`-${budget.diet.savedTokens.toLocaleString()} tokens/turn`)})\n\n`)

    stdout.write(`${s.bold('2. BM25 + Token-Overlap Lazy Discovery')}\n`)
    stdout.write(`   Query "github pull request review diff" -> ${s.cyan(searchPr.tools[0]?.tool_id || 'none')} (score=${searchPr.tools[0]?.score})\n`)
    stdout.write(`   Query "postgres slow sql query"         -> ${s.cyan(searchSql.tools[0]?.tool_id || 'none')} (score=${searchSql.tools[0]?.score})\n`)
    if (inspectRes.ok) {
      stdout.write(`   Lazy Inspect 1 Schema                   -> ${inspectRes.tool.tool_id}: ${inspectRes.tokenStats.originalTokens} -> ${inspectRes.tokenStats.compactTokens} tokens (-${inspectRes.tokenStats.reductionPercent}%)\n\n`)
    }

    stdout.write(`${s.bold('3. Live Downstream Routing, Secret Redaction & Policy Firewall')}\n`)
    stdout.write(`   ${s.green('PASS')} Safe call    : ${callOk.tool_id} executed in ${callOk.durationMs}ms\n`)
    stdout.write(`   ${s.yellow('MASK')} Redaction    : ${callRedact.tool_id} auto-redacted ${s.bold(String(callRedact.redactedSecrets))} credential(s) in response\n`)
    stdout.write(`   ${s.red('DENY')} Policy Block : ${callBlocked.tool_id} -> ${callBlocked.code} (${callBlocked.rule})\n\n`)
    return 0
  } finally {
    await engine.close()
  }
}

function handleAnalyze({ flags, stdout }) {
  const s = createStyler(stdout)
  const report = analyzeHostBloat({ userHome: flags['user-home'] || undefined })

  if (flags.json) {
    stdout.write(JSON.stringify(report, null, 2) + '\n')
    return 0
  }

  stdout.write(`\n${s.bold(s.cyan(`ToolSlim v${VERSION} — Host MCP Context Bloat Analyzer`))}\n\n`)
  for (const host of report.hosts) {
    const status = host.toolslimInstalled
      ? s.green('ToolSlim installed')
      : host.hostPresent
        ? (host.serverCount > 0 ? s.yellow(`${host.serverCount} MCP server(s)`) : s.dim('0 MCP servers'))
        : s.gray('not detected')

    stdout.write(`  ${s.bold(host.name.padEnd(24))} ${status}\n`)
    if (host.serverCount > 0) {
      stdout.write(`    Config  : ${s.dim(host.configPath)}\n`)
      stdout.write(`    Bloat   : ~${host.estimatedTools} tools · ~${s.red(host.estimatedRawTokens.toLocaleString())} raw tokens/turn\n`)
      stdout.write(`    Savings : ${s.green(renderBar(host.estimatedReductionPercent))} (-${host.estimatedSavedTokens.toLocaleString()} tokens/turn)\n`)
    }
  }

  const sum = report.summary
  stdout.write(`\n${s.bold('Aggregate Summary')}\n`)
  stdout.write(`  Unique MCP Servers : ${sum.uniqueServerCount} (~${sum.totalUniqueTools} tools)\n`)
  stdout.write(`  Estimated Raw Cost : ~${sum.totalUniqueRawTokens.toLocaleString()} tokens/turn\n`)
  stdout.write(`  ToolSlim Overhead  : ${sum.toolslimMetaTokens} tokens/turn (4 meta-tools)\n`)
  if (sum.totalUniqueRawTokens > 0) {
    stdout.write(`  Projected Savings  : ${s.bold(s.green(`${sum.totalUniqueSavedTokens.toLocaleString()} tokens/turn (${sum.totalUniqueReductionPercent}%)`))}\n`)
  }
  stdout.write(`\n${s.bold('Recommendation')}\n`)
  for (const rec of report.recommendations) {
    stdout.write(`  • ${rec}\n`)
  }
  stdout.write('\n')
  return 0
}

async function handleSearch({ args, flags, stdout, stderr }) {
  const s = createStyler(stdout)
  const query = args.join(' ').trim()
  if (!query) {
    stderr.write('Error: missing search query. Example: toolslim search --demo "postgres query"\n')
    return 1
  }

  const overrides = {}
  if (flags.demo) {
    overrides.servers = buildDemoServerConfig()
  }
  if (flags['read-only']) {
    overrides.policy = { readOnlyMode: true }
  }

  const engine = new ToolSlimEngine({
    configPath: typeof flags.config === 'string' ? flags.config : null,
    persistEvents: false,
    configOverrides: overrides,
  })

  try {
    if (engine.pool.listServerIds().length === 0) {
      const msg = 'No downstream MCP servers configured. Add servers to ~/.toolslim/config.json or pass --demo to search the built-in 60-tool catalog.'
      if (flags.json) {
        stdout.write(JSON.stringify({ ok: false, error: msg, tools: [] }, null, 2) + '\n')
      } else {
        stderr.write(`${msg}\n`)
      }
      return 1
    }

    await engine.syncCatalog({ force: false, keepAlive: false })
    const res = await engine.searchTools({
      query,
      limit: flags.limit ? Number.parseInt(String(flags.limit), 10) : 5,
      server: typeof flags.server === 'string' ? flags.server : null,
    })

    if (flags.json) {
      stdout.write(JSON.stringify(res, null, 2) + '\n')
      return 0
    }

    stdout.write(`\n${s.bold(s.cyan(`BM25 Search: "${query}"`))} (${res.returned}/${res.totalIndexedTools} indexed tools)\n\n`)
    for (const hit of res.tools) {
      const tag = hit.policy === 'blocked' ? s.red('[BLOCKED]') : s.green('[ALLOW]')
      stdout.write(`  ${tag} ${s.bold(hit.tool_id)} ${s.dim(`score=${hit.score}`)}\n`)
      stdout.write(`         ${s.cyan(hit.signature)}\n`)
      stdout.write(`         ${s.dim(hit.description)}\n\n`)
    }
    return 0
  } finally {
    await engine.close()
  }
}

function resolveInstallTargets(flags, userHome) {
  if (flags.all || flags.target === 'all') {
    return [...SUPPORTED_HOSTS]
  }
  if (typeof flags.target === 'string' && flags.target.trim()) {
    return flags.target.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean)
  }
  // 默认只安装到本机已检测到的宿主；若一个都没检测到则返回全部以提示清晰
  const detected = inspectHostConfigs(userHome).filter((h) => h.hostPresent).map((h) => h.id)
  return detected.length > 0 ? detected : [...SUPPORTED_HOSTS]
}

function handleInstall({ isUninstall, flags, stdout }) {
  const s = createStyler(stdout)
  const userHome = typeof flags['user-home'] === 'string' ? flags['user-home'] : undefined
  const targets = resolveInstallTargets(flags, userHome)
  const dryRun = Boolean(flags['dry-run'])
  const mode = flags.npx ? 'npx' : 'local'
  const configPath = typeof flags.config === 'string' ? flags.config : null

  const results = targets.map((hostId) =>
    isUninstall
      ? uninstallFromHost(hostId, { userHome, dryRun })
      : installIntoHost(hostId, { userHome, dryRun, mode, configPath }),
  )

  if (flags.json) {
    stdout.write(JSON.stringify({ ok: true, action: isUninstall ? 'uninstall' : 'install', dryRun, results }, null, 2) + '\n')
    return 0
  }

  const verb = isUninstall ? 'Uninstall' : 'Install'
  stdout.write(`\n${s.bold(s.cyan(`ToolSlim ${verb}${dryRun ? ' (dry-run)' : ''}`))}\n\n`)
  for (const r of results) {
    const icon = isUninstall ? (r.changed ? s.green('REMOVED') : s.dim('SKIPPED')) : s.green('CONFIGURED')
    stdout.write(`  ${icon} ${s.bold(r.name.padEnd(24))} ${s.dim(r.configPath)}\n`)
    if (r.backupPath) {
      stdout.write(`          backup -> ${s.dim(r.backupPath)}\n`)
    }
  }
  stdout.write('\n')
  return 0
}

async function handleServe({ flags, stderr }) {
  const overrides = {}
  if (flags.demo) overrides.servers = buildDemoServerConfig()
  if (flags['read-only']) overrides.policy = { readOnlyMode: true }

  const engine = new ToolSlimEngine({
    configPath: typeof flags.config === 'string' ? flags.config : null,
    configOverrides: overrides,
  })

  const mcp = startMcpServer({ engine })

  const shutdown = async () => {
    await mcp.close()
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)

  // 保持事件循环活跃直到 stdin 结束
  await new Promise((resolveDone) => {
    process.stdin.once('end', resolveDone)
    process.stdin.once('close', resolveDone)
  })
  await mcp.close().catch((err) => {
    stderr.write(`[toolslim] shutdown warning: ${err.message}\n`)
  })
  return 0
}

async function handleUi({ flags, stdout }) {
  const s = createStyler(stdout)
  const overrides = {}
  if (flags.demo) overrides.servers = buildDemoServerConfig()
  if (flags['read-only']) overrides.policy = { readOnlyMode: true }

  const engine = new ToolSlimEngine({
    configPath: typeof flags.config === 'string' ? flags.config : null,
    configOverrides: overrides,
  })

  if (engine.pool.listServerIds().length > 0) {
    await engine.syncCatalog({ force: false, keepAlive: true })
  }

  const port = flags.port !== undefined ? Number.parseInt(String(flags.port), 10) : engine.config.uiPort
  const ui = await startDashboardServer({ engine, port })

  stdout.write(`\n${s.bold(s.cyan(`ToolSlim Live Savings Dashboard v${VERSION}`))}\n`)
  stdout.write(`  Bound Host : ${ui.host}:${ui.port} (loopback only)\n`)
  stdout.write(`  Access URL : ${s.green(ui.accessUrl)}\n`)
  stdout.write(`  Auth Token : ${s.dim(ui.authToken)}\n`)
  stdout.write(`  Press Ctrl+C to stop.\n\n`)

  await new Promise((resolveStop) => {
    const stop = async () => {
      await ui.close()
      await engine.close()
      resolveStop()
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
  return 0
}

/**
 * CLI 主调度函数（便于直接单测和 bin/toolslim.js 调用）。
 */
export async function runCli(argv = [], io = {}) {
  const stdout = io.stdout || process.stdout
  const stderr = io.stderr || process.stderr
  const { command, args, flags } = parseArgs(argv)

  if (flags.version || command === 'version') {
    stdout.write(`toolslim v${VERSION}\n`)
    return 0
  }

  if (flags.help || !command || command === 'help') {
    printHelp(stdout)
    return 0
  }

  try {
    switch (command) {
      case 'demo':
        return await handleDemo({ flags, stdout })
      case 'analyze':
        return handleAnalyze({ flags, stdout })
      case 'search':
        return await handleSearch({ args, flags, stdout, stderr })
      case 'install':
        return handleInstall({ isUninstall: false, flags, stdout })
      case 'uninstall':
        return handleInstall({ isUninstall: true, flags, stdout })
      case 'serve':
        return await handleServe({ flags, stderr })
      case 'ui':
        return await handleUi({ flags, stdout })
      default:
        stderr.write(`Unknown command "${command}". Run \`toolslim --help\` for usage.\n`)
        return 1
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (flags.json) {
      stdout.write(JSON.stringify({ ok: false, error: msg }, null, 2) + '\n')
    } else {
      stderr.write(`Error: ${msg}\n`)
    }
    return 1
  }
}
