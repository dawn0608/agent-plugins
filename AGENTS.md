# agent-plugins 开发规范

继承全局 `AGENTS.md`；本文件仅记录本仓库跨工具块的事实、命令与硬约束。

## 项目定位

- 统一承载 Claude Code、Antigravity CLI、DeepSeek Harness 三个独立维护工具块插件的单仓库；所有插件统一采用两词小写 `kebab-case` 名词命名（不带平台前缀），面向 AI 工具直接按各块 `README.md` 安装维护。

## 常用命令

- 文档技能校验：
  - `node scripts/sync-document-skills.mjs --block claude --check`
  - `node scripts/sync-document-skills.mjs --block antigravity --check`
- Claude 块：
  - `claude plugin validate .`
  - `claude plugin validate claude/plugins/status-bar`
  - `claude plugin validate claude/plugins/desktop-notify`
  - `claude plugin validate claude/plugins/document-skills`
  - `claude plugin test claude/plugins/status-bar`
  - `node --test claude/plugins/desktop-notify/test/notice.test.mjs`
- Antigravity 块：
  - `agy plugin validate --strict antigravity/plugins/desktop-notify`
  - `agy plugin validate antigravity/plugins/document-skills`
  - `node --test antigravity/plugins/desktop-notify/test/notice.test.mjs`
  - `node --test antigravity/plugins/status-bar/test/status-bar.test.mjs`
- DeepSeek 块：
  - 在 `deepseek/` 运行 `npm run verify`（细则见 [deepseek/AGENTS.md](deepseek/AGENTS.md)）

## 目录与模块

- `claude/plugins/`：`status-bar`、`desktop-notify`、`document-skills`；根 `.claude-plugin/marketplace.json` 定义 `dawn-plugins` 市场
- `antigravity/plugins/`：`status-bar`、`desktop-notify`（原生 `plugin.json` + `hooks.json`）、`document-skills`
- `deepseek/plugins/`：`cost-overview`、`mcp-manager`、`skill-manager`，子目录内维护独立 [deepseek/AGENTS.md](deepseek/AGENTS.md)
- `scripts/sync-document-skills.mjs`：从 `anthropics/skills` 同步并校验两块 `document-skills` 副本与 `.provenance.json`

## 项目约束

- `claude/plugins/` 与 `antigravity/plugins/` 保持对称的三插件目录与统一命名规范；全仓 JS 逻辑统一运行在 Node.js（`>= 22.5`），不引入 Bun 打包或冗余安装壳。
- `document-skills` 副本仅允许普通文件（禁止符号链接），通过 `scripts/sync-document-skills.mjs` 维护并与 `.provenance.json` 校验一致，不手改来源哈希。
- 安装与原生构建测试必须在临时隔离目录运行，不得污染真实宿主配置。
- 修改 `deepseek/` 时须一并遵守 [deepseek/AGENTS.md](deepseek/AGENTS.md)；DeepSeek 正式 Release 仅由 `deepseek-*-v*` 标签触发，未经授权不得打发布标签。

## 按任务查阅

| 涉及任务 | 先读文档 |
| --- | --- |
| Claude 插件安装与验证 | [claude/README.md](claude/README.md) |
| Antigravity 插件安装与验证 | [antigravity/README.md](antigravity/README.md) |
| DeepSeek 插件开发与发布 | [deepseek/AGENTS.md](deepseek/AGENTS.md)、[deepseek/README.md](deepseek/README.md) |
