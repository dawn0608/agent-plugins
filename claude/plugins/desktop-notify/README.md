# desktop-notify

Claude Code 跨平台本机桌面通知插件，支持 macOS（通知中心）与 Windows（原生 Toast）。

## 通知事件

| 事件 | 通知内容 |
| --- | --- |
| 一轮完成（`Stop`） | 会话标题与本轮最终回复摘要（自动过滤子会话、中断与未完成任务，并遮盖常见凭据） |
| 需要回答问题（`PreToolUse: AskUserQuestion`） | 会话标题与待回答问题数 |
| 计划审批 / MCP 交互（`Notification`） | 计划审批提示或 MCP 表单 / 链接确认提示 |
| 请求失败（`StopFailure`） | 会话标题与失败原因 |

## 安装与初始化

1. 安装插件：

```bash
claude plugin marketplace add dawn0608/agent-plugins --sparse .claude-plugin claude
claude plugin install desktop-notify@dawn-plugins
```

2. 初始化本机原生通知助手（macOS 编译 ~50 KB `Claude Code.app` 到插件数据目录；Windows 注册 Toast AUMID 与图标）：

```bash
node scripts/setup.mjs
```

> 说明：macOS 下若本机已安装 ChatGPT 桌面端，初始化会自动打包其默认通知提示音（`/Applications/ChatGPT.app/Contents/Resources/codex-notification.wav`）；也可用 `--sound <路径>` 指定 `.wav`/`.caf`/`.aiff`（或设置 `DESKTOP_NOTIFY_SOUND`），或传 `--default-sound` 改用系统默认音。首次弹窗时请在系统设置中允许通知。

## 配置与卸载

- 临时静音：设置环境变量 `CLAUDE_SUPPRESS_NOTIFICATIONS=1`。
- 卸载：

```bash
node scripts/setup.mjs --uninstall
claude plugin uninstall desktop-notify@dawn-plugins
```

## 验证

```bash
claude plugin validate .
node --test test/notice.test.mjs
```

## 许可

[MIT](LICENSE)
