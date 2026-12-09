import assert from 'node:assert/strict'
import test from 'node:test'
import { PolicyFirewall, redactDeep, redactSecrets } from '../src/core/policy.js'

test('PolicyFirewall read-only-mode blocks destructive tools without false positives', () => {
  const fw = new PolicyFirewall({ 'read-only-mode': true })

  for (const dangerous of [
    'github:delete_repository',
    'postgres:drop_table',
    'postgres:dropTable',
    'aws:destroy_cluster',
    'fs:rm_file',
    'k8s:exec_container_shell',
    'admin:eval_script',
    'aws:terminate_ec2_instance',
  ]) {
    const res = fw.evaluate(dangerous)
    assert.equal(res.allowed, false, `Expected ${dangerous} to be blocked`)
    assert.equal(res.code, 'POLICY_READ_ONLY_BLOCKED')
  }

  // Safe tools (including words containing "rm" as substring like "normal" / "perform") must pass
  for (const safe of [
    'github:list_pull_requests',
    'postgres:query_sql',
    'k8s:get_pod_logs',
    'metrics:perform_normal_check',
  ]) {
    const res = fw.evaluate(safe)
    assert.equal(res.allowed, true, `Expected ${safe} to be allowed`)
  }
})

test('PolicyFirewall enforces deny > allow precedence with glob patterns', () => {
  const fw = new PolicyFirewall({
    allow: ['github:*', 'postgres:query_*'],
    deny: ['github:delete_*', '*:force_push*'],
  })

  assert.equal(fw.evaluate('github:list_issues').allowed, true)
  assert.equal(fw.evaluate('postgres:query_sql').allowed, true)

  const denied = fw.evaluate('github:delete_repository')
  assert.equal(denied.allowed, false)
  assert.equal(denied.code, 'POLICY_DENIED')

  const notAllowed = fw.evaluate('aws:s3_list_objects')
  assert.equal(notAllowed.allowed, false)
  assert.equal(notAllowed.code, 'POLICY_NOT_ALLOWED')
})

test('PolicyFirewall read-only-mode also honors MCP annotations.destructiveHint on opaque tool names', () => {
  const fw = new PolicyFirewall({ readOnlyMode: true })
  const res = fw.evaluate('custom:opaque_mutate', { annotations: { destructiveHint: true } })
  assert.equal(res.allowed, false)
  assert.equal(res.code, 'POLICY_READ_ONLY_BLOCKED')
  assert.equal(res.rule, 'read-only-mode:annotations.destructiveHint')
})

test('redactSecrets and redactDeep mask API keys, tokens, DB passwords, and PEM keys', () => {
  const payload = {
    openai: 'sk-proj-11223344556677889900aabbccddeeff',
    anthropic: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234',
    github: 'ghp_abcdefghijklmnopqrstuvwxyz1234567890',
    aws: 'AKIAIOSFODNN7EXAMPLE',
    google: 'AIzaSyD-1234567890abcdefghijklmnopqrs',
    stripe: 'sk_live_51N9xYz1234567890abcdef',
    header: 'Authorization: Bearer super_secret_bearer_token_1234567890',
    db: 'postgres://admin:SuperSecretPass99@db.internal:5432/prod',
    pem: '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA12345\n-----END RSA PRIVATE KEY-----',
  }

  const { value, redactedCount } = redactDeep(payload, true)
  assert.ok(redactedCount >= 9, `Expected >= 9 redacted secrets, got ${redactedCount}`)
  const serialized = JSON.stringify(value)
  assert.ok(!serialized.includes('11223344556677889900aabbccddeeff'))
  assert.ok(!serialized.includes('SuperSecretPass99'))
  assert.ok(!serialized.includes('MIIEpAIBAAKCAQEA12345'))
  assert.ok(serialized.includes('[REDACTED:PRIVATE_KEY]'))

  // Disabled redaction passes through unchanged
  const passthrough = redactSecrets(payload.openai, false)
  assert.equal(passthrough.redactedCount, 0)
  assert.equal(passthrough.text, payload.openai)
})
