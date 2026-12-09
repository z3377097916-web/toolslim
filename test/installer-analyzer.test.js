import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { analyzeHostBloat } from '../src/installer/analyzer.js'
import {
  extractCodexTomlMcpServers,
  installIntoHost,
  inspectHostConfigs,
  uninstallFromHost,
} from '../src/installer/host-config.js'

test('analyzeHostBloat scans Codex TOML and JSON host configs and estimates context savings', () => {
  const userHome = mkdtempSync(join(tmpdir(), 'toolslim-analyze-'))
  try {
    // 1. Codex TOML config with 2 MCP servers
    mkdirSync(join(userHome, '.codex'), { recursive: true })
    writeFileSync(
      join(userHome, '.codex', 'config.toml'),
      [
        '# User comment should be preserved',
        'model = "gpt-5"',
        '',
        '[mcp_servers.github]',
        'command = "npx"',
        'args = ["-y", "@modelcontextprotocol/server-github"]',
        '',
        '[mcp_servers.postgres]',
        'command = "npx"',
        'args = ["-y", "@modelcontextprotocol/server-postgres"]',
        '',
      ].join('\n'),
      'utf8',
    )

    // 2. Claude JSON config with Playwright + Slack
    writeFileSync(
      join(userHome, '.claude.json'),
      JSON.stringify({
        theme: 'dark',
        mcpServers: {
          playwright: { command: 'npx', args: ['-y', '@playwright/mcp'] },
          slack: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-slack'] },
        },
      }, null, 2),
      'utf8',
    )

    // 3. Cursor JSON config with Kubernetes
    mkdirSync(join(userHome, '.cursor'), { recursive: true })
    writeFileSync(
      join(userHome, '.cursor', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          k8s: { command: 'npx', args: ['-y', 'mcp-server-kubernetes'] },
        },
      }, null, 2),
      'utf8',
    )

    const parsedToml = extractCodexTomlMcpServers(readFileSync(join(userHome, '.codex', 'config.toml'), 'utf8'))
    assert.deepEqual(Object.keys(parsedToml).sort(), ['github', 'postgres'])

    const report = analyzeHostBloat({ userHome })
    assert.equal(report.ok, true)
    assert.equal(report.summary.hostsWithMcpCount, 3)
    assert.equal(report.summary.uniqueServerCount, 5)
    assert.ok(report.summary.totalUniqueRawTokens > 15_000)
    assert.ok(report.summary.totalUniqueReductionPercent > 90)
    assert.ok(report.recommendations.length >= 1)
  } finally {
    rmSync(userHome, { recursive: true, force: true })
  }
})

test('installIntoHost and uninstallFromHost are idempotent with backups for TOML and JSON hosts', () => {
  const userHome = mkdtempSync(join(tmpdir(), 'toolslim-install-'))
  const toolslimHome = join(userHome, '.toolslim')
  try {
    mkdirSync(join(userHome, '.codex'), { recursive: true })
    const codexPath = join(userHome, '.codex', 'config.toml')
    writeFileSync(codexPath, '# Top comment\nmodel = "o3"\n\n[mcp_servers.other]\ncommand = "echo"\n', 'utf8')

    const claudePath = join(userHome, '.claude.json')
    writeFileSync(claudePath, JSON.stringify({ existingKey: true, mcpServers: { other: { command: 'echo' } } }, null, 2), 'utf8')

    // Dry run should not modify files
    const dry = installIntoHost('codex', { userHome, homeDir: toolslimHome, dryRun: true })
    assert.equal(dry.dryRun, true)
    assert.ok(!readFileSync(codexPath, 'utf8').includes('[mcp_servers.toolslim]'))

    // Real install (run twice to verify idempotency)
    const r1 = installIntoHost('codex', { userHome, homeDir: toolslimHome })
    const r2 = installIntoHost('codex', { userHome, homeDir: toolslimHome })
    assert.equal(r1.ok, true)
    assert.ok(r1.backupPath && existsSync(r1.backupPath))
    assert.equal(r2.ok, true)

    const tomlAfter = readFileSync(codexPath, 'utf8')
    assert.equal((tomlAfter.match(/\[mcp_servers\.toolslim\]/g) || []).length, 1)
    assert.ok(tomlAfter.includes('# Top comment'))
    assert.ok(tomlAfter.includes('[mcp_servers.other]'))

    const rc = installIntoHost('claude', { userHome, homeDir: toolslimHome })
    assert.equal(rc.ok, true)
    const claudeAfter = JSON.parse(readFileSync(claudePath, 'utf8'))
    assert.equal(claudeAfter.existingKey, true)
    assert.ok(claudeAfter.mcpServers.other)
    assert.ok(claudeAfter.mcpServers.toolslim)

    const statusInstalled = inspectHostConfigs(userHome)
    assert.equal(statusInstalled.find((h) => h.id === 'codex').installed, true)
    assert.equal(statusInstalled.find((h) => h.id === 'claude').installed, true)

    // Backups exist under ~/.toolslim/backups
    const backups = readdirSync(join(toolslimHome, 'backups'))
    assert.ok(backups.length >= 2)

    // Clean uninstall preserves all user settings and other servers
    const u1 = uninstallFromHost('codex', { userHome, homeDir: toolslimHome })
    assert.equal(u1.changed, true)
    const tomlClean = readFileSync(codexPath, 'utf8')
    assert.ok(!tomlClean.includes('[mcp_servers.toolslim]'))
    assert.ok(tomlClean.includes('[mcp_servers.other]'))
    assert.ok(tomlClean.includes('# Top comment'))

    const u2 = uninstallFromHost('claude', { userHome, homeDir: toolslimHome })
    assert.equal(u2.changed, true)
    const claudeClean = JSON.parse(readFileSync(claudePath, 'utf8'))
    assert.equal(claudeClean.mcpServers.toolslim, undefined)
    assert.ok(claudeClean.mcpServers.other)
  } finally {
    rmSync(userHome, { recursive: true, force: true })
  }
})
