# DSH Plugins

个人维护的 DeepSeek Harness 插件集合，用于集中维护、版本管理和分享。

## 插件

| 插件 | 说明 | 适用 DSH | 安装包 |
| --- | --- | --- | --- |
| [费用概览](plugins/cost-overview/README.zh.md) | 在输入框下方查看当前会话的费用估算、模型明细和 DeepSeek API 账户余额 | `>=0.2.2-rc.1 <0.3.0` | `@dawn0608/dsh-cost-overview@1.0.8` |
| [MCP 管理](plugins/mcp-manager/README.zh.md) | 在设置中查看当前 profile 的 STDIO 和 Streamable HTTP 服务，并启停可编辑条目 | `>=0.2.2-rc.1 <0.3.0` | `@dawn0608/dsh-mcp-manager@0.3.2` |
| [技能管理](plugins/skill-manager/README.zh.md) | 搜索和预览全局技能，阅读 Markdown 并查看原仓库 | `>=0.2.2-rc.1 <0.3.0` | `@dawn0608/dsh-skill-manager@0.4.2` |

## 一键安装、更新和卸载

将费用概览、MCP 管理和技能管理安装到 desktop profile。安装前请完全退出 Desktop。

```bash
curl -fsSL https://raw.githubusercontent.com/dawn0608/agent-plugins/main/deepseek/install.sh | bash
```

```powershell
& ([scriptblock]::Create((Invoke-RestMethod 'https://raw.githubusercontent.com/dawn0608/agent-plugins/main/deepseek/install.ps1')))
```

在源码的 `deepseek/` 目录也可以运行 `bash install.sh` 或 `.\install.ps1`。在线获取源码使用 Git。重复运行会核对并更新当前用户的安装。切换前，安装器把受影响的配置保存到系统临时目录下的 `agent-plugins-switch`，打印恢复命令。回滚会恢复备份时的文件内容。

诊断报告包含操作系统版本、Windows PowerShell 版本、GitHub 与 npm 的可达性，以及当前工具的安装状态。

| 操作 | Bash | PowerShell |
| --- | --- | --- |
| 诊断 | `doctor --report` | `doctor -Report` |
| 预览 | `--dry-run` | `-DryRun` |
| 重新安装 | `--force` | `-Force` |
| 指定仓库版本 | `--ref <tag>` | `-Ref <tag>` |
| 离线安装 | `--offline <dir>` | `-Offline <dir>` |
| 卸载 | `--uninstall` | `-Uninstall` |

离线时，将该版本的DeepSeek 工具块源码放入离线目录，保持仓库相对路径。把三个同版本 npm 压缩包放在离线目录根部，为每包添加同名 .sha256 文件，内容取自对应 Release 的 SHA256SUMS.txt。可用 --profile 或 -ProfileName 指定其他 profile。

## 按插件安装

三个插件均可在 Desktop「插件 → 添加插件」按 npm 包名安装。非 Desktop profile 也可以使用 CLI；选择需要的包安装：

```bash
dsh plugin --profile <profile> add @dawn0608/dsh-cost-overview
```

使用 CLI 修改 Desktop profile 前请完全退出应用。费用概览的模型/API Key 配置、MCP 的配置范围和技能来源说明，分别见插件 README。MCP 管理只修改 Harness 配置；技能管理仅供浏览。

也可以从 [GitHub Releases](https://github.com/dawn0608/agent-plugins/releases) 下载本插件的 `.tgz`，在 DSH 插件页（如支持本地包入口）或 CLI 安装。

从仓库源码安装先构建，再按目录安装：

```bash
npm ci
npm run build
dsh plugin --profile <profile> add ./plugins/cost-overview
```

## 开发

```bash
npm ci             # 安装锁定的开发依赖
npm run build      # 构建 plugins/* 的 lib/ 产物
npm run check      # 校验插件布局与产物
npm run check:profile -- ~/.dsh/profiles/desktop  # 检查 profile 中重复的插件 insert id
npm test           # 运行全部插件测试
npm run verify     # 插件构建、规范、测试，以及公共工具和模板验证
```

包名统一为 `@dawn0608/dsh-<目录名>`，`npm run check` 会强制校验。

`src/client/` 存放两个管理插件共用的必要宿主控件与文档样式，构建时内联进各插件；已发布包不依赖本仓库或宿主私有 Client 模块。来源与许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

插件源码、适用版本、计费口径和已知限制详见各自的 README；目录约定见 [AGENTS.md](AGENTS.md#插件结构)。

## 新增插件

1. `cp -R templates/plugin plugins/<name>`，替换包名、目录名、`cordis.patch.yml` 的 `id`、client 注册 id、locale 文案、CSS 前缀、README 与图标。
2. 在根 `README.md` 的插件表增加一行。
3. 运行 `npm run verify`；发布按下方发布清单。

## 发布

1. bump `plugins/<name>/package.json` 的版本。
2. 在 `deepseek/` 目录运行 `npm run verify`。
3. `cd plugins/<name>` 后运行 `npm pack --dry-run` 核对内容，生成 `.tgz` 并在隔离 profile 验证；使用 `npm publish <包文件.tgz> --access public` 发布已验证的同一文件。
4. 用 `npm view` 核对版本、仓库目录和完整性摘要，等公开 tarball 可以下载后打 `deepseek-<name>-v<version>` tag 并创建 GitHub Release，附实际发布的 `.tgz` 与 `SHA256SUMS.txt`。同批插件使用同一源码提交，版本号分别维护；部分发布失败时仅补齐失败项。
5. 同步根 README 插件表；在目标 profile 安装后，回到 `deepseek/` 运行 `npm run check:profile -- <profile-dir>`。

## 获取仓库

```bash
git clone https://github.com/dawn0608/agent-plugins.git
cd agent-plugins/deepseek
```

## 开发约定

- 插件代码与对应说明一起维护。
- 配置示例仅使用占位符，不提交真实凭据、环境文件或本地运行数据。
- 项目协作规范见 [AGENTS.md](AGENTS.md)。

## 许可证

本项目使用 [MIT License](LICENSE)。
