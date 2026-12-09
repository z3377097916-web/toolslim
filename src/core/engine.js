/**
 * ToolSlim 核心调度引擎（ToolSlimEngine）。
 *
 * 统一编排：
 * - 下游 MCP Server 复用连接池（UpstreamPool）
 * - Schema 瘦身压缩器与 Token 精算（compactor.js）
 * - BM25 + Token-Overlap 混合工具搜索引擎（search.js）
 * - 高危工具策略防火墙与密钥脱敏器（policy.js）
 * - 实时遥测账本与 SSE 事件总线（store.js）
 */

import { compactTool, computeCatalogDietStats } from './compactor.js'
import { loadConfig } from './config.js'
import { PolicyFirewall } from './policy.js'
import { ToolSearchIndex } from './search.js'
import { TelemetryStore } from './store.js'
import { META_TOOLS_TOKEN_ESTIMATE } from '../mcp/tools.js'
import { UpstreamPool } from '../proxy/pool.js'

export class ToolSlimEngine {
  constructor(options = {}) {
    const loaded = loadConfig({
      homeDir: options.homeDir || null,
      configPath: options.configPath || null,
      env: options.env || process.env,
      overrides: options.configOverrides || options.config || null,
    })

    this.homeDir = loaded.homeDir
    this.configPath = loaded.configPath
    this.config = loaded.config

    this.policy = new PolicyFirewall(this.config.policy)
    this.index = new ToolSearchIndex(this.config.search)
    this.store = new TelemetryStore({
      homeDir: this.homeDir,
      persist: options.persistEvents ?? this.config.persistEvents ?? false,
    })
    this.pool = new UpstreamPool({
      servers: this.config.servers,
      homeDir: this.homeDir,
      callTimeoutMs: this.config.callTimeoutMs,
      startupTimeoutMs: this.config.startupTimeoutMs,
      useDiskCache: Boolean(options.useDiskCache),
    })

    this._compactedTools = []
    this._dietStats = computeCatalogDietStats([], META_TOOLS_TOKEN_ESTIMATE.tokens)
    this._synced = false

    // 若连接池已从缓存或静态清单载入目录，立即可建立索引
    this._rebuildIndexFromPool()
  }

  _rebuildIndexFromPool() {
    const catalogMap = this.pool.getCatalogMap()
    const compacted = []
    for (const [serverId, rawTools] of catalogMap.entries()) {
      for (const rawTool of rawTools) {
        compacted.push(compactTool(rawTool, serverId, this.config.compactor))
      }
    }
    this._compactedTools = compacted
    this.index.rebuild(compacted)
    this._dietStats = computeCatalogDietStats(compacted, META_TOOLS_TOKEN_ESTIMATE.tokens)
    return this._dietStats
  }

  /**
   * 同步下游 MCP Server 工具目录、压缩 Schema 并重建 BM25 索引。
   */
  async syncCatalog({ serverIds = null, force = false, keepAlive = true } = {}) {
    const startedAt = Date.now()
    const syncResults = await this.pool.syncCatalog({ serverIds, force, keepAlive })
    const diet = this._rebuildIndexFromPool()
    this._synced = true

    const durationMs = Date.now() - startedAt
    this.store.record('catalog_synced', {
      durationMs,
      serverCount: this.pool.listServerIds().length,
      toolCount: diet.toolCount,
      rawCatalogTokens: diet.rawCatalogTokens,
      metaToolsTokens: diet.metaToolsTokens,
      savedTokens: diet.savedTokens,
      reductionPercent: diet.reductionPercent,
      results: syncResults,
    })

    return {
      ok: true,
      durationMs,
      servers: syncResults,
      diet,
    }
  }

  async ensureSynced({ keepAlive = true } = {}) {
    if (!this._synced && this.pool.listServerIds().length > 0 && this.index.size === 0) {
      await this.syncCatalog({ force: false, keepAlive })
    }
  }

  /**
   * BM25 + Token-Overlap 检索下游工具（仅返回极简签名与策略状态）。
   */
  async searchTools({ query, limit, server = null } = {}) {
    await this.ensureSynced()
    const effectiveLimit = Math.max(
      1,
      Math.min(this.config.search.maxLimit || 20, Number(limit) || this.config.search.defaultLimit || 5),
    )

    const hits = this.index.search(query, { limit: effectiveLimit, server })
    const enriched = hits.map((hit) => {
      const fullEntry = this.index.getById(hit.tool_id)
      const verdict = this.policy.evaluate(hit.tool_id, fullEntry ? fullEntry.original : null)
      return {
        ...hit,
        policy: verdict.allowed ? 'allowed' : 'blocked',
        ...(verdict.allowed ? {} : { blockReason: verdict.reason }),
      }
    })

    this.store.record('search', {
      query: String(query || '').slice(0, 120),
      server: server || null,
      resultCount: enriched.length,
      topMatch: enriched[0] ? enriched[0].tool_id : null,
    })

    return {
      ok: true,
      query,
      server: server || null,
      totalIndexedTools: this.index.size,
      returned: enriched.length,
      tools: enriched,
      hint: enriched.length > 0
        ? 'Call slim_inspect_tool(tool_id) to load one compacted schema, or slim_call_tool(tool_id, arguments) to run it.'
        : 'No matching tools found. Try broader keywords or remove the server filter.',
    }
  }

  /**
   * 按需懒加载单个工具的精简 Schema、参数签名与安全策略评估结果。
   */
  async inspectTool(toolId) {
    await this.ensureSynced()
    const entry = this.index.getById(toolId)
    if (!entry) {
      return {
        ok: false,
        code: 'TOOL_NOT_FOUND',
        error: `Tool "${toolId}" not found in indexed catalog (${this.index.size} tools indexed). Use slim_search_tools first.`,
      }
    }

    const verdict = this.policy.evaluate(entry.id, entry.original)
    this.store.record('inspect', {
      toolId: entry.id,
      server: entry.server,
      originalTokens: entry.stats.originalTokens,
      compactTokens: entry.stats.compactTokens,
      policyAllowed: verdict.allowed,
    })

    return {
      ok: true,
      tool: entry.compact,
      signature: entry.signature,
      policy: verdict,
      tokenStats: entry.stats,
    }
  }

  /**
   * 路由执行下游工具：先经 PolicyFirewall 拦截检查 -> 懒拉起/复用下游 MCP -> 输出脱敏 -> 记账广播。
   */
  async callTool(toolId, args = {}, { timeoutMs } = {}) {
    await this.ensureSynced()
    const startedAt = Date.now()
    const entry = this.index.getById(toolId)

    let serverId = null
    let toolName = null
    let toolMeta = null

    if (entry) {
      serverId = entry.server
      toolName = entry.name
      toolMeta = entry.original
    } else if (typeof toolId === 'string' && toolId.includes(':')) {
      const idx = toolId.indexOf(':')
      const candidateServer = toolId.slice(0, idx)
      const candidateTool = toolId.slice(idx + 1)
      if (this.pool.getServerConfig(candidateServer)) {
        serverId = candidateServer
        toolName = candidateTool
      }
    }

    if (!serverId || !toolName) {
      return {
        ok: false,
        code: 'TOOL_NOT_FOUND',
        error: `Tool "${toolId}" not found. Run slim_search_tools to discover valid server:tool_name identifiers.`,
      }
    }

    const canonicalId = `${serverId}:${toolName}`
    const verdict = this.policy.evaluate(canonicalId, toolMeta)
    const safeArgsLog = this.policy.redactValue(args || {})

    if (!verdict.allowed) {
      this.store.record('call_blocked', {
        toolId: canonicalId,
        server: serverId,
        toolName,
        code: verdict.code,
        rule: verdict.rule,
        reason: verdict.reason,
        redactedCount: safeArgsLog.redactedCount,
      })
      return {
        ok: false,
        blocked: true,
        code: verdict.code,
        tool_id: canonicalId,
        rule: verdict.rule,
        error: verdict.reason,
      }
    }

    try {
      const rawResult = await this.pool.callTool(serverId, toolName, args || {}, { timeoutMs })
      const durationMs = Date.now() - startedAt
      const redactedOut = this.policy.redactValue(rawResult)
      const totalRedacted = safeArgsLog.redactedCount + redactedOut.redactedCount

      this.store.record('call_ok', {
        toolId: canonicalId,
        server: serverId,
        toolName,
        durationMs,
        redactedCount: totalRedacted,
      })

      return {
        ok: true,
        tool_id: canonicalId,
        server: serverId,
        durationMs,
        redactedSecrets: totalRedacted,
        result: redactedOut.value,
      }
    } catch (error) {
      const durationMs = Date.now() - startedAt
      const rawMessage = error instanceof Error ? error.message : String(error)
      const safeError = this.policy.redactText(rawMessage)

      this.store.record('call_error', {
        toolId: canonicalId,
        server: serverId,
        toolName,
        durationMs,
        code: (error && error.code) || 'UPSTREAM_CALL_FAILED',
        error: safeError.text,
        redactedCount: safeArgsLog.redactedCount + safeError.redactedCount,
      })

      return {
        ok: false,
        code: (error && error.code) || 'UPSTREAM_CALL_FAILED',
        tool_id: canonicalId,
        server: serverId,
        durationMs,
        error: safeError.text,
      }
    }
  }

  /**
   * 返回实时上下文瘦身统计、调用指标、防火墙拦截数与下游服务健康状态。
   */
  async getBudgetStats() {
    await this.ensureSynced()
    const metrics = this.store.getMetrics()
    return {
      ok: true,
      diet: this._dietStats,
      metrics,
      policy: this.policy.getConfig(),
      servers: this.pool.getHealth(),
    }
  }

  /**
   * 列出当前索引的全量压缩工具（供 Live Web UI 展示与过滤）。
   */
  listIndexedTools({ server = null } = {}) {
    return this.index.listAll({ server }).map((entry) => {
      const verdict = this.policy.evaluate(entry.id, entry.original)
      return {
        tool_id: entry.id,
        server: entry.server,
        name: entry.name,
        signature: entry.signature,
        description: entry.compact.description,
        originalTokens: entry.stats.originalTokens,
        compactTokens: entry.stats.compactTokens,
        savedTokens: entry.stats.savedTokens,
        reductionPercent: entry.stats.reductionPercent,
        policy: verdict.allowed ? 'allowed' : 'blocked',
        destructive: verdict.destructive,
      }
    })
  }

  /**
   * 动态更新策略规则并通知 SSE 订阅者。
   */
  updatePolicy(patch = {}) {
    const merged = {
      ...this.policy.getConfig(),
      ...patch,
    }
    this.policy.update(merged)
    this.config.policy = this.policy.getConfig()
    this.store.record('policy_updated', {
      readOnlyMode: this.config.policy.readOnlyMode,
      allowCount: this.config.policy.allow.length,
      denyCount: this.config.policy.deny.length,
      redactSecrets: this.config.policy.redactSecrets,
    })
    return this.policy.getConfig()
  }

  async close() {
    await this.pool.closeAll()
  }
}
