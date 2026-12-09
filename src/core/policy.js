/**
 * 高危工具策略防火墙（Policy Firewall）与密钥自动脱敏器（Secret Redactor）。
 *
 * 1. 声明式访问控制规则：
 *    - `deny`: 显式拒绝通配规则（最高优先级，支持 `*` / `?` glob 与正则）
 *    - `readOnlyMode` (`read-only-mode`): 开启后自动拦截所有破坏性/命令执行类工具
 *      （默认覆盖 delete|drop|destroy|rm|exec|shell|eval|truncate|purge|terminate 等模式）
 *    - `allow`: 可选白名单通配规则（非空时仅允许命中白名单的工具执行）
 *
 * 2. 深度密钥脱敏防火墙：
 *    - 自动识别并脱敏 OpenAI、Anthropic、GitHub、Google、AWS、Slack、Stripe、Bearer、PEM 私钥与常见 KV 凭据
 *    - 支持纯文本脱敏及嵌套 JSON 对象递归脱敏，杜绝密钥泄漏到日志、UI 或宿主上下文
 */

import { tokenize } from './search.js'

export const DEFAULT_DESTRUCTIVE_KEYWORDS = Object.freeze([
  'delete',
  'drop',
  'destroy',
  'rm',
  'rmdir',
  'remove',
  'purge',
  'wipe',
  'truncate',
  'exec',
  'execute',
  'shell',
  'eval',
  'terminate',
  'kill',
  'force_push',
  'shutdown',
  'revoke',
])

const SECRET_PATTERNS = [
  {
    name: 'pem-private-key',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => '[REDACTED:PRIVATE_KEY]',
  },
  {
    name: 'anthropic-key',
    regex: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
    replace: (m) => maskToken(m, 10, 4),
  },
  {
    name: 'openai-key',
    regex: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g,
    replace: (m) => maskToken(m, 7, 4),
  },
  {
    name: 'stripe-key',
    regex: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
    replace: (m) => maskToken(m, 8, 4),
  },
  {
    name: 'github-token',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
    replace: (m) => maskToken(m, 6, 4),
  },
  {
    name: 'google-api-key',
    regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    replace: (m) => maskToken(m, 8, 4),
  },
  {
    name: 'aws-access-key',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replace: (m) => maskToken(m, 6, 4),
  },
  {
    name: 'slack-token',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g,
    replace: (m) => maskToken(m, 8, 4),
  },
  {
    name: 'bearer-token',
    regex: /(Authorization\s*[:=]\s*Bearer\s+)([A-Za-z0-9._~+/=-]{16,})/gi,
    replace: (_m, prefix, secret) => `${prefix}${maskToken(secret, 4, 4)}`,
  },
  {
    name: 'connection-uri-password',
    regex: /(\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/@]+:)([^@\s/]{6,})(@)/gi,
    replace: (_m, prefix, _secret, at) => `${prefix}[REDACTED]${at}`,
  },
  {
    name: 'kv-secret',
    regex: /(\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|password)\b\s*[:=]\s*["']?)([A-Za-z0-9._~+/=-]{12,})(["']?)/gi,
    replace: (_m, prefix, secret, suffix) => `${prefix}${maskToken(secret, 4, 4)}${suffix}`,
  },
]

function maskToken(token, keepStart = 6, keepEnd = 4) {
  if (token.length <= keepStart + keepEnd + 4) {
    return '[REDACTED]'
  }
  return `${token.slice(0, keepStart)}...${token.slice(-keepEnd)}[REDACTED]`
}

/**
 * 对字符串中命中的高置信度密钥进行脱敏处理。
 */
export function redactSecrets(input, enabled = true) {
  if (!enabled || typeof input !== 'string' || input.length === 0) {
    return { text: input, redactedCount: 0 }
  }
  let text = input
  let redactedCount = 0
  for (const rule of SECRET_PATTERNS) {
    rule.regex.lastIndex = 0
    text = text.replace(rule.regex, (...args) => {
      redactedCount += 1
      return rule.replace(...args)
    })
  }
  return { text, redactedCount }
}

/**
 * 对任意 JSON 值（字符串、数组、嵌套对象）执行递归密钥脱敏。
 */
export function redactDeep(value, enabled = true, seen = new WeakSet()) {
  if (!enabled || value === null || value === undefined) {
    return { value, redactedCount: 0 }
  }

  if (typeof value === 'string') {
    const { text, redactedCount } = redactSecrets(value, true)
    return { value: text, redactedCount }
  }

  if (typeof value !== 'object') {
    return { value, redactedCount: 0 }
  }

  if (seen.has(value)) {
    return { value: '[Circular]', redactedCount: 0 }
  }
  seen.add(value)

  let total = 0
  if (Array.isArray(value)) {
    const arr = value.map((item) => {
      const res = redactDeep(item, true, seen)
      total += res.redactedCount
      return res.value
    })
    return { value: arr, redactedCount: total }
  }

  const out = {}
  for (const [k, v] of Object.entries(value)) {
    const res = redactDeep(v, true, seen)
    total += res.redactedCount
    out[k] = res.value
  }
  return { value: out, redactedCount: total }
}

/**
 * 将通配模式（如 `aws:delete_*`、`*:drop_*`、`regex:^k8s:.*delete`）编译为匹配器。
 */
export function compileRulePattern(pattern) {
  const raw = String(pattern || '').trim()
  if (!raw) return null
  if (raw.startsWith('regex:')) {
    return new RegExp(raw.slice(6), 'i')
  }
  const escaped = raw
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`, 'i')
}

/**
 * 检测工具名/ID/MCP annotations 是否属于破坏性操作。
 */
export function detectDestructiveTool(toolId, toolMeta = null, patterns = DEFAULT_DESTRUCTIVE_KEYWORDS) {
  const normalizedId = String(toolId || '')
  const colonIdx = normalizedId.indexOf(':')
  const toolName = colonIdx >= 0 ? normalizedId.slice(colonIdx + 1) : normalizedId
  const lowerName = toolName.toLowerCase()
  const tokens = new Set(tokenize(toolName))

  for (const rawPattern of patterns) {
    const p = String(rawPattern || '').trim().toLowerCase()
    if (!p) continue

    // 显式正则语法支持
    if (p.startsWith('regex:')) {
      const re = new RegExp(p.slice(6), 'i')
      if (re.test(toolName) || re.test(normalizedId)) {
        return { destructive: true, matchedPattern: rawPattern }
      }
      continue
    }

    // 带下划线或连字符的复合词直接边界匹配
    if (p.includes('_') || p.includes('-')) {
      const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[_-]/g, '[_-]?')
      if (new RegExp(`(?:^|[_\\-.])${escaped}(?:$|[_\\-.])`, 'i').test(lowerName)) {
        return { destructive: true, matchedPattern: p }
      }
      continue
    }

    // 单词匹配：基于 camelCase/snake_case 分词集合，避免误伤包含子串的良性词（如 "normal" 包含 "rm"）
    if (tokens.has(p)) {
      return { destructive: true, matchedPattern: p }
    }
    const boundaryRe = new RegExp(`(?:^|[_\\-.])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[_\\-.])`, 'i')
    if (boundaryRe.test(lowerName)) {
      return { destructive: true, matchedPattern: p }
    }
  }

  // 兜底遵循标准 MCP tool annotations（若下游显式声明了 destructiveHint: true）
  if (toolMeta && toolMeta.annotations && toolMeta.annotations.destructiveHint === true) {
    return { destructive: true, matchedPattern: 'annotations.destructiveHint' }
  }

  return { destructive: false, matchedPattern: null }
}

/**
 * 策略防火墙引擎：执行前严格校验工具调用合法性。
 */
export class PolicyFirewall {
  constructor(policyConfig = {}) {
    this.update(policyConfig)
  }

  update(policyConfig = {}) {
    const readOnly = Boolean(
      policyConfig.readOnlyMode ?? policyConfig['read-only-mode'] ?? policyConfig.read_only_mode ?? false,
    )
    this.config = {
      readOnlyMode: readOnly,
      allow: Array.isArray(policyConfig.allow) ? policyConfig.allow.map(String).filter(Boolean) : [],
      deny: Array.isArray(policyConfig.deny) ? policyConfig.deny.map(String).filter(Boolean) : [],
      destructivePatterns: Array.isArray(policyConfig.destructivePatterns) && policyConfig.destructivePatterns.length > 0
        ? policyConfig.destructivePatterns.map(String).filter(Boolean)
        : [...DEFAULT_DESTRUCTIVE_KEYWORDS],
      redactSecrets: policyConfig.redactSecrets !== undefined ? Boolean(policyConfig.redactSecrets) : true,
    }
    this._allowMatchers = this.config.allow.map((p) => ({ raw: p, regex: compileRulePattern(p) })).filter((m) => m.regex)
    this._denyMatchers = this.config.deny.map((p) => ({ raw: p, regex: compileRulePattern(p) })).filter((m) => m.regex)
  }

  getConfig() {
    return {
      ...this.config,
      allow: [...this.config.allow],
      deny: [...this.config.deny],
      destructivePatterns: [...this.config.destructivePatterns],
    }
  }

  /**
   * 评估一次工具调用是否被策略放行。
   */
  evaluate(toolId, toolMeta = null) {
    const id = String(toolId || '').trim()
    const colonIdx = id.indexOf(':')
    const nameOnly = colonIdx >= 0 ? id.slice(colonIdx + 1) : id
    const destructiveCheck = detectDestructiveTool(id, toolMeta, this.config.destructivePatterns)

    // 1. 显式 deny 规则优先级最高
    for (const matcher of this._denyMatchers) {
      if (matcher.regex.test(id) || matcher.regex.test(nameOnly)) {
        return {
          allowed: false,
          code: 'POLICY_DENIED',
          rule: matcher.raw,
          destructive: destructiveCheck.destructive,
          reason: `Tool "${id}" blocked by explicit deny rule "${matcher.raw}".`,
        }
      }
    }

    // 2. read-only-mode 拦截一切破坏性/执行类工具
    if (this.config.readOnlyMode && destructiveCheck.destructive) {
      return {
        allowed: false,
        code: 'POLICY_READ_ONLY_BLOCKED',
        rule: `read-only-mode:${destructiveCheck.matchedPattern}`,
        destructive: true,
        reason: `Tool "${id}" blocked by read-only-mode (matched destructive pattern "${destructiveCheck.matchedPattern}").`,
      }
    }

    // 3. 若配置了 allow 白名单，则必须命中至少一条 allow 规则
    if (this._allowMatchers.length > 0) {
      const matchedAllow = this._allowMatchers.find((m) => m.regex.test(id) || m.regex.test(nameOnly))
      if (!matchedAllow) {
        return {
          allowed: false,
          code: 'POLICY_NOT_ALLOWED',
          rule: 'allow-list',
          destructive: destructiveCheck.destructive,
          reason: `Tool "${id}" blocked: does not match any configured allow rule.`,
        }
      }
      return {
        allowed: true,
        code: 'POLICY_ALLOWED',
        rule: matchedAllow.raw,
        destructive: destructiveCheck.destructive,
        reason: `Allowed by rule "${matchedAllow.raw}".`,
      }
    }

    return {
      allowed: true,
      code: 'POLICY_ALLOWED',
      rule: 'default-allow',
      destructive: destructiveCheck.destructive,
      reason: 'Allowed by default policy.',
    }
  }

  redactText(text) {
    return redactSecrets(text, this.config.redactSecrets)
  }

  redactValue(value) {
    return redactDeep(value, this.config.redactSecrets)
  }
}
