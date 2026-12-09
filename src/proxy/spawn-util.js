/**
 * 跨平台安全子进程启动工具（macOS / Linux / Windows）。
 * - 全程强制 `shell: false`，杜绝命令注入
 * - 在 Windows 平台对 `.cmd` / `.bat` 封装脚本使用 `cmd.exe /d /s /c` + `windowsVerbatimArguments`
 *   进行精确参数转义，消除空格拆参风险与 Node.js DEP0190 警告
 */

import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

function getFallbackBinDirs(env = process.env) {
  if (process.platform === 'win32') return []
  const home = (env && env.HOME) || homedir()
  return [
    join(home, '.local', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.cargo', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
}

function isExecutableFile(filePath, isWin) {
  try {
    const stat = statSync(filePath)
    if (!stat.isFile()) return false
    accessSync(filePath, isWin ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 跨平台解析可执行文件路径（兼容 GUI 宿主裁剪 PATH 的场景）。
 */
export function resolveExecutable(command, env = process.env) {
  if (!command || typeof command !== 'string') return command
  const isWin = process.platform === 'win32'

  if (command.includes('/') || command.includes('\\')) {
    return command
  }

  const pathEnv = (env && (env.PATH || env.Path)) || ''
  const dirs = [...pathEnv.split(delimiter).filter(Boolean), ...getFallbackBinDirs(env)]
  const seen = new Set()
  const exts = isWin
    ? ((env && env.PATHEXT) || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : ['']

  for (const dir of dirs) {
    if (seen.has(dir)) continue
    seen.add(dir)
    for (const ext of exts) {
      const candidate = join(
        dir,
        isWin && ext && !command.toLowerCase().endsWith(ext.toLowerCase()) ? `${command}${ext}` : command,
      )
      if (isExecutableFile(candidate, isWin)) {
        return candidate
      }
    }
  }
  return command
}

/**
 * 为 Windows `cmd.exe /d /s /c` 构造安全转义后的单个参数。
 */
export function escapeWinCmdArg(arg) {
  const s = String(arg ?? '').replace(/\r?\n/g, ' ')
  if (s.length === 0) return '""'
  if (!/[\s"&()<>|^%!]/.test(s)) return s
  const escaped = s
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\+)$/, '$1$1')
    .replace(/%/g, '%%')
  return `"${escaped}"`
}

/**
 * 构建跨平台安全的 spawn 参数（绝不启用 shell: true）。
 */
export function buildSafeSpawnSpec({
  command,
  args = [],
  cwd = process.cwd(),
  env = process.env,
  platform = process.platform,
}) {
  const resolvedCommand = platform === process.platform ? resolveExecutable(command, env) : command
  const stringArgs = Array.isArray(args) ? args.map((a) => String(a)) : []
  const isWinCmd = platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedCommand)

  const spawnOpts = {
    cwd,
    env,
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  }

  if (isWinCmd) {
    const comSpec = (env && env.ComSpec) || process.env.ComSpec || 'cmd.exe'
    const verbatim = [escapeWinCmdArg(resolvedCommand), ...stringArgs.map(escapeWinCmdArg)].join(' ')
    spawnOpts.windowsVerbatimArguments = true
    return {
      bin: comSpec,
      args: ['/d', '/s', '/c', `"${verbatim}"`],
      options: spawnOpts,
    }
  }

  return {
    bin: resolvedCommand,
    args: stringArgs,
    options: spawnOpts,
  }
}

/**
 * 启动长期运行或一次性的安全子进程。
 */
export function spawnSafeProcess({ command, args = [], cwd = process.cwd(), env = process.env }) {
  const spec = buildSafeSpawnSpec({ command, args, cwd, env })
  return spawn(spec.bin, spec.args, spec.options)
}
