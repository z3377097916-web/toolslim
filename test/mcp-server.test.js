import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { ToolSlimEngine } from '../src/core/engine.js'
import { StdioJsonRpcTransport } from '../src/mcp/protocol.js'
import { startMcpServer } from '../src/mcp/server.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const MOCK_SERVER = resolve(__dirname, '../src/proxy/mock-upstream-server.js')

function createTestClientPair(engine, framingMode = 'ndjson') {
  const clientToServer = new PassThrough()
  const serverToClient = new PassThrough()
  const mcp = startMcpServer({
    engine,
    input: clientToServer,
    output: serverToClient,
    stderr: false,
  })

  const pending = new Map()
  let nextId = 1
  const clientTransport = new StdioJsonRpcTransport({
    input: serverToClient,
    output: clientToServer,
    framingMode,
    sendParseError: false,
    onMessage: (msg) => {
      if (msg && msg.id !== undefined && pending.has(msg.id)) {
        const { resolve: res } = pending.get(msg.id)
        pending.delete(msg.id)
        res(msg)
      }
    },
  })
  clientTransport.start()

  const rpc = (method, params = {}) => new Promise((res) => {
    const id = nextId++
    pending.set(id, { resolve: res })
    clientTransport.send({ jsonrpc: '2.0', id, method, params }, framingMode)
  })

  return {
    rpc,
    close: async () => {
      clientTransport.stop()
      await mcp.close()
    },
  }
}

test('ToolSlim 4-Meta-Tool MCP server proxies 60-tool downstream server with >90% token savings and firewall', async () => {
  const engine = new ToolSlimEngine({
    persistEvents: false,
    configOverrides: {
      servers: {
        enterprise: {
          command: process.execPath,
          args: [MOCK_SERVER],
          lazy: true,
        },
      },
      policy: {
        readOnlyMode: true,
        redactSecrets: true,
      },
    },
  })

  const pair = createTestClientPair(engine, 'ndjson')
  try {
    const init = await pair.rpc('initialize', { protocolVersion: '2025-03-26' })
    assert.equal(init.result.serverInfo.name, 'toolslim')

    const listed = await pair.rpc('tools/list')
    assert.equal(listed.result.tools.length, 4)
    assert.deepEqual(
      listed.result.tools.map((t) => t.name),
      ['slim_search_tools', 'slim_inspect_tool', 'slim_call_tool', 'slim_budget_stats'],
    )

    // 1. BM25 search triggers automatic catalog sync of all 60 downstream tools
    const searchResp = await pair.rpc('tools/call', {
      name: 'slim_search_tools',
      arguments: { query: 'kubernetes pod logs container', limit: 3 },
    })
    const searchData = JSON.parse(searchResp.result.content[0].text)
    assert.equal(searchData.ok, true)
    assert.equal(searchData.totalIndexedTools, 60)
    assert.equal(searchData.tools[0].tool_id, 'enterprise:k8s_get_pod_logs')

    // 2. Lazy schema inspection
    const inspectResp = await pair.rpc('tools/call', {
      name: 'slim_inspect_tool',
      arguments: { tool_id: 'enterprise:k8s_get_pod_logs' },
    })
    const inspectData = JSON.parse(inspectResp.result.content[0].text)
    assert.equal(inspectData.ok, true)
    assert.equal(inspectData.policy.allowed, true)
    assert.ok(inspectData.tokenStats.compactTokens < inspectData.tokenStats.originalTokens)

    // 3. Safe call with secret redaction
    const diagResp = await pair.rpc('tools/call', {
      name: 'slim_call_tool',
      arguments: {
        tool_id: 'enterprise:fs_get_diagnostics_bundle',
        arguments: { include_env_sample: true },
      },
    })
    const diagData = JSON.parse(diagResp.result.content[0].text)
    assert.equal(diagData.ok, true)
    assert.ok(diagData.redactedSecrets >= 3)
    assert.ok(!diagResp.result.content[0].text.includes('99887766554433221100aabbccddeeff1122'))

    // 4. Destructive call blocked by read-only-mode policy firewall
    const dropResp = await pair.rpc('tools/call', {
      name: 'slim_call_tool',
      arguments: {
        tool_id: 'enterprise:postgres_drop_table',
        arguments: { schema: 'public', table: 'users' },
      },
    })
    assert.equal(dropResp.result.isError, true)
    const dropData = JSON.parse(dropResp.result.content[0].text)
    assert.equal(dropData.blocked, true)
    assert.equal(dropData.code, 'POLICY_READ_ONLY_BLOCKED')

    // 5. Budget stats verify >90% reduction and accurate telemetry
    const statsResp = await pair.rpc('tools/call', {
      name: 'slim_budget_stats',
      arguments: {},
    })
    const statsData = JSON.parse(statsResp.result.content[0].text)
    assert.equal(statsData.ok, true)
    assert.equal(statsData.diet.toolCount, 60)
    assert.ok(statsData.diet.reductionPercent > 90)
    assert.equal(statsData.metrics.toolCallsBlocked, 1)
    assert.equal(statsData.metrics.toolCallsSucceeded, 1)
    assert.ok(statsData.metrics.secretsRedacted >= 3)
  } finally {
    await pair.close()
  }
})

test('ToolSlim MCP server also auto-detects and replies in Content-Length framing', async () => {
  const engine = new ToolSlimEngine({ persistEvents: false })
  const pair = createTestClientPair(engine, 'content-length')
  try {
    const ping = await pair.rpc('ping')
    assert.deepEqual(ping.result, {})
    const listed = await pair.rpc('tools/list')
    assert.equal(listed.result.tools.length, 4)
  } finally {
    await pair.close()
  }
})
