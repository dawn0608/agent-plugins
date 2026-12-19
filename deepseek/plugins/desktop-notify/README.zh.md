# 桌面通知

面向 DeepSeek Harness 的原生系统桌面通知插件。当对话回复完成、出错受阻，或暂停等待你的操作审批、提问回复与计划确认时发送系统通知；点击通知可直接聚焦窗口并跳转至对应会话。

## 功能

- 事件驱动同步、零空闲轮询，通过标准 Web `Notification` API 复用 DeepSeek Harness Desktop 官方签名与应用图标。
- 覆盖回复完成（附脱敏摘要）、操作审批（处理后自动关闭过期通知）、用户提问、计划待确认以及任务出错/触发上限。
- 自动过滤后台子代理会话与用户主动取消的回合，并在展示前脱敏 API Key、Bearer Token、JWT 与常见密钥字段。
- 点击通知自动聚焦应用窗口并打开对应会话。
- 集成在 **设置 → 通用 → 通知** 官方扩展槽中，提供总开关、后台免打扰、提示音、分事件开关与一键测试按钮。

## 安装

> 修改 `desktop` profile 前请完全退出 DeepSeek Harness Desktop。

```bash
dsh plugin --profile desktop add @dawn0608/dsh-desktop-notify
```

也可在 DeepSeek Harness Desktop 的「插件 → 添加插件」中输入 `@dawn0608/dsh-desktop-notify` 安装。

## 使用与配置

安装启用后，打开 **设置 → 通用 → 通知** 即可调整：

- **启用桌面通知**：通知总开关（默认开启）。
- **仅在后台或非当前会话时通知**：窗口位于前台且正在查看同一会话时保持静音（默认开启）。
- **播放提示音**：弹出通知时播放系统默认提示音（默认开启）。
- **分事件开关**：独立控制回复完成、等待审批/提问/计划确认、任务出错或受阻。
- **发送测试通知**：校验并触发通知权限，立即弹出一条测试通知。

所有偏好保存在本地客户端，修改后即时生效，无需重启应用。

## 环境要求与限制

- 适用 DeepSeek Harness `>=0.2.2-rc.1 <0.4.0` 与 Node.js `>=24`。
- 通知依赖 DeepSeek Harness Desktop 渲染端或已打开的 Web 界面；无界面挂载的纯无头 CLI 运行模式不会弹出桌面通知。
- 在 macOS 或 Windows 上，请确保系统设置中允许 DeepSeek Harness（或所使用浏览器）发送通知。

## 开发

```bash
cd deepseek
npm ci
npm run verify
```
