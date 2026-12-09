import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { ToolSlimEngine } from '../src/core/engine.js'
import { startDashboardServer } from '../src/ui/server.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const MOCK_SERVER = resolve(__dirname, '../src/proxy/mock-upstream-server.js')

test('Live Dashboard binds 127.0.0.1, enforces 256-bit Bearer auth, blocks CSRF Origin, and streams SSE', async () => {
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
      policy: { readOnlyMode: true, redactSecrets: true },
    },
  })
  await engine.syncCatalog({ force: true, keepAlive: true })

  const ui = await startDashboardServer({ engine, port: 0 })
  try {
    assert.equal(ui.host, '127.0.0.1')
    assert.equal(ui.authToken.length, 64)

    // 1. Health endpoint works
    const health = await fetch(`${ui.baseUrl}/health`)
    assert.equal(health.status, 200)

    // 2. Root without token serves auth lock screen (never exposes token)
    const locked = await fetch(`${ui.baseUrl}/`)
    const lockedHtml = await locked.text()
    assert.equal(locked.status, 200)
    assert.ok(lockedHtml.includes('Unlock Dashboard'))
    assert.ok(!lockedHtml.includes(ui.authToken))

    // 3. Root with valid token unlocks full dashboard
    const unlocked = await fetch(ui.accessUrl)
    const dashHtml = await unlocked.text()
    assert.equal(unlocked.status, 200)
    assert.ok(dashHtml.includes('ToolSlim Control Plane'))

    // 4. Unauthenticated and wrong-token API calls return 401
    const noAuth = await fetch(`${ui.baseUrl}/api/state`)
    assert.equal(noAuth.status, 401)
    const badAuth = await fetch(`${ui.baseUrl}/api/state`, {
      headers: { Authorization: 'Bearer 00000000000000000000000000000000' },
    })
    assert.equal(badAuth.status, 401)

    // 5. Cross-origin request is rejected with 403 even with valid Bearer token
    const csrf = await fetch(`${ui.baseUrl}/api/state`, {
      headers: {
        Authorization: `Bearer ${ui.authToken}`,
        Origin: 'https://evil-attacker.example',
      },
    })
    assert.equal(csrf.status, 403)

    // 6. Authenticated /api/state returns live token diet & 60 indexed tools
    const stateRes = await fetch(`${ui.baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${ui.authToken}` },
    })
    assert.equal(stateRes.status, 200)
    const state = await stateRes.json()
    assert.equal(state.ok, true)
    assert.equal(state.diet.toolCount, 60)
    assert.ok(state.diet.reductionPercent > 90)

    // 7. Authenticated /api/search & /api/call (allowed vs blocked)
    const searchRes = await fetch(`${ui.baseUrl}/api/search?q=postgres+sql&limit=3`, {
      headers: { Authorization: `Bearer ${ui.authToken}` },
    })
    const searchJson = await searchRes.json()
    assert.equal(searchJson.ok, true)
    assert.ok(searchJson.tools.length > 0)

    const blockedRes = await fetch(`${ui.baseUrl}/api/call`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ui.authToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ tool_id: 'enterprise:postgres_drop_table', arguments: { schema: 'public', table: 't' } }),
    })
    assert.equal(blockedRes.status, 403)
    const blockedJson = await blockedRes.json()
    assert.equal(blockedJson.blocked, true)

    // 8. Real-time SSE stream delivers connected + live search event
    const ac = new AbortController()
    const sseRes = await fetch(`${ui.baseUrl}/api/events?token=${ui.authToken}`, { signal: ac.signal })
    assert.equal(sseRes.status, 200)
    assert.ok((sseRes.headers.get('content-type') || '').includes('text/event-stream'))

    const reader = sseRes.body.getReader()
    const firstChunk = await reader.read()
    const firstText = new TextDecoder().decode(firstChunk.value)
    assert.ok(firstText.includes('"type":"connected"'))

    // Trigger live event and verify SSE pushes it
    const liveSearch = engine.searchTools({ query: 'github issues', limit: 2 })
    const secondChunk = await reader.read()
    await liveSearch
    const secondText = new TextDecoder().decode(secondChunk.value)
    assert.ok(secondText.includes('"type":"search"'))

    ac.abort()
  } finally {
    await ui.close()
    await engine.close()
  }
})
