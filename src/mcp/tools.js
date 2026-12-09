/**
 * ToolSlim 4-Meta-Tool 超紧凑 MCP 工具定义与执行分发器。
 *
 * 核心价值：
 * - 无论下游挂接多少个 MCP Server（50、150 还是 500 个工具），
 *   宿主 LLM 初始上下文仅加载这 4 个元工具（实测总开销 < 450 tokens，远低于 900 tokens 上限），
 *   一举削减 85%~97% 的 MCP Schema 上下文膨胀！
 */

import { estimateTokens } from '../core/compactor.js'

export const META_TOOLS = Object.freeze([
  {
    name: 'slim_search_tools',
    description: 'BM25 search across indexed downstream MCP tools. Returns compact top-K signatures.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: 'Intent keywords or tool name.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Max results (default 5).' },
        server: { type: 'string', description: 'Optional downstream server filter.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'slim_inspect_tool',
    description: 'Lazily fetch the compacted schema and policy status of one tool_id.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tool_id: { type: 'string', description: 'Tool id from slim_search_tools (server:name).' },
      },
      required: ['tool_id'],
    },
  },
  {
    name: 'slim_call_tool',
    description: 'Execute a downstream MCP tool_id with policy firewall and secret redaction.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tool_id: { type: 'string', description: 'Target tool id (server:name).' },
        arguments: { type: 'object', description: 'Tool arguments object.' },
      },
      required: ['tool_id'],
    },
  },
  {
    name: 'slim_budget_stats',
    description: 'Return live token savings, call metrics, policy blocks, and server health.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
])

export const META_TOOLS_TOKEN_ESTIMATE = Object.freeze(estimateTokens(META_TOOLS))

function okJson(payload) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  }
}

function errJson(payload) {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  }
}

/**
 * 执行 ToolSlim 暴露的 4 个 MCP 元工具之一。
 */
export async function executeMcpTool(engine, name, args = {}) {
  const safeArgs = args && typeof args === 'object' ? args : {}

  try {
    switch (name) {
      case 'slim_search_tools': {
        if (typeof safeArgs.query !== 'string' || !safeArgs.query.trim()) {
          return errJson({ ok: false, code: 'INVALID_ARGS', error: 'query must be a non-empty string' })
        }
        const res = await engine.searchTools({
          query: safeArgs.query,
          limit: safeArgs.limit,
          server: safeArgs.server || null,
        })
        return okJson(res)
      }

      case 'slim_inspect_tool': {
        if (typeof safeArgs.tool_id !== 'string' || !safeArgs.tool_id.trim()) {
          return errJson({ ok: false, code: 'INVALID_ARGS', error: 'tool_id must be a non-empty string' })
        }
        const res = await engine.inspectTool(safeArgs.tool_id)
        return res.ok ? okJson(res) : errJson(res)
      }

      case 'slim_call_tool': {
        if (typeof safeArgs.tool_id !== 'string' || !safeArgs.tool_id.trim()) {
          return errJson({ ok: false, code: 'INVALID_ARGS', error: 'tool_id must be a non-empty string' })
        }
        const res = await engine.callTool(safeArgs.tool_id, safeArgs.arguments || {})
        return res.ok ? okJson(res) : errJson(res)
      }

      case 'slim_budget_stats': {
        const res = await engine.getBudgetStats()
        return okJson(res)
      }

      default:
        return errJson({
          ok: false,
          code: 'UNKNOWN_META_TOOL',
          error: `Unknown ToolSlim meta-tool "${name}". Available tools: ${META_TOOLS.map((t) => t.name).join(', ')}`,
        })
    }
  } catch (error) {
    return errJson({
      ok: false,
      code: (error && error.code) || 'TOOLSLIM_ERROR',
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
