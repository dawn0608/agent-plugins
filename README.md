# agent-plugins

三个独立维护的工具块。选择正在使用的工具，在当前用户的终端运行对应安装命令。再次运行可更新。

| 工具 | 插件 |
| --- | --- |
| [Claude Code](claude/README.md) | footer-status、桌面通知、Word / PDF / PowerPoint / Excel 技能 |
| [Antigravity CLI](antigravity/README.md) | 状态栏与桌面通知、文档技能 |
| [DeepSeek Harness](deepseek/README.md) | 费用概览、MCP 管理、技能管理 |

### macOS

```bash
curl -fsSL https://raw.githubusercontent.com/dawn0608/agent-plugins/main/claude/install.sh | bash
curl -fsSL https://raw.githubusercontent.com/dawn0608/agent-plugins/main/antigravity/install.sh | bash
curl -fsSL https://raw.githubusercontent.com/dawn0608/agent-plugins/main/deepseek/install.sh | bash
```

### Windows PowerShell

```powershell
& ([scriptblock]::Create((Invoke-RestMethod 'https://raw.githubusercontent.com/dawn0608/agent-plugins/main/claude/install.ps1')))
& ([scriptblock]::Create((Invoke-RestMethod 'https://raw.githubusercontent.com/dawn0608/agent-plugins/main/antigravity/install.ps1')))
& ([scriptblock]::Create((Invoke-RestMethod 'https://raw.githubusercontent.com/dawn0608/agent-plugins/main/deepseek/install.ps1')))
```

源码采用 [MIT](LICENSE)。第三方资源见 [来源与许可](THIRD_PARTY_NOTICES.md)。
