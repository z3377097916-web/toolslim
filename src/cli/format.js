/**
 * CLI 终端输出与 ANSI 样式辅助函数（零外部依赖，自动适配 NO_COLOR / 非 TTY）。
 */

export function createStyler(stream = process.stdout) {
  const noColor = Boolean(process.env.NO_COLOR) || !stream || !stream.isTTY
  const wrap = (code) => (text) => (noColor ? String(text) : `\x1b[${code}m${text}\x1b[0m`)
  return {
    bold: wrap('1'),
    dim: wrap('2'),
    green: wrap('32'),
    cyan: wrap('36'),
    yellow: wrap('33'),
    red: wrap('31'),
    magenta: wrap('35'),
    gray: wrap('90'),
  }
}

export function renderBar(percent, width = 24) {
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0))
  const filled = Math.round((clamped / 100) * width)
  return `[${'#'.repeat(filled)}${'-'.repeat(Math.max(0, width - filled))}] ${clamped.toFixed(1)}%`
}
