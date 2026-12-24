# status-bar

Antigravity CLI（`agy`）的跨平台终端底部状态栏插件：左侧显示运行模式与当前模型组的 5 小时、7 天剩余额度；右侧显示目录、模型、推理强度与上下文进度条。

- **上下文**：随 `agy` 状态栏回调与会话 `transcript.jsonl` 实时联动；手动 `/compact`、自动压缩及 `/rewind` 后立即更新压缩/回退后的上下文占比，新会话尚无有效读数时隐藏进度条。
- **额度**：支持同账号多会话共享本地缓存（0 额外网络请求即时同步）、`Orchestrator` / Gemini / 3P 分组自动匹配、回合结束条件补刷与窗口到期自动刷新；通过跨进程互斥锁、冷却窗口（原生 60s 免查 / 回合补刷 90s 冷却 / 全局最小 30s 间隔）、指数退避（30s~600s）与每账号每小时 20 次上限防频控，空闲期间无定时网络轮询。
- **复制提示重排**：macOS 通过 `agy-terminal` + `copy-notice`（libvterm PTY 适配 + `kqueue` 事件驱动监听，已装 `tmux` 时启用独立底行）将复制提示移至输入框右上方；Windows 通过 `StatusHost.exe` 托管回调、经本地 Named Pipe 复用常驻温热 Node.js worker（自动感知脚本变更重载）、全链路总耗时预算兜底缓存回退与淡出复制提示。

## 运行前提

- Node.js `>= 22.5`
- macOS：Xcode Command Line Tools（`clang` / `clang++`，构建时下载并校验 `libvterm 0.3.3`）
- Windows：内置 `.NET Framework csc.exe`

## 安装、更新与卸载

> Antigravity 的 `statusLine` 由 `~/.gemini/antigravity-cli/settings.json` 配置（不属于 `agy plugin` 托管项），直接运行初始化脚本即可完成编译、配置与 shell 接入：

```bash
node scripts/setup.mjs
```

安装后新开终端运行 `agy` 生效；重复运行可更新。

卸载：

```bash
node scripts/setup.mjs --uninstall
```

## 验证

```bash
node --test test/status-bar.test.mjs
```

## 许可

代码采用 [MIT](LICENSE)。macOS PTY 适配静态链接 `libvterm`，许可原文见 [licenses/libvterm.txt](licenses/libvterm.txt)。
