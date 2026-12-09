# 变更记录

本文件记录 dsh-injection-tune 的版本变更。历史版本（0.6.0 及以前）的详细说明见仓库提交记录与 [Releases](https://github.com/JiewiW/dsh-injection-tune/releases)。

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

- **删除 `suppressACPSection` 开关（整个功能下线）**。这个开关不是设计意图的一部分：它把 `name === 'billion-context'` 的 system-prompt section **整体替换**成一段硬编码的 `MINIMAL_ACP_STUB`，原文不留。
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
