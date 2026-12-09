<div align="center">

<img src="docs/assets/banner.svg" alt="ToolSlim — 零依赖 MCP 上下文瘦身代理与动态工具路由器" width="100%" />

<br />

[English](README.md) | **简体中文**

<br />

[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-64748B)](.github/workflows/ci.yml)
[![CI](https://github.com/z3377097916-web/toolslim/actions/workflows/ci.yml/badge.svg)](https://github.com/z3377097916-web/toolslim/actions/workflows/ci.yml)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Zero Dependencies](https://img.shields.io/badge/runtime%20dependencies-0-10B981)](package.json)
[![Token Savings](https://img.shields.io/badge/context%20savings-85%E2%80%9398%25-38BDF8)](docs/ARCHITECTURE.md)
[![MCP Compatible](https://img.shields.io/badge/MCP-2025--03--26-818CF8)](docs/ARCHITECTURE.md)
[![DSH Plugin](https://img.shields.io/badge/DSH-Native%20Plugin-F472B6)](docs/DSH_PLUGIN.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-34D399)](LICENSE)

<p>
  <strong>告别每轮对话白白消耗 20,000–50,000 Tokens 的 MCP Schema 上下文膨胀。</strong><br />
  ToolSlim 将所有下游 MCP Server 聚合在 <strong>4 个超紧凑元工具（仅 392 Tokens）</strong> 之后 —— 融合 <strong>BM25 + Token 重叠混合检索</strong>、<strong>无损 Schema 压缩器</strong>、<strong>高危工具策略防火墙</strong>、<strong>密钥自动脱敏</strong> 与 <strong>实时省 Token 仪表盘</strong>。
</p>

</div>

---

## 为什么需要 ToolSlim？

当你同时在 Claude Code、Codex CLI、Gemini CLI、Cursor、Antigravity 或 DeepSeek Harness (DSH) 中接入 GitHub、PostgreSQL、Kubernetes、AWS、Slack、Jira、Stripe 与 Playwright 等 MCP Server 时，甚至还没开始提问，上下文窗口就已被 **150+ 个冗长 JSON Schema** 占满：

- **Token 预算严重浪费**：每轮对话都必须重传海量未使用的工具定义与示例说明，单轮白烧 20k–60k Tokens，拉高延迟并降低模型选工具准确率。
- **冷启动慢 & 进程浪费**：宿主启动时一股脑拉起所有下游 MCP 子进程，即使当前会话一个都用不到。
- **高危操作无护栏**：`delete_repository`、`drop_table`、`rm_file`、`exec_shell` 与只读查询混在一起，缺乏统一拦截策略。
- **凭据泄漏隐患**：下游工具响应经常回显 `sk-proj-...`、`ghp_...`、Bearer Token 或数据库连接串密码，直接暴露进模型上下文与日志。

**ToolSlim 用一个零外部依赖的纯 ESM 工具包彻底解决上述全部问题**，同时提供三种形态：
1. **标准 4-Meta-Tool MCP 代理服务器**（原生兼容 Codex / Claude Code / Gemini CLI / Cursor / Antigravity 等所有 MCP 宿主）
2. **DeepSeek Harness (`dsh`) 原生 Cordis 插件**（`dsh plugin add` 一键接入 4 个 `slim_*` 工具）
3. **独立 CLI 膨胀分析器 & 安全本地 Web 仪表盘**（`toolslim`）

### 实测对比（60 工具真实下游 MCP Server 固件）

| 指标 | 直连下游 MCP Server | **ToolSlim 代理** | 收益 |
| :--- | :---: | :---: | :---: |
| **注入宿主上下文的工具数量** | 60 个冗长工具 Schema | **仅 4 个超紧凑元工具** | **-93.3% 干扰项** |
| **每轮初始上下文 Token 开销** | 24,103 tokens | **392 tokens** | **-98.37%（每轮省 23,711 tokens）** |
| **按需懒加载单工具 Schema** | 523 原始 tokens | **221 压缩 tokens** | **-57.74% 单工具瘦身** |
| **下游子进程生命周期** | 全部预启动 | **按需懒拉起 + 优雅回收** | 零空闲常驻进程 |
| **高危操作防火墙** | 无 | **声明式 `allow` / `deny` / `read-only-mode`** | 执行前硬阻断 |
| **响应与日志密钥脱敏** | 无 | **11 类主流凭据 + PEM 私钥规则** | 自动脱敏保护 |
| **第三方运行时依赖** | 50–300 个 npm 包 | **0 依赖** | 零供应链风险 |

---

## 30 秒快速上手

### 1. 克隆并运行 5 秒零密钥实测 Demo

无需任何 API Key，一条命令真实拉起内置 60 工具下游 MCP 子进程，现场验证 >98% Token 瘦身、BM25 检索、实时密钥脱敏与 `postgres_drop_table` 策略拦截：

```bash
git clone https://github.com/z3377097916-web/toolslim.git
cd toolslim
node bin/toolslim.js demo
```

如需全局命令（零运行时依赖，无需 `npm install`）：

```bash
npm link
toolslim analyze
```

### 2. 扫描本机 MCP 上下文膨胀现状

一键扫描 Codex（`~/.codex/config.toml`）、Claude Code（`~/.claude.json`）、Gemini CLI（`~/.gemini/settings.json`）、Cursor（`~/.cursor/mcp.json`）与 Antigravity（`~/.gemini/antigravity/mcp_config.json`）：

```bash
toolslim analyze
```

### 3. 配置下游 MCP 并一键无损接入全部宿主

将你常用的下游 MCP Server 写入 `~/.toolslim/config.json`（参考 [examples/toolslim-config.json](examples/toolslim-config.json)），随后执行幂等安装（每次修改前自动备份原文件至 `~/.toolslim/backups/`）：

```bash
# 仅预览变更，不写入磁盘
toolslim install --all --dry-run

# 接入全部支持的宿主（或按需指定 --target codex,claude,cursor）
toolslim install --all

# 随时无痕卸载
toolslim uninstall --all
```

### 4. 作为 DeepSeek Harness (DSH) 原生插件安装

```bash
dsh plugin --profile web add github:z3377097916-web/toolslim
```

重启 DSH 即可获得 4 个原生 `slim_*` 工具，支持 `ctx.effect` 热重载卸载，且不在 DSH 宿主暴露任何无鉴权 HTTP 路由。详见 [docs/DSH_PLUGIN.md](docs/DSH_PLUGIN.md)。

---

## 实时演示预览

<div align="center">
  <img src="docs/assets/terminal-demo.svg" alt="ToolSlim 终端演示" width="96%" />
</div>

---

## 系统架构

<div align="center">
  <img src="docs/assets/architecture.svg" alt="ToolSlim 架构图" width="100%" />
</div>

完整设计细节请参阅 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

---

## 4 个超紧凑元工具（实测仅 392 Tokens）

| 元工具 | 入参 | 核心职责 |
| :--- | :--- | :--- |
| `slim_search_tools` | `query`, `limit?`, `server?` | 基于 BM25 + Token 重叠在全量索引工具中检索 Top-K 极简函数签名与策略状态 |
| `slim_inspect_tool` | `tool_id` | 按需懒加载单个选中工具的压缩后完整 JSON Schema 与权限评估结果 |
| `slim_call_tool` | `tool_id`, `arguments?` | 经过策略防火墙放行 -> 懒启动/复用所属下游 MCP -> 执行并自动脱敏返回结果 |
| `slim_budget_stats` | *（无参数）* | 返回实时 Token 节省量、压缩比例、调用/拦截次数、脱敏计数与各下游服务健康状态 |

---

## 常用 CLI 命令速查

```bash
toolslim demo [--json]                                   # 5 秒零密钥 60 工具真实代理全链路演示
toolslim analyze [--json]                                # 扫描 5 大宿主 MCP 配置并量化 Token 膨胀
toolslim search [--demo] [--server <s>] [--limit 5] "…"  # 本地 BM25 检索下游工具目录
toolslim serve [--config path] [--read-only] [--demo]    # 启动 4-Meta-Tool MCP stdio 服务（自动兼容双帧协议）
toolslim ui [--port 4319] [--read-only] [--demo]         # 启动本地实时省 Token Web 仪表盘
toolslim install [--target codex|...|all] [--dry-run]    # 幂等写入宿主配置（自动备份到 ~/.toolslim/backups/）
toolslim uninstall [--target codex|...|all] [--dry-run]  # 无痕移除宿主配置中的 ToolSlim
toolslim --version | --help                              # 查看版本号与帮助信息
```

---

## 安全模型（默认最小权限）

1. **高危工具策略防火墙**：支持 `deny`（最高优先级）、`read-only-mode`（自动阻断 `delete|drop|destroy|rm|exec|shell|eval|truncate|terminate` 以及声明 `destructiveHint: true` 的工具）与可选 `allow` 白名单。
2. **深度密钥脱敏**：自动对 OpenAI、Anthropic、GitHub、Google、AWS、Slack、Stripe、Bearer 头、数据库 URI 密码与 PEM 私钥进行掩码替换。
3. **彻底杜绝 Shell 注入**：所有下游子进程全程以 `shell: false` 参数数组拉起；Windows `.cmd/.bat` 采用 `cmd.exe /d /s /c` + `windowsVerbatimArguments` 严格转义。
4. **本地 Web 仪表盘防跨站**：强制绑定 `127.0.0.1`、256-bit 随机 Bearer Token（`timingSafeEqual` 常量时间校验）、严格校验 `Origin` 阻断 CSRF，并配置严格 CSP。
5. **零运行时依赖**：`package.json` 不含任何 `dependencies`，将供应链攻击面降至最低。

---

## 相关文档

- [架构与协议深度说明](docs/ARCHITECTURE.md)
- [DeepSeek Harness (DSH) 原生插件指南](docs/DSH_PLUGIN.md)
- [多下游 MCP 配置示例](examples/toolslim-config.json)
- [CI 工作流参考模板](.github/workflows/ci.yml)
- [安全策略](SECURITY.md) · [贡献指南](CONTRIBUTING.md) · [更新日志](CHANGELOG.md)

---

## 开源协议

基于 [MIT License](LICENSE) 开源发布。
