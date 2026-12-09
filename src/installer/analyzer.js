/**
 * 宿主 MCP 上下文膨胀分析器（Host MCP Bloat Analyzer）。
 *
 * 扫描本机主流 AI Coding 客户端的 MCP 配置文件：
 * - Codex CLI        (~/.codex/config.toml)
 * - Claude Code      (~/.claude.json)
 * - Gemini CLI       (~/.gemini/settings.json)
 * - Cursor IDE       (~/.cursor/mcp.json)
 * - Antigravity      (~/.gemini/antigravity/mcp_config.json)
 *
 * 统计各宿主直接加载的 MCP Server 数量，结合主流 MCP Server 经验画像估算每轮系统上下文的
 * Token 膨胀开销，并量化切换至 ToolSlim 4-Meta-Tool 代理后可节省的 Token 数量与比例。
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { META_TOOLS_TOKEN_ESTIMATE } from '../mcp/tools.js'
import { extractCodexTomlMcpServers, getHostTargets } from './host-config.js'

/**
 * 常见 MCP Server 的实测经验工具数与 Schema Token 开销画像（用于静态配置文件零启动快速估算）。
 */
const KNOWN_SERVER_PROFILES = [
  { match: /github/i, label: 'GitHub MCP', tools: 28, tokensPerTool: 245 },
  { match: /playwright|puppeteer|browserbase/i, label: 'Browser Automation MCP', tools: 25, tokensPerTool: 240 },
  { match: /chrome[-_]?devtools/i, label: 'Chrome DevTools MCP', tools: 26, tokensPerTool: 250 },
  { match: /kubernetes|k8s|kubectl/i, label: 'Kubernetes MCP', tools: 22, tokensPerTool: 245 },
  { match: /aws|terraform|gcloud|azure/i, label: 'Cloud Infra MCP', tools: 30, tokensPerTool: 255 },
  { match: /postgres|mysql|sqlite|supabase|mongodb|neon/i, label: 'Database MCP', tools: 12, tokensPerTool: 235 },
  { match: /filesystem|files|fs\b/i, label: 'Filesystem MCP', tools: 14, tokensPerTool: 220 },
  { match: /slack|discord|teams/i, label: 'Messaging MCP', tools: 18, tokensPerTool: 235 },
  { match: /jira|linear|confluence|notion|asana|clickup/i, label: 'Workspace/PM MCP', tools: 20, tokensPerTool: 245 },
  { match: /stripe|shopify|salesforce|hubspot/i, label: 'SaaS/Billing MCP', tools: 18, tokensPerTool: 240 },
  { match: /figma|canva/i, label: 'Design MCP', tools: 16, tokensPerTool: 240 },
  { match: /sentry|datadog|grafana|prometheus/i, label: 'Observability MCP', tools: 15, tokensPerTool: 235 },
  { match: /context7|fetch|brave|tavily|exa|firecrawl/i, label: 'Web/Docs MCP', tools: 8, tokensPerTool: 220 },
  { match: /relaymux/i, label: 'RelayMux MCP', tools: 8, tokensPerTool: 215 },
  { match: /memory|sequential[-_]?thinking/i, label: 'Memory/Reasoning MCP', tools: 9, tokensPerTool: 210 },
]

const DEFAULT_SERVER_PROFILE = {
  label: 'Generic MCP Server',
  tools: 12,
  tokensPerTool: 230,
}

export function estimateServerOverhead(serverId, serverSpec = {}) {
  const haystack = [
    serverId,
    serverSpec.command || '',
    ...(Array.isArray(serverSpec.args) ? serverSpec.args : []),
    serverSpec.url || serverSpec.serverUrl || '',
  ].join(' ')

  const profile = KNOWN_SERVER_PROFILES.find((p) => p.match.test(haystack)) || DEFAULT_SERVER_PROFILE
  const estimatedTools = profile.tools
  const estimatedTokens = profile.tools * profile.tokensPerTool

  return {
    id: serverId,
    category: profile.label,
    command: serverSpec.command || serverSpec.url || serverSpec.serverUrl || 'configured',
    estimatedTools,
    estimatedTokens,
  }
}

function classifySeverity(tokens) {
  if (tokens >= 18_000) return 'critical'
  if (tokens >= 8_000) return 'high'
  if (tokens >= 3_000) return 'moderate'
  return 'low'
}

/**
 * 扫描全部 5 大主流宿主 MCP 配置并生成完整的 Token 膨胀诊断与 ToolSlim 收益报告。
 */
export function analyzeHostBloat({ userHome = homedir() } = {}) {
  const targets = getHostTargets(userHome)
  const metaTokens = META_TOOLS_TOKEN_ESTIMATE.tokens
  const hosts = []
  const uniqueServerMap = new Map()

  for (const host of Object.values(targets)) {
    const configExists = existsSync(host.configPath)
    const dirExists = existsSync(host.detectDir)
    const servers = []
    let toolslimInstalled = false
    let parseError = null

    if (configExists) {
      try {
        const raw = readFileSync(host.configPath, 'utf8')
        let rawMap = {}
        if (host.format === 'toml') {
          rawMap = extractCodexTomlMcpServers(raw)
        } else if (raw.trim()) {
          const parsed = JSON.parse(raw)
          if (parsed && parsed.mcpServers && typeof parsed.mcpServers === 'object') {
            rawMap = parsed.mcpServers
          }
        }

        for (const [srvId, srvSpec] of Object.entries(rawMap)) {
          if (srvId.toLowerCase() === 'toolslim') {
            toolslimInstalled = true
            continue
          }
          const est = estimateServerOverhead(srvId, srvSpec)
          servers.push(est)
          if (!uniqueServerMap.has(srvId)) {
            uniqueServerMap.set(srvId, est)
          }
        }
      } catch (error) {
        parseError = error instanceof Error ? error.message : String(error)
      }
    }

    const estimatedTools = servers.reduce((acc, s) => acc + s.estimatedTools, 0)
    const estimatedRawTokens = servers.reduce((acc, s) => acc + s.estimatedTokens, 0)
    const estimatedSavedTokens = servers.length > 0 ? Math.max(0, estimatedRawTokens - metaTokens) : 0
    const estimatedReductionPercent = estimatedRawTokens > 0
      ? Number(((estimatedSavedTokens / estimatedRawTokens) * 100).toFixed(2))
      : 0

    hosts.push({
      id: host.id,
      name: host.name,
      configPath: host.configPath,
      hostPresent: configExists || dirExists,
      configExists,
      toolslimInstalled,
      parseError,
      serverCount: servers.length,
      servers,
      estimatedTools,
      estimatedRawTokens,
      toolslimTokens: servers.length > 0 ? metaTokens : 0,
      estimatedSavedTokens,
      estimatedReductionPercent,
      severity: classifySeverity(estimatedRawTokens),
    })
  }

  const detectedHosts = hosts.filter((h) => h.hostPresent)
  const hostsWithMcp = hosts.filter((h) => h.serverCount > 0)
  const uniqueServers = [...uniqueServerMap.values()]
  const totalUniqueTools = uniqueServers.reduce((acc, s) => acc + s.estimatedTools, 0)
  const totalUniqueRawTokens = uniqueServers.reduce((acc, s) => acc + s.estimatedTokens, 0)
  const totalUniqueSavedTokens = uniqueServers.length > 0 ? Math.max(0, totalUniqueRawTokens - metaTokens) : 0
  const totalUniqueReductionPercent = totalUniqueRawTokens > 0
    ? Number(((totalUniqueSavedTokens / totalUniqueRawTokens) * 100).toFixed(2))
    : 0

  const worstHost = hostsWithMcp.reduce(
    (best, curr) => (!best || curr.estimatedRawTokens > best.estimatedRawTokens ? curr : best),
    null,
  )

  const recommendations = []
  if (hostsWithMcp.length === 0) {
    recommendations.push(
      'No bloated downstream MCP configs detected yet. Run `toolslim demo` to see >90% token compaction on a real 60-tool MCP server, or configure servers in ~/.toolslim/config.json.',
    )
  } else {
    recommendations.push(
      `Move your ${uniqueServers.length} downstream MCP server(s) into ~/.toolslim/config.json and run \`toolslim install --all\` to replace ~${totalUniqueRawTokens.toLocaleString()} raw schema tokens with ${metaTokens} ToolSlim meta-tool tokens (${totalUniqueReductionPercent}% reduction).`,
    )
    if (worstHost && worstHost.estimatedRawTokens >= 8000) {
      recommendations.push(
        `Highest context pressure detected in ${worstHost.name} (${worstHost.serverCount} servers, ~${worstHost.estimatedRawTokens.toLocaleString()} tokens/turn). Prioritizing ToolSlim here yields ~${worstHost.estimatedSavedTokens.toLocaleString()} tokens saved per turn.`,
      )
    }
  }

  return {
    ok: true,
    metaToolsTokens: metaTokens,
    hosts,
    summary: {
      detectedHostCount: detectedHosts.length,
      hostsWithMcpCount: hostsWithMcp.length,
      uniqueServerCount: uniqueServers.length,
      totalUniqueTools,
      totalUniqueRawTokens,
      toolslimMetaTokens: metaTokens,
      totalUniqueSavedTokens,
      totalUniqueReductionPercent,
      severity: classifySeverity(totalUniqueRawTokens),
    },
    recommendations,
  }
}
