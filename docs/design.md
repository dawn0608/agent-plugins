# 提示行右侧状态栏 mod 设计

日期：2026-11-28（2026-11-29 修订刷新与 `/context` 口径，2026-12-01 补强刷新）
状态：已实现，已在真实 fullscreen 会话中验证（见验证记录）

## 目标

在 Claude Code fullscreen TUI 的提示行（`▶▶ bypass permissions on … · ↓ to manage`）右侧，同一行内显示（从左到右）：

- 模型名
- 思考强度（effort）
- 上下文占用的彩色进度条 + 百分比（最右端）

分支本期不做。

## 非目标

- 不替换原生 `statusLine`（它固定独占一行）。
- 不做配置界面，阈值和格式按本设计固定。
- 不保证 classic 渲染器下的效果；以 Claude Code 2.1.330 的 fullscreen 渲染器为准。

## 现状与位置

- 原生 `statusLine` 渲染在底部提示行上方的独立一行，无法与权限提示同行。
- 该行右侧是 `SessionMode` 渲染点：引擎在这里绘制 dim 模式标签（`focus`、`memory paused` 等），与权限提示同一行。`SessionMode` 的 props 只有 `modes: string[]`；实现用 `await next(e)` 保留引擎及同站点其他 mod 的绘制，再追加自定义状态树。
- `PromptHint.tail` 也能追加文字，但只能接在提示文字之后、不能保证右对齐，且只支持 dim 样式，因此不采用。

## 方案比较

1. **原生 statusLine**：布局位置不符合要求，放弃。
2. **在 SessionMode 的 modes 里追加一段 dim 字符串**：改动最小，但 `modes` 是纯字符串，无法给圆环和百分比上色，无法满足彩色要求，放弃。
3. **接管 SessionMode 自绘元素树（采用）**：用一个 mod 在 `SessionMode` 上返回 `Box`/`Text` 树，保留引擎已有的模式标签，再追加彩色状态段。代码量可控，样式完全符合要求。
4. **PromptHint.tail**：位置和颜色都不符合，放弃。
5. 备份方案：若实测发现 `modes` 为空时 `SessionMode` 不触发，则改为接管 `PromptHint`，自绘整行（左侧保留引擎 hint、右侧状态，用 `justifyContent: 'space-between'`）。此方案会接管 hint 的实时提示，风险更高，仅作为兜底。

## 显示格式

```
[已有模式标签]  project ‧ claude-sonnet-5-5 ‧ max ‧ ▬▬▬▬▬▬▬▬ 70%
```

- 顺序固定为：目录名 → 模型名 → 思考强度 → 上下文（上下文在最右端）。
- 分隔：相邻各段统一用 ` ‧ `（U+2027），在 Terminal.app 的 SF Mono 字体里贴近小写文字的视觉中心。
- 目录名：`$.session.cwd()` 的最后一段（`/work/project` → `project`，根目录显示 `/`）；dim；缺失时省略该段。
- 模型名：`$.session.model()`，使用主题色 `claude`（非 dim，跟随当前主题）。
- 思考强度：显示实际生效的档位（`low`/`medium`/`high`/`xhigh`/`max`）；`CLAUDE_CODE_EFFORT_LEVEL` 优先于会话内选择，设置该变量时切换不会生效；缺失时省略该段。
- 进度条最多占 8 个字符。填充、交界和底轨都使用同一粗体实心横矩形 `▬`，百分比使用常规字重。极窄视口优先为数字留出空间。
- 百分比四舍五入并限制在 0–100。用这个整数乘以条宽，整数部分画成实色，小数部分用一格过渡色表示。比如 70% 对应 5.6 格，先画 5 格黄色，第 6 格按 60% 黄色和 40% 灰色混合，最后 2 格为灰色。0% 全灰，100% 全部填满。
- 在 70% 和 90% 切换黄、红两档。条身采用固定的绿、黄、红和灰色 RGB 值，以便交界格与两侧颜色连续过渡。旁边的数字仍使用终端的阈值色。
- 百分比：始终与 `/context` 的 `Tokens: x / y (n%)` 一致，而不是状态行的 `context.percent`（后者按模型完整窗口计算，分母不同）。
  - 已有 API 响应时：`context.tokens / context.breakdown.rawMaxTokens`，即 `/context` 的分子除以压缩窗口；每次渲染用 `summary` 读数，不发额外请求。
  - 尚无响应时（新会话、`/clear`、`/resume`、`/compact` 后）：只有 `/context` 的 `full` breakdown 知道精确值。渲染时在后台读取一次 `full`（每个会话状态一次，约 0.3–0.5 秒返回），结果到达后立即重绘；读取期间不绘制上下文段，绝不显示上一个状态的旧值。`full` 不可用（旧版本、不支持 token-count 的网关）时短暂回退到 `summary` 估算。
  - `/clear`、`/compact` 过渡期间旧值立即隐藏；新值只在新状态可读后出现。
- 颜色（模型名用主题色 `claude`；effort、已有模式保持 dim；仅进度条和百分比按阈值着色）：
  - `< 70%`：绿色
  - `70%–89%`：黄色
  - `≥ 90%`：红色
  - 依据：本百分比的分母就是自动压缩窗口（例如 786.4k）；自动压缩在窗口减 13k token（约 98%）时触发，红色从 90% 起留出约 10%（≈78k token）的反应余量。该分组与 Claude Code 内置上下文环（75% 警示、90% 严重）及官方 statusline 文档示例（绿 <70、黄 70–90、红 ≥90）一致。
  - 旧阈值 `50/80` 的问题：黄色在还剩半个窗口时就出现，过早且容易脱敏；红色在 80% 早于内置语义。
- 已有模式标签：由 `await next(e)` 保留引擎绘制，状态段接在其后；`modes` 非空时中间空两格。
- 单行显示；宽度不足时从左往右截断（先目录名与模型名，再思考强度）；上下文段存在时始终保留在最右端。

## 数据来源与刷新

- 模型：每次 `SessionMode` 渲染时调用 `$.session.model()`，始终读实时值；`classic.PostModelSwitch`（`/model`、选择器、SDK 切换、自动回退、resume）立即重绘；另以 1 秒间隔轮询会话 id、模型名、当前目录、用户轮次数和 `$.session.usage()`（不计算 breakdown，开销可忽略），任一变化即 `$.ui.invalidate('ui.render')`，作为兜底。`turn.step` 的 `model` 不写入缓存：它是引擎为该步解析出的模型 id，与 `/model` 展示的名字可能不同，写入会让轮询与渲染互相覆盖、反复重置 `/context` 读数；模型变化统一交给 `PostModelSwitch`、轮询和渲染时的比较。
- 目录：会话开始后保持不变；只有会话的工作目录真的变化时才更新——`/cd`、宿主切换目录、worktree 移动由 `classic.CwdChanged` 立即重绘，工作目录内的 shell `cd` 不影响它。每次渲染调用 `$.session.cwd()` 取最后一段；轮询签名包含 cwd 作为兜底。
- 上下文：
  - 窗口可用时，每次渲染调用 `$.session.usage({ breakdown: 'summary' })`；`summary` 只在本地估算、不发 token-count 请求，用于读取 `tokens` 与 `rawMaxTokens`。
  - 无 `tokens` 且无当前状态的 `full` 读数时，后台发起一次 `$.session.usage({ breakdown: 'full' })`。它按工具和内存文件逐个计数，与 `/context` 同口径；同一会话/模型只读一次，期间不重复发起。
  - `full` 失败时先用 `summary` 估算顶上，并按 5 秒起、每次翻倍、封顶 60 秒的退避自动重试，最多 5 次；重试定时器在状态变化时作废。任何状态变化（会话、模型、压缩、引擎合并设置）都会清空失败标记并允许立即重读，避免刚失败后执行 `/compact` 仍沿用冷却而停留在估算值。
  - `full` 读数按 `{ sessionId, model }` 校验；`/clear`、`/resume`、`/compact`、`/model` 或窗口变化时作废并重新读取。
  - `/rewind`（回退检查点）没有插件事件：轮询同时读 `$.session.turns()`（会话内用户轮次数）。同一会话内轮次数减少即判定为回退，立即作废读数、把当时的 live `tokens` 标记为过期并重绘，改用一次 `full` 精确读数；直到主循环下一条完整回复（`turn.complete` 且未中止）落地后才恢复使用 live 值。回退识别依赖轮次数的减少，理论上在轮询间隔内完成回退也能捕获。
- 思考强度：
  - 优先级以官方为准：`CLAUDE_CODE_EFFORT_LEVEL` > 会话内选择（`/effort`、`/model` 滑杆）> `--effort` > 设置（按模型的 `modelSettings[].effortLevel` / 顶层 `effortLevel`）> 模型默认。设置 `CLAUDE_CODE_EFFORT_LEVEL=max` 时，会话内切换不会生效，状态栏显示 `max` 即正确结果；要允许切换，需从设置 env 移除该变量（或设为 `auto`/`unset`）。
  - `session.start` / `classic.SessionStart` 读取 `$.env.get('CLAUDE_CODE_EFFORT_LEVEL')` 播种；缺失或为 `auto`/`unset` 时用 `$.settings.read()` 的 `effortLevel`。
  - 渲染时若尚未播种，也按同样优先级补读，避免插件晚加载错过 `session.start` 时一直不显示。
  - `turn.step` 事件中，主循环（`e.agentId === undefined`）以该步实际请求的 `effort` 为准更新显示。这与官方行为一致：切换后的档位从下一条消息开始生效，状态栏随之同步；两次请求之间没有更早的引擎信号可供 mod 读取。
  - `settings.read` 且来源为引擎的重新合并时：env 仍优先；否则若上一轮请求已按某档位运行，保留它（保存的偏好不能覆盖正在生效的档位）；没有会话内档位时才采用顶层的 `effortLevel`。
  - 已知限制：新版本把保存档位写到按模型的 `modelSettings[规范模型名].effortLevel`，而非顶层 `effortLevel`；本 mod 尚未读取按模型的保存值。因此没有 env、且新会话尚未发出首条请求时，effort 段可能暂时缺省，首条请求的 `turn.step` 到达后显示。
- 刷新事件（主循环）：
  - `classic.SessionStart`（`startup`/`clear`/`resume`/`compact`/`fork`）：会话绑定完成后引擎必定触发，是 `/clear`、`/resume`、`/compact` 后最可靠的刷新点。它重置模型、effort 与 `full` 缓存并立即重绘；`session.start` 只在进程启动/插件重载时触发，`/clear` 后不触发。
  - `session.end`（`clear`/`resume`）：在引擎结束步骤前先把状态标为过渡中并重绘，旧进度条立刻消失；5 秒超时、`classic.SessionStart` 与轮询三者任一先到都会解除过渡态。
  - `session.compact`（非 `precompute`、非子代理）：压缩开始即隐藏旧值（压缩可能持续十秒以上，旧值此时不成立）；`next(e)` 返回后重绘并读取新的 `full` 读数。`classic.SessionStart`（`compact`）先到时避免重复重置。
  - `turn.start`：重绘，让已切换的模型先显示出来。
  - `turn.complete`：在引擎结束步骤之后重绘，第一轮回复一完成就显示上下文百分比；未中止的回合结束后恢复使用 live tokens（回退后的精确读数不再压制它）。
  - 引擎通过 `session.measure` 报告上下文或额度变动时重绘一次。五小时和每周额度沿用宿主数据。同一条事件同时更新两项也只重绘一次。
  - `turn.step`：主循环请求的 effort 变化（含切换后首次生效）时重绘；每次主循环响应流结束后再重绘一次，让上下文百分比在每条响应后立即更新，不必等下一次轮询（子代理的 step 不触发）。
  - `classic.PostModelSwitch`：模型切换（含自动回退、resume）立即重绘。
  - `settings.read`：引擎重新合并设置时按上面的优先级更新 effort 并重绘。
- `ui.render` 结果会被引擎缓存，普通重绘不会重新执行 hook，因此上述事件都必须显式 `$.ui.invalidate('ui.render')`。

## 实现结构

公开仓库结构（仓库根即插件目录）：

```
footer-status/
├── .claude-plugin/
│   ├── plugin.json
│   └── marketplace.json        # marketplace：dawn-mods，source: "./"
├── hooks/
│   ├── hooks.json              # {"modules": ["./register.js"]}
│   ├── register.js
│   └── status.js               # 进度条/颜色/宽度纯函数
├── tests/
├── docs/
│   └── design.md
├── README.md
├── LICENSE
└── tsconfig.json
```

- `register.js` 注册的 hook：
  - `ui.render` + `{ component: 'SessionMode' }`：保留引擎绘制并追加状态行元素树；读取实时模型与 `/context` 口径的百分比。
  - `session.start`：播种 effort 初值并启动轮询。
  - `classic.SessionStart`：`/clear`、`/resume`、`/compact`、`fork` 后的新会话已绑定，重置缓存并立即重绘。
  - `classic.CwdChanged`：目录变化立即重绘。
  - `classic.PostModelSwitch`：模型切换立即重绘，并作废 `/context` 的 `full` 读数。
  - `settings.read`：引擎重新合并设置（保存的 effort / 模型变化）时刷新。
  - `turn.start`：主循环开始时重绘。
  - `turn.step`：主循环 effort 刷新（不再处理 model）。
  - `session.measure` 在上下文或宿主额度变化时刷新。
  - `session.compact`：压缩开始隐藏旧值，结束后刷新并读取新的 `full` 读数。
  - `turn.complete`：首条及后续回复完成时刷新上下文百分比。
  - `session.end`：`/clear`、resume 开始时立即隐藏旧值，并设置过渡超时。
- 轮询每秒一次，读取会话 id、模型名、用户轮次数和用量签名（不计算 breakdown）；任一变化时重绘。用量签名包含额度窗口、整数百分比和重置时间。已经处理过的用量事件不会在下一次轮询重复重绘。跨会话或模型切换的旧轮询结果会丢弃。退出时取消轮询与重试。
- 不自行联网、不执行 shell、不读写用户文件。无响应时读取 `full` breakdown 会让引擎向 API 发送 token-count 请求（与 `/context` 相同），每个会话状态一次。
- 安装：终端会话执行 `/plugin install footer-status --marketplace dawn0608/footer-status`，或 `claude plugin install footer-status --marketplace dawn0608/footer-status`；桌面端在 Plugins → Add marketplace 填入仓库。

## 验证

1. `claude plugin validate .` 通过，`claude plugin test .` 全绿。
2. 新会话尚未发送消息时，先短暂只有模型和 effort；`full` 读数到达后显示进度条，数值与 `/context` 一致（实测 2%，而非 `summary` 的 3%）。
3. 第一条消息回复完成后，进度条和百分比立即更新，数值与 `/context` 一致；之后每轮回复完成都更新。
4. `session.measure`、`turn.complete` 任一先到都能触发更新；两者都到是幂等的，显示结果一致。
5. 切换模型后立即显示新模型（`PostModelSwitch`），轮询 1 秒兜底；effort 在切换后的下一次请求（`turn.step`）生效时同步显示；设置了 `CLAUDE_CODE_EFFORT_LEVEL` 时切换不生效，显示该环境变量的档位。
6. `/clear` 后旧进度条立即消失（不残留上一会话的百分比），新会话的精确 `full` 读数在约 0.5 秒内出现。
7. 手动 `/compact` 一开始即隐藏旧百分比；压缩完成后显示新的精确值，与 `/context` 一致，而不是等到下一条回复。
8. `/resume` 与 `/clear` 同样处理；切换模型后百分比按新模型的压缩窗口重算。
9. 窄窗口不换行、不遮挡提示行；`/focus` 等已有模式标签仍显示。
10. 颜色阈值：人工核对 `<70`、`70–89`、`≥90` 三档。
11. `full` 不可用时回退到 `summary` 估算，不丢整个进度条。
12. 状态段最左显示当前目录名（仅最后一段），`/cd` 后立即更新。
13. 目录名、模型名、思考强度、上下文之间统一用 ` ‧ ` 分隔。
14. `/rewind` 后不再沿用回退前的 live 读数：1 秒内切换为 `full` 精确读数；主循环下一条完整回复后恢复 live 数值。
15. `full` 读数失败时先显示 `summary` 估算，按退避自动重试并恢复精确值；失败后立即 `/compact` 不会沿用 5 秒冷却。
16. 每条主循环响应结束后上下文立即刷新，无需等待轮询；子代理 step 不触发重绘。

## 验证记录（2026-11-29，真实 fullscreen 会话）

- 新会话：无响应时先隐藏上下文段，约 0.4s 后显示 `○ 2%`，与 `/context` 的 18.1k/786.4k (2%) 一致（`summary` 估算为 3%，因此不能用于此状态）。
- 首轮回复后：显示 `○ 3%`，与 `/context` 的 23.1k/786.4k (3%) 一致。
- `/compact`：开始后约 0.3s 旧值消失，压缩期间保持隐藏；压缩完成后约 0.4s 显示 `○ 3%`，与 `/context` 一致，不再等到下一条回复。
- `/clear`（连续两次）：旧值立即消失，约 0.2–0.6s 后显示新会话的 `○ 2%`，与 `/context` 一致。
- 2026-12-01：圆环字形改为空心 `◎`（原为按 25% 分档的 `○ ◔ ◑ ◕ ●`），百分比与颜色阈值口径不变；上述记录中的 `○` 为改动前的显示。
- 2026-12-01（同日）：因 `◎` 在 Terminal.app 下过小，又改为 `〇`（U+3007，约 1.4 倍直径，占 2 列）；无环形弧填充。
- 2026-12-01（同日）：因 `〇` 始终空心、无法对应进度，改为 8 格精确进度条（`█` + 1/8 格小数块 + `░` 底轨），阈值颜色口径不变。
- 2026-12-01（同日）：进度条位置偏低，改用上半格 `▀`/`▘` 绘制（dim 底轨），整体上移；填充精度随之变为半格（数字仍精确）。
- 2026-12-01（同日）：上半格方案偏高且过窄，改为 8 个 `■` 的实心方块条（dim 底轨），与文字纵向居中；精度退回整格（数字仍精确）。
- 2026-12-01（同日）：方块条分格且精度粗，按要求恢复为平滑的 1/8 格精确进度条；纵向位置回到字格中心（比数字视觉中心低约 1pt）。
- 2026-12-01（同日）：小数格右侧露出页面背景形成黑色缝隙；底轨改为 `inactive` 色 `█`，并给填充段加同色 `backgroundColor`，未填满的小数格显示为底轨色。
- 2026-12-01（同日）：颜色阈值由 `<50 / 50–80 / >80` 调整为 `<70 / 70–89 / ≥90`，对齐自动压缩余量与内置语义。
- 2026-12-01（同日）：模型刷新新增 `classic.PostModelSwitch` 立即重绘；`turn.step` 不再写入模型缓存（解析 id 与 `/model` 名称不一致会让轮询/渲染互相覆盖并反复重置 `/context` 读数）；引擎设置合并时保留正在生效的会话 effort。
- `/model` 切换会话模型后，模型名随 1s 轮询更新，百分比按新模型的压缩窗口重算。
- 2026-12-01（同日）：上下文刷新补强：`/rewind` 通过轮询用户轮次数减少识别，改用 `full` 精确读数直到下一次完整回复；`full` 失败后按退避自动重试（5s 起、封顶 60s、最多 5 次），状态变化清空失败标记；`turn.step` 每条主循环响应结束后立即重绘。`claude plugin test`：53 pass / 0 fail；`claude plugin validate` 通过。

## 留给实现阶段

- `Box`/`Text` 的具体组合方式和截断实现。
- `SessionMode` 空 modes 是否触发的实测确认；不触发则按备份方案处理。
- 颜色名在实际终端主题下的观感（必要时改用主题色 key）。
