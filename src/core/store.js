/**
 * 实时遥测账本与事件广播总线（供 CLI、MCP Budget Stats 与 Live Web UI SSE 共享）。
 */

import { appendFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { ensureDataDirs } from './config.js'

export class TelemetryStore extends EventEmitter {
  constructor({ homeDir = null, persist = false, maxEvents = 200 } = {}) {
    super()
    this.homeDir = homeDir
    this.persist = Boolean(persist && homeDir)
    this.maxEvents = maxEvents
    this._eventsPath = null

    if (this.persist) {
      try {
        const dirs = ensureDataDirs(homeDir)
        this._eventsPath = dirs.eventsPath
      } catch {
        this.persist = false
      }
    }

    this.startedAt = new Date().toISOString()
    this.metrics = {
      searchCalls: 0,
      inspectCalls: 0,
      toolCallsTotal: 0,
      toolCallsSucceeded: 0,
      toolCallsBlocked: 0,
      toolCallsFailed: 0,
      secretsRedacted: 0,
      totalLatencyMs: 0,
      lastLatencyMs: 0,
    }
    this.events = []
  }

  record(type, payload = {}) {
    const event = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      type,
      timestamp: new Date().toISOString(),
      ...payload,
    }

    if (type === 'search') this.metrics.searchCalls += 1
    if (type === 'inspect') this.metrics.inspectCalls += 1
    if (type === 'call_ok') {
      this.metrics.toolCallsTotal += 1
      this.metrics.toolCallsSucceeded += 1
      if (typeof payload.durationMs === 'number') {
        this.metrics.totalLatencyMs += payload.durationMs
        this.metrics.lastLatencyMs = payload.durationMs
      }
    }
    if (type === 'call_blocked') {
      this.metrics.toolCallsTotal += 1
      this.metrics.toolCallsBlocked += 1
    }
    if (type === 'call_error') {
      this.metrics.toolCallsTotal += 1
      this.metrics.toolCallsFailed += 1
      if (typeof payload.durationMs === 'number') {
        this.metrics.totalLatencyMs += payload.durationMs
        this.metrics.lastLatencyMs = payload.durationMs
      }
    }
    if (typeof payload.redactedCount === 'number' && payload.redactedCount > 0) {
      this.metrics.secretsRedacted += payload.redactedCount
    }

    this.events.unshift(event)
    if (this.events.length > this.maxEvents) {
      this.events.length = this.maxEvents
    }

    if (this.persist && this._eventsPath) {
      try {
        appendFileSync(this._eventsPath, JSON.stringify(event) + '\n', 'utf8')
      } catch {
        // 遥测写入失败不影响核心代理路径
      }
    }

    this.emit('event', event)
    return event
  }

  getMetrics() {
    const executed = this.metrics.toolCallsSucceeded + this.metrics.toolCallsFailed
    const avgLatencyMs = executed > 0 ? Math.round(this.metrics.totalLatencyMs / executed) : 0
    return {
      startedAt: this.startedAt,
      ...this.metrics,
      avgLatencyMs,
    }
  }

  listEvents(limit = 50) {
    return this.events.slice(0, Math.max(1, Math.min(this.maxEvents, limit)))
  }
}
