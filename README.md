# agy-footer

Antigravity CLI 的跨平台终端状态栏。左侧显示运行模式与当前模型组的 5 小时、7 天剩余额度；右侧显示目录、模型、推理强度与上下文用量。进度条和百分比在 agy 提供实测用量后出现。

## 安装或更新

先安装 [Antigravity CLI](https://antigravity.google/docs/getting-started/)。首次安装和以后更新使用同一条命令，安装到当前用户目录。发布包自带渲染程序。

**macOS**（Apple Silicon 或 Intel，在终端运行）

```sh
curl -fsSL https://github.com/dawn0608/agy-footer/releases/latest/download/install.sh | /bin/bash
```

**Windows x64**（在 PowerShell 运行）

```powershell
& ([scriptblock]::Create((Invoke-RestMethod 'https://github.com/dawn0608/agy-footer/releases/latest/download/install.ps1')))
```

安装完成后，新开终端运行 `agy`。再次运行安装命令会核验最新稳定版。已开启的会话可以继续使用原版本。

## 显示与刷新

- **上下文**随 agy 的状态栏回调刷新。新会话尚无有效读数时隐藏进度条。有效的 0% 可以正常显示。
- **额度**随原生回调更新。已知重置时间时，空闲会话到期也会通过 `agy usage --json` 查询一次，合并同一时刻到期的两个额度窗口。失败后从 30 秒开始退避，最长 5 分钟。查询只读取额度，无需发送模型消息。
- **macOS** 的交互启动器将拖选复制提示移到输入框右上方。已安装 tmux 时可在临时提示占用底行时提供额外的状态行；没有 tmux 时使用原生终端。zsh、bash、fish 自动接入，其他 shell 可使用安装器打印的启动器路径。非交互命令直接交给 agy。
- **Windows** 使用原生状态栏回调和会话级刷新进程。空闲重绘以终端控制台允许读取、且底行仍属于该状态栏为条件。复制提示的位置由 Windows 版 agy 管理。

## 公司内网或离线安装

在可访问 GitHub 的设备打开 [Releases](https://github.com/dawn0608/agy-footer/releases/latest)，从**同一个版本**下载对应平台的安装脚本、安装包和同名的 `.sha256` 文件。把三个文件放在同一目录。进入该目录后执行：

| 平台 | 安装或更新命令 |
| --- | --- |
| macOS | `bash ./install.sh --offline .` |
| Windows PowerShell | `.\install.ps1 -Offline .` |

安装器先验证压缩包的 SHA-256，再把文件放入 `~/.gemini/antigravity-cli/footer-status/releases/` 的独立版本目录。它只合并 agy 的 `statusLine` 渲染入口和启用状态，保留其他配置。macOS 还登记当前 shell 的交互启动入口。离线安装使用下载包，运行时查询额度仍需要 agy 能访问其服务。

## 开发与发布

两个平台共用 `statusline.mjs`。macOS 的终端启动器和 PTY 适配在 `macos/`，Windows 控制台适配在 `windows/`。

构建需要 Bun 1.4.5。macOS 构建机还需要 Xcode Command Line Tools，构建脚本会校验并编译固定版本的 libvterm；Windows x64 构建机使用系统的 .NET Framework C# 编译器。

```sh
bun scripts/package.mjs v1.0.0
bun test/smoke.mjs
```

维护者在目标提交创建并推送新的 `v主.次.补丁` 标签。GitHub Actions 会在 macOS ARM64、macOS Intel 和 Windows x64 分别构建，验证全新安装、重复安装、配置保留、渲染和额度刷新后发布 Release。日常分享使用仓库首页链接，终端安装命令始终指向最新稳定版。

[MIT 许可证](LICENSE)
