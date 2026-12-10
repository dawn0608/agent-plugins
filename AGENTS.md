# agy-footer 开发规范

继承全局 `AGENTS.md`；本文件仅记录本项目特有事实、命令与硬约束。

## 项目定位

- Antigravity CLI 的跨平台（macOS arm64/x64、Windows x64）终端状态栏与桌面通知 hook，发布包内置运行时并支持单命令安装/更新与离线安装。

## 常用命令

- 本地源码联调关联：`bash scripts/link.sh`（切回已装稳定版：`bash scripts/link.sh --unlink`）
- 本地打包：`bun scripts/package.mjs v1.0.0`（需 Bun `1.4.5`，macOS 另需 Xcode CLT）
- 冒烟测试：`bun test/smoke.mjs`
- Windows、离线安装与双端同步命令见 [README.md](README.md)，不猜测或编造

## 目录与模块

- `statusline.mjs`、`notifications.mjs`、`entry.mjs`：双平台共用的状态栏渲染、通知摘要与运行入口
- `install-config.mjs`、`hook-config.mjs`、`install.sh`、`install.ps1`：安装、配置合并与旧版 `notify-agy.py` 迁移
- `macos/`：macOS 终端启动器、tmux/PTY 适配与原生通知（`agy-terminal`、`Notice.m`、`copy-notice.cpp`）
- `windows/`：Windows 控制台宿主与原生 Toast（`StatusHost.cs`、`notify.ps1`）
- `scripts/`、`test/`：源码链接、打包（`package.mjs`）与跨平台测试

## 项目约束

- `statusline.mjs` 与 `notifications.mjs` 由 macOS 与 Windows 共用，改动需兼顾双端行为及 `AGY_SUPPRESS_NOTIFICATIONS=1` 静音开关。
- 安装与配置合并必须保留 `~/.gemini/config/hooks.json` 同事件下已注册的其他 hook，不覆写用户自有规则。
- 通知摘要在本机读会话时须滤除子会话、取消与中间回复并遮盖常见凭据；Windows 状态栏回调须保持约 3 秒内部超时回退，避免触发 agy 5 秒超时报错。
- 仅同步代码，不同步本机会话、额度缓存与机器绝对路径；正式 Release 由推送 `v*` 标签触发 `.github/workflows/release.yml`，未经授权不得打发布标签。
