/**
 * BM25 + Token-Overlap 混合工具搜索引擎（零外部依赖）。
 *
 * 特性：
 * - 支持 camelCase / PascalCase / snake_case / kebab-case / namespace:tool 精细分词
 * - 轻量英文复数与常见动词形态归一，提升自然语言到工具名的召回率
 * - 多字段加权 BM25（工具名 3.0x > 服务名 2.2x > Schema 参数名 1.4x > 描述 1.0x）
 * - 融合归一化 Token Overlap（含前缀匹配）与精确名称加权，毫秒级检索上千工具
 */

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'for', 'from',
  'has', 'have', 'in', 'into', 'is', 'it', 'its', 'of', 'on', 'or', 'that',
  'the', 'their', 'this', 'to', 'use', 'using', 'via', 'with', 'will', 'your',
])

const SHORT_DOMAIN_TERMS = new Set([
  'ai', 'db', 'ci', 'cd', 'fs', 'id', 'io', 'ip', 'js', 'k8s', 'ls', 'mv',
  'os', 'pr', 'rm', 's3', 'sh', 'ts', 'ui', 'vm', 'ec2', 'iam', 'kms', 'sql',
  'ssh', 'dns', 'vpc', 'sqs', 'sns', 'git', 'env', 'api', 'url', 'log', 'pod',
])

const NO_STEM_WORDS = new Set([
  'postgres', 'redis', 'kubernetes', 'aws', 'k8s', 'rds', 'ecs', 'eks',
  'sns', 'sqs', 'kms', 'dns', 'https', 'devops', 'status', 'alias',
  'metrics', 'analytics', 'diagnostics',
])

/**
 * 轻量词形归约（复数与常见工具动词后缀）。
 */
export function stemToken(token) {
  if (!token || token.length <= 3 || NO_STEM_WORDS.has(token)) return token
  if (token.endsWith('ies') && token.length > 4) {
    return `${token.slice(0, -3)}y`
  }
  if (/(ches|shes|xes|zes|ses)$/.test(token) && token.length > 4) {
    return token.slice(0, -2)
  }
  if (token.endsWith('s') && !token.endsWith('ss') && !token.endsWith('us') && !token.endsWith('is') && token.length > 3) {
    return token.slice(0, -1)
  }
  return token
}

/**
 * 拆解 camelCase / snake_case / kebab-case / 冒号斜杠标识符并输出归一词项数组。
 */
export function tokenize(input) {
  if (input === null || input === undefined) return []
  const raw = String(input)
  if (!raw.trim()) return []

  // 在 camelCase / PascalCase 边界插入空格，如 createPullRequest -> create Pull Request, HTTPServer -> HTTP Server
  const expanded = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()

  const parts = expanded.match(/[a-z0-9]+/g)
  if (!parts) return []

  const tokens = []
  for (const part of parts) {
    if (STOP_WORDS.has(part)) continue
    if (part.length === 1 && !/^[0-9]$/.test(part)) continue
    if (part.length === 2 && !SHORT_DOMAIN_TERMS.has(part) && !/[0-9]/.test(part)) {
      // 保留常见两字母技术缩略词与含数字版本/服务标识（如 v2、s3），其余过滤降噪
      continue
    }
    tokens.push(stemToken(part))
  }
  return tokens
}

/**
 * 递归提取 JSON Schema 中所有属性名、枚举值与类型关键词，供检索索引使用。
 */
export function extractSchemaKeywords(schema, out = [], depth = 0) {
  if (!schema || typeof schema !== 'object' || depth > 5) return out

  if (schema.properties && typeof schema.properties === 'object') {
    for (const [propName, propDef] of Object.entries(schema.properties)) {
      out.push(propName)
      if (propDef && typeof propDef === 'object') {
        if (typeof propDef.type === 'string') out.push(propDef.type)
        if (typeof propDef.description === 'string') out.push(propDef.description)
        if (Array.isArray(propDef.enum)) {
          for (const e of propDef.enum.slice(0, 12)) {
            if (typeof e === 'string') out.push(e)
          }
        }
        extractSchemaKeywords(propDef, out, depth + 1)
      }
    }
  }

  if (schema.items && typeof schema.items === 'object') {
    extractSchemaKeywords(schema.items, out, depth + 1)
  }

  return out
}

export class ToolSearchIndex {
  constructor(options = {}) {
    this.k1 = options.k1 ?? 1.5
    this.b = options.b ?? 0.75
    this._docs = []
    this._byId = new Map()
    this._df = new Map()
    this._avgDocLen = 0
  }

  get size() {
    return this._docs.length
  }

  clear() {
    this._docs = []
    this._byId.clear()
    this._df.clear()
    this._avgDocLen = 0
  }

  /**
   * 批量重建工具倒排与 BM25 统计索引。
   * 接收 compactTool() 输出的标准记录数组。
   */
  rebuild(compactedTools = []) {
    this.clear()
    let totalWeightedLen = 0

    for (const entry of compactedTools) {
      const nameTokens = tokenize(entry.name)
      const serverTokens = tokenize(entry.server)
      const descTokens = tokenize(entry.original?.description || entry.compact?.description || '')
      const paramParts = extractSchemaKeywords(entry.original?.inputSchema || entry.compact?.inputSchema)
      const paramTokens = tokenize(paramParts.join(' '))

      const tf = new Map()
      const addWeighted = (list, weight) => {
        for (const term of list) {
          tf.set(term, (tf.get(term) || 0) + weight)
        }
      }

      addWeighted(nameTokens, 3.0)
      addWeighted(serverTokens, 2.2)
      addWeighted(paramTokens, 1.4)
      addWeighted(descTokens, 1.0)

      let docLen = 0
      for (const [term, freq] of tf.entries()) {
        docLen += freq
        this._df.set(term, (this._df.get(term) || 0) + 1)
      }
      totalWeightedLen += docLen

      const doc = {
        entry,
        tf,
        uniqueTerms: new Set(tf.keys()),
        nameSet: new Set(nameTokens),
        serverSet: new Set(serverTokens),
        docLen: Math.max(1, docLen),
        lowerId: entry.id.toLowerCase(),
        lowerName: entry.name.toLowerCase(),
        lowerServer: entry.server.toLowerCase(),
      }

      this._docs.push(doc)
      this._byId.set(entry.id, entry)
    }

    this._avgDocLen = this._docs.length > 0 ? totalWeightedLen / this._docs.length : 1
  }

  getById(toolId) {
    if (!toolId) return null
    const direct = this._byId.get(toolId)
    if (direct) return direct
    // 兼容仅传入工具名且全局唯一的场景
    const matches = this._docs.filter((d) => d.entry.name === toolId)
    return matches.length === 1 ? matches[0].entry : null
  }

  listAll({ server = null } = {}) {
    const filterServer = server ? String(server).trim().toLowerCase() : null
    return this._docs
      .filter((d) => !filterServer || d.lowerServer === filterServer)
      .map((d) => d.entry)
  }

  /**
   * 使用 BM25 + Token-Overlap 混合算法检索最相关的 Top-K 工具。
   */
  search(query, { limit = 5, server = null } = {}) {
    const maxResults = Math.max(1, Math.min(50, Number(limit) || 5))
    const filterServer = server ? String(server).trim().toLowerCase() : null
    const candidates = filterServer
      ? this._docs.filter((d) => d.lowerServer === filterServer)
      : this._docs

    const rawQuery = String(query || '').trim()
    if (!rawQuery) {
      return candidates.slice(0, maxResults).map((d) => this._formatHit(d.entry, 0, 0, 0, []))
    }

    const lowerQuery = rawQuery.toLowerCase()
    const queryTokens = tokenize(rawQuery)
    const uniqueQueryTerms = [...new Set(queryTokens)]
    const N = Math.max(1, this._docs.length)
    const avgdl = Math.max(1, this._avgDocLen)
    const scored = []

    for (const doc of candidates) {
      let bm25 = 0
      let exactTermMatches = 0
      let prefixMatches = 0
      const matchedTerms = []

      for (const qTerm of uniqueQueryTerms) {
        const freq = doc.tf.get(qTerm) || 0
        if (freq > 0) {
          const df = this._df.get(qTerm) || 1
          const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
          const tfNorm = (freq * (this.k1 + 1)) / (freq + this.k1 * (1 - this.b + this.b * (doc.docLen / avgdl)))
          bm25 += idf * tfNorm
          exactTermMatches += 1
          matchedTerms.push(qTerm)
        } else if (qTerm.length >= 3) {
          // 轻量前缀召回（如 "kube" -> "kubernetes", "postg" -> "postgres"）
          let hitPrefix = false
          for (const docTerm of doc.uniqueTerms) {
            if (docTerm.startsWith(qTerm) || qTerm.startsWith(docTerm)) {
              hitPrefix = true
              break
            }
          }
          if (hitPrefix) {
            prefixMatches += 0.55
            matchedTerms.push(`${qTerm}*`)
          }
        }
      }

      const overlapScore = uniqueQueryTerms.length > 0
        ? (exactTermMatches + prefixMatches) / uniqueQueryTerms.length
        : 0

      // 精确 ID / 工具名 / 服务名命中加成
      let exactBoost = 0
      if (doc.lowerId === lowerQuery || doc.lowerName === lowerQuery) {
        exactBoost = 8.0
      } else if (doc.lowerName.includes(lowerQuery) || doc.lowerId.includes(lowerQuery)) {
        exactBoost = 3.5
      } else if (doc.lowerServer === lowerQuery) {
        exactBoost = 2.5
      }

      // 词项全部覆盖奖励（多词意图精准命中）
      const fullCoverageBonus = uniqueQueryTerms.length > 1 && exactTermMatches === uniqueQueryTerms.length
        ? 1.75
        : 0

      const hybridScore = bm25 + overlapScore * 3.0 + exactBoost + fullCoverageBonus

      if (hybridScore > 0) {
        scored.push({
          entry: doc.entry,
          score: Number(hybridScore.toFixed(4)),
          bm25Score: Number(bm25.toFixed(4)),
          overlapScore: Number(overlapScore.toFixed(4)),
          matchedTerms,
        })
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return a.entry.id.localeCompare(b.entry.id)
    })

    return scored.slice(0, maxResults).map((s) =>
      this._formatHit(s.entry, s.score, s.bm25Score, s.overlapScore, s.matchedTerms),
    )
  }

  _formatHit(entry, score, bm25Score, overlapScore, matchedTerms) {
    return {
      tool_id: entry.id,
      server: entry.server,
      name: entry.name,
      score,
      bm25Score,
      overlapScore,
      matchedTerms,
      signature: entry.signature,
      description: entry.compact.description,
      compactTokens: entry.stats.compactTokens,
      originalTokens: entry.stats.originalTokens,
    }
  }
}
