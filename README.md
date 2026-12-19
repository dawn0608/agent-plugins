# agent-plugins

面向 **Claude Code**、**Antigravity CLI** 与 **DeepSeek Harness** 的个人插件单仓库。直接将本仓库链接交给对应 AI 工具，按各自目录下的 `README.md` 即可自动完成安装、更新或卸载。

## 插件清单

全仓插件统一采用两词小写 `kebab-case` 命名，Claude Code 与 Antigravity CLI 保持完全一致的对称插件目录结构（跨工具共享的纯技能如 `docx`/`pdf`/`pptx`/`xlsx` 统一维护在 [dawn0608/skills](https://github.com/dawn0608/skills)）：

| 工具块 | 插件 | 说明 | 安装指引 |
| --- | --- | --- | --- |
| `claude/` | `status-bar`、`desktop-notify`、`mcp-hub` | 底部状态栏（含 DeepSeek 余额）、本机桌面通知、通用 MCP 集合（市场名 `dawn-plugins`） | [claude/README.md](claude/README.md) |
| `antigravity/` | `status-bar`、`desktop-notify`、`mcp-hub` | 底部状态栏、原生插件桌面通知、通用 MCP 集合 | [antigravity/README.md](antigravity/README.md) |
| `deepseek/` | `cost-overview`、`desktop-notify`、`skill-manager` | 费用概览、系统桌面通知、技能管理（`@dawn0608/dsh-*`） | [deepseek/README.md](deepseek/README.md) |

## 配套通用技能（推荐一并安装）

全局文档与跨工具共享技能（含 `docx`、`pdf`、`pptx`、`xlsx`、`skill-creator`、`agent-browser`、`opencli-browser`、`find-skills`、`web-reverse`）默认统一落在 **`~/.agents/`** 目录下（其中技能独立维护在 [dawn0608/skills](https://github.com/dawn0608/skills)，克隆至 `~/.agents/skills`）。**Antigravity CLI** 与 **DeepSeek Harness** 原生读取 `~/.agents/skills`；对无法自动加载 `~/.agents/` 的工具（如 **Claude Code** 及其他第三方工具），统一在对应配置路径建立链接指向 `~/.agents/`，不复制重复副本（macOS 用软链 `ln -s`；Windows PowerShell 7 目录用 Junction `New-Item -ItemType Junction`，单文件用硬链 `New-Item -ItemType HardLink`）：

- **macOS**：

```bash
if [ -d "$HOME/.agents/skills/.git" ]; then
  git -C "$HOME/.agents/skills" pull --ff-only
else
  mkdir -p "$HOME/.agents"
  git clone https://github.com/dawn0608/skills.git "$HOME/.agents/skills"
fi
mkdir -p "$HOME/.claude"
[ -e "$HOME/.claude/skills" ] || ln -s "$HOME/.agents/skills" "$HOME/.claude/skills"
```

- **Windows（PowerShell 7）**：

```powershell
$skillsDir = Join-Path $env:USERPROFILE ".agents\skills"
if (Test-Path (Join-Path $skillsDir ".git")) {
  git -C $skillsDir pull --ff-only
} else {
  New-Item -ItemType Directory -Force -Path (Split-Path $skillsDir) | Out-Null
  git clone https://github.com/dawn0608/skills.git $skillsDir
}
$claudeSkills = Join-Path $env:USERPROFILE ".claude\skills"
New-Item -ItemType Directory -Force -Path (Split-Path $claudeSkills) | Out-Null
if (-not (Test-Path $claudeSkills)) {
  New-Item -ItemType Junction -Path $claudeSkills -Target $skillsDir | Out-Null
}
```

## 环境要求

- **运行时**：Node.js `>= 22.5`（推荐 Node 24）。所有插件以纯源码或标准 npm 包运行，无需预编译打包运行时。
- **平台支持**：macOS 与 Windows。
  - macOS 本地编译极小原生助手（通知 App / `copy-notice`）需要 Xcode Command Line Tools（`clang` / `clang++`）。
  - Windows 直接使用系统内置 PowerShell 与 `.NET Framework csc.exe`。

## 许可

源码采用 [MIT](LICENSE)。第三方组件与品牌标识声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
