# agy-footer

Antigravity CLI 的跨平台终端状态栏和桌面通知 hook，一次安装两项。左侧显示运行模式与当前模型组的 5 小时、7 天剩余额度；右侧显示目录、模型、推理强度与上下文用量。进度条和百分比在 agy 提供实测用量后出现。

## 安装或更新

先安装 [Antigravity CLI](https://antigravity.google/docs/getting-started/)。首次安装和以后更新使用同一条命令，安装到当前用户目录。发布包自带运行时，使用者无需安装 Git、Bun、Python 或 Claude Code。

**macOS**（Apple Silicon 或 Intel，在终端运行）

```sh
curl -fsSL https://github.com/dawn0608/agent-plugins/releases/download/antigravity-footer-stable/install.sh | /bin/bash
```

**Windows x64**（在 PowerShell 运行）

```powershell
& ([scriptblock]::Create((Invoke-RestMethod 'https://github.com/dawn0608/agent-plugins/releases/download/antigravity-footer-stable/install.ps1')))
```

安装完成后，新开终端运行 `agy`。再次运行安装命令会核验最新稳定版。已开启的会话可以继续使用原版本。

## 在 Mac 与 Windows 之间同步修改

**给同事**：分享[仓库首页](https://github.com/dawn0608/agent-plugins)。首次安装和更新稳定版都是上面对应平台的同一条命令。

**自己维护**：在两台电脑各安装一次稳定版，再各自关联一次源码目录。需要 Git，向仓库推送还需要写权限。已有该仓库的设备直接进入原目录，首次获取可运行：

```sh
git clone https://github.com/dawn0608/agent-plugins.git
cd agent-plugins/antigravity/footer
```

| 在 antigravity/footer 执行 | macOS | Windows PowerShell |
| --- | --- | --- |
| 关联这份源码 | `bash scripts/link.sh` | `powershell -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\link.ps1` |
| 切回安装的稳定版 | `bash scripts/link.sh --unlink` | `powershell -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\link.ps1 -Unlink` |

在任一端修改 `notifications.mjs` 或 `statusline.mjs`，下次 hook 或状态栏回调就会读取该端的修改。要同步到另一端：

1. 在改动端运行 `git diff`，用 `git add -p` 选中要分享的改动（新文件使用 `git add 文件名`），再执行 `git commit -m "fix: 调整通知或状态栏"` 和 `git push`。
2. 在另一端的仓库目录运行 **`git pull --ff-only`**。Mac → Windows 和 Windows → Mac 操作相同。两端都已有独立提交时，Git 会停止快进；先合并并验证两边的改动，再推送。
3. 想把这些改动交付给使用稳定版的同事时，按文末步骤发布新版本。原生程序、图标和安装器的变更也通过新版本交付。更新稳定版会保留本机已关联的源码目录。

平时只同步代码。账号、会话、额度缓存、通知授权和各机器的绝对路径留在本机。关联源码后，需要保留该目录；移动或删除前先切回稳定版。

**公司网络暂时无法访问 GitHub**时，也能同步已提交的改动。在改动端运行 `git bundle create ../agy-sync.bundle main`，将生成的文件传到另一端，在其仓库中执行 `git pull --ff-only /实际路径/agy-sync.bundle main`。首次离线获取源码可用 `git clone -b main /实际路径/agy-sync.bundle agy-footer`，之后需要联网推送时将这个克隆的 `origin` 设置为首页的 Git 地址。两端已有共同历史时可双向使用同一流程。

## 桌面通知

| agy 事件 | 通知内容 |
| --- | --- |
| 一轮完成 | 会话标题与本轮最终回复摘要 |
| 需要回答问题 | 会话标题与待回答的问题数 |
| 交互会话等待计划审批 | “计划审批 / 需要批准。” |
| 请求失败或达到上限 | 会话标题与失败原因 |

macOS 使用通知中心，Windows 使用原生 Toast，两端均以 Antigravity 图标显示。首次收到通知时，在系统提示中允许通知。Mac 会沿用已安装的兼容个人通知助手及其提示音；新安装使用系统提示音。系统的专注模式和通知设置决定横幅是否弹出。本机读取会话以生成摘要，滤除子会话、取消和中间回复，并遮盖常见凭据格式。可在启动 agy 的环境中设置 `AGY_SUPPRESS_NOTIFICATIONS=1` 临时静音。事件格式见 [Antigravity Hooks 文档](https://antigravity.google/docs/hooks/)。

## 显示与刷新

- **上下文**随 agy 的状态栏回调刷新。新会话尚无有效读数时隐藏进度条。有效的 0% 可以正常显示。
- **额度**随原生回调更新。已知重置时间时，空闲会话到期也会通过 `agy usage --json` 查询一次，合并同一时刻到期的两个额度窗口。失败后从 30 秒开始退避，最长 5 分钟。查询只读取额度，无需发送模型消息。
- **macOS** 的交互启动器将拖选复制提示移到输入框右上方。已安装 tmux 时可在临时提示占用底行时提供额外的状态行；没有 tmux 时使用原生终端。zsh、bash、fish 自动接入，其他 shell 可使用安装器打印的启动器路径。非交互命令直接交给 agy。
- **Windows** 使用原生状态栏回调和会话级刷新进程。空闲重绘以终端控制台允许读取、且底行仍属于该状态栏为条件。回调读取输入或渲染超过内部截止时间（约 3 秒）时回退到上一次成功显示的行，避免瞬时卡顿触发 agy 的 5 秒超时报错；尚无历史结果时仍按失败处理。复制提示会移到输入框右上方，显示约 3 秒后淡出，期间底部状态栏保持显示。

## 公司内网或离线安装

在可访问 GitHub 的设备打开 [Releases](https://github.com/dawn0608/agent-plugins/releases/tag/antigravity-footer-stable)，从**同一个版本**下载对应平台的安装脚本、安装包和同名的 `.sha256` 文件。把三个文件放在同一目录。进入该目录后执行：

| 平台 | 安装或更新命令 |
| --- | --- |
| macOS | `bash ./install.sh --offline .` |
| Windows PowerShell | `.\install.ps1 -Offline .` |

安装器先验证压缩包的 SHA-256，再把文件放入 `~/.gemini/antigravity-cli/footer-status/releases/` 的独立版本目录。它合并 agy 的 `statusLine` 和 `~/.gemini/config/hooks.json` 中的通知规则，并迁移能识别的旧版 `notify-agy.py` 入口。同一事件中注册的其他 hook 会保留。macOS 还登记当前 shell 的交互启动入口。离线安装使用下载包，运行时查询额度仍需要 agy 能访问其服务。

## 开发与发布

两个平台共用 `statusline.mjs` 和 `notifications.mjs`。macOS 的终端启动器和 PTY 适配在 `macos/`，Windows 控制台适配在 `windows/`。

构建需要 Bun 1.4.5。macOS 构建机还需要 Xcode Command Line Tools，构建脚本会校验并编译固定版本的 libvterm；Windows x64 构建机使用系统的 .NET Framework C# 编译器。

```sh
bun scripts/package.mjs v1.0.0
bun test/smoke.mjs
```

维护者在目标提交创建并推送新的 `antigravity-footer-v主.次.补丁` 标签。GitHub Actions 会在 macOS ARM64、macOS Intel 和 Windows x64 分别构建，验证全新安装、重复安装、配置保留、渲染和额度刷新后发布 Release。日常分享使用仓库首页链接，终端安装命令始终指向最新稳定版。

代码采用 [MIT 许可证](LICENSE)。Antigravity 图标取自 Google Antigravity 官方应用，仅用于标识产生通知的应用；相关品牌与图标归原权利人所有。
