import assert from 'node:assert/strict'
import test from 'node:test'
import {
  compactDescription,
  compactJsonSchema,
  compactTool,
  computeCatalogDietStats,
  estimateTokens,
} from '../src/core/compactor.js'
import { META_TOOLS, META_TOOLS_TOKEN_ESTIMATE } from '../src/mcp/tools.js'
import { buildMockEnterpriseCatalog } from '../src/proxy/mock-upstream-server.js'

test('META_TOOLS exposes exactly 4 ultra-compact meta-tools under 900 tokens total', () => {
  assert.equal(META_TOOLS.length, 4)
  assert.deepEqual(
    META_TOOLS.map((t) => t.name),
    ['slim_search_tools', 'slim_inspect_tool', 'slim_call_tool', 'slim_budget_stats'],
  )
  assert.ok(
    META_TOOLS_TOKEN_ESTIMATE.tokens < 900,
    `Expected meta-tools < 900 tokens, got ${META_TOOLS_TOKEN_ESTIMATE.tokens}`,
  )
  assert.ok(META_TOOLS_TOKEN_ESTIMATE.charEstimate > 0)
  assert.ok(META_TOOLS_TOKEN_ESTIMATE.jsonTokenEstimate > 0)
})

test('estimateTokens computes both chars/4 and structural JSON token estimates', () => {
  const sample = { name: 'github_list_issues', properties: { owner: { type: 'string' }, limit: { type: 'integer' } } }
  const est = estimateTokens(sample)
  assert.ok(est.tokens > 0)
  assert.equal(est.charEstimate, Math.ceil(JSON.stringify(sample).length / 4))
  assert.ok(est.jsonTokenEstimate > 0)
  assert.equal(estimateTokens('').tokens, 0)
})

test('compactDescription strips markdown examples and verbose trailing notes', () => {
  const raw = 'Fetch pull request diff stats. ```json\n{"owner":"foo"}\n``` Examples: {"owner":"acme","repo":"app"}. Notes: Avoid tight polling loops.'
  const out = compactDescription(raw, 120)
  assert.ok(out.includes('Fetch pull request diff stats.'))
  assert.ok(!out.includes('Examples:'))
  assert.ok(!out.includes('Avoid tight polling'))
  assert.ok(out.length <= 120)
})

test('compactJsonSchema strips metadata while preserving required fields and types', () => {
  const schema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'QueryInput',
    type: 'object',
    additionalProperties: true,
    required: ['sql'],
    properties: {
      sql: {
        title: 'SQL Statement',
        type: 'string',
        description: 'Execute a parameterized SELECT query. Examples: SELECT 1; Notes: read replica only.',
        examples: ['SELECT * FROM orders LIMIT 10'],
      },
      format: {
        type: 'string',
        enum: ['json', 'csv'],
        deprecated: false,
      },
    },
  }

  const compacted = compactJsonSchema(schema)
  assert.equal(compacted.$schema, undefined)
  assert.equal(compacted.title, undefined)
  assert.equal(compacted.additionalProperties, undefined)
  assert.deepEqual(compacted.required, ['sql'])
  assert.equal(compacted.properties.sql.type, 'string')
  assert.equal(compacted.properties.sql.examples, undefined)
  assert.equal(compacted.properties.sql.title, undefined)
  assert.deepEqual(compacted.properties.format.enum, ['json', 'csv'])
  assert.equal(compacted.properties.format.deprecated, undefined)
})

test('compactTool and computeCatalogDietStats prove >90% reduction across 60 enterprise tools', () => {
  const rawCatalog = buildMockEnterpriseCatalog()
  assert.equal(rawCatalog.length, 60)

  const compacted = rawCatalog.map((tool) => compactTool(tool, 'enterprise'))
  for (const entry of compacted) {
    assert.ok(entry.stats.compactTokens < entry.stats.originalTokens)
    assert.ok(entry.stats.savedTokens > 0)
    assert.ok(entry.stats.reductionPercent > 20)
    assert.ok(entry.signature.startsWith(`enterprise:${entry.name}(`))
  }

  const diet = computeCatalogDietStats(compacted, META_TOOLS_TOKEN_ESTIMATE.tokens)
  assert.equal(diet.toolCount, 60)
  assert.ok(diet.rawCatalogTokens > 10_000, `Expected realistic raw bloat > 10k tokens, got ${diet.rawCatalogTokens}`)
  assert.ok(diet.reductionPercent > 90, `Expected >90% reduction, got ${diet.reductionPercent}%`)
  assert.ok(diet.schemaCompactionPercent > 45, `Expected >45% pure schema compaction, got ${diet.schemaCompactionPercent}%`)
  assert.equal(diet.savedTokens, diet.rawCatalogTokens - diet.metaToolsTokens)
})
