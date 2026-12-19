# Antigravity CLI 插件

包含三个独立插件，与 `claude/plugins/` 保持完全对称的目录与命名：

| 插件 | 类型 | 说明 |
| --- | --- | --- |
| [`status-bar`](plugins/status-bar/README.md) | 终端状态栏 + PTY 包装器 | 底部状态栏（模式、额度、目录、模型、推理强度、上下文进度条）与复制提示重排 |
| [`desktop-notify`](plugins/desktop-notify/README.md) | 原生插件（`hooks.json`） | macOS / Windows 本机桌面通知 |
| [`mcp-hub`](plugins/mcp-hub/README.md) | 原生插件（`mcp_config.json`） | 通用公开 MCP 服务集合 |

> 文档处理等跨工具通用技能（`docx` / `pdf` / `pptx` / `xlsx`）已迁至 [dawn0608/skills](https://github.com/dawn0608/skills) 统一管理。

## 运行前提

- 已安装 Antigravity CLI（`agy`）
- Node.js `>= 22.5`
- macOS 编译原生助手需要 Xcode Command Line Tools（`clang` / `clang++`）；Windows 使用内置 `.NET Framework csc.exe` 与 PowerShell

## 安装与更新（AI 工具执行步骤）

克隆本仓库（或直接读取对应插件目录），在仓库 `antigravity/` 目录下按需执行：

1. 安装 / 更新 `status-bar`（写入 `~/.gemini/antigravity-cli/status-bar/`、配置 `settings.json` 与 shell 入口）：

```bash
node plugins/status-bar/scripts/setup.mjs
```

2. 安装 / 更新 `desktop-notify`（原生插件注册 `hooks.json` + 初始化本机通知助手）：

```bash
agy plugin install ./plugins/desktop-notify
node plugins/desktop-notify/scripts/setup.mjs
```

3. 安装 / 更新 `mcp-hub`（原生插件注册通用 MCP 服务集合）：

```bash
agy plugin install ./plugins/mcp-hub
```

> 若从旧版 `agy-footer` 升级，安装 `desktop-notify` 后请从全局 `~/.gemini/config/hooks.json` 删除旧的 `agy-footer-notifications` 组，避免重复提醒；新开终端运行 `agy` 即可使用新版状态栏。设置 `AGY_SUPPRESS_NOTIFICATIONS=1` 可临时静音通知。安装 `mcp-hub` 后请清理全局 `~/.gemini/config/mcp_config.json` 中同名重复 MCP。

## 卸载

```bash
node plugins/status-bar/scripts/setup.mjs --uninstall
node plugins/desktop-notify/scripts/setup.mjs --uninstall
agy plugin uninstall desktop-notify
agy plugin uninstall mcp-hub
```

## 验证

```bash
agy plugin validate --strict plugins/desktop-notify
agy plugin validate --strict plugins/mcp-hub
node --test plugins/desktop-notify/test/notice.test.mjs
node --test plugins/mcp-hub/test/mcp-hub.test.mjs
node --test plugins/status-bar/test/status-bar.test.mjs
```
