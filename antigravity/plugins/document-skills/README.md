# document-skills

为 Antigravity CLI 提供 `docx`、`pdf`、`pptx`、`xlsx` 四项文档处理技能，副本同步自 [Anthropic Skills](https://github.com/anthropics/skills) 并通过 `.provenance.json` 记录来源提交与逐文件 SHA-256。

## 安装与卸载

```bash
agy plugin install .
```

卸载：

```bash
agy plugin uninstall document-skills
```

## 校验

```bash
agy plugin validate .
node ../../../scripts/sync-document-skills.mjs --block antigravity --check
```
