# status-bar

Antigravity CLI（`agy`）的跨平台终端底部状态栏插件：左侧显示运行模式、当前账号（位于额度前）与当前模型组的 5 小时、7 天剩余额度；右侧显示目录、模型、推理强度与上下文进度条。

- **账号标识**：自动兼容 `agy-auth`——在左侧模式之后、额度之前显示完整邮箱地址；通过 `agy-auth run` 启动的隔离会话优先读取 `AGY_AUTH_EMAIL`（或通过 `AGY_AUTH_ACCOUNT` 反查邮箱），原生 `agy` 会话自动读取 `~/.gemini/antigravity-cli/agy-auth/registry.json` 中的全局默认号（`*`）；未配置 `agy-auth` 时自动隐藏。
- **上下文**：随 `agy` 状态栏回调刷新；新会话尚无有效读数时隐藏进度条。
- **额度**：随原生回调更新；已知重置时间时，空闲会话到期自动调用 `agy usage --json`（透传 `--settings` 与 `--gemini_dir`）刷新并带退避重试。
- **复制提示重排**：macOS 通过 `agy-terminal` + `copy-notice`（libvterm PTY 适配，已装 `tmux` 时启用独立底行）将复制提示移至输入框右上方；Windows 通过 `StatusHost.exe` 托管回调、3 秒超时缓存回退与淡出复制提示。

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
