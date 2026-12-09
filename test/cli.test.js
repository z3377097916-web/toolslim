import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { runCli, VERSION } from '../src/cli/main.js'

const execFileAsync = promisify(execFile)
const __dirname = dirname(fileURLToPath(import.meta.url))
const BIN_PATH = resolve(__dirname, '../bin/toolslim.js')

async function captureCli(argv) {
  const out = new PassThrough()
  const err = new PassThrough()
  let stdout = ''
  let stderr = ''
  out.on('data', (c) => { stdout += c.toString('utf8') })
  err.on('data', (c) => { stderr += c.toString('utf8') })
  const code = await runCli(argv, { stdout: out, stderr: err })
  return { code, stdout, stderr }
}

test('CLI --version and --help return 0 with clear output', async () => {
  const v = await captureCli(['--version'])
  assert.equal(v.code, 0)
  assert.ok(v.stdout.includes(`toolslim v${VERSION}`))

  const h = await captureCli(['--help'])
  assert.equal(h.code, 0)
  assert.ok(h.stdout.includes('serve'))
  assert.ok(h.stdout.includes('analyze'))
  assert.ok(h.stdout.includes('demo'))
})

test('CLI search --demo --json searches the 60-tool downstream catalog via BM25', async () => {
  const res = await captureCli(['search', '--demo', '--json', '--limit', '3', 'github pull request'])
  assert.equal(res.code, 0)
  const data = JSON.parse(res.stdout)
  assert.equal(data.ok, true)
  assert.equal(data.totalIndexedTools, 60)
  assert.equal(data.tools.length, 3)
  assert.ok(data.tools[0].name.includes('pull_request'))
})

test('CLI bin/toolslim.js demo --json proves >90% token savings, redaction, and policy block end-to-end', async () => {
  const { stdout } = await execFileAsync(process.execPath, [BIN_PATH, 'demo', '--json'], {
    timeout: 15_000,
  })
  const payload = JSON.parse(stdout)
  assert.equal(payload.ok, true)
  assert.equal(payload.downstreamToolsIndexed, 60)
  assert.equal(payload.exposedMetaTools.length, 4)
  assert.ok(payload.metaToolsTokens < 900)
  assert.ok(payload.reductionPercent > 90, `Expected >90% token reduction, got ${payload.reductionPercent}%`)
  assert.equal(payload.safeCallSample.ok, true)
  assert.ok(payload.secretRedactionSample.redactedSecrets >= 3)
  assert.equal(payload.policyFirewallBlockSample.blocked, true)
  assert.equal(payload.policyFirewallBlockSample.code, 'POLICY_READ_ONLY_BLOCKED')
})

test('CLI analyze --json returns valid host bloat report', async () => {
  const res = await captureCli(['analyze', '--json'])
  assert.equal(res.code, 0)
  const report = JSON.parse(res.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.hosts.length, 5)
  assert.ok(report.metaToolsTokens < 900)
})
