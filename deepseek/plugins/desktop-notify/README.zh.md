# 桌面通知

面向 DeepSeek Harness 的原生系统桌面通知插件，在触发事件、通知文案与提示音效上与 Antigravity CLI、Claude Code 保持一致；点击通知可直接聚焦窗口并跳转至对应会话。

## 功能

- 后端固定触发策略，与另外两个工具完全一致：回复完成（有正文）、用户提问、计划审批与任务出错/达到上限。
- 复用相同的本地提示音解析链路（优先 `DESKTOP_NOTIFY_SOUND`，其次 macOS 自动匹配 `/Applications/ChatGPT.app/Contents/Resources/codex-notification.wav`，缺失时平滑回退系统默认提示音），避免重复双响。
- 自动过滤子代理会话、用户主动取消、空回复与普通工具权限弹窗，并在展示前脱敏 API Key、Bearer Token、JWT 与常见密钥字段。
- 点击通知自动聚焦应用窗口并打开对应会话。
- 在 **设置 → 通用 → 通知** 嵌入极简原生风格设置行，直接复用宿主控件样式与配色变量。

## 安装

> 修改 `desktop` profile 前请完全退出 DeepSeek Harness Desktop。

```bash
dsh plugin --profile desktop add @dawn0608/dsh-desktop-notify
```

也可在 DeepSeek Harness Desktop 的「插件 → 添加插件」中输入 `@dawn0608/dsh-desktop-notify` 安装。

## 使用与配置

通知触发类型已在后端固定维护，前端无需逐项勾选。打开 **设置 → 通用 → 通知** 可调整：

- **桌面通知**：总开关（默认开启）、通知权限状态与 **发送测试通知** 按钮。
- **仅在后台或非当前会话时通知**：窗口位于前台且正在查看同一会话时保持静音（默认开启）。
- **通知提示音**：播放与 Antigravity / Claude Code 一致的同款提示音（未找到时使用系统默认提示音，默认开启）；支持在 **插件 → 桌面通知**（或 `cordis.patch.yml`）中配置 `soundPath`，或通过环境变量 `DESKTOP_NOTIFY_SOUND` 指定自定义 `.wav` / `.caf` / `.aiff` 文件。

所有偏好保存在本地客户端，修改后即时生效，无需重启应用。

## 环境要求与限制

- 适用 DeepSeek Harness `>=0.3.0-rc.1 <0.4.0` 与 Node.js `>=24`。
- 通知依赖 DeepSeek Harness Desktop 渲染端或已打开的 Web 界面；无界面挂载的纯无头 CLI 运行模式不会弹出桌面通知。
- 在 macOS 或 Windows 上，请确保系统设置中允许 DeepSeek Harness（或所使用浏览器）发送通知。

## 开发

```bash
cd deepseek
npm ci
npm run verify
```
