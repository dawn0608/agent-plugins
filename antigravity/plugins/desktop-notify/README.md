# desktop-notify

Antigravity CLI 原生桌面通知插件（通过根目录 `hooks.json` 自动注册），支持 macOS（通知中心）与 Windows（原生 Toast）。

## 通知事件

所有事件统一以**会话标题**（≤ 80 字）作为通知标题，正文为精简纯文本（≤ 240 字，自动遮盖常见凭据）：

| 事件 | 通知正文 |
| --- | --- |
| 一轮完成（`Stop`） | 本轮最终回复摘要（自动过滤子会话、取消、未空闲与中间回复） |
| 需要回答问题（`PreToolUse: ask_question`） | `需要回答：<题干摘要>` / `需要回答（N 题）：<首题摘要>` |
| 请求失败或达到上限（`Stop`） | 中文化后的失败或上限原因 |

## 安装与初始化

1. 安装原生插件：

```bash
agy plugin install .
```

2. 初始化本机原生通知助手（macOS 编译 ~50 KB `Antigravity CLI.app` 到插件数据目录；Windows 注册 Toast AUMID 与图标）：

```bash
node scripts/setup.mjs
```

> 说明：macOS 下若本机已安装 ChatGPT 桌面端，初始化会自动打包其默认通知提示音（`/Applications/ChatGPT.app/Contents/Resources/codex-notification.wav`）；也可用 `--sound <路径>` 指定 `.wav`/`.caf`/`.aiff`（或设置 `DESKTOP_NOTIFY_SOUND`），或传 `--default-sound` 改用系统默认音。首次弹窗时请在系统设置中允许通知。Windows（含 PowerShell 7 环境）下会自动调用系统内置 Windows PowerShell 5.1（清理 `PSModulePath`）投递原生 Toast，无需额外模块。

## 配置与卸载

- 临时静音：设置环境变量 `AGY_SUPPRESS_NOTIFICATIONS=1`。
- 停用或卸载：

```bash
agy plugin disable desktop-notify
# 彻底卸载：
node scripts/setup.mjs --uninstall
agy plugin uninstall desktop-notify
```

## 验证

```bash
agy plugin validate --strict .
node --test test/notice.test.mjs
```

## 许可

[MIT](LICENSE)
