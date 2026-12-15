# dsh-injection-tune

长会话里，模型每走一步都要把工具清单、项目说明、运行时状态重新发一遍，其中大半内容上一步刚发过。这个插件给这些固定开销做减法：哪些内容该裁短、哪些干脆不下发，都可以在设置页逐项控制。

DSH 宿主插件，用于压低每个请求步的注入体积。设置页分「自动精简」「注入名单」两类，共 7 张卡片：4 个自动精简模块、2 扇注入名单，外加 1 个注入源管理。自动精简里 auto-memory 运行时快照与 session-kit 任务看板默认开启，模型切换提示、运行时上下文去重、技能目录增量、项目指令延迟注入默认关闭；两扇注入名单默认关闭（名单保留但不生效）。加载后不改变工具与技能的可用性。

## 背景

DSH 的 agent 每一步都会重新组装请求：runtime-context 快照、技能目录、项目指令、工具 schema 全量重发。长会话里这些固定开销占每步输入的一半以上，而其中大部分内容在步与步之间并没有变化。本插件在三个位置分别做削减：

- `agent/pre-step` 瀑布：改写或剔除每轮注入的消息；
- `system-prompt/assemble` 瀑布：过滤动态 context，并按用户排序表重排具名注入项；
- 工具表与技能目录：逐条停用条目，或对工具说明/参数做裁剪。

## 设置页

面板在 设置 → 内置插件 → 注入调优。

7 张卡片可逐张展开收起，顶部有一键全展开/全折叠，默认全折叠。折叠状态存在浏览器 localStorage，不写进插件配置。折叠时卡片头直接显示「x/y 项启用」或「N 项 · 隐藏 M」这类状态。

| 分组 | 卡片 | 作用 |
| --- | --- | --- |
| 自动精简 | 外部插件注入拦截 | 4 个独立开关：auto-memory 运行时快照、session-kit 任务看板、模型切换提示 |
| 自动精简 | 运行时上下文去重 | 同一条 runtime-context 消息内折叠重复段落 |
| 自动精简 | 技能目录增量下发 | 首次全量，之后只列新增/变更条目 |
| 自动精简 | 项目指令延迟注入 | 只留前 2 节，其余折叠为读取指针 |
| 注入名单 | 工具注入名单 | 逐条停用工具；含说明精简与参数 schema 裁剪 |
| 注入名单 | 技能注入名单 | 逐条四选一：激活 / 全隐藏 / 只留名字 / 名字+摘要 |
| — | 注入源管理 | 具名注入项排序、编辑、隐藏、恢复默认（即时保存） |

## 功能

### 自动精简

**运行时上下文去重**（`dedupeRuntimeContext`）。只处理同一条 `runtime-context` 消息内部：按空行分段，把与前面某段逐字相同、且长度 ≥ 400 字符的整段替换成一行指针。保留首次出现的完整内容，任何解析异常都返回原文。不做跨消息 diff——上游 `RuntimeContextProjection.project()` 在文本未变时根本不产生新消息，历史里拿不到「前一条完整版」。

**技能目录增量下发**（`incrementalSkillCatalog`）。首次照旧发完整目录；之后只列出新增或描述变化的条目，并注明「其余 N 项未变」。只改 `content[0].text`，**保留 `source.entries`**——上游用它对目录算 digest，丢掉会被判成外来消息而每轮重发全量。`skillCatalogKeepDescription` 控制增量条目是否保留描述正文。

**项目指令延迟注入**（`deferredAgentInstructions`）。按 `## ` 顶层标题切分 baseline，保留前 2 节，其余折叠成一条显式指针，附原文文件路径（从 `Instructions from:` 行提取）与「用 read 工具读取对应行范围」的建议。`<system-reminder>` 开闭标签与 intro 段保留。

**外部插件注入拦截**（3 个开关）。

- `suppressAutoMemoryRuntimeContext`（默认开）：在 `system-prompt/assemble` 阶段过滤名字含 `auto-memory` 的 context。只去掉这条注入，写盘、工具、配置不受影响。
- `suppressSessionKitTasks`（默认开）：在 `agent/pre-step` 结果里剔除 `source.kind === 'dsh-session-kit-tasks'` 的消息。`task_list` / `task_inject` 工具照常可用。
- `suppressModelSelectionNotice`（默认关）：拦截内核在会话中途换模型时追加的 `[model changed: …]`（`source.kind === 'model-selection'` 且 `form === 'notice'`）。除 `pre-step` 过滤外，还包装了会话实例的两处：`append` 让新提示不落盘（Web 界面直接由事件流渲染，不走请求派生），`deriveMessages` 让升级前已落盘的旧提示不再随请求重发。会话日志本身不改写。

### 工具注入名单

逐条停用工具：被停用的工具整份 schema 不进请求。按注册来源分框列出，来源按「运行时捕获 → 落盘学习 → 内置对照表 → 未识别」四级解析，并在条目上标注依据。取消勾选即隐藏，改动即时生效。

底层对每个 agent 各自调用一次 `tools.restrict({ deny })`：`restrict` 要求 agent 作用域（在 `agent.ctx.tools` 上调用）。宿主 0.3.0 起 `deny` 接受任意名字（含尚未注册的工具），不再需要取交集；唯独保留的 `run_code` 是宿主级 PTC 入口，禁止下发。名单变化时先撤旧层再装新层。限制只作用于继承来的工具，agent 自己注册的工具不受影响。

**说明精简**（`slim`，默认关）。按关键词加权裁剪工具说明：硬纪律句（必须/禁止/拒绝）优先保留，其余装入预算（默认 320 字符，可配 80–4000）。只改工具级 `description`，`parameters` 不动。

**参数 schema 裁剪**（`paramSlim`，默认关）。纯机械规则，不调用任何模型：逐层删除字段说明、`title`、`default`、`examples`、`pattern`、`format`、长度/数值范围等注解，只留结构——字段名、`type`、`required`、`enum`、`const`、`additionalProperties`、`items`、`$ref`/`$defs` 全部保留；字段层级到第三层及更深才折叠成 `{"type": …}`（数组另补合法 `items`）。数组元素对象与 map 的值类型算同一层，`todos: [{content, status}]`、`workflow.phases[].title` 这类字段名不会丢。每步按当前工具表现算、不落盘清单，后来新装插件注册的工具自动纳入，新增工具零维护。

`exempt` 对两个裁剪开关同时生效，勾选后该工具保留完整说明与完整参数。参数语义主要靠字段说明的工具（如 `memory_note` 的 `kind`/`content`）建议豁免。

裁剪的挂载点是**请求头工具表的唯一出口**，随宿主版本自适应：0.3.0 起钩 `systemPrompt.assemble()` 返回值的 `tools`（provider 快照在此离开内核，agent-loop 直接把它塞进请求头）；旧宿主退回 `selectExecutor().describe()` → `definitions()` → `schemaOf()`。不钩 `tools.getAll()`：它同时是 `ToolStep.capture()` 的来源，而 `declares()` 用对象身份判定，返回副本会让本步所有工具被判成「未声明」；它也是界面/内核的高频读点，在那里扫正文会把事件循环占满（0.7.2 / 0.7.7 两次事故都是这条路径）。精简结果按「工具名 + 原文 + 预算」做内容级缓存，描述或预算变化自动失效。

### 技能注入名单

与工具门对偶，但每条技能是一个四选一下拉菜单，不采用勾选：

| 档位 | 目录里的形态 | 约省 | 模型能否发现 / 加载 |
| --- | --- | --- | --- |
| 激活 | 原样下发，完整描述 | 0% | 正常看到、正常加载 |
| `hide` | 整条移除 | 100% | 看不到名字，也无法用 `skill` 工具加载 |
| `name` | 只留 `- \`name\`: `，描述清空 | 91% | 能看到名字，可用 `skill` 工具加载正文 |
| `headline` | 名字 + 描述前 N 字（默认 60，可配 10–500） | 75% | 保留功能摘要，判别力最好 |

实现是包装 `SkillRegistry.prototype.snapshot` 的投影层，只过滤带 agent scope 的查询：模型目录与 `skill` 工具都带 scope，设置页与技能管理器不带，因此仍能看到全部并随时恢复。过滤后的 entries 参与上游 digest 计算，名单不变时不会每轮重发。用户显式输入 `/技能名` 走 `skills.get()`，属于人直接点名，故意不拦。

旧版配置自动迁移：读到 `version: 1` 的 `deny` + 全局 `mode` 时，按当时 mode 展开成逐条规则，升级后行为一致。

工具栏还有「一键清理全隐藏」：列出所有 `hide` 档技能，并在面板顶部区分「可删文件技能」与「bundled/运行时技能」。可删项默认全勾选，可先勾掉不清理的；点「确认清理已勾选的可删技能」再弹一次二次确认，确认后把这些技能**移到 Windows 回收站**（可还原）并删掉对应规则。bundled 行会明确说明源不能删除，但「全隐藏」已经把它从模型技能目录移除、约 0 上下文成本，保持隐藏即可；右侧 tok 是隐藏前估算。只有文件系统技能且路径在 `…/.dsh/skills/…` 或 `…/.agents/skills/…` 下才可清理，插件自带 / 运行时注册 / 路径不在技能根目录的条目置灰不可勾；删除前还会核对 `SKILL.md` frontmatter 的 `name` 与技能名一致。

### 注入源管理

只处理具名注入项（`systemPrompt.section()` / `context()` 注册、带稳定 name）。可拖动排序、展开看全文、直接编辑覆盖文本、恢复默认、取消勾选完全不注入。**改动即时保存**（调序/勾选立刻提交，文本编辑在失焦时提交），没有保存按钮，下一轮生效；「实时检测」会调用一次 `systemPrompt.assemble()` 触发真实装配来刷新清单，不必另开会话。事件驱动的条件注入（soft-cut 锚点等）不在范围内。

## 落盘位置

全部在 `~/.dsh/injection-tune/`，可选整体备份/删除；删除即回到出厂状态。

| 文件 | 内容 |
| --- | --- |
| `tool-gate.json` | `{ version, enabled, deny, slim, exempt, budget, paramSlim, updatedAt }` |
| `tool-sources.json` | 运行时捕获的工具 → 注册包归属，跨重启复用 |
| `skill-gate.json` | `{ version: 2, enabled, rules, headlineChars, updatedAt }` |
| `inject-order.json` | `{ table, overrides, hidden, originals, sections, contexts }` |

设置路由：`/plugins/injection-tune/tool-gate`（GET 快照；POST 更新或 `{ preview }` 预览）、`/plugins/injection-tune/skill-gate`、`/plugins/injection-tune/inject-order`（POST `{ action: 'refresh' }` 触发实时检测）。

## 配置

配置键、默认值与 volatile 语义见 `lib/config.js`。所有字段标了 `.volatile()`，设置页改开关下一轮即生效，无需重挂插件。

| 键 | 默认 | 作用 |
| --- | --- | --- |
| `dedupeRuntimeContext` | `false` | 运行时上下文去重 |
| `incrementalSkillCatalog` | `false` | 技能目录增量下发 |
| `skillCatalogKeepDescription` | `true` | 增量条目保留描述正文 |
| `deferredAgentInstructions` | `false` | 项目指令延迟注入 |
| `suppressAutoMemoryRuntimeContext` | `true` | 过滤 auto-memory 运行时快照 |
| `suppressSessionKitTasks` | `true` | 过滤 session-kit 任务看板 |
| `suppressModelSelectionNotice` | `false` | 拦截模型切换提示 |

两扇门的开关、名单、预算不占配置键，存在上面的 JSON 里。任一依赖服务缺失时只跳过对应特性，其余照常（fail-open）；单个特性抛错只记录并跳过。

## 实测

口径为真实会话落盘的 `request/header`，74 个可见工具：

| 指标 | 裁剪关闭 | 说明精简 + 参数裁剪 |
| --- | --- | --- |
| 工具表字符数 | 89,673 | 35,715（-60.2%） |
| `description` 注解 | 408 | 79 |
| 带参数说明的工具 | 71 | 5 |
| `$schema` / `default` | 33 / 11 | 0 / 0 |

剩余 5 个「带参数说明」是字段名本身就叫 `description` 的结构键。单独看参数部分（另一组 73 工具样本）：55,545 → 18,347 字符（-67.0%），字段名丢失 0。

## 安装

```bash
dsh plugin --profile web install github:JiewiW/dsh-injection-tune#v0.7.7
```

## 测试

```bash
node --test
```

## 版本

当前 **0.7.8**。完整变更见 [CHANGELOG](CHANGELOG.md) 与 [Releases](https://github.com/JiewiW/dsh-injection-tune/releases)。

- **0.7.8**：修复投影钩子挂在 `tools.getAll()` 上的致命回归——`ToolStep.declares()` 用对象身份判定，副本让工具全部判成「未声明」；且 getAll 是高频读点、投影无缓存，CPU 打满后会话发不出消息。钩子改挂 `systemPrompt.assemble()`，精简结果加内容级缓存。
- **0.7.7**：适配 DSH 0.3.0-rc.1 的工具 API——修复工具注入名单误报「不可用」。（其投影钩子迁移方案已在 0.7.8 修正。）
- **0.7.3**：把说明精简与参数裁剪从 `tools.definitions()` 移到 `tools.selectExecutor().describe()`。前者是界面高频轮询路径，每次刷新全量重算 73 个工具，会把事件循环占满，导致 web 端会话加载不出、工作区点不动。
- **0.7.2**：不可用，改动踩到了上述高频路径，请勿安装。
- **0.7.1**：按宿主可用性钩 `schemaOf` / `schemas()`。注意 `schemas()` 只服务界面自省与 PTC 函数签名，不在请求头链路上，因此该版本在 `dsh-tools@0.2.2-rc.5` 上裁剪并不生效。
- **0.7.0**：新增参数 schema 裁剪（纯机械、零模型调用）。
- **0.6.x**：模型切换提示拦截（0.6.3 修复开关失效）；技能隐藏改为逐条三档并从 v1 自动迁移（0.6.0）；注入源管理（0.6.2）；移除 ACP 段抑制（0.6.4，替换桩文本会让压缩写法指导落空）；清理已卸载插件的幽灵条目（0.6.5）。
