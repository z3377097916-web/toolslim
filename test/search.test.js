import assert from 'node:assert/strict'
import test from 'node:test'
import { compactTool } from '../src/core/compactor.js'
import { tokenize, ToolSearchIndex } from '../src/core/search.js'
import { buildMockEnterpriseCatalog } from '../src/proxy/mock-upstream-server.js'

test('tokenize splits camelCase, PascalCase, snake_case, kebab-case, and stems plurals', () => {
  assert.deepEqual(
    tokenize('createPullRequest_v2:github/issues-list'),
    ['create', 'pull', 'request', 'v2', 'github', 'issue', 'list'],
  )
  assert.ok(tokenize('postgres_list_slow_queries').includes('postgres'))
  assert.ok(tokenize('postgres_list_slow_queries').includes('query'))
  assert.ok(tokenize('k8s_get_pod_logs').includes('k8s'))
  assert.ok(tokenize('aws_s3_list_objects').includes('s3'))
})

test('ToolSearchIndex ranks domain-relevant tools accurately with BM25 + token-overlap', () => {
  const catalog = buildMockEnterpriseCatalog().map((tool) => {
    const server = tool.name.split('_')[0]
    return compactTool(tool, server)
  })
  const index = new ToolSearchIndex()
  index.rebuild(catalog)
  assert.equal(index.size, 60)

  const prHits = index.search('github pull request diff reviews', { limit: 3 })
  assert.equal(prHits[0].tool_id, 'github:github_get_pull_request')
  assert.ok(prHits[0].bm25Score > 0)
  assert.ok(prHits[0].overlapScore > 0.7)

  const sqlHits = index.search('postgres slow sql queries latency', { limit: 3 })
  assert.equal(sqlHits[0].tool_id, 'postgres:postgres_list_slow_queries')

  const k8sHits = index.search('kubernetes pod container logs stdout', { limit: 3 })
  assert.equal(k8sHits[0].tool_id, 'k8s:k8s_get_pod_logs')

  const stripeHits = index.search('stripe customer refund charge', { limit: 3 })
  assert.equal(stripeHits[0].tool_id, 'stripe:stripe_create_refund')

  // Server filter isolates results strictly to one downstream server
  const onlyAws = index.search('list', { limit: 10, server: 'aws' })
  assert.ok(onlyAws.length > 0)
  assert.ok(onlyAws.every((h) => h.server === 'aws'))
})

test('ToolSearchIndex supports prefix matching for partial terms', () => {
  const catalog = buildMockEnterpriseCatalog().map((t) => compactTool(t, 'enterprise'))
  const index = new ToolSearchIndex()
  index.rebuild(catalog)

  const hits = index.search('kube deploy', { limit: 5 })
  assert.ok(hits.some((h) => h.name === 'k8s_describe_deployment'))
})
