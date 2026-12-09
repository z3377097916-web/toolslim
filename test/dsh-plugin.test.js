import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { ToolSlimEngine } from '../src/core/engine.js'
import * as dshPlugin from '../src/dsh/plugin.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const MOCK_SERVER = resolve(__dirname, '../src/proxy/mock-upstream-server.js')

test('DSH Cordis plugin exports expected metadata and registers 4 native slim_* tools with cleanup', async () => {
  assert.equal(dshPlugin.name, 'toolslim')
  assert.deepEqual(dshPlugin.inject, ['tools'])
  assert.equal(typeof dshPlugin.apply, 'function')
  assert.equal(typeof dshPlugin.loadHarnessModule, 'function')

  const registeredTools = new Map()
  const effectCleanups = []
  let disposedCount = 0

  const mockCtx = {
    logger: { info: () => {}, warn: () => {} },
    tools: {
      register: (toolDef) => {
        registeredTools.set(toolDef.name, toolDef)
        return () => {
          disposedCount += 1
          registeredTools.delete(toolDef.name)
        }
      },
    },
    effect: (fn) => {
      const cleanup = fn()
      if (typeof cleanup === 'function') effectCleanups.push(cleanup)
    },
  }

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

  try {
    const mounted = await dshPlugin.apply(mockCtx, {
      engine,
      _defineTool: (spec) => spec,
    })

    assert.equal(mounted.registered, 4)
    assert.deepEqual(
      [...registeredTools.keys()],
      ['slim_search_tools', 'slim_inspect_tool', 'slim_call_tool', 'slim_budget_stats'],
    )

    // Execute all 4 native DSH tools
    const searchOut = await registeredTools.get('slim_search_tools').execute({ query: 'stripe invoice', limit: 2 })
    assert.equal(searchOut.ok, true)
    assert.ok(searchOut.summary.includes('enterprise:stripe_list_invoices'))

    const inspectOut = await registeredTools.get('slim_inspect_tool').execute({ tool_id: 'enterprise:stripe_list_invoices' })
    assert.equal(inspectOut.ok, true)
    assert.ok(inspectOut.summary.includes('compacted tokens'))

    const callSafe = await registeredTools.get('slim_call_tool').execute({
      tool_id: 'enterprise:stripe_list_invoices',
      argumentsJson: '{"status":"open"}',
    })
    assert.equal(callSafe.ok, true)

    const callBlocked = await registeredTools.get('slim_call_tool').execute({
      tool_id: 'enterprise:stripe_delete_customer',
      argumentsJson: '{"customer_id":"cus_123"}',
    })
    assert.equal(callBlocked.ok, false)
    assert.ok(callBlocked.summary.includes('blocked by policy'))

    const statsOut = await registeredTools.get('slim_budget_stats').execute({})
    assert.equal(statsOut.ok, true)
    assert.ok(statsOut.summary.includes('reduction'))

    // Verify ctx.effect cleanup cleanly disposes all 4 tools
    assert.equal(effectCleanups.length, 1)
    effectCleanups[0]()
    assert.equal(disposedCount, 4)
    assert.equal(registeredTools.size, 0)
  } finally {
    await engine.close()
  }
})
