/**
 * 下游 MCP Server 复用连接池（UpstreamPool）。
 *
 * 特性：
 * - 支持懒启动（lazy spawn）：仅在首次调用该下游工具或执行全量目录同步时才拉起子进程
 * - 目录缓存（内存 + 可选磁盘 ~/.toolslim/cache/catalog.json），大幅降低冷启动延迟
 * - 实时追踪每个下游 MCP Server 的健康状态、工具数、PID、调用次数与最近错误
 * - 统一优雅关闭所有存活子进程，杜绝僵尸进程泄漏
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { ensureDataDirs } from '../core/config.js'
import { UpstreamMcpClient } from './upstream.js'

export class UpstreamPool {
  constructor({ servers = {}, homeDir = null, callTimeoutMs = 30_000, startupTimeoutMs = 15_000, useDiskCache = false } = {}) {
    this.callTimeoutMs = callTimeoutMs
    this.startupTimeoutMs = startupTimeoutMs
    this.useDiskCache = Boolean(useDiskCache && homeDir)
    this._cachePath = null

    if (this.useDiskCache) {
      try {
        this._cachePath = ensureDataDirs(homeDir).catalogCachePath
      } catch {
        this.useDiskCache = false
      }
    }

    this._configs = new Map()
    this._clients = new Map()
    this._catalogByServer = new Map()
    this._health = new Map()

    for (const [id, srv] of Object.entries(servers || {})) {
      this.registerServer(id, srv)
    }

    if (this.useDiskCache) {
      this._loadDiskCache()
    }
  }

  registerServer(id, serverConfig) {
    if (!id || !serverConfig || typeof serverConfig !== 'object') return
    if (serverConfig.enabled === false) return

    const normalized = {
      id: String(id),
      command: serverConfig.command,
      args: Array.isArray(serverConfig.args) ? [...serverConfig.args] : [],
      cwd: serverConfig.cwd || process.cwd(),
      env: serverConfig.env && typeof serverConfig.env === 'object' ? { ...serverConfig.env } : {},
      framing: serverConfig.framing || 'auto',
      lazy: serverConfig.lazy !== false, // 默认懒加载
      startupTimeoutMs: serverConfig.startupTimeoutMs ?? this.startupTimeoutMs,
      callTimeoutMs: serverConfig.callTimeoutMs ?? this.callTimeoutMs,
      description: serverConfig.description || '',
    }

    this._configs.set(normalized.id, normalized)
    if (!this._health.has(normalized.id)) {
      this._health.set(normalized.id, {
        id: normalized.id,
        status: 'idle',
        lazy: normalized.lazy,
        command: normalized.command,
        toolCount: 0,
        callCount: 0,
        pid: null,
        serverInfo: null,
        lastSyncAt: null,
        lastCallAt: null,
        lastError: null,
      })
    }

    // 支持静态内联工具清单（可选，用于离线目录预览或预先缓存）
    if (Array.isArray(serverConfig.staticTools) && serverConfig.staticTools.length > 0) {
      this._catalogByServer.set(normalized.id, serverConfig.staticTools)
      const h = this._health.get(normalized.id)
      h.toolCount = serverConfig.staticTools.length
      h.lastSyncAt = new Date().toISOString()
    }
  }

  listServerIds() {
    return [...this._configs.keys()]
  }

  getServerConfig(serverId) {
    return this._configs.get(serverId) || null
  }

  getCatalogMap() {
    const map = new Map()
    for (const [id, tools] of this._catalogByServer.entries()) {
      map.set(id, tools)
    }
    return map
  }

  getHealth() {
    const out = []
    for (const [id, h] of this._health.entries()) {
      const client = this._clients.get(id)
      out.push({
        ...h,
        connected: Boolean(client && client.connected),
        pid: client ? client.pid : null,
      })
    }
    return out
  }

  async _ensureClient(serverId) {
    const cfg = this._configs.get(serverId)
    if (!cfg) {
      const err = new Error(`Unknown downstream MCP server: "${serverId}"`)
      err.code = 'UNKNOWN_SERVER'
      throw err
    }

    let client = this._clients.get(serverId)
    if (client && client.connected) {
      return client
    }

    const health = this._health.get(serverId)
    health.status = 'starting'
    health.lastError = null

    if (!client) {
      client = new UpstreamMcpClient(serverId, cfg)
      client.on('exit', () => {
        const h = this._health.get(serverId)
        if (h) {
          h.status = 'stopped'
          h.pid = null
        }
      })
      this._clients.set(serverId, client)
    }

    try {
      const info = await client.connect()
      health.status = 'ready'
      health.pid = client.pid
      health.serverInfo = info.serverInfo || null
      return client
    } catch (error) {
      health.status = 'error'
      health.lastError = error instanceof Error ? error.message : String(error)
      this._clients.delete(serverId)
      try {
        await client.close({ graceMs: 300 })
      } catch {
        // 忽略清理异常
      }
      throw error
    }
  }

  /**
   * 同步一个或全部下游 MCP Server 的工具目录。
   * 当 `keepAlive: false` 且某下游标记为 `lazy: true` 时，拉取完目录后自动释放子进程，等到实际执行时再懒唤醒。
   */
  async syncCatalog({ serverIds = null, force = false, keepAlive = true } = {}) {
    const targets = Array.isArray(serverIds) && serverIds.length > 0
      ? serverIds.filter((id) => this._configs.has(id))
      : this.listServerIds()

    const results = []
    for (const id of targets) {
      const cfg = this._configs.get(id)
      const health = this._health.get(id)

      if (!force && this._catalogByServer.has(id) && this._catalogByServer.get(id).length > 0) {
        results.push({ id, ok: true, cached: true, toolCount: this._catalogByServer.get(id).length })
        continue
      }

      if (!cfg.command) {
        const staticList = this._catalogByServer.get(id) || []
        results.push({ id, ok: true, cached: true, toolCount: staticList.length })
        continue
      }

      try {
        const client = await this._ensureClient(id)
        const tools = await client.listTools({ timeoutMs: cfg.startupTimeoutMs })
        this._catalogByServer.set(id, tools)
        health.toolCount = tools.length
        health.lastSyncAt = new Date().toISOString()
        health.lastError = null
        health.status = 'ready'

        if (!keepAlive && cfg.lazy) {
          await client.close({ graceMs: 500 })
          this._clients.delete(id)
          health.status = 'idle'
          health.pid = null
        }

        results.push({ id, ok: true, cached: false, toolCount: tools.length })
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        health.status = 'error'
        health.lastError = msg
        results.push({ id, ok: false, error: msg, toolCount: (this._catalogByServer.get(id) || []).length })
      }
    }

    if (this.useDiskCache) {
      this._saveDiskCache()
    }

    return results
  }

  /**
   * 路由执行下游工具（若对应下游尚未启动，会自动按需懒启动并完成 MCP 握手）。
   */
  async callTool(serverId, toolName, args = {}, { timeoutMs } = {}) {
    const health = this._health.get(serverId)
    const client = await this._ensureClient(serverId)
    if (health) {
      health.callCount += 1
      health.lastCallAt = new Date().toISOString()
    }
    return client.callTool(toolName, args, { timeoutMs })
  }

  async closeServer(serverId) {
    const client = this._clients.get(serverId)
    this._clients.delete(serverId)
    if (client) {
      await client.close()
    }
    const health = this._health.get(serverId)
    if (health) {
      health.status = 'stopped'
      health.pid = null
    }
  }

  async closeAll() {
    const ids = [...this._clients.keys()]
    await Promise.allSettled(ids.map((id) => this.closeServer(id)))
  }

  _loadDiskCache() {
    if (!this._cachePath || !existsSync(this._cachePath)) return
    try {
      const parsed = JSON.parse(readFileSync(this._cachePath, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || !parsed.servers) return
      for (const [id, entry] of Object.entries(parsed.servers)) {
        if (!this._configs.has(id)) continue
        if (entry && Array.isArray(entry.tools)) {
          this._catalogByServer.set(id, entry.tools)
          const h = this._health.get(id)
          if (h) {
            h.toolCount = entry.tools.length
            h.lastSyncAt = entry.syncedAt || null
          }
        }
      }
    } catch {
      // 忽略损坏缓存
    }
  }

  _saveDiskCache() {
    if (!this._cachePath) return
    try {
      const servers = {}
      for (const [id, tools] of this._catalogByServer.entries()) {
        const h = this._health.get(id)
        servers[id] = {
          syncedAt: (h && h.lastSyncAt) || new Date().toISOString(),
          tools,
        }
      }
      writeFileSync(this._cachePath, JSON.stringify({ version: 1, servers }, null, 2) + '\n', 'utf8')
    } catch {
      // 缓存写失败不影响功能
    }
  }
}
