# status-bar

在 Claude Code 底部状态栏显示当前状态：右侧显示当前目录名、模型、思考强度、余额及上下文占用进度条和百分比；接入 DeepSeek 官方 API 时，账户余额显示在思考强度之后、上下文进度条之前，进度条始终位于最右端。

```text
  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt      Hu175 ‧ deepseek-flash[1m] ‧ max ‧ ¥42.50 ‧ ▬▬▬▬▬▬▬▬ 70%
```

上下文百分比与 `/context` 同口径（按自动压缩窗口计算），颜色阈值：`<70%` 绿色、`70–89%` 黄色、`≥90%` 红色。进度条按百分比平滑着色，数字保留整数。

## 安装与更新

```bash
claude plugin marketplace add dawn0608/agent-plugins --sparse .claude-plugin claude
claude plugin install status-bar@dawn-plugins
```

更新：

```bash
claude plugin marketplace update dawn-plugins
claude plugin update status-bar@dawn-plugins
```

卸载：

```bash
claude plugin uninstall status-bar@dawn-plugins
```

## 说明与兼容性

- 无需任何配置。
- 在 Claude Code **2.1.330+** 的 fullscreen TUI 上验证，使用 hooks module 与 `ui.render` 的 `SessionMode`、`PromptHint` 渲染点。
- 目录名只显示最后一段；窄窗口从左往右依次省略目录名、模型名、思考强度和余额（宽于 30 列才显示），上下文段始终保留在最右端。
- 思考强度显示实际生效的档位（`low`/`medium`/`high`/`xhigh`/`max`），支持全局 `effortLevel` 与按模型 `modelSettings.<model>.effortLevel`，`CLAUDE_CODE_EFFORT_LEVEL` 优先于会话内切换。
- `/clear`、`/compact`、`/resume`、`/rewind` 后立即刷新上下文读数，不残留旧值。
- **DeepSeek 余额**：当 `ANTHROPIC_BASE_URL` 指向 `https://api.deepseek.com`（支持环境变量与 `settings.json` 的 `env`）时，自动使用 `ANTHROPIC_AUTH_TOKEN`（回退 `ANTHROPIC_API_KEY` / `DEEPSEEK_API_KEY`）查询 `GET https://api.deepseek.com/user/balance`，余额显示在状态栏思考强度之后、上下文进度条之前（金额前不重复 `DeepSeek` 前缀），上下文进度条始终位于最右端；颜色阈值按 CNY `<5` 红 / `<20` 黄 / `≥20` 绿（USD `<1` / `<5` / `≥5`）；每轮对话结束后（带 10 秒冷却）及每 60 秒自动刷新，异常时保留上次读数并退避重试；非 DeepSeek 路由不发请求也不显示。

## 验证

```bash
claude plugin validate .
claude plugin test .
```

## 许可

[MIT](LICENSE)
