# mcp-hub

Antigravity CLI 通用 MCP 集合插件，通过根目录 `mcp_config.json` 统一打包常用公开 MCP 服务，便于跨设备与团队一键安装和启停。

## 内置 MCP 清单

| 名称 | 传输方式 | 说明 |
| --- | --- | --- |
| `langchain` | Streamable HTTP | LangChain 官方文档检索（`https://docs.langchain.com/mcp`） |
| `langchain-ref` | Streamable HTTP | LangChain API 参考查询（`https://reference.langchain.com/mcp`） |
| `wechat-api` | Stdio（Node 跨平台代理 `npx`） | 微信接口公开 Apifox 文档（`apifox-mcp-server@0.0.18`） |

> 后续新增通用公开 MCP 统一追加到 `mcp_config.json` 中（保持短服务名以预留 Antigravity 64 字符工具名上限）；基于 `npx` 的 Stdio 服务复用 `src/npx-run.mjs` 启动，自动兼容 macOS Homebrew keg-only Node 与 Windows 环境，不写死本机绝对路径。含个人密钥或私有凭据的 MCP 不放进本插件。

## 安装与管理

```bash
agy plugin install .
```

停用或卸载：

```bash
agy plugin disable mcp-hub
agy plugin uninstall mcp-hub
```

> 若此前在全局 `~/.gemini/config/mcp_config.json` 中手动配过相同 MCP，安装本插件后请移除全局重复项，避免重复挂载。

## 验证

```bash
agy plugin validate --strict .
node --test test/mcp-hub.test.mjs
```

## 许可

[MIT](LICENSE)
