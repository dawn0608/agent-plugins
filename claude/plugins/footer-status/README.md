# footer-status

在 Claude Code 提示行（`▶▶ …`）右侧显示一行状态：当前目录名、模型、思考强度，以及带颜色的上下文占用进度条和百分比。

```
project ‧ claude-sonnet-5-5 ‧ max ‧ ▬▬▬▬▬▬▬▬ 70%
```

上下文百分比与 `/context` 同口径（按自动压缩窗口计算），颜色阈值：`<70%` 绿色、`70–89%` 黄色、`≥90%` 红色。进度条按百分比平滑着色，数字保留整数。

## 兼容性

在 Claude Code **2.1.330** 的 fullscreen TUI 上开发并验证。插件使用 hooks module 与 `ui.render` 的 `SessionMode` 渲染点，需要支持该机制的 Claude Code 版本；较旧的版本可能无法加载。升级 Claude Code 后若显示异常，可先运行本仓库的测试确认兼容性。

## 安装

终端会话中：

```
/plugin install footer-status --marketplace dawn0608/agent-plugins
```

Shell 中：

```
claude plugin install footer-status --marketplace dawn0608/agent-plugins
```

桌面端：点击输入框旁的 `+` → Plugins → Add marketplace，填入 `dawn0608/agent-plugins`，再 Add plugin。

## 更新

```
claude plugin marketplace update dawn-plugins
claude plugin update footer-status@dawn-plugins
```

也可以在 `/plugin` 界面里更新。更新后重载会话生效。

## 说明

- 无需任何配置。
- 目录名只显示最后一段；窄窗口会从左往右省略目录名、模型名和思考强度，上下文段始终保留在最右端。
- 思考强度显示实际生效的档位（`low`/`medium`/`high`/`xhigh`/`max`）。优先级以 Claude Code 为准；设置 `CLAUDE_CODE_EFFORT_LEVEL` 时会覆盖会话内切换。
- 上下文读数在 `/clear`、`/compact`、`/resume`、`/rewind` 后会立即刷新，不会残留上一个状态的值。

## 开发

```
claude plugin test .
claude plugin validate .
```

`tsconfig.json` 引用的 `.claude-plugin/types/` 由引擎在插件加载后生成，不随仓库提交。

## 许可

[MIT](LICENSE)
