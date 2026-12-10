# Claude Code 插件

## 一键安装、更新和卸载

安装 footer-status、notify 与四项文档技能。通知在本机处理会话标题与摘要，支持 macOS arm64 / x64 和 Windows x64。

```bash
curl -fsSL https://raw.githubusercontent.com/dawn0608/agent-plugins/main/claude/install.sh | bash
```

```powershell
& ([scriptblock]::Create((Invoke-RestMethod 'https://raw.githubusercontent.com/dawn0608/agent-plugins/main/claude/install.ps1')))
```

在源码的 `claude/` 目录也可以运行 `bash install.sh` 或 `.\install.ps1`。在线获取源码使用 Git。重复运行会核对并更新当前用户的安装。切换前，安装器把受影响的配置保存到系统临时目录下的 `agent-plugins-switch`，打印恢复命令。回滚会恢复备份时的文件内容。

| 操作 | Bash | PowerShell |
| --- | --- | --- |
| 诊断 | `doctor --report` | `doctor -Report` |
| 预览 | `--dry-run` | `-DryRun` |
| 重新安装 | `--force` | `-Force` |
| 指定仓库版本 | `--ref <tag>` | `-Ref <tag>` |
| 离线安装 | `--offline <dir>` | `-Offline <dir>` |
| 卸载 | `--uninstall` | `-Uninstall` |

离线时，将该版本的仓库根目录市场清单和 Claude 工具块源码放入离线目录，保持仓库相对路径。把对应架构的发布包及同名 .sha256 文件也放在离线目录根部。

通知默认沿用兼容的 macOS 通知助手。新安装首次弹窗时请允许系统通知。设置 `CLAUDE_SUPPRESS_NOTIFICATIONS=1` 可以静音。权限类事件沿用原有规则，仅计划审批触发通知。市场名为 `dawn-plugins`，安装后重启 Claude 会话。
