# Antigravity 插件

## 一键安装、更新和卸载

安装终端状态栏、桌面通知与四项文档技能。原生包适用于 macOS arm64 / x64 和 Windows x64。

```bash
curl -fsSL https://raw.githubusercontent.com/dawn0608/agent-plugins/main/antigravity/install.sh | bash
```

```powershell
& ([scriptblock]::Create((Invoke-RestMethod 'https://raw.githubusercontent.com/dawn0608/agent-plugins/main/antigravity/install.ps1')))
```

在源码的 `antigravity/` 目录也可以运行 `bash install.sh` 或 `.\install.ps1`。在线获取源码使用 Git。重复运行会核对并更新当前用户的安装。切换前，安装器把受影响的配置保存到系统临时目录下的 `agent-plugins-switch`，打印恢复命令。回滚会恢复备份时的文件内容。

诊断报告包含操作系统版本、Windows PowerShell 版本、GitHub 与 npm 的可达性，以及当前工具的安装状态。

| 操作 | Bash | PowerShell |
| --- | --- | --- |
| 诊断 | `doctor --report` | `doctor -Report` |
| 预览 | `--dry-run` | `-DryRun` |
| 重新安装 | `--force` | `-Force` |
| 指定仓库版本 | `--ref <tag>` | `-Ref <tag>` |
| 离线安装 | `--offline <dir>` | `-Offline <dir>` |
| 卸载 | `--uninstall` | `-Uninstall` |

离线时，将该版本的Antigravity 工具块源码放入离线目录，保持仓库相对路径。把对应架构的发布包及同名 .sha256 文件也放在离线目录根部。

[状态栏、通知、离线原生包以及两台电脑间的源码同步](footer/README.md)
