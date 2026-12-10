# Claude Code 插件

包含三个独立插件，均由仓库根目录 [`.claude-plugin/marketplace.json`](../.claude-plugin/marketplace.json)（市场名 `dawn-plugins`）统一注册：

| 插件 | 说明 | 额外初始化 |
| --- | --- | --- |
| [`status-bar`](plugins/status-bar/README.md) | 提示行右侧状态栏（目录、模型、思考强度、上下文进度条） | 无 |
| [`desktop-notify`](plugins/desktop-notify/README.md) | macOS / Windows 本机桌面通知 | 运行一次 `scripts/setup.mjs` |
| [`document-skills`](plugins/document-skills/README.md) | Word / PDF / PowerPoint / Excel 文档处理技能 | 无 |

## 运行前提

- 已安装 Claude Code CLI（`claude`）
- Node.js `>= 22.5`（用于 `desktop-notify`）
- macOS 编译通知助手需要 Xcode Command Line Tools（`clang`）；Windows 使用内置 PowerShell

## 安装与更新（AI 工具执行步骤）

1. 添加或更新市场：

```bash
claude plugin marketplace add dawn0608/agent-plugins --sparse .claude-plugin claude
# 若已添加过市场，则改为更新：
# claude plugin marketplace update dawn-plugins
```

2. 安装（或更新）三个插件（也可按需只安装其中部分插件）：

```bash
claude plugin install status-bar@dawn-plugins
claude plugin install desktop-notify@dawn-plugins
claude plugin install document-skills@dawn-plugins
```

3. 为 `desktop-notify` 初始化本机原生通知助手（从本仓库或 `~/.claude/plugins/cache/dawn-plugins/desktop-notify/<version>/` 执行均可）：

```bash
node plugins/desktop-notify/scripts/setup.mjs
```

安装或更新完成后重启 Claude 会话生效。设置 `CLAUDE_SUPPRESS_NOTIFICATIONS=1` 可临时静音通知。

## 卸载

```bash
node plugins/desktop-notify/scripts/setup.mjs --uninstall
claude plugin uninstall status-bar@dawn-plugins
claude plugin uninstall desktop-notify@dawn-plugins
claude plugin uninstall document-skills@dawn-plugins
claude plugin marketplace remove --scope user dawn-plugins
```

## 验证

```bash
claude plugin validate ..
claude plugin validate plugins/status-bar
claude plugin validate plugins/desktop-notify
claude plugin validate plugins/document-skills
claude plugin test plugins/status-bar
node --test plugins/desktop-notify/test/notice.test.mjs
node ../scripts/sync-document-skills.mjs --block claude --check
```
