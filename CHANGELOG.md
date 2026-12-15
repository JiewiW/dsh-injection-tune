# 变更记录

本文件记录 dsh-injection-tune 的版本变更。历史版本（0.6.0 及以前）的详细说明见仓库提交记录与 [Releases](https://github.com/JiewiW/dsh-injection-tune/releases)。

## 0.7.8

### 修复

- **开启「精简模式 / 参数裁剪」会让整个会话卡死、发不出消息**（0.7.7 回归）。根因是投影钩子挂在 `tools.getAll()` 上：
  - `ToolStep.capture()` 就是 `resolveToolList(tools.getAll(agent))`，而 `ToolStep.declares(entry)` 用**对象身份**判定（`entries.get(name) === entry`）。0.7.7 在 getAll 出口返回 `{...definition}` 副本，执行期从 root 解析出的原对象永远判定成「本步没声明」，工具一调用就是 `UNKNOWN_TOOL`。
  - getAll 同时是内核解析与界面轮询的读点，每次都要对 73 个工具（含 chrome-devtools 一族超长说明）重跑切句 + 23 条词典打分且**无缓存**。CPU profile 采样 100% 落在 `slimSplitSentences` / `slimScoreSentence`，事件循环被占满，`turn/start` 连落盘机会都没有，表现为「正在发送消息」永久卡住。
- **投影钩子改挂到 `systemPrompt.assemble()`**。0.3.0 起 provider 产出的 `{name, description, parameters}` 快照只经 `assemble()` 返回值的 `tools` 字段离开内核（agent-loop 直接 `buildRequest(config, call, assembly.tools)`），既在热路径之外，也没有任何身份/回溯契约——这是唯一正确的裁剪点。`getAll()` 恢复原对象直通（新增回归用例断言）。
- **精简结果加内容级缓存**：按「工具名 + 原始 description 文本 + 预算」校验，命中即复用。宿主每步都会重新克隆 schema，无法按对象身份建键，字符串比较是逐字节短路，成本远低于重算；描述变化（插件升级 / 换注册者）或预算变化都会自然失效。参数裁剪不缓存（线性重建且有界）。
- 工具门 inject 依赖增加 `systemPrompt`（缺它只是不初始化门，其余注入精简特性照常工作）；钩不到出口时的告警文案同步改为 `systemPrompt.assemble()/definitions()/schemaOf()`。
- 测试夹具改为与真宿主同形（`systemPrompt.assemble()` 走原型方法），全量单测 **87/87 通过**，其中新增：getAll 身份直通回归、缓存按描述/预算失效。

## 0.7.7

### 修复

- **工具注入名单在 DSH 0.3.0-rc.1 上显示「不可用 / host exposes no tools service」**。宿主 `ctx.tools` 删掉了 `view()`，改提供 `getAll(scope?)` / `restrict()`；插件仍以 `typeof tools.view === 'function'` 判定服务存在，于是把正常宿主误判为「无工具服务」，整扇门降级成空壳。现在服务探测改为 `getAll` / `view` 二选一（保留旧宿主兼容）。
  - 工具清单采集（`collectTools`）与单工具预览（`preview`）改用 `getAll(scope)` 返回的定义数组，不再读 `view().visible` / `view().restrictableNames`。
  - `restrict({deny})` 适配 0.3.0 契约：`deny` 接受任意名字，去掉旧的 restrictableNames 交集过滤；仅过滤宿主保留的 `run_code`（PTC 入口，禁止命名）。
- **说明精简 / 参数裁剪在 0.3.0 上静默失效**。0.3.0 的工具 schema 由 `systemPrompt.tools` provider 在 ToolsService 构造时注册、每次 assembly 经 `getAll()` 取定义再 `projectToolSchema`；旧的 `selectExecutor().describe()` / `definitions()` / `schemaOf()` 钩子全部不存在，且晚包裹 `tools()` 拦不住已注册的 provider。现在把投影钩子移到 `getAll()`（所有出口的最内层读取点），插件自身读清单用 `rawGetAll` 绕过包装，保证「原文对照」与体积统计仍取原始定义；旧宿主钩子链保留为回退。
- 更新工具门 README 描述与测试夹具到新 API 契约；全量工具门单测 **25/25 通过**，隔离实例（3099）页面端验证：面板渲染 39 项、toggle 即时生效、无控制台报错、combo 三片 `node --check` 通过。

## 0.7.6

### 修复

- **工具来源标识随插件更名同步**：`compress` / `decompress` / `search_context` 三个压块工具及 `acp_` 前缀的来源由旧名 `billion-context-dsh` 改为 `dsh-proactive-compaction`。此前已安装实例仍把这三个工具标为旧插件，清理面板的来源显示与按来源过滤会出错；本次修复运行时标识。
- 同步更新配置源码注释与变更记录中的旧名引用。

## 0.7.5

### 修复

- **清理面板文案会误导用户**：现在明确区分「可删文件技能」与「bundled/运行时技能」。bundled 行直接说明源不能删除、保持「全隐藏」后约 0 上下文成本；右侧 tok 标注为隐藏前估算。
- 清理面板新增汇总：`共 N 项全隐藏 / 其中可删 M 项 / 当前勾选 P / 不可删且已隐藏 K 项`；主按钮从「确认清理（n）」改为「确认清理已勾选的 n 个可删技能」，避免把 bundled 行误认为会影响删除数量。
- 「一键清理全隐藏」主按钮的 hover 提示也同步说明总隐藏数与可删数。

## 0.7.4

### 新增

- **技能注入名单：一键清理「全隐藏」技能**。工具栏新增「一键清理全隐藏」按钮，点开后在设置页列出所有档位为「全隐藏」的技能：每条一个复选框、默认全勾选，可以先逐条勾掉这次不想清理的。
  - 点「确认清理」会弹二次确认，确认后把勾选的技能**移到 Windows 回收站**（可从回收站还原），并同时删掉它们的名单规则，不留残留条目。
  - 只清理文件系统技能，且要求路径落在 `…/.dsh/skills/…` 或 `…/.agents/skills/…` 下。随插件安装的（bundled / 运行时注册）以及不在技能根目录内的条目一律置灰不可勾，避免误删插件文件。
  - 删除前再核对一次 SKILL.md frontmatter 的 `name` 是否与技能名一致，防止同名或已改名的目录被误删。

### 变更

- **注入源管理改为即时保存**：拖动/上下移调序、勾选启用、编辑文本（失焦时）、恢复默认都立刻提交，工具栏不再有「保存排序」按钮，状态提示改为「已自动保存」。
  - 文本编辑仍只在失焦时落盘，避免每敲一键发一次请求。
  - 「恢复此条默认」会把排序表一并补发，该条位置不会被打回末尾。

### 验证

- 全量 `node --test`：**85/85 通过**（新增 2 条：可删路径白名单、「清理只处理仍为 hide 且可删的条目」）。
- 真机自测（隔离 HOME）：清理后目录进入回收站（回收站里可见 `zz-purge-selftest`），规则同步移除，再次提交同名返回 `not-hidden`。

## 0.7.3

### 修复

- **0.7.2 把裁剪挂到了错误的热路径上，导致 web 端会话加载不出、工作区点不动**。
  `tools.definitions()` 不只是请求头的上游：界面在工具列表、上下文视图、会话面板里会**高频轮询**它。每次轮询都对全部 73 个工具（其中 49 个是 chrome-devtools 的巨型 schema）重算一遍裁剪，事件循环被占满，后续 HTTP 请求全部排队——页面能返回，但会话/工作区接口 10 秒超时。用 curl 测首页（无页面轮询）时响应只有 102ms，因此极难从服务端日志发现。
  - 现在只钩 `tools.selectExecutor(scope).describe(...)`：header 组装每步只调用一次，是**唯一必须裁剪**的窄出口；`definitions()` / `schemas()` 前端路径完全不碰，零额外开销。
  - `definitions` 分支仅作为宿主没有 `selectExecutor` 时的兜底保留。

### 验证

- 真实会话 `request/header`（74 个可见工具，用户测试会话 `session-e1a177a2`）：
  - 整表 **89,673 → 35,715 字符（-60.2%）**
  - `description` 注解 **408 → 79**；带参数说明的工具 **71 → 5**（剩余是字段名就叫 `description` 的结构键）
  - `$schema` 33 → 0，`default` 11 → 0
- 全量 `node --test`：**83/83 通过**；「钩子自适应」用例新增断言：`definitions()` 必须保持原样，只有 `selectExecutor().describe()` 被改写。

## 0.7.2

### 修复

- **0.7.1 依然没有修好：`schemas()` 不是请求头的出口**。真实链路是
  `agent-loop.preStep → systemPrompt.assemble → tools provider → executor.describe(tools.definitions(scope, toolSet)) → projectToolSchema(definition, false) → header.tools`。
  `schemas()` 只服务界面/检查方，**不在 header 链路上**，所以 0.7.1 的钩子在真实会话里仍然零效果——参数裁剪与描述精简都没进过一次请求头。
  - 现在改为钩 `tools.definitions()`：它是 header、提示词工具说明、`schemas()` 三者的共同上游，一次覆盖。无 `definitions()` 的老宿主才退回 `schemaOf`；两者都没有时按原逻辑告警。
  - 存储里的 definition 不被改写（每次浅拷贝后只替换 `description` / `parameters`），执行回调等字段原样透出，关掉开关下一步即恢复。
- **测试口径修正**：原「钩子自适应」用例把 `schemas()` 当作模型侧真实出口，等于验证了一条与 header 无关的路径——这就是 0.7.0/0.7.1 两次"测试全绿但线上零效果"的根因。现在夹具补上 `definitions()`，并新增 `describe(definitions())` 的 header 链路断言。

### 验证

- 真实会话 `request/header` 复核（73 个可见工具）：修复前 7 条 header 全是 `chars=88798~89673`、带 `description` 注解的工具 70~71 个；修复后应为参数注解 0、整表体积显著下降。
- 全量 `node --test`：**83/83 通过**。

## 0.7.1

### 修复

- **工具表的投影钩子在新宿主上失效（说明精简与参数裁剪都不生效，界面却一切正常）**。插件一直包裹 `tools.schemaOf`；宿主 `@deepseek-ai/dsh-tools` 升到 0.2.2-rc.5 后**删掉了 `schemaOf`**，模型侧的投影改成 `schemas(scope, toolSet)` 内部直接 `definitions(...).map(d => projectToolSchema(d, true))`。旧代码在 `typeof prototype.schemaOf !== 'function'` 时直接 return，于是整条精简链路静默变成空操作 —— 这既让 0.7.0 的参数裁剪"上线即无效"，也让更早的说明精简在当前宿主上早已失效。
  - 现在按可用性自适应：有 `schemaOf`（≤0.2.0-rc.2，`schemas`/`wireSchemas`/`sdkSchemas` 都经它出栈）就钩它；没有就钩 `schemas()`（≥0.2.2-rc.5）。两个都没有时**打一条 warn**（`tools service 既无 schemas() 也无 schemaOf()…`），不再静默。
  - 用**真实宿主代码**验证：直接 import profile 里 0.2.2-rc.5 的 `projectToolSchema` 拼出同形 Tools 替身，开关前后描述 97→73 字符、参数 198→140 字符，存储定义不被改写，关掉即恢复。

### 测试

- 新增「钩子自适应」用例：只有 `schemas()`、只有 `schemaOf()`、两个都没有（必须告警）三种宿主形态各验一遍；其余投影断言改为走真实出口 `schemas()`。全量 `node --test`：**83/83 通过**。

## 0.7.0

### 新增

- **参数 schema 裁剪（丙档）：纯机械、零 LLM，新增插件工具自动生效**。
  - 动机：工具参数体积里 86% 是**字段级说明**这类注解，而模型正确调用靠的是结构。注解可以按写死的规则删掉，不需要任何模型参与 —— 也就不需要「每加一个插件工具就重跑一次 LLM 精简」这种维护成本。
  - 规则三层，全部确定性：① 删注解/格式类关键字（`description`/`title`/`default`/`examples`/`example`/`deprecated`/`$comment`/`$schema`/`$id`/`pattern`/`minLength`/`maxLength`/`minimum`/`maximum`/`exclusiveMinimum`/`exclusiveMaximum`/`multipleOf`/`format`/`contentMediaType`/`contentEncoding`/`readOnly`/`writeOnly`）；② 保留结构（`properties` 的**键名**一律不动，`type`/`required`/`enum`/`const`/`additionalProperties`/`items`/`oneOf`/`anyOf`/`allOf`/`$ref`/`$defs` 全留，`$defs` 与 `$ref` 必须成对保留否则引用悬空）；③ 有界（**只有字段名层级**算一层：顶层 0、字段 1、字段的字段 2、再下一层 3，第 3 层及更深的节点折叠成 `{type}`，只带 `enum`/`const`/`$ref`；`type:"array"` 的折叠节点**一律补一个合法 `items`** —— tuple / boolean / 嵌套数组 / `$ref` / 没写 items 五种写法都覆盖，因为 provider 对缺 `items` 的 array 直接 400；另有 256 层递归硬上限与 2000 节点输出预算——后者专治「同一子 schema 在多个键上复用」的 DAG 输入（逐路径展开是指数级，实测 14 层复用就会产出 1.2MB；真实 JSON 定义没有这种形状，但契约是「绝不弄坏工具表」，所以上闸）。
  - 两处刻意放宽：`items` 与 `additionalProperties` **不加深字段层级**；折叠阈值取 3 而不是 2。
    - 若按「每层子 schema 都 +1」在 2 层折叠，`todos: {type:'array', items:{type:'object', properties:{content,status}}}` 会被折成 `{type:'array', items:{type:'object'}}` —— 字段名整块消失，模型只能靠猜构造调用（实测真实 73 个工具里会丢掉 8 个工具、24 个字段名，涉及 `ask_user_question`/`todo_write`/`present`/`compress` 等）。
    - 若阈值仍取 2，`workflow.phases[].title`、`ask_user_question.questions[].options[].label` 这类真实存在的第三层字段还会再丢 2 个工具、6 个字段名，而只多省 386 字符（≈96 token）。
    - 最终在真实抓包上：**字段名丢失 0 个工具**，`type:"array"` 缺 `items` 的节点 0 个（原表本身也是 0）。
  - 生效方式：接在 `lib/tool-gate.js` 已有的 `schemaOf` 投影包装里（描述精简之后），**每步请求现算**。因此后来新装插件注册的工具自动落在裁剪范围内，`~/.dsh/injection-tune/` 下不产生任何「工具 → 骨架」清单，也就没有需要重新生成的产物。
  - 三条工程性质（都有用例守着）：确定性（不排序、不带时间戳，同一输入连算两次逐字节相同，否则每步都会打穿缓存前缀）、幂等（`trim(trim(x)) === trim(x)`）、不改入参（结果对象一律新建，`definition.parameters` 一个字节不动，关掉开关下一步即恢复；`enum`/`required` 这类只读数组按引用透出，任何调用方不得就地改写）。
  - 开关：`state.paramSlim`（默认 `false`），与描述精简 `slim` **互不耦合**（可以只开其一）；沿用同一份「豁免」名单——豁免 = 该工具 schema 原样下发。
  - 实测数据来源：真实会话抓包 `request/header`（76 个工具，按落盘 deny 名单排除 3 个后 73 个可见）：参数部分 **55,545 → 18,347 字符（-67.0%）**；工具表按线上整表 JSON 计 **72,370 → 35,172（-51.4%）**；若按「名称 + 原始描述截断 320 + 参数 JSON 长度」逐条求和且不扣每工具 JSON 外壳，则是 69,918 → 32,720（-53.2%）。幂等/确定性/入参不变在 73 个真实 schema 上 0 失败；真实数据里 `$ref` 出现 0 次，`$ref`/`$defs`/循环引用/超长 enum/tuple items 这些路径由合成用例覆盖。
  - 界面：设置页「工具注入名单」卡片新增「参数 schema 裁剪」勾选框与说明；开启后页面多一行「按当前开关实际下发：工具表 ≈N token（不裁剪则是 ≈M；两者都不含已隐藏工具）」；每工具 token 徽标改读 `effectiveTokens`（服务端已把两个开关、豁免与 deny 一起算进 `chars`）。

### 测试

- 新增 11 条：`trimParameterSchema` 的 8 条纯函数用例（结构/数组元素对象不被折掉/折叠后 array 四种 items 写法都合法/键名与关键字同名/`$ref`+`$defs`/超长 enum 原样/幂等·字节稳定·不改入参·循环引用/共享子对象不指数膨胀）与 3 条集成用例（独立开关与投影、后注册工具自动纳入、豁免与 `effectiveTokens`）；`test/client-render.test.mjs` 3 条断言按新增的第三个顶层勾选框更新。全量 `node --test`：**82/82 通过**。

## 0.6.5

### 修复

- **工具门列出已卸载插件的幽灵条目，且刷新也不消失**（用户 2026-12-09 报告）。
  - 现象：`dsh-agent`、`dsh-builtin-browser`、`@linxin666/dsh-client-ui-task-board` 等**已从 profile 卸载**的插件，其工具仍成框显示在「工具注入调优」页；点刷新无效。
  - 根因有两层，都在 `lib/tool-gate.js`：
    1. `collectTools()` 的**第三段兜底**把 `state.deny` 名单本身当事实来源无条件列出。名单是**落盘的配置**，工具卸载后名字仍留在里面，于是每次快照都被「回忆」出来。
    2. `~/.dsh/injection-tune/tool-sources.json`（归属学习表）跨重启保留已卸载插件的包名映射，于是这些幽灵条目还能被归进一个看起来很真实的来源框（`reason: 'learned'`），进一步掩盖了「它已经不存在」这个事实。
  - 为什么刷新没用：刷新只是重读 `snapshot()`，而 snapshot 的兜底逻辑是确定性的——每次都会把同一批残留条目补回来。
  - 修复：新增 `registered` 字段区分两件本质不同的事。前两遍采集（`view().visible` 与内核 `knownNames`/`restrictableNames`）拿到的名字**都来自当前注册表，卸载即消失**，一律 `registered: true`；只有从 `state.deny` 名单里回忆出来的才 `registered: false`，快照层再投影成 `stale: true`。
  - 界面：残留条目整行降透明 + 虚线「已卸载」徽标（`gateStaleTag`），悬停给出说明；分组标题与页面汇总各给出残留计数（`totals.staleCount` / `group.staleCount`），并出现一条提示条与「清理已卸载项」按钮（`POST {pruneStale: true}`）。
  - **刻意不做后台自动清理**：残留条目仍列在界面上，因为用户可能就是故意留着某个暂时没加载的工具；只有显式点击「清理已卸载项」才会把 `registered !== true` 的名字从 deny 名单里删掉，真注册的 deny 项原样保留。

### 测试

- 新增 2 条：`已卸载插件的残留条目被标成 stale，真注册的隐藏工具不标`（断言被 deny 隐藏的 `mystery_tool` 是 `stale: false`、`registered: true`，而 `ghost_agent_tool` 是 `stale: true`、`tokens: 0`）、`pruneStale 只清残留名单项，真注册的 deny 项原样保留`（含幂等性断言）。全量 71 项通过。

## 0.6.4

### 移除

- **删除 `suppressACPSection` 开关（整个功能下线）**。这个开关不是设计意图的一部分：它把 `name === 'dsh-proactive-compaction'` 的 system-prompt section **整体替换**成一段硬编码的 `MINIMAL_ACP_STUB`，原文不留。
  - 后果实测：`compress` 工具描述仅 1884 字符，不含 `HOW TO COMPRESS` / `KEEP VERBATIM` / `DROP` / `PRIORITY` 任何一段；而桩末尾那句「All detail — how to write summaries, tier-2 distill, tier-3 condense — lives in the compress/decompress/acp_status tool descriptions」是**错的**。结果是压缩写法指导两头落空，模型从未收到 `HOW_TO_COMPRESS_RULES`（6247 字符，含「DROP — extract the signal, discard the vessel」与「Consumed exploration … once you have extracted the facts you need」）。
  - 该开关默认 `true` 且标了 `.volatile()`，用户 profile 未显式设置时**默认生效**，因此这是一个静默生效的默认值缺陷，而非可选项。
  - 移除范围：`lib/host.js` 的整块替换逻辑与 `MINIMAL_ACP_STUB`、`lib/config.js` 的 schema 与默认值及 `isAnyEnabled` 联合项、`lib/client.js` 的设置页开关行与中英文案。
  - 影响：外部拦截卡片从 4 项变为 3 项（自动记忆 + 会话清单默认开，模型切换提示默认关）。

### 修复

- **设置页注册测试的格式脆弱性**（`test/client-panel.test.mjs`）。原断言要求源码逐字含 `ctx.slots.inject(
                'settings.section'`，把 `inject(` 与槽位名之间的换行与缩进也绑进了期望值——调用被包成 `var dispose = ctx.slots.inject(` 或任意重排缩进时测试就失败，而注册本身完全正确。改为断言槽位名（`/ctx\.slots\.inject\(\s*['"]settings\.section['"]/`），不再绑定空白字符。

### 测试

- 全量 `node --test`：**69/69 通过**（此前 68/69，唯一的失败即上述格式脆弱性断言）。

## 0.6.3

### 修复

- **「模型切换提示」开关失效：勾选后界面仍显示 `[model changed: …]`**（升级到 dsh 0.2.2-rc.5 后暴露）。
  - 原因：Web GUI 的消息列表**直接由会话事件流渲染**，客户端 bundle 零引用 `deriveMessages`；而 0.6.2 及以前只包装 `session.deriveMessages` 过滤**请求侧**，所以模型看不到这条提示了，界面却照常显示。内核 `dsh-agent-loop` 会把 pre-step 返回的 `decision.messages` 逐条 `session.append("user/message", …)` 落盘，一旦进日志就成了会话的永久组成部分。
  - 修复：新增 `instrumentSessionAppend()` 层，在落盘**之前**吞掉 `source.kind === 'model-selection' && form === 'notice'` 的 `user/message`，界面与请求侧同时干净。内核所有 `user/message` 的 `append` 调用点均不使用返回值，因此被吞时返回 `undefined` 安全；批量形式按成员过滤，全部被吞时返回 `[]`。
  - 与原有 `deriveMessages` 层的分工：新层拦**新产生**的提示不落盘，旧层拦**升级前已落盘**的历史提示不随请求重发，两层互不替代。

### 测试

- 新增 2 项回归用例（`test/host.test.js`）：落盘前吞掉 notice（含批量形式与卸载后恢复透传）、关闭开关时 notice 照常落盘。
- 全量 `node --test`：69/69 通过。

## 0.6.2

- 新增「注入源管理」：可对 system prompt 的具名 section / context 做排序、编辑与隐藏，并配独立设置页（`lib/inject-order.js`）。

## 0.6.1

### 修复

- **工具注入名单卡片头徽标恒显示「隐藏 0」**：设置页「工具注入名单」卡片收起或展开时，右上角状态徽标始终显示 `隐藏 0`，与实际勾选状态不符，让人误以为名单没有生效。
  - 原因是前后端字段名错配：`lib/tool-gate.js` 的 `snapshot()` 只返回 `totals.deniedCount`，而 `lib/client.js` 的 `reportStats()` 读的是 `totals.hiddenCount`（该字段只存在于技能门后端）。读取结果为 `undefined`，被 `|| 0` 兜底成 0。
  - 同一面板正文里的「已隐藏 N 个」读的是 `deniedCount`，一直是对的，因此现象表现为「正文说隐藏了很多、徽标却是 0」。
  - 技能注入名单不受影响，因为 `lib/skill-gate.js` 的 `totals` 同时提供了 `hiddenCount` 与 `deniedCount`。

### 改动

- `lib/client.js` 的 `reportStats()` 改为 `deniedCount ?? hiddenCount ?? 0`：优先读工具门的真实字段名，同时保留技能门的旧字段名作兜底，任一存在即可，避免今后字段改名时徽标再次静默归零。

### 测试

- 新增回归用例（`test/client-panel.test.mjs`）：构造与 `tool-gate.js` 真实快照同形的响应（有 `deniedCount`、无 `hiddenCount`），走完整 `fetch` → `onStats` 链路，断言徽标拿到 41 而非 0。该用例在修复前会失败。
- 全量 `node --test`：62/62 通过。

## 0.6.0

- 技能隐藏改为每条技能独立选档，交互从勾选框改为四选一下拉菜单；配置由 v1 自动迁移到 v2。

## 0.5.0

- 技能隐藏拆成 `hide` / `name` / `headline` 三档（全局统一档位）。

## 0.4.3

- 修复工具注入名单里已停用条目消失的问题。

## 0.4.2

- 新增模型切换提示拦截开关（默认关闭）。
