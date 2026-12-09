import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { UpstreamPool } from '../src/proxy/pool.js'
import { buildSafeSpawnSpec } from '../src/proxy/spawn-util.js'
import { UpstreamMcpClient } from '../src/proxy/upstream.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const MOCK_SERVER = resolve(__dirname, '../src/proxy/mock-upstream-server.js')

test('buildSafeSpawnSpec handles Windows .cmd/.bat safely without shell:true', () => {
  const spec = buildSafeSpawnSpec({
    command: 'C:\\Program Files\\nodejs\\npx.cmd',
    args: ['-y', '@modelcontextprotocol/server-github', 'my arg & test'],
    platform: 'win32',
    env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
  })
  assert.equal(spec.bin, 'C:\\Windows\\System32\\cmd.exe')
  assert.equal(spec.options.shell, false)
  assert.equal(spec.options.windowsVerbatimArguments, true)
  assert.deepEqual(spec.args.slice(0, 3), ['/d', '/s', '/c'])
  assert.ok(spec.args[3].includes('npx.cmd'))
})

test('UpstreamMcpClient speaks real JSON-RPC 2.0 over NDJSON with 60-tool mock server', async () => {
  const client = new UpstreamMcpClient('mock-ndjson', {
    command: process.execPath,
    args: [MOCK_SERVER, '--framing', 'ndjson'],
    framing: 'ndjson',
  })

  try {
    const info = await client.connect()
    assert.equal(info.serverInfo.name, 'mock-enterprise-mcp-all')

    const tools = await client.listTools()
    assert.equal(tools.length, 60)

    const callRes = await client.callTool('github_get_pull_request', {
      owner: 'z3377097916-web',
      repo: 'toolslim',
      pull_number: 1,
    })
    assert.ok(Array.isArray(callRes.content))
    assert.ok(callRes.content[0].text.includes('github_get_pull_request'))
  } finally {
    await client.close()
  }
  assert.equal(client.connected, false)
})

test('UpstreamMcpClient auto-handles Content-Length framing with downstream MCP server', async () => {
  const client = new UpstreamMcpClient('mock-cl', {
    command: process.execPath,
    args: [MOCK_SERVER, '--framing', 'content-length', '--domain', 'postgres'],
    framing: 'content-length',
  })

  try {
    await client.connect()
    const tools = await client.listTools()
    assert.equal(tools.length, 8)
    assert.ok(tools.every((t) => t.name.startsWith('postgres_')))

    const pingRes = await client.ping()
    assert.deepEqual(pingRes, {})
  } finally {
    await client.close()
  }
})

test('UpstreamPool supports lazy spawn: sync -> idle close -> respawn on callTool', async () => {
  const pool = new UpstreamPool({
    servers: {
      github: {
        command: process.execPath,
        args: [MOCK_SERVER, '--domain', 'github'],
        lazy: true,
      },
    },
  })

  try {
    const syncRes = await pool.syncCatalog({ keepAlive: false })
    assert.equal(syncRes[0].ok, true)
    assert.equal(syncRes[0].toolCount, 10)

    // Lazy server should be closed/idle after sync with keepAlive=false
    const healthAfterSync = pool.getHealth()[0]
    assert.equal(healthAfterSync.status, 'idle')
    assert.equal(healthAfterSync.connected, false)

    // Calling a tool lazily spawns the server on demand
    const res = await pool.callTool('github', 'github_list_issues', { owner: 'acme', repo: 'demo' })
    assert.ok(res.content[0].text.includes('github_list_issues'))

    const healthAfterCall = pool.getHealth()[0]
    assert.equal(healthAfterCall.connected, true)
    assert.equal(healthAfterCall.callCount, 1)
  } finally {
    await pool.closeAll()
  }
})

test('UpstreamMcpClient enforces startupTimeoutMs on unresponsive child process and cleans up', async () => {
  const client = new UpstreamMcpClient('hang-test', {
    command: process.execPath,
    args: ['-e', 'setInterval(() => {}, 10000)'],
    startupTimeoutMs: 120,
  })

  try {
    await assert.rejects(
      () => client.connect(),
      (err) => err && err.code === 'UPSTREAM_TIMEOUT',
    )
  } finally {
    await client.close({ graceMs: 300 })
  }
  assert.equal(client.connected, false)
})
