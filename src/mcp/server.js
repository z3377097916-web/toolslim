/**
 * ToolSlim 4-Meta-Tool 标准 MCP stdio Server。
 *
 * 无论后台代理多少下游 MCP Server，对宿主客户端仅暴露 4 个超紧凑元工具（总计 <900 tokens）：
 * - slim_search_tools
 * - slim_inspect_tool
 * - slim_call_tool
 * - slim_budget_stats
 */

import { ToolSlimEngine } from '../core/engine.js'
import { MCP_PROTOCOL_VERSION, StdioJsonRpcTransport } from './protocol.js'
import { executeMcpTool, META_TOOLS } from './tools.js'

export const SERVER_INFO = Object.freeze({
  name: 'toolslim',
  version: '1.0.0',
})

/**
 * 启动 ToolSlim MCP stdio 服务器。
 */
export function startMcpServer(options = {}) {
  const engine = options.engine || new ToolSlimEngine(options)
  const input = options.input || process.stdin
  const output = options.output || process.stdout
  const autoShutdown = options.autoShutdown !== false

  const transport = new StdioJsonRpcTransport({
    input,
    output,
    onError: (err) => {
      if (options.stderr !== false) {
        process.stderr.write(`[toolslim-mcp] transport error: ${err instanceof Error ? err.message : String(err)}\n`)
      }
    },
    onMessage: async (msg) => {
      await handleJsonRpcMessage(msg, transport, engine)
    },
    onClose: () => {
      if (autoShutdown) {
        engine.close().catch(() => {})
      }
    },
  })

  transport.start()
  return {
    transport,
    engine,
    close: async () => {
      transport.stop()
      await engine.close()
    },
  }
}

async function handleJsonRpcMessage(msg, transport, engine) {
  if (!msg || typeof msg !== 'object') return
  const { id, method, params } = msg
  const isNotification = id === undefined || id === null

  const reply = (result) => {
    if (!isNotification) {
      transport.send({ jsonrpc: '2.0', id, result })
    }
  }

  const fail = (code, message, data) => {
    if (!isNotification) {
      transport.send({
        jsonrpc: '2.0',
        id,
        error: data === undefined ? { code, message } : { code, message, data },
      })
    }
  }

  try {
    switch (method) {
      case 'initialize': {
        const requestedVersion = params && typeof params.protocolVersion === 'string'
          ? params.protocolVersion
          : MCP_PROTOCOL_VERSION
        reply({
          protocolVersion: requestedVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: SERVER_INFO,
          instructions:
            'ToolSlim proxies all downstream MCP servers through 4 compact meta-tools to eliminate context bloat. ' +
            '1) Call slim_search_tools(query) to discover relevant tools, ' +
            '2) Call slim_inspect_tool(tool_id) when you need exact schema details, ' +
            '3) Call slim_call_tool(tool_id, arguments) to execute safely through the policy firewall, ' +
            '4) Call slim_budget_stats() to check live token savings and server health.',
        })
        return
      }

      case 'notifications/initialized':
      case 'initialized':
        return

      case 'ping':
        reply({})
        return

      case 'tools/list':
        reply({ tools: META_TOOLS })
        return

      case 'tools/call': {
        const toolName = params && typeof params.name === 'string' ? params.name : ''
        const toolArgs = params && typeof params.arguments === 'object' ? params.arguments : {}
        if (!toolName) {
          fail(-32602, 'Invalid params: missing tool name')
          return
        }
        const result = await executeMcpTool(engine, toolName, toolArgs)
        reply(result)
        return
      }

      case 'resources/list':
        reply({ resources: [] })
        return

      case 'prompts/list':
        reply({ prompts: [] })
        return

      default:
        if (!isNotification) {
          fail(-32601, `Method not found: ${String(method)}`)
        }
    }
  } catch (error) {
    fail(-32603, error instanceof Error ? error.message : String(error))
  }
}
