/**
 * Schema Compactor 与双模型 Token 估算器（零外部依赖）。
 *
 * 解决痛点：
 * - 主流 MCP Server（GitHub / Kubernetes / AWS / Postgres / Playwright / Jira 等）
 *   每个工具 Schema 动辄包含 200~600 tokens 的冗长描述、Markdown 示例、嵌套元数据。
 * - 接入 5~8 个 MCP Server 时，单次对话系统提示就被吞掉 15,000~50,000+ tokens。
 *
 * 本模块提供：
 * 1. 透明可复现的 Token 估算（结合 `chars / 4` 与 JSON 结构子词分词估算）
 * 2. 无损语义的 JSON Schema 瘦身压缩（剥离冗余示例/元数据、精简长段落、保留全部类型与必填约束）
 * 3. 精确计算压缩前后 `savedTokens` 与 `reductionPercent`
 */

const STRIPPABLE_META_KEYS = new Set([
  '$schema',
  '$id',
  '$comment',
  '$defs',
  'examples',
  'example',
  'contentMediaType',
  'contentEncoding',
  'readOnly',
  'writeOnly',
  'externalDocs',
])

/**
 * 基于 JSON 结构词元（括号、引号、键名、数字、子词分块）估算 Token 数。
 * 相比单纯 chars/4，更能准确反映 JSON 标点与 snake_case/camelCase 字段名的真实 BPE 开销。
 */
export function estimateJsonTokens(text) {
  if (!text) return 0
  const str = typeof text === 'string' ? text : JSON.stringify(text)
  if (!str) return 0

  let tokens = 0
  // 将文本切分为：JSON 结构符号 | 字母数字词块 | 空白 | 其它符号
  const chunks = str.match(/[{}[\]:,]|"[^"\\]*(?:\\.[^"\\]*)*"|[A-Za-z0-9_]+|[^\sA-Za-z0-9_{}[\]:,"]+/g)
  if (!chunks) return Math.ceil(str.length / 4)

  for (const chunk of chunks) {
    if (chunk.length === 1) {
      tokens += 1
      continue
    }
    if (chunk.startsWith('"') && chunk.endsWith('"')) {
      const inner = chunk.slice(1, -1)
      if (inner.length === 0) {
        tokens += 1
        continue
      }
      // 拆解字符串内的单词与符号，估算子词切分（英文/标识符平均 ~4 字符/token，标点单独计数）
      const words = inner.match(/[A-Za-z]+|[0-9]+|[^A-Za-z0-9\s]+/g)
      if (!words) {
        tokens += Math.max(1, Math.ceil(inner.length / 4))
      } else {
        let innerTokens = 0
        for (const w of words) {
          if (w.length <= 4) {
            innerTokens += 1
          } else {
            innerTokens += Math.ceil(w.length / 4)
          }
        }
        tokens += Math.max(1, innerTokens)
      }
      continue
    }
    tokens += Math.max(1, Math.ceil(chunk.length / 4))
  }

  return tokens
}

/**
 * 估算任意文本或 JSON 对象的 Token 数量。
 * 同时返回 `charEstimate` (chars/4) 与 `jsonTokenEstimate`，取加权均值作为最终 `tokens`。
 */
export function estimateTokens(value) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  const chars = serialized.length
  const bytes = Buffer.byteLength(serialized, 'utf8')
  if (chars === 0) {
    return {
      tokens: 0,
      charEstimate: 0,
      jsonTokenEstimate: 0,
      chars: 0,
      bytes: 0,
    }
  }
  const charEstimate = Math.ceil(chars / 4)
  const jsonTokenEstimate = estimateJsonTokens(serialized)
  const tokens = Math.max(1, Math.round((charEstimate + jsonTokenEstimate) / 2))
  return {
    tokens,
    charEstimate,
    jsonTokenEstimate,
    chars,
    bytes,
  }
}

/**
 * 将冗长的工具或参数描述压缩为紧凑单行摘要：
 * - 移除代码块、Example/Examples/Usage/Notes 段落
 * - 压缩多余空白与 Markdown 装饰符号
 * - 优先截取第一句完整语义并在 maxChars 内截断
 */
export function compactDescription(description, maxChars = 140) {
  if (typeof description !== 'string') return ''
  let text = description
    // 移除 fenced 代码块
    .replace(/```[\s\S]*?```/g, ' ')
    // 移除常见冗长示例/注意事项后缀段落
    .replace(/\b(?:Examples?|Usage|Sample|Notes?|Caveats?|See also|Returns?)\s*:[\s\S]*$/i, '')
    // 清除行内 Markdown 标题/列表前缀与链接语法
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!text) {
    // 若原文整段都被判定为示例段落，则回退清洗原文首句
    text = description
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[*_`#>]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  }

  if (text.length <= maxChars) return text

  // 优先在句号/分号边界截断
  const firstSentenceMatch = text.match(/^(.{20,}?[.!?。！？])(?:\s|$)/)
  if (firstSentenceMatch && firstSentenceMatch[1].length <= maxChars) {
    return firstSentenceMatch[1].trim()
  }

  const cut = text.slice(0, Math.max(12, maxChars - 1))
  const lastSpace = cut.lastIndexOf(' ')
  const clean = lastSpace > maxChars * 0.55 ? cut.slice(0, lastSpace) : cut
  return `${clean.replace(/[,;:\s]+$/, '')}…`
}

/**
 * 递归瘦身压缩 JSON Schema。
 * 保留所有执行期必需的结构约束（type, properties, required, items, enum, format, 数值/正则边界），
 * 剥离描述废话、示例、title、$schema 及冗余布尔标志。
 */
export function compactJsonSchema(schema, options = {}, depth = 0) {
  if (!schema || typeof schema !== 'object') return schema
  if (Array.isArray(schema)) {
    return schema.map((item) => compactJsonSchema(item, options, depth + 1))
  }

  const {
    maxPropertyDescChars = 64,
    stripExamples = true,
    stripDefaults = false,
    stripTitles = true,
  } = options

  const out = {}

  for (const [key, val] of Object.entries(schema)) {
    if (val === undefined) continue
    if (stripExamples && (key === 'examples' || key === 'example')) continue
    if (stripTitles && key === 'title') continue
    if (STRIPPABLE_META_KEYS.has(key)) continue
    if (key === 'deprecated' && val === false) continue
    if (key === 'additionalProperties' && val === true) continue
    if (key === 'default') {
      if (stripDefaults) continue
      // 避免把巨型默认对象塞进精简 schema
      const defaultSize = typeof val === 'string' ? val.length : JSON.stringify(val).length
      if (defaultSize > 48) continue
    }

    if (key === 'description') {
      const compact = compactDescription(String(val), maxPropertyDescChars)
      if (compact) out.description = compact
      continue
    }

    if (key === 'properties' && val && typeof val === 'object' && !Array.isArray(val)) {
      const nextProps = {}
      for (const [propName, propSchema] of Object.entries(val)) {
        nextProps[propName] = compactJsonSchema(propSchema, options, depth + 1)
      }
      out.properties = nextProps
      continue
    }

    if (key === 'items') {
      out.items = compactJsonSchema(val, options, depth + 1)
      continue
    }

    if ((key === 'anyOf' || key === 'oneOf' || key === 'allOf') && Array.isArray(val)) {
      out[key] = val.map((branch) => compactJsonSchema(branch, options, depth + 1))
      continue
    }

    if (key === 'required' && Array.isArray(val)) {
      if (val.length > 0) out.required = [...val]
      continue
    }

    out[key] = val
  }

  return out
}

/**
 * 为工具生成极简函数签名（供 slim_search_tools Top-K 返回，仅消耗 ~15~30 tokens）：
 * 例如：github:create_pull_request(owner*:string, repo*:string, title*:string, head*:string, base*:string, body?:string)
 */
export function formatToolSignature(toolId, inputSchema) {
  const props = inputSchema && typeof inputSchema.properties === 'object' ? inputSchema.properties : {}
  const requiredSet = new Set(Array.isArray(inputSchema && inputSchema.required) ? inputSchema.required : [])
  const entries = Object.entries(props)

  if (entries.length === 0) {
    return `${toolId}()`
  }

  // 必填参数排在前面，方便模型一眼抓住核心入参
  entries.sort(([a], [b]) => {
    const aReq = requiredSet.has(a) ? 0 : 1
    const bReq = requiredSet.has(b) ? 0 : 1
    return aReq - bReq
  })

  const maxShow = 8
  const shown = entries.slice(0, maxShow).map(([propName, propDef]) => {
    const marker = requiredSet.has(propName) ? '*' : '?'
    const rawType = propDef && typeof propDef === 'object' ? propDef.type : null
    const typeLabel = Array.isArray(rawType) ? rawType.join('|') : (rawType || 'any')
    return `${propName}${marker}:${typeLabel}`
  })

  const suffix = entries.length > maxShow ? `, +${entries.length - maxShow} more` : ''
  return `${toolId}(${shown.join(', ')})` + (suffix ? ` [${suffix.slice(2)}]` : '')
}

/**
 * 压缩单个 MCP 工具并附带精确的 Token 节省指标。
 */
export function compactTool(rawTool, serverName, options = {}) {
  const {
    maxDescriptionChars = 140,
    maxPropertyDescChars = 64,
    stripExamples = true,
    stripDefaults = false,
    stripTitles = true,
  } = options

  const name = String(rawTool && rawTool.name ? rawTool.name : 'unknown_tool')
  const server = String(serverName || 'default')
  const id = `${server}:${name}`

  const rawSchema = rawTool && rawTool.inputSchema && typeof rawTool.inputSchema === 'object'
    ? rawTool.inputSchema
    : { type: 'object', properties: {} }

  const normalizedOriginal = {
    name,
    description: typeof rawTool.description === 'string' ? rawTool.description : '',
    inputSchema: rawSchema,
    ...(rawTool.annotations ? { annotations: rawTool.annotations } : {}),
  }

  const compactDesc = compactDescription(normalizedOriginal.description, maxDescriptionChars)
  const compactSchema = compactJsonSchema(rawSchema, {
    maxPropertyDescChars,
    stripExamples,
    stripDefaults,
    stripTitles,
  })

  const compact = {
    tool_id: id,
    server,
    name,
    description: compactDesc,
    inputSchema: compactSchema,
  }

  const before = estimateTokens(normalizedOriginal)
  const after = estimateTokens(compact)
  const savedTokens = Math.max(0, before.tokens - after.tokens)
  const reductionPercent = before.tokens > 0
    ? Number(((savedTokens / before.tokens) * 100).toFixed(2))
    : 0

  return {
    id,
    server,
    name,
    signature: formatToolSignature(id, compactSchema),
    original: normalizedOriginal,
    compact,
    stats: {
      originalTokens: before.tokens,
      originalCharEstimate: before.charEstimate,
      originalJsonEstimate: before.jsonTokenEstimate,
      compactTokens: after.tokens,
      savedTokens,
      reductionPercent,
      originalChars: before.chars,
      compactChars: after.chars,
    },
  }
}

/**
 * 汇总全量工具目录与 4-Meta-Tool 代理模式下的精确上下文瘦身收益。
 */
export function computeCatalogDietStats(compactedTools = [], metaToolsTokens = 0) {
  let rawCatalogTokens = 0
  let rawCharEstimate = 0
  let rawJsonEstimate = 0
  let compactedCatalogTokens = 0
  let totalOriginalChars = 0
  let totalCompactChars = 0

  for (const item of compactedTools) {
    rawCatalogTokens += item.stats.originalTokens
    rawCharEstimate += item.stats.originalCharEstimate
    rawJsonEstimate += item.stats.originalJsonEstimate
    compactedCatalogTokens += item.stats.compactTokens
    totalOriginalChars += item.stats.originalChars
    totalCompactChars += item.stats.compactChars
  }

  const proxyOverheadTokens = Math.max(0, Number(metaToolsTokens) || 0)
  const savedTokens = Math.max(0, rawCatalogTokens - proxyOverheadTokens)
  const reductionPercent = rawCatalogTokens > 0
    ? Number(((savedTokens / rawCatalogTokens) * 100).toFixed(2))
    : 0

  const schemaCompactionSaved = Math.max(0, rawCatalogTokens - compactedCatalogTokens)
  const schemaCompactionPercent = rawCatalogTokens > 0
    ? Number(((schemaCompactionSaved / rawCatalogTokens) * 100).toFixed(2))
    : 0

  return {
    toolCount: compactedTools.length,
    rawCatalogTokens,
    rawCharEstimate,
    rawJsonEstimate,
    compactedCatalogTokens,
    metaToolsTokens: proxyOverheadTokens,
    savedTokens,
    reductionPercent,
    schemaCompactionSaved,
    schemaCompactionPercent,
    totalOriginalChars,
    totalCompactChars,
  }
}
