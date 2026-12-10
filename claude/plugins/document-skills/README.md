# document-skills

为 Claude Code 提供 `docx`、`pdf`、`pptx`、`xlsx` 四项文档处理技能，副本同步自 [Anthropic Skills](https://github.com/anthropics/skills) 并通过 `.provenance.json` 记录来源提交与逐文件 SHA-256。

## 安装与卸载

```bash
claude plugin marketplace add dawn0608/agent-plugins --sparse .claude-plugin claude
claude plugin install document-skills@dawn-plugins
```

卸载：

```bash
claude plugin uninstall document-skills@dawn-plugins
```

## 校验

```bash
claude plugin validate .
node ../../../scripts/sync-document-skills.mjs --block claude --check
```
