/**
 * 真实下游 MCP stdio JSON-RPC 2.0 客户端。
 *
 * 能力：
 * - 安全拉起任意标准 stdio MCP Server（全程 shell: false，兼容 Windows .cmd/.bat）
 * - 自动兼容 NDJSON 与 Content-Length 两种帧格式
 * - 完整实现 MCP 握手（initialize + notifications/initialized）、分页 tools/list、tools/call、ping
 * - 支持每次请求独立超时熔断、stderr 采集与优雅关闭（stdin.end -> SIGTERM -> SIGKILL）
 */

import { EventEmitter } from 'node:events'
import { MCP_PROTOCOL_VERSION, StdioJsonRpcTransport } from '../mcp/protocol.js'
import { spawnSafeProcess } from './spawn-util.js'

export class UpstreamMcpClient extends EventEmitter {
  constructor(name, serverConfig = {}) {
    super()
    this.name = String(name)
    this.config = {
      command: serverConfig.command,
      args: Array.isArray(serverConfig.args) ? [...serverConfig.args] : [],
      cwd: serverConfig.cwd || process.cwd(),
      env: serverConfig.env && typeof serverConfig.env === 'object' ? { ...serverConfig.env } : {},
      framing: serverConfig.framing || 'auto', // 'auto' | 'ndjson' | 'content-length'
      startupTimeoutMs: serverConfig.startupTimeoutMs ?? 15_000,
      callTimeoutMs: serverConfig.callTimeoutMs ?? 30_000,
    }

    this.child = null
    this.transport = null
    this.connected = false
    this.serverInfo = null
    this.capabilities = null
    this.stderrLines = []
    this._nextId = 1
    this._pending = new Map()
    this._connectPromise = null
    this._closing = false
  }

  get pid() {
    return this.child && !this.child.killed ? this.child.pid : null
  }

  async connect() {
    if (this.connected && this.child && this.child.exitCode === null) {
      return { serverInfo: this.serverInfo, capabilities: this.capabilities }
    }
    if (this._connectPromise) return this._connectPromise

    this._connectPromise = this._doConnect()
    try {
      return await this._connectPromise
    } finally {
      this._connectPromise = null
    }
  }

  async _doConnect() {
    if (!this.config.command) {
      throw new Error(`Downstream MCP server "${this.name}" is missing required "command".`)
    }

    this._closing = false
    const mergedEnv = { ...process.env, ...this.config.env }
    const child = spawnSafeProcess({
      command: this.config.command,
      args: this.config.args,
      cwd: this.config.cwd,
      env: mergedEnv,
    })
    this.child = child

    const sendMode = this.config.framing === 'content-length' ? 'content-length' : 'auto'
    const transport = new StdioJsonRpcTransport({
      input: child.stdout,
      output: child.stdin,
      framingMode: sendMode,
      sendParseError: false,
      onMessage: (msg) => this._handleIncoming(msg),
      onError: (err) => {
        this.emit('protocol-error', err)
      },
      onClose: () => {
        this._handleDisconnect(new Error(`Downstream server "${this.name}" stdout closed`))
      },
    })
    this.transport = transport
    transport.start()

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim()
      if (!text) return
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue
        this.stderrLines.push(line.slice(0, 400))
        if (this.stderrLines.length > 50) this.stderrLines.shift()
      }
      this.emit('stderr', text)
    })

    child.on('error', (err) => {
      this._handleDisconnect(err)
    })

    child.on('close', (code, signal) => {
      const reason = this._closing
        ? new Error(`Downstream server "${this.name}" closed`)
        : new Error(`Downstream server "${this.name}" exited unexpectedly (code=${code}, signal=${signal || 'none'})`)
      this._handleDisconnect(reason)
      this.emit('exit', { code, signal })
    })

    // 执行 MCP initialize 握手
    const initResult = await this.request(
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { roots: { listChanged: false } },
        clientInfo: { name: 'toolslim', version: '1.0.0' },
      },
      { timeoutMs: this.config.startupTimeoutMs },
    )

    this.serverInfo = initResult && initResult.serverInfo ? initResult.serverInfo : { name: this.name }
    this.capabilities = initResult && initResult.capabilities ? initResult.capabilities : {}
    this.connected = true

    // 发送 notifications/initialized 完成握手
    this.notify('notifications/initialized', {})
    return { serverInfo: this.serverInfo, capabilities: this.capabilities }
  }

  _handleIncoming(msg) {
    if (!msg || typeof msg !== 'object') return

    // 响应消息
    if (msg.id !== undefined && msg.id !== null && this._pending.has(msg.id)) {
      const entry = this._pending.get(msg.id)
      this._pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error) {
        const err = new Error(msg.error.message || `Downstream MCP error (${msg.error.code})`)
        err.code = msg.error.code ?? -32603
        err.data = msg.error.data
        entry.reject(err)
      } else {
        entry.resolve(msg.result)
      }
      return
    }

    // 下游通知或服务端发起的请求
    if (msg.method) {
      this.emit('notification', msg)
    }
  }

  _handleDisconnect(error) {
    this.connected = false
    for (const [id, entry] of this._pending.entries()) {
      clearTimeout(entry.timer)
      this._pending.delete(id)
      entry.reject(error)
    }
  }

  notify(method, params = {}) {
    if (!this.transport) return
    const sendMode = this.config.framing === 'content-length'
      ? 'content-length'
      : (this.transport.framingMode === 'content-length' ? 'content-length' : 'ndjson')
    this.transport.send({ jsonrpc: '2.0', method, params }, sendMode)
  }

  request(method, params = {}, { timeoutMs } = {}) {
    if (!this.transport || !this.child) {
      return Promise.reject(new Error(`Downstream server "${this.name}" is not started`))
    }
    const id = this._nextId++
    const effectiveTimeout = timeoutMs ?? this.config.callTimeoutMs

    return new Promise((resolvePromise, rejectPromise) => {
      const timer = effectiveTimeout > 0
        ? setTimeout(() => {
            this._pending.delete(id)
            const err = new Error(`Downstream MCP request "${method}" to "${this.name}" timed out after ${effectiveTimeout}ms`)
            err.code = 'UPSTREAM_TIMEOUT'
            rejectPromise(err)
          }, effectiveTimeout)
        : null
      if (timer && typeof timer.unref === 'function') timer.unref()

      this._pending.set(id, {
        resolve: resolvePromise,
        reject: rejectPromise,
        timer,
      })

      const sendMode = this.config.framing === 'content-length'
        ? 'content-length'
        : (this.transport.framingMode === 'content-length' ? 'content-length' : 'ndjson')
      this.transport.send({ jsonrpc: '2.0', id, method, params }, sendMode)
    })
  }

  /**
   * 拉取下游 MCP Server 暴露的全部工具列表（自动跟随 nextCursor 分页）。
   */
  async listTools({ timeoutMs } = {}) {
    if (!this.connected) await this.connect()
    const allTools = []
    let cursor = undefined
    const seenCursors = new Set()

    for (let page = 0; page < 50; page += 1) {
      const params = cursor ? { cursor } : {}
      const res = await this.request('tools/list', params, { timeoutMs: timeoutMs ?? this.config.startupTimeoutMs })
      if (res && Array.isArray(res.tools)) {
        allTools.push(...res.tools)
      }
      const next = res && typeof res.nextCursor === 'string' && res.nextCursor.trim() ? res.nextCursor : null
      if (!next || seenCursors.has(next)) break
      seenCursors.add(next)
      cursor = next
    }
    return allTools
  }

  /**
   * 路由执行下游 MCP 工具。
   */
  async callTool(toolName, args = {}, { timeoutMs } = {}) {
    if (!this.connected) await this.connect()
    return this.request(
      'tools/call',
      {
        name: toolName,
        arguments: args && typeof args === 'object' ? args : {},
      },
      { timeoutMs: timeoutMs ?? this.config.callTimeoutMs },
    )
  }

  async ping({ timeoutMs = 5000 } = {}) {
    if (!this.connected) await this.connect()
    return this.request('ping', {}, { timeoutMs })
  }

  /**
   * 优雅关闭下游 MCP 子进程：先关闭 stdin，等待退出，超时后发送 SIGTERM -> SIGKILL。
   */
  async close({ graceMs = 1500 } = {}) {
    this._closing = true
    const child = this.child
    if (this.transport) {
      this.transport.stop()
      this.transport = null
    }
    this._handleDisconnect(new Error(`Downstream server "${this.name}" closing`))

    if (!child) {
      this.connected = false
      return
    }

    if (child.exitCode !== null || child.killed) {
      this.child = null
      this.connected = false
      return
    }

    await new Promise((resolveClose) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(termTimer)
        clearTimeout(killTimer)
        resolveClose()
      }

      child.once('close', finish)
      child.once('exit', finish)

      try {
        if (child.stdin && !child.stdin.writableEnded) {
          child.stdin.end()
        }
      } catch {
        // 忽略
      }

      const termTimer = setTimeout(() => {
        try {
          child.kill('SIGTERM')
        } catch {
          finish()
        }
      }, Math.min(350, graceMs))

      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // 忽略
        }
        finish()
      }, Math.max(600, graceMs))

      if (typeof termTimer.unref === 'function') termTimer.unref()
      if (typeof killTimer.unref === 'function') killTimer.unref()
    })

    this.child = null
    this.connected = false
  }
}
