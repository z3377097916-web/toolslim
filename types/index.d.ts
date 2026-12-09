export interface TokenEstimate {
  tokens: number
  charEstimate: number
  jsonTokenEstimate: number
  chars: number
  bytes: number
}

export interface PolicyConfig {
  readOnlyMode?: boolean
  'read-only-mode'?: boolean
  allow?: string[]
  deny?: string[]
  destructivePatterns?: string[]
  redactSecrets?: boolean
}

export interface DownstreamServerConfig {
  command: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  framing?: 'auto' | 'ndjson' | 'content-length'
  lazy?: boolean
  enabled?: boolean
  startupTimeoutMs?: number
  callTimeoutMs?: number
  description?: string
  staticTools?: RawMcpTool[]
}

export interface ToolSlimConfig {
  servers: Record<string, DownstreamServerConfig>
  policy: Required<Omit<PolicyConfig, 'read-only-mode'>>
  compactor: {
    maxDescriptionChars: number
    maxPropertyDescChars: number
    stripExamples: boolean
    stripDefaults: boolean
    stripTitles: boolean
  }
  search: {
    defaultLimit: number
    maxLimit: number
    k1: number
    b: number
  }
  uiPort: number
  callTimeoutMs: number
  startupTimeoutMs: number
  persistEvents: boolean
}

export interface RawMcpTool {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  annotations?: {
    readOnlyHint?: boolean
    destructiveHint?: boolean
    [key: string]: unknown
  }
}

export interface CompactedTool {
  id: string
  server: string
  name: string
  signature: string
  original: RawMcpTool
  compact: {
    tool_id: string
    server: string
    name: string
    description: string
    inputSchema: Record<string, unknown>
  }
  stats: {
    originalTokens: number
    originalCharEstimate: number
    originalJsonEstimate: number
    compactTokens: number
    savedTokens: number
    reductionPercent: number
    originalChars: number
    compactChars: number
  }
}

export interface CatalogDietStats {
  toolCount: number
  rawCatalogTokens: number
  rawCharEstimate: number
  rawJsonEstimate: number
  compactedCatalogTokens: number
  metaToolsTokens: number
  savedTokens: number
  reductionPercent: number
  schemaCompactionSaved: number
  schemaCompactionPercent: number
  totalOriginalChars: number
  totalCompactChars: number
}

export interface PolicyVerdict {
  allowed: boolean
  code: string
  rule: string
  destructive: boolean
  reason: string
}

export interface SearchHit {
  tool_id: string
  server: string
  name: string
  score: number
  bm25Score: number
  overlapScore: number
  matchedTerms: string[]
  signature: string
  description: string
  compactTokens: number
  originalTokens: number
  policy?: 'allowed' | 'blocked'
  blockReason?: string
}

export const VERSION: string
export const MCP_PROTOCOL_VERSION: string
export const META_TOOLS: readonly RawMcpTool[]
export const META_TOOLS_TOKEN_ESTIMATE: Readonly<TokenEstimate>
export const SUPPORTED_HOSTS: readonly ('codex' | 'claude' | 'gemini' | 'cursor' | 'antigravity')[]

export function estimateJsonTokens(text: unknown): number
export function estimateTokens(value: unknown): TokenEstimate
export function compactDescription(description: string, maxChars?: number): string
export function compactJsonSchema(schema: Record<string, unknown>, options?: Record<string, unknown>): Record<string, unknown>
export function compactTool(rawTool: RawMcpTool, serverName: string, options?: Record<string, unknown>): CompactedTool
export function computeCatalogDietStats(compactedTools: CompactedTool[], metaToolsTokens?: number): CatalogDietStats
export function tokenize(input: string): string[]
export function redactSecrets(input: string, enabled?: boolean): { text: string; redactedCount: number }
export function redactDeep<T>(value: T, enabled?: boolean): { value: T; redactedCount: number }

export class ToolSearchIndex {
  constructor(options?: { k1?: number; b?: number })
  readonly size: number
  clear(): void
  rebuild(compactedTools: CompactedTool[]): void
  getById(toolId: string): CompactedTool | null
  listAll(options?: { server?: string | null }): CompactedTool[]
  search(query: string, options?: { limit?: number; server?: string | null }): SearchHit[]
}

export class PolicyFirewall {
  constructor(policyConfig?: PolicyConfig)
  update(policyConfig: PolicyConfig): void
  getConfig(): ToolSlimConfig['policy']
  evaluate(toolId: string, toolMeta?: RawMcpTool | null): PolicyVerdict
  redactText(text: string): { text: string; redactedCount: number }
  redactValue<T>(value: T): { value: T; redactedCount: number }
}

export class UpstreamMcpClient {
  constructor(name: string, serverConfig: DownstreamServerConfig)
  readonly connected: boolean
  readonly pid: number | null
  connect(): Promise<{ serverInfo: unknown; capabilities: unknown }>
  listTools(options?: { timeoutMs?: number }): Promise<RawMcpTool[]>
  callTool(toolName: string, args?: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<unknown>
  ping(options?: { timeoutMs?: number }): Promise<unknown>
  close(options?: { graceMs?: number }): Promise<void>
}

export class UpstreamPool {
  constructor(options?: {
    servers?: Record<string, DownstreamServerConfig>
    homeDir?: string | null
    callTimeoutMs?: number
    startupTimeoutMs?: number
    useDiskCache?: boolean
  })
  registerServer(id: string, serverConfig: DownstreamServerConfig): void
  listServerIds(): string[]
  getHealth(): Array<Record<string, unknown>>
  syncCatalog(options?: { serverIds?: string[] | null; force?: boolean; keepAlive?: boolean }): Promise<Array<Record<string, unknown>>>
  callTool(serverId: string, toolName: string, args?: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<unknown>
  closeAll(): Promise<void>
}

export class ToolSlimEngine {
  constructor(options?: {
    homeDir?: string | null
    configPath?: string | null
    env?: NodeJS.ProcessEnv
    configOverrides?: Partial<ToolSlimConfig>
    persistEvents?: boolean
    useDiskCache?: boolean
  })
  readonly config: ToolSlimConfig
  readonly pool: UpstreamPool
  readonly index: ToolSearchIndex
  readonly policy: PolicyFirewall
  syncCatalog(options?: { serverIds?: string[] | null; force?: boolean; keepAlive?: boolean }): Promise<Record<string, unknown>>
  searchTools(options: { query: string; limit?: number; server?: string | null }): Promise<{
    ok: boolean
    query: string
    totalIndexedTools: number
    returned: number
    tools: SearchHit[]
    hint: string
  }>
  inspectTool(toolId: string): Promise<Record<string, unknown>>
  callTool(toolId: string, args?: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<Record<string, unknown>>
  getBudgetStats(): Promise<{
    ok: boolean
    diet: CatalogDietStats
    metrics: Record<string, unknown>
    policy: ToolSlimConfig['policy']
    servers: Array<Record<string, unknown>>
  }>
  updatePolicy(patch: PolicyConfig): ToolSlimConfig['policy']
  close(): Promise<void>
}

export function startMcpServer(options?: {
  engine?: ToolSlimEngine
  input?: NodeJS.ReadableStream
  output?: NodeJS.WritableStream
  autoShutdown?: boolean
}): { transport: unknown; engine: ToolSlimEngine; close: () => Promise<void> }

export function startDashboardServer(options?: {
  engine?: ToolSlimEngine
  port?: number
  authToken?: string
}): Promise<{
  host: string
  port: number
  authToken: string
  baseUrl: string
  accessUrl: string
  close: () => Promise<void>
}>

export function analyzeHostBloat(options?: { userHome?: string }): Record<string, unknown>
export function installIntoHost(hostId: string, options?: Record<string, unknown>): Record<string, unknown>
export function uninstallFromHost(hostId: string, options?: Record<string, unknown>): Record<string, unknown>
export function runCli(argv?: string[], io?: { stdout?: NodeJS.WritableStream; stderr?: NodeJS.WritableStream }): Promise<number>
