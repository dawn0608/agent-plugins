# Claude Code 插件

包含三个独立插件，均由仓库根目录 [`.claude-plugin/marketplace.json`](../.claude-plugin/marketplace.json)（市场名 `dawn-plugins`）统一注册：

| 插件 | 说明 | 额外初始化 |
| --- | --- | --- |
| [`status-bar`](plugins/status-bar/README.md) | 底部状态栏（目录、模型、思考强度、DeepSeek 余额与上下文进度条） | 无 |
| [`desktop-notify`](plugins/desktop-notify/README.md) | macOS / Windows 本机桌面通知 | 运行一次 `scripts/setup.mjs` |
| [`mcp-hub`](plugins/mcp-hub/README.md) | 通用公开 MCP 服务集合 | 无 |

> 文档处理等跨工具通用技能（`docx` / `pdf` / `pptx` / `xlsx`）已迁至 [dawn0608/skills](https://github.com/dawn0608/skills) 统一管理。

## 运行前提

- 已安装 Claude Code CLI（`claude`，其中 `status-bar` 需要 `2.1.330+`）
- Node.js `>= 22.5`（用于 `desktop-notify` 与 `mcp-hub`）
- macOS 编译通知助手需要 Xcode Command Line Tools（`clang`）；Windows 使用内置 PowerShell

## 安装与更新（AI 工具执行步骤）

1. 添加或更新市场：

```bash
claude plugin marketplace add dawn0608/agent-plugins --sparse .claude-plugin claude
# 若已添加过市场，则改为更新：
# claude plugin marketplace update dawn-plugins
```

2. 安装或更新插件（也可按需只安装其中部分）：

```bash
# 首次安装：
claude plugin install status-bar@dawn-plugins
claude plugin install desktop-notify@dawn-plugins
claude plugin install mcp-hub@dawn-plugins

# 已安装时更新到最新版：
# claude plugin update status-bar@dawn-plugins
# claude plugin update desktop-notify@dawn-plugins
# claude plugin update mcp-hub@dawn-plugins
```

3. 为 `desktop-notify` 初始化本机原生通知助手（在仓库 `claude/` 目录运行，或在缓存目录 `~/.claude/plugins/cache/dawn-plugins/desktop-notify/<version>/` 下运行 `node scripts/setup.mjs`）：

```bash
node plugins/desktop-notify/scripts/setup.mjs
```

安装或更新完成后重启 Claude 会话生效。设置 `CLAUDE_SUPPRESS_NOTIFICATIONS=1` 可临时静音通知；安装 `mcp-hub` 后请清理全局 `~/.claude.json` 中同名重复 MCP。

## 卸载

以下命令在仓库 `claude/` 目录执行：

```bash
node plugins/desktop-notify/scripts/setup.mjs --uninstall
claude plugin uninstall status-bar@dawn-plugins
claude plugin uninstall desktop-notify@dawn-plugins
claude plugin uninstall mcp-hub@dawn-plugins
claude plugin marketplace remove --scope user dawn-plugins
```

## 验证

以下命令在仓库 `claude/` 目录执行：

```bash
claude plugin validate --strict ..
claude plugin validate --strict plugins/status-bar
claude plugin validate --strict plugins/desktop-notify
claude plugin validate --strict plugins/mcp-hub
claude plugin test plugins/status-bar
node --test plugins/desktop-notify/test/notice.test.mjs
node --test plugins/mcp-hub/test/mcp-hub.test.mjs
```
