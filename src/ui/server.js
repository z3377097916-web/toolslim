/**
 * ToolSlim Live Token-Savings 本地 Web 仪表盘服务器（零外部依赖）。
 *
 * 安全设计（默认零暴露、防跨站）：
 * - 严格绑定 `127.0.0.1`
 * - 每次启动生成 256-bit 密码学随机 Bearer Token（常量时间 timingSafeEqual 校验）
 * - 严格校验 `Origin` 请求头，拒绝来自任意第三方网站的跨站 CSRF 请求
 * - 强制 CSP 与 `Cache-Control: no-store`
 * - 提供 SSE 实时遥测事件流、Token 节省仪表盘、BM25 目录搜索、Schema 检视、安全调用测试与策略热切换
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ToolSlimEngine } from '../core/engine.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DASHBOARD_TEMPLATE = readFileSync(join(__dirname, 'dashboard.html'), 'utf8')

function safeTokenMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function isAllowedOrigin(origin, host, port) {
  if (!origin) return true
  const allowed = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://${host}:${port}`,
  ])
  return allowed.has(origin)
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        const err = new Error('Request body exceeds 1MB limit')
        err.statusCode = 413
        rejectPromise(err)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolvePromise({})
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        const err = new Error('Invalid JSON body')
        err.statusCode = 400
        rejectPromise(err)
      }
    })
    req.on('error', rejectPromise)
  })
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

function renderLockedHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>ToolSlim Live Dashboard — Auth Required</title>
  <style>
    body { margin:0; min-height:100vh; display:grid; place-items:center; background:#070b14; color:#e2e8f0; font-family:ui-sans-serif,system-ui,sans-serif; }
    .card { width:min(430px,90vw); padding:28px; border-radius:16px; background:#0f172a; border:1px solid #1e293b; box-shadow:0 24px 64px rgba(0,0,0,.5); }
    h1 { margin:0 0 8px; font-size:20px; color:#f8fafc; }
    p { margin:0 0 18px; color:#94a3b8; font-size:14px; line-height:1.55; }
    input { width:100%; box-sizing:border-box; padding:10px 12px; border-radius:10px; border:1px solid #334155; background:#080e1a; color:#f8fafc; font-family:ui-monospace,monospace; font-size:13px; }
    button { margin-top:12px; width:100%; padding:10px; border:0; border-radius:10px; background:linear-gradient(135deg,#10b981,#38bdf8); color:#06121b; font-weight:800; cursor:pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1>ToolSlim Live Savings Dashboard</h1>
    <p>Local Bearer authentication is enabled to block cross-site browser requests. Paste the 256-bit session token printed in your terminal:</p>
    <form onsubmit="event.preventDefault(); location.href='/?token='+encodeURIComponent(document.getElementById('tok').value.trim())">
      <input id="tok" placeholder="64-character hex token" autocomplete="off" required />
      <button type="submit">Unlock Dashboard</button>
    </form>
  </div>
</body>
</html>`
}

export async function startDashboardServer(options = {}) {
  const engine = options.engine || new ToolSlimEngine(options)
  const host = '127.0.0.1'
  const requestedPort = options.port ?? engine.config.uiPort ?? 4319
  const authToken = options.authToken || randomBytes(32).toString('hex')
  const sseClients = new Set()

  let boundPort = requestedPort

  const broadcast = (event) => {
    const line = `data: ${JSON.stringify(event)}\n\n`
    for (const res of sseClients) {
      try {
        res.write(line)
      } catch {
        sseClients.delete(res)
      }
    }
  }
  engine.store.on('event', broadcast)

  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(': heartbeat\n\n')
      } catch {
        sseClients.delete(res)
      }
    }
  }, 20_000)
  if (typeof heartbeat.unref === 'function') heartbeat.unref()

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${host}:${boundPort}`)
    const origin = req.headers.origin

    // 严格 Origin 检查，彻底阻断跨站浏览器 CSRF 探测
    if (!isAllowedOrigin(origin, host, boundPort)) {
      sendJson(res, 403, { ok: false, error: 'Forbidden cross-origin request' })
      return
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true, service: 'toolslim-dashboard' })
      return
    }

    if (req.method === 'GET' && url.pathname === '/') {
      const provided = url.searchParams.get('token') || ''
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
      })
      if (!safeTokenMatch(provided, authToken)) {
        res.end(renderLockedHtml())
        return
      }
      const html = DASHBOARD_TEMPLATE.replace('__TOOLSLIM_TOKEN__', authToken)
      res.end(html)
      return
    }

    // 全部 /api/* 路由强制 256-bit Bearer Token 校验
    if (url.pathname.startsWith('/api/')) {
      const authHeader = String(req.headers.authorization || '')
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
      const queryToken = req.method === 'GET' && url.pathname === '/api/events'
        ? (url.searchParams.get('token') || '')
        : ''

      if (!safeTokenMatch(bearer || queryToken, authToken)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized: valid Bearer token required' })
        return
      }

      try {
        if (req.method === 'GET' && url.pathname === '/api/state') {
          const budget = await engine.getBudgetStats()
          sendJson(res, 200, {
            ok: true,
            diet: budget.diet,
            metrics: budget.metrics,
            policy: budget.policy,
            servers: budget.servers,
            tools: engine.listIndexedTools(),
            events: engine.store.listEvents(60),
          })
          return
        }

        if (req.method === 'GET' && url.pathname === '/api/events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
          })
          res.write(`data: ${JSON.stringify({ type: 'connected', timestamp: new Date().toISOString() })}\n\n`)
          sseClients.add(res)
          req.on('close', () => sseClients.delete(res))
          return
        }

        if (req.method === 'GET' && url.pathname === '/api/search') {
          const q = url.searchParams.get('q') || ''
          const limit = Number.parseInt(url.searchParams.get('limit') || '10', 10)
          const serverFilter = url.searchParams.get('server') || null
          const result = await engine.searchTools({ query: q, limit, server: serverFilter })
          sendJson(res, 200, result)
          return
        }

        if (req.method === 'GET' && url.pathname === '/api/inspect') {
          const toolId = url.searchParams.get('tool_id') || ''
          const result = await engine.inspectTool(toolId)
          sendJson(res, result.ok ? 200 : 404, result)
          return
        }

        if (req.method === 'POST' && url.pathname === '/api/call') {
          const body = await readJsonBody(req)
          const result = await engine.callTool(body.tool_id, body.arguments || {})
          sendJson(res, result.ok ? 200 : (result.blocked ? 403 : 400), result)
          return
        }

        if (req.method === 'POST' && url.pathname === '/api/policy') {
          const body = await readJsonBody(req)
          const next = engine.updatePolicy(body)
          sendJson(res, 200, { ok: true, policy: next })
          return
        }

        if (req.method === 'POST' && url.pathname === '/api/sync') {
          const resSync = await engine.syncCatalog({ force: true })
          sendJson(res, 200, resSync)
          return
        }

        sendJson(res, 404, { ok: false, error: 'API route not found' })
        return
      } catch (error) {
        const status = error && error.statusCode ? error.statusCode : 500
        sendJson(res, status, {
          ok: false,
          code: (error && error.code) || 'INTERNAL_ERROR',
          error: error instanceof Error ? error.message : String(error),
        })
        return
      }
    }

    sendJson(res, 404, { ok: false, error: 'Not found' })
  })

  await new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise)
    server.listen(requestedPort, host, () => {
      server.removeListener('error', rejectPromise)
      const addr = server.address()
      boundPort = typeof addr === 'object' && addr ? addr.port : requestedPort
      resolvePromise()
    })
  })

  const baseUrl = `http://${host}:${boundPort}`
  const accessUrl = `${baseUrl}/?token=${authToken}`

  return {
    server,
    host,
    port: boundPort,
    authToken,
    baseUrl,
    accessUrl,
    close: async () => {
      clearInterval(heartbeat)
      engine.store.off('event', broadcast)
      for (const client of sseClients) {
        try {
          client.end()
        } catch {
          // 忽略
        }
      }
      sseClients.clear()
      await new Promise((resolveClose) => server.close(() => resolveClose()))
    },
  }
}
