/**
 * ToolSlim 配置加载与本地数据目录管理（零外部依赖）。
 * 支持从 ~/.toolslim/config.json、TOOLSLIM_CONFIG 环境变量或编程式覆写加载配置。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const DEFAULT_CONFIG = Object.freeze({
  servers: {},
  policy: {
    readOnlyMode: false,
    allow: [],
    deny: [],
    destructivePatterns: [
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
      'shell',
      'eval',
      'terminate',
      'kill',
      'force_push',
    ],
    redactSecrets: true,
  },
  compactor: {
    maxDescriptionChars: 140,
    maxPropertyDescChars: 64,
    stripExamples: true,
    stripDefaults: false,
    stripTitles: true,
  },
  search: {
    defaultLimit: 5,
    maxLimit: 20,
    k1: 1.5,
    b: 0.75,
  },
  uiPort: 4319,
  callTimeoutMs: 30_000,
  startupTimeoutMs: 15_000,
  persistEvents: true,
})

/**
 * 解析 ToolSlim 数据根目录（默认 ~/.toolslim，支持 TOOLSLIM_HOME 覆写以便测试隔离）。
 */
export function resolveHomeDir(env = process.env) {
  if (env && typeof env.TOOLSLIM_HOME === 'string' && env.TOOLSLIM_HOME.trim()) {
    return env.TOOLSLIM_HOME.trim()
  }
  return join(homedir(), '.toolslim')
}

/**
 * 确保本地数据目录存在（backups/cache）。
 */
export function ensureDataDirs(homeDir = resolveHomeDir()) {
  const backupsDir = join(homeDir, 'backups')
  const cacheDir = join(homeDir, 'cache')
  mkdirSync(homeDir, { recursive: true })
  mkdirSync(backupsDir, { recursive: true })
  mkdirSync(cacheDir, { recursive: true })
  return {
    homeDir,
    backupsDir,
    cacheDir,
    configPath: join(homeDir, 'config.json'),
    eventsPath: join(homeDir, 'events.jsonl'),
    catalogCachePath: join(homeDir, 'cache', 'catalog.json'),
  }
}

/**
 * 归一化策略配置，同时兼容 readOnlyMode 与 read-only-mode 写法。
 */
export function normalizePolicyConfig(rawPolicy = {}) {
  const src = rawPolicy && typeof rawPolicy === 'object' ? rawPolicy : {}
  const readOnlyRaw = src.readOnlyMode ?? src['read-only-mode'] ?? src.read_only_mode
  return {
    readOnlyMode: Boolean(readOnlyRaw ?? DEFAULT_CONFIG.policy.readOnlyMode),
    allow: Array.isArray(src.allow) ? src.allow.map(String).filter(Boolean) : [...DEFAULT_CONFIG.policy.allow],
    deny: Array.isArray(src.deny) ? src.deny.map(String).filter(Boolean) : [...DEFAULT_CONFIG.policy.deny],
    destructivePatterns: Array.isArray(src.destructivePatterns) && src.destructivePatterns.length > 0
      ? src.destructivePatterns.map(String).filter(Boolean)
      : [...DEFAULT_CONFIG.policy.destructivePatterns],
    redactSecrets: src.redactSecrets !== undefined ? Boolean(src.redactSecrets) : DEFAULT_CONFIG.policy.redactSecrets,
  }
}

/**
 * 深度合并用户配置与默认配置。
 */
export function mergeConfig(base, ...partials) {
  const result = {
    servers: { ...(base.servers || {}) },
    policy: normalizePolicyConfig(base.policy),
    compactor: { ...(base.compactor || DEFAULT_CONFIG.compactor) },
    search: { ...(base.search || DEFAULT_CONFIG.search) },
    uiPort: base.uiPort ?? DEFAULT_CONFIG.uiPort,
    callTimeoutMs: base.callTimeoutMs ?? DEFAULT_CONFIG.callTimeoutMs,
    startupTimeoutMs: base.startupTimeoutMs ?? DEFAULT_CONFIG.startupTimeoutMs,
    persistEvents: base.persistEvents ?? DEFAULT_CONFIG.persistEvents,
  }

  for (const part of partials) {
    if (!part || typeof part !== 'object') continue
    // 同时支持 servers 或 mcpServers 键名（方便直接复用标准 MCP 配置片段）
    const incomingServers = part.servers || part.mcpServers
    if (incomingServers && typeof incomingServers === 'object' && !Array.isArray(incomingServers)) {
      for (const [id, srv] of Object.entries(incomingServers)) {
        if (!srv || typeof srv !== 'object') continue
        result.servers[id] = {
          ...(result.servers[id] || {}),
          ...srv,
        }
      }
    }
    if (part.policy && typeof part.policy === 'object') {
      const mergedRaw = {
        ...result.policy,
        ...part.policy,
      }
      if (part.policy['read-only-mode'] !== undefined) {
        mergedRaw.readOnlyMode = part.policy['read-only-mode']
      }
      if (part.policy.read_only_mode !== undefined) {
        mergedRaw.readOnlyMode = part.policy.read_only_mode
      }
      result.policy = normalizePolicyConfig(mergedRaw)
    }
    if (part.compactor && typeof part.compactor === 'object') {
      result.compactor = { ...result.compactor, ...part.compactor }
    }
    if (part.search && typeof part.search === 'object') {
      result.search = { ...result.search, ...part.search }
    }
    if (typeof part.uiPort === 'number' && Number.isFinite(part.uiPort)) {
      result.uiPort = part.uiPort
    }
    if (typeof part.callTimeoutMs === 'number' && Number.isFinite(part.callTimeoutMs)) {
      result.callTimeoutMs = part.callTimeoutMs
    }
    if (typeof part.startupTimeoutMs === 'number' && Number.isFinite(part.startupTimeoutMs)) {
      result.startupTimeoutMs = part.startupTimeoutMs
    }
    if (typeof part.persistEvents === 'boolean') {
      result.persistEvents = part.persistEvents
    }
  }

  return result
}

/**
 * 加载完整运行时配置：默认配置 -> 文件配置 -> 环境变量 -> 编程式 overrides。
 */
export function loadConfig({
  homeDir = null,
  configPath = null,
  env = process.env,
  overrides = null,
} = {}) {
  const resolvedHome = homeDir || resolveHomeDir(env)
  const resolvedPath =
    configPath ||
    (env && typeof env.TOOLSLIM_CONFIG === 'string' && env.TOOLSLIM_CONFIG.trim()
      ? env.TOOLSLIM_CONFIG.trim()
      : join(resolvedHome, 'config.json'))

  let fileConfig = null
  if (resolvedPath && existsSync(resolvedPath)) {
    const raw = readFileSync(resolvedPath, 'utf8').trim()
    if (raw) {
      fileConfig = JSON.parse(raw)
    }
  }

  const envPatch = {}
  if (env && env.TOOLSLIM_READ_ONLY === '1') {
    envPatch.policy = { readOnlyMode: true }
  }
  if (env && env.TOOLSLIM_UI_PORT) {
    const port = Number.parseInt(env.TOOLSLIM_UI_PORT, 10)
    if (Number.isInteger(port) && port >= 0 && port <= 65535) {
      envPatch.uiPort = port
    }
  }

  const config = mergeConfig(DEFAULT_CONFIG, fileConfig, envPatch, overrides)
  return {
    homeDir: resolvedHome,
    configPath: resolvedPath,
    configExists: Boolean(fileConfig),
    config,
  }
}

/**
 * 将配置写回磁盘（主要用于初始化或保存更新）。
 */
export function saveConfig(config, configPath) {
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8')
}
