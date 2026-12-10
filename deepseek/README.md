# DeepSeek Harness 插件

个人维护的 DeepSeek Harness 插件集合，包含三个独立插件，已发布到 npm：

| 插件 | 说明 | 适用 DSH | npm 包 |
| --- | --- | --- | --- |
| [`cost-overview`](plugins/cost-overview/README.zh.md) | 在输入框下方查看当前会话的费用估算、模型明细和 DeepSeek API 账户余额 | `>=0.2.2-rc.1 <0.3.0` | `@dawn0608/dsh-cost-overview@1.0.8` |
| [`mcp-manager`](plugins/mcp-manager/README.zh.md) | 在设置中查看当前 profile 的 STDIO 和 Streamable HTTP 服务，并启停可编辑条目 | `>=0.2.2-rc.1 <0.3.0` | `@dawn0608/dsh-mcp-manager@0.3.2` |
| [`skill-manager`](plugins/skill-manager/README.zh.md) | 搜索和预览全局技能，阅读 Markdown 并查看原仓库 | `>=0.2.2-rc.1 <0.3.0` | `@dawn0608/dsh-skill-manager@0.4.2` |

## 安装、更新与卸载（AI 工具执行步骤）

> 修改 `desktop` profile 前请完全退出 DeepSeek Harness Desktop；如需安装到其他 profile，将 `desktop` 替换为目标 profile 名。

### 从 npm 直接安装或更新

```bash
dsh plugin --profile desktop add \
  @dawn0608/dsh-cost-overview \
  @dawn0608/dsh-mcp-manager \
  @dawn0608/dsh-skill-manager
```

也可在 Desktop「插件 → 添加插件」中按包名单独安装。安装后建议校验 profile 中无重复插件 insert ID：

```bash
node scripts/check-profile.mjs ~/.dsh/profiles/desktop
```

### 从本仓库源码构建并安装

```bash
npm ci
npm run build
dsh plugin --profile desktop add ./plugins/cost-overview ./plugins/mcp-manager ./plugins/skill-manager
```

### 卸载

```bash
dsh plugin --profile desktop remove \
  @dawn0608/dsh-cost-overview \
  @dawn0608/dsh-mcp-manager \
  @dawn0608/dsh-skill-manager
```

## 开发与校验

```bash
npm ci             # 安装锁定的开发依赖
npm run build      # 构建 plugins/* 的 lib/ 产物
npm run check      # 校验插件布局与产物
npm run check:profile -- ~/.dsh/profiles/desktop  # 检查 profile 中重复的插件 insert id
npm test           # 运行全部插件测试
npm run verify     # 插件构建、规范、测试，以及公共工具和模板验证
```

包名统一为 `@dawn0608/dsh-<目录名>`，`npm run check` 会强制校验。`src/client/` 存放两个管理插件共用的宿主控件与文档样式，构建时内联进各插件；来源与许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 新增插件

1. `cp -R templates/plugin plugins/<name>`，替换包名、目录名、`cordis.patch.yml` 的 `id`、client 注册 id、locale 文案、CSS 前缀、README 与图标。
2. 在本 README 的插件表增加一行。
3. 运行 `npm run verify`；协作规范见 [AGENTS.md](AGENTS.md)。

## 发布

1. 更新 `plugins/<name>/package.json` 版本号并运行 `npm run verify`。
2. `cd plugins/<name>` 运行 `npm pack --dry-run` 核对内容，生成 `.tgz` 并在隔离 profile 验证后执行 `npm publish <包文件.tgz> --access public`。
3. 用 `npm view` 核对版本与完整性摘要，待公开 tarball 可下载后打 `deepseek-<name>-v<version>` tag 触发 GitHub Release。
4. 同步本 README 插件表并在目标 profile 运行 `npm run check:profile -- <profile-dir>`。

## 许可

本项目采用 [MIT License](LICENSE)。
