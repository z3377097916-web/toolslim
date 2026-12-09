/**
 * 零外部依赖 MCP (Model Context Protocol) JSON-RPC 2.0 stdio 双帧协议传输层。
 * 同时兼容两种主流帧格式，供 ToolSlim MCP Server 与下游 MCP Client 共同复用：
 * 1. 新版 MCP stdio 规范：每行一条 UTF-8 JSON-RPC 消息（NDJSON）
 * 2. 传统 LSP/MCP 帧规范：`Content-Length: <n>\r\n\r\n<payload>`
 * 自动检测对端风格并按相同帧格式收发，确保 100% 兼容所有主流宿主与下游 MCP Server。
 */

export const MCP_PROTOCOL_VERSION = '2025-03-26'

export class StdioJsonRpcTransport {
  constructor({
    input = process.stdin,
    output = process.stdout,
    framingMode = 'auto', // 'auto' | 'ndjson' | 'content-length'
    sendParseError = true,
    onMessage,
    onError,
    onClose,
  }) {
    this.input = input
    this.output = output
    this.onMessage = onMessage || (() => {})
    this.onError = onError || (() => {})
    this.onClose = onClose || (() => {})
    this._buffer = Buffer.alloc(0)
    this._framingMode = framingMode
    this._sendParseError = sendParseError
    this._closed = false
    this._started = false

    this._handleData = (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')
      this._buffer = Buffer.concat([this._buffer, buf])
      this._drain()
    }
    this._handleEnd = () => {
      this._closed = true
      this.onClose()
    }
    this._handleError = (err) => {
      this.onError(err)
    }
  }

  get framingMode() {
    return this._framingMode
  }

  start() {
    if (this._started) return
    this._started = true
    this.input.on('data', this._handleData)
    this.input.on('end', this._handleEnd)
    this.input.on('error', this._handleError)
  }

  stop() {
    if (!this._started) return
    this._started = false
    this._closed = true
    this.input.off('data', this._handleData)
    this.input.off('end', this._handleEnd)
    this.input.off('error', this._handleError)
  }

  _drain() {
    while (this._buffer.length > 0) {
      const preview = this._buffer.subarray(0, Math.min(this._buffer.length, 64)).toString('utf8')

      if (this._framingMode === 'content-length' || /^Content-Length:/i.test(preview.trimStart())) {
        if (this._framingMode === 'auto') {
          this._framingMode = 'content-length'
        }
        const sepIdx = this._buffer.indexOf('\r\n\r\n')
        const altSepIdx = sepIdx >= 0 ? -1 : this._buffer.indexOf('\n\n')
        const headerEnd = sepIdx >= 0 ? sepIdx : altSepIdx
        const sepLen = sepIdx >= 0 ? 4 : 2
        if (headerEnd < 0) return

        const headerText = this._buffer.subarray(0, headerEnd).toString('utf8')
        const match = headerText.match(/Content-Length:\s*(\d+)/i)
        if (!match) {
          this._buffer = this._buffer.subarray(headerEnd + sepLen)
          continue
        }
        const contentLength = Number.parseInt(match[1], 10)
        const totalNeeded = headerEnd + sepLen + contentLength
        if (this._buffer.length < totalNeeded) return

        const bodyBuf = this._buffer.subarray(headerEnd + sepLen, totalNeeded)
        this._buffer = this._buffer.subarray(totalNeeded)
        this._dispatchRaw(bodyBuf.toString('utf8'))
        continue
      }

      // NDJSON 逐行解析
      const nlIdx = this._buffer.indexOf(0x0a)
      if (nlIdx < 0) return
      const line = this._buffer.subarray(0, nlIdx).toString('utf8').trim()
      this._buffer = this._buffer.subarray(nlIdx + 1)
      if (!line) continue
      if (this._framingMode === 'auto') this._framingMode = 'ndjson'
      this._dispatchRaw(line)
    }
  }

  _dispatchRaw(rawJson) {
    let msg
    try {
      msg = JSON.parse(rawJson)
    } catch (error) {
      if (this._sendParseError) {
        this.send({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${error.message}` },
        })
      } else {
        this.onError(new Error(`Non-JSON line from peer: ${rawJson.slice(0, 120)}`))
      }
      return
    }
    Promise.resolve(this.onMessage(msg)).catch((err) => this.onError(err))
  }

  send(message, modeOverride = null) {
    if (this._closed || !this.output || this.output.writableEnded || this.output.destroyed) return
    const serialized = JSON.stringify(message)
    const mode = modeOverride || this._framingMode
    if (mode === 'content-length') {
      const byteLen = Buffer.byteLength(serialized, 'utf8')
      this.output.write(`Content-Length: ${byteLen}\r\n\r\n${serialized}`)
    } else {
      this.output.write(`${serialized}\n`)
    }
  }
}
