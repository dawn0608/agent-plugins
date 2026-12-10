# agent-plugins 开发规范

继承全局 `AGENTS.md`；本文件仅记录本仓库跨工具块的事实、命令与硬约束。

## 项目定位

- 统一承载 Claude Code、Antigravity CLI、DeepSeek Harness 三个独立维护工具块的插件、安装器与发布工作流单仓库。

## 常用命令

- 文档技能校验：
  - `node scripts/sync-document-skills.mjs --block antigravity --check`
  - `node scripts/sync-document-skills.mjs --block claude --check`
- Antigravity 块：`agy plugin validate antigravity/plugins/document-skills`；在 `antigravity/footer/` 运行 `bun scripts/package.mjs <ver>` 与 `bun test/smoke.mjs`；随后运行 `node antigravity/test-install.mjs antigravity/footer/dist`
- Claude 块：`claude plugin validate .`、`claude plugin validate claude/plugins/notify`、`claude plugin validate claude/plugins/document-skills`；在 `claude/plugins/notify/` 运行 `bun test` 与 `bun scripts/package.mjs <ver>`；随后运行 `node claude/test-install.mjs claude/plugins/notify/dist`
- DeepSeek 块：在 `deepseek/` 运行 `npm run verify`（细则见 [deepseek/AGENTS.md](deepseek/AGENTS.md)）

## 目录与模块

- `claude/`：Claude Code 插件（`footer-status`、`notify`、`document-skills`）与安装器；根 `.claude-plugin/marketplace.json` 定义 `dawn-plugins` 市场
- `antigravity/`：Antigravity CLI 插件（`footer/` 状态栏与通知、`document-skills`）与安装器
- `deepseek/`：DeepSeek Harness 插件（`cost-overview`、`mcp-manager`、`skill-manager`），子目录内维护独立 [deepseek/AGENTS.md](deepseek/AGENTS.md)
- `scripts/sync-document-skills.mjs`：从 `anthropics/skills` 同步并校验 `docx`/`pdf`/`pptx`/`xlsx` 技能副本与 `.provenance.json`

## 项目约束

- 三个工具块独立维护、校验与发版；修改 `deepseek/` 时须一并遵守 [deepseek/AGENTS.md](deepseek/AGENTS.md)。
- `document-skills` 副本仅允许普通文件（禁止符号链接），通过 `scripts/sync-document-skills.mjs` 维护并与 `.provenance.json` 校验一致，不手改来源哈希。
- 安装器测试（`test-install.mjs` 等）须在隔离目录运行，不得污染真实 CLI 配置；切换配置前须保持可回滚备份逻辑。
- 各块正式 Release 仅由对应前缀标签触发（`antigravity-footer-v*`、`claude-notify-v*`、`deepseek-*-v*`），未经授权不得打发布标签。

## 按任务查阅

| 涉及任务 | 先读文档 |
| --- | --- |
| Claude 插件安装与迁移 | [claude/README.md](claude/README.md) |
| Antigravity 插件与 footer | [antigravity/README.md](antigravity/README.md)、[antigravity/footer/README.md](antigravity/footer/README.md) |
| DeepSeek 插件开发与发布 | [deepseek/AGENTS.md](deepseek/AGENTS.md)、[deepseek/README.md](deepseek/README.md) |
