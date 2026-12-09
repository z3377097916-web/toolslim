/**
 * ToolSlim 公共 ESM 模块导出入口。
 */

export {
  DEFAULT_CONFIG,
  ensureDataDirs,
  loadConfig,
  mergeConfig,
  normalizePolicyConfig,
  resolveHomeDir,
  saveConfig,
} from './core/config.js'

export {
  compactDescription,
  compactJsonSchema,
  compactTool,
  computeCatalogDietStats,
  estimateJsonTokens,
  estimateTokens,
  formatToolSignature,
} from './core/compactor.js'

export {
  extractSchemaKeywords,
  stemToken,
  tokenize,
  ToolSearchIndex,
} from './core/search.js'

export {
  compileRulePattern,
  DEFAULT_DESTRUCTIVE_KEYWORDS,
  detectDestructiveTool,
  PolicyFirewall,
  redactDeep,
  redactSecrets,
} from './core/policy.js'

export { TelemetryStore } from './core/store.js'
export { ToolSlimEngine } from './core/engine.js'

export {
  buildSafeSpawnSpec,
  escapeWinCmdArg,
  resolveExecutable,
  spawnSafeProcess,
} from './proxy/spawn-util.js'

export { UpstreamMcpClient } from './proxy/upstream.js'
export { UpstreamPool } from './proxy/pool.js'
export {
  buildMockEnterpriseCatalog,
  startMockUpstreamServer,
} from './proxy/mock-upstream-server.js'

export { MCP_PROTOCOL_VERSION, StdioJsonRpcTransport } from './mcp/protocol.js'
export { executeMcpTool, META_TOOLS, META_TOOLS_TOKEN_ESTIMATE } from './mcp/tools.js'
export { SERVER_INFO, startMcpServer } from './mcp/server.js'

export {
  buildServerEntry,
  extractCodexTomlMcpServers,
  getHostTargets,
  inspectHostConfigs,
  installIntoHost,
  removeCodexTomlSection,
  SUPPORTED_HOSTS,
  uninstallFromHost,
  upsertCodexToml,
} from './installer/host-config.js'

export { analyzeHostBloat, estimateServerOverhead } from './installer/analyzer.js'
export { startDashboardServer } from './ui/server.js'
export { runCli, VERSION } from './cli/main.js'
