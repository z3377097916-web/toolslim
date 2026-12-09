/**
 * DeepSeek Harness (DSH) 原生 Cordis 插件适配器。
 *
 * 安装方式：
 *   dsh plugin --profile web add github:z3377097916-web/toolslim
 *
 * 特性：
 * - 同时兼容常规 node_modules 与 Electron Desktop app.asar 打包部署
 * - 在 DSH 中原生注册 4 个超紧凑 slim_* 工具：
 *   `slim_search_tools`、`slim_inspect_tool`、`slim_call_tool`、`slim_budget_stats`
 * - 严格遵守安全规范：不在 DSH 宿主暴露任何无鉴权 HTTP 路由
 * - 通过 ctx.effect 注册完整清理器，支持热重载与干净卸载（同时优雅关闭下游 MCP 子进程）
 */

import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ToolSlimEngine } from '../core/engine.js'

export const name = 'toolslim'
export const inject = ['tools']

let defineToolCache = null

function pickExport(mod, key) {
  const fn = (mod && mod[key]) || (mod && mod.default && mod.default[key])
  return typeof fn === 'function' ? fn : null
}

/**
 * 兼容普通 npm/pnpm 安装与 Electron app.asar 打包运行的 DSH 模块加载器。
 */
export async function loadHarnessModule(specifier) {
  const errors = []
  try {
    return await import(specifier)
  } catch (error) {
    errors.push(`direct import: ${error && error.code ? error.code : String(error && error.message)}`)
  }

  const bases = []
  if (process.argv[1]) bases.push(process.argv[1])
  if (process.argv[2]) bases.push(join(process.argv[2], '_'))
  bases.push(process.execPath)

  for (const base of bases) {
    try {
      const resolved = createRequire(base).resolve(specifier)
      return await import(pathToFileURL(resolved).href)
    } catch (error) {
      errors.push(`${base}: ${error && error.code ? error.code : String(error && error.message)}`)
    }
  }
  throw new Error(`Unable to resolve DSH module "${specifier}": ${errors.join('; ')}`)
}

export async function loadDefineTool(customLoader) {
  if (typeof customLoader === 'function') return customLoader
  if (defineToolCache) return defineToolCache
  const mod = await loadHarnessModule('@deepseek-ai/dsh-tools')
  const fn = pickExport(mod, 'defineTool')
  if (!fn) throw new Error('@deepseek-ai/dsh-tools did not export defineTool')
  defineToolCache = fn
  return fn
}

/**
 * 构造符合 DSH defineTool 契约的 4 个原生 slim_* 工具定义。
 */
export function buildDshToolSpecs(engine) {
  const jsonOutput = {
    schema: {
      type: 'object',
      additionalProperties: true,
      properties: {
        ok: { type: 'boolean', required: true, description: 'Whether the ToolSlim operation succeeded.' },
        summary: { type: 'string', required: true, description: 'Concise human-readable summary.' },
        dataJson: { type: 'string', required: true, description: 'Structured JSON payload.' },
      },
    },
    render: (_args, value) => [{
      type: 'text',
      text: `${value.summary}\n\n${value.dataJson}`,
    }],
  }

  const wrap = (fn) => async (args, exec) => {
    try {
      const { summary, data, ok = true } = await fn(args || {}, exec || {})
      return {
        ok: Boolean(ok),
        summary,
        dataJson: JSON.stringify(data, null, 2),
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        summary: `ToolSlim error: ${msg}`,
        dataJson: JSON.stringify({
          ok: false,
          code: (error && error.code) || 'TOOLSLIM_ERROR',
          error: msg,
        }, null, 2),
      }
    }
  }

  return [
    {
      name: 'slim_search_tools',
      description: 'BM25 + token-overlap search across indexed downstream MCP tools. Returns compact top-K signatures to save 85-95% context tokens.',
      parameters: {
        query: { type: 'string', required: true, description: 'Natural language intent or tool name keywords.' },
        limit: { type: 'number', description: 'Maximum tools to return (1-20, default 5).' },
        server: { type: 'string', description: 'Optional downstream MCP server name filter.' },
      },
      output: jsonOutput,
      execute: wrap(async (args) => {
        const res = await engine.searchTools({
          query: args.query,
          limit: args.limit,
          server: args.server || null,
        })
        const names = res.tools.map((t) => t.tool_id).join(', ') || 'none'
        return {
          ok: true,
          summary: `Found ${res.returned}/${res.totalIndexedTools} matching tool(s): ${names}.`,
          data: res,
        }
      }),
    },
    {
      name: 'slim_inspect_tool',
      description: 'Lazily fetch the compacted JSON Schema and policy status for one discovered downstream tool_id.',
      parameters: {
        tool_id: { type: 'string', required: true, description: 'Tool identifier from slim_search_tools (server:tool_name).' },
      },
      output: jsonOutput,
      execute: wrap(async (args) => {
        const res = await engine.inspectTool(args.tool_id)
        if (!res.ok) {
          return { ok: false, summary: res.error, data: res }
        }
        return {
          ok: true,
          summary: `Inspected ${res.tool.tool_id} (${res.tokenStats.compactTokens} compacted tokens vs ${res.tokenStats.originalTokens} raw, policy=${res.policy.allowed ? 'allowed' : 'blocked'}).`,
          data: res,
        }
      }),
    },
    {
      name: 'slim_call_tool',
      description: 'Execute a downstream MCP tool_id (spawning lazily if needed) with dangerous-tool policy firewall and secret redaction.',
      parameters: {
        tool_id: { type: 'string', required: true, description: 'Target tool identifier (server:tool_name).' },
        argumentsJson: { type: 'string', description: 'JSON object string of arguments to pass to the downstream tool (default "{}").' },
      },
      output: jsonOutput,
      execute: wrap(async (args) => {
        let parsedArgs = {}
        if (args.arguments && typeof args.arguments === 'object') {
          parsedArgs = args.arguments
        } else if (typeof args.argumentsJson === 'string' && args.argumentsJson.trim()) {
          parsedArgs = JSON.parse(args.argumentsJson)
        }
        const res = await engine.callTool(args.tool_id, parsedArgs)
        return {
          ok: res.ok,
          summary: res.ok
            ? `Executed ${res.tool_id} in ${res.durationMs}ms (redactedSecrets=${res.redactedSecrets}).`
            : `Tool ${args.tool_id} ${res.blocked ? 'blocked by policy' : 'failed'}: ${res.error}`,
          data: res,
        }
      }),
    },
    {
      name: 'slim_budget_stats',
      description: 'Return live ToolSlim token savings, reduction percentage, call metrics, policy blocks, and downstream MCP server health.',
      parameters: {},
      output: jsonOutput,
      execute: wrap(async () => {
        const res = await engine.getBudgetStats()
        return {
          ok: true,
          summary: `Context diet: ${res.diet.rawCatalogTokens} -> ${res.diet.metaToolsTokens} tokens (${res.diet.reductionPercent}% reduction, ${res.diet.savedTokens} saved/turn across ${res.diet.toolCount} tools).`,
          data: res,
        }
      }),
    },
  ]
}

/**
 * Cordis 插件生命周期入口。
 */
export async function apply(ctx, pluginConfig = {}) {
  const logger = ctx && ctx.logger ? ctx.logger : { info: () => {}, warn: () => {} }
  const ownsEngine = !pluginConfig.engine
  const engine = pluginConfig.engine || new ToolSlimEngine({ configOverrides: pluginConfig })

  let defineTool
  try {
    defineTool = await loadDefineTool(pluginConfig._defineTool)
  } catch (error) {
    logger.warn(`toolslim: failed to load defineTool from @deepseek-ai/dsh-tools: ${error instanceof Error ? error.message : String(error)}`)
    return { registered: 0, engine }
  }

  const specs = buildDshToolSpecs(engine)
  const disposers = []

  for (const spec of specs) {
    const toolDef = defineTool(spec)
    const dispose = ctx.tools.register(toolDef)
    if (typeof dispose === 'function') {
      disposers.push(dispose)
    }
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          // 忽略卸载阶段次生异常
        }
      }
      if (ownsEngine) {
        engine.close().catch(() => {})
      }
    })
  }

  logger.info(`toolslim: registered ${specs.length} MCP context-diet tools in DeepSeek Harness`)
  return { registered: specs.length, engine, disposers }
}
