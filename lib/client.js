/**
 * lib/client.js —— dsh-injection-tune 的浏览器半边：
 * 在设置 → 内置插件 分区注册「注入调优」标签页，提供 6 个可折叠模块：
 *
 *   自动精简   外部插件注入拦截 / 运行时上下文去重 / 技能目录增量下发 / 项目指令延迟注入
 *   注入名单   工具注入名单 / 技能注入名单
 *
 * 界面与注释统一用功能名，不暴露内部代号（历史上代号曾重号且顺序错乱）。
 * 各模块标题、提示、卡片头格式一致，默认全部折叠。
 * 顶部有总折叠开关，逐卡片折叠状态持久化在 localStorage。
 *
 * 模块格式遵循 cordis client bundle 契约：
 *   window.__ModuleLoader__.load({ id, factory: (require) => { ...; return module.exports; } })
 *
 * 依赖（package.json dsh.client.inject 必须声明这些包）：
 *   @deepseek-ai/cordis                     — ctx / Service 基础
 *   @deepseek-ai/dsh-client-ui-settings     — ConfigForms 服务
 *   @deepseek-ai/dsh-client-locale          — ctx.locale
 *   @deepseek-ai/dsh-client-ui-primitives   — SettingsForm / SettingsValueField
 */

window.__ModuleLoader__.load({
  id: 'dsh-injection-tune',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    var react = require('react');
    var primitives = require('@deepseek-ai/dsh-client-ui-primitives');

    // ── 本地化字典 ──────────────────────────────────────────────────────────
    var NS = 'dshInjectionTune';

    var zh = {
      tab: '注入调优',
      title: '注入调优',
      intro: '在系统提示词组装与每轮 pre-step 瀑布里裁剪重复注入。共 6 个模块，点击标题展开，右上角可一键展开或全部折叠。',
      catAutoTitle: '自动精简',
      catAutoHint: '自动改写注入内容，不改变工具与技能的可用性；改动即时生效，无需重启。',
      catListTitle: '注入名单',
      catListHint: '逐条勾选要下发给模型的条目；两扇门默认关闭，启用后按名单生效。',
      foldAll: '全部折叠',
      unfoldAll: '全部展开',
      foldState: '已展开 {n}/{total}',
      badgeOn: '{on}/{total} 项启用',
      badgeGateOff: '名单未启用',
      badgeGateOn: '{count} 项 · 隐藏 {denied}',
      badgeLoading: '读取中…',
      badgeGateFail: '不可用',
      sectionSup: '外部插件注入拦截',
      sectionSupHint: '在系统提示词组装阶段、每轮消息组装后与请求派生历史里，分别剥掉四类自动注入。四项独立开关：前三项默认开启，模型切换提示默认关闭。',
      fieldSupAutoMem: 'auto-memory 运行时快照',
      fieldSupAutoMemHint: '每轮追加约 1-2KB 的 <memory_system> 块；只去掉这条注入，写盘、工具、配置不受影响。',
      fieldSupSessionKit: 'session-kit 任务看板',
      fieldSupSessionKitHint: '每轮追加约 200 字符的未完任务提醒；不再自动注入，但 task_list / task_inject 照常可用。',
      fieldSupModelSel: '模型切换提示（[model changed: …]）',
      fieldSupModelSelHint: '会话中途换模型时，内核会追加一条说明「上面的回复由旧模型生成」的 user 消息。勾选后它不再下发给模型；已落盘的历史记录不改写，但后续请求不再带上它们。',
      sectionDedupe: '运行时上下文去重',
      sectionDedupeHint: '同一条 runtime-context 消息内，把被更长段落完全覆盖的重复段落折叠成指针行（仅折叠 ≥ 400 字符的整块）。',
      fieldDedupe: '启用运行时上下文去重',
      sectionSkill: '技能目录增量下发',
      sectionSkillHint: '首次发完整目录，之后只列新增或变更的条目，并注明「其余 N 项未变」。',
      fieldSkill: '启用增量下发',
      fieldSkillKeepDesc: '保留条目描述正文（关闭则只显示名称）',
      sectionInstr: '项目指令延迟注入',
      sectionInstrHint: 'agent-instructions 里只留前 2 节，其余折叠为显式指针，附源文件路径与 read 工具建议。',
      fieldInstr: '启用延迟注入',

      // 注入源排序（A 层）
      orderListTitle: '注入源管理',
      orderListHint: '实时检测当前具名注入项；可调整顺序、编辑全文、恢复默认，或取消勾选完全不注入。改动即时保存，无需再点保存。仅覆盖 system prompt 段与运行时上下文段。',
      orderHint: '按 systemPrompt.section()/context() 注册的具名注入项。拖动卡片调整下发顺序，改动即时保存，下一轮生效。仅覆盖具名项；soft-cut 锚点等事件驱动注入不在范围内。',
      orderRefresh: '实时检测',
      orderRefreshing: '检测中…',
      orderRefreshHint: '触发一次真实装配以刷新注册清单（无需另开会话）。',
      orderSaved: '已自动保存',
      orderReset: '恢复默认',
      orderSections: '系统提示词段（sections）',
      orderContexts: '运行时上下文（contexts）',
      orderEmpty: '尚未捕获到注入项。点「实时检测」触发一次装配。',
      orderLoading: '读取中…',
      orderUnavailable: '排序不可用：宿主未提供 systemPrompt 或 webServer 服务。',
      orderCaptured: '捕获于 {time}',
      orderUp: '上移',
      orderDown: '下移',
      orderDrag: '拖动排序',
      orderRank: '序 {n}',
      orderSummary: '摘要',
      orderHideHint: '取消勾选即完全不注入这一条',
      orderExpand: '展开查看全文',
      orderCollapse: '折叠',
      orderResetOne: '恢复此条默认',
      orderResetAll: '全部恢复默认',
      orderEdited: '已编辑',
      orderFullText: '完整文本',
      orderEdit: '编辑',
      orderCancelEdit: '取消编辑',
      orderEmptyText: '（空文本）',

      save: '保存',
      saving: '保存中…',
      saveFailed: '保存失败',
      readOnly: '该字段由继承层提供，只读。',
      unavailable: '暂不可用',

      // 工具注入名单
      gateTitle: '工具注入名单',
      gateHint: '逐条停用工具：被停用的工具整份 schema 不进请求（每一轮都省，且不吃缓存）。按注册来源分框，默认全部勾选 = 全部激活，取消勾选即隐藏该工具；改动即时生效，新请求按新名单装配。',
      gateEnable: '启用工具注入名单',
      gateEnableHint: '关闭后名单保留但不生效',
      gateSlim: '精简模式',
      gateSlimHint: '说明按关键词加权裁剪：硬纪律句（必须/禁止/拒绝）优先保留，其余装入预算（parameters 不动）；勾选「豁免」的工具保持完整说明。只影响工具表体积，不影响工具可用性。',
      gateBudget: '精简预算',
      gateBudgetApply: '应用',
      gateBudgetInEffect: '当前预算 {budget} 字符（生效中）',
      gateBudgetPending: '当前预算 {budget} 字符（有未应用的修改：{draft}）',
      gateBudgetOff: '精简模式关闭时预算不生效',
      gateBudgetInvalid: '预算需为 80–4000 的整数',
      gatePrevSlim: '精简预览',
      gatePrevOrig: '原文对照',
      gatePrevLoading: '计算中…',
      gatePrevNotFound: '（读不到该工具的原始描述）',
      gatePrevIneffective: '（豁免中或精简未生效——完整说明原样下发）',
      gateParamSlim: '参数 schema 裁剪',
      gateParamSlimHint: '纯机械删注解：字段说明、默认值、pattern / 长度 / 数值范围 / format 逐层去掉，只留结构（字段名、类型、必填、枚举、子字段）；字段层级到第三层及更深才折叠成 {type}，数组元素对象与 map 值类型算同一层、字段名不丢，数组一律带合法 items。不调用模型、不落盘清单，每一步按当前工具表现算——新装插件的工具自动纳入。参数语义全靠字段说明的工具（如 memory_note）建议勾「豁免」。',
      gateParamSummary: '按当前开关实际下发：工具表 ≈{effective} token（不裁剪则是 ≈{full}；两者都不含已隐藏工具）',
      gateExempt: '豁免',
      gateExemptTitle: '精简模式 / 参数裁剪下保留该工具的完整内容（仅在任一裁剪开关开启且工具未被隐藏时可勾选）',
      gateSummary: '共 {count} 个工具 · 已激活 {active} 个 · 已隐藏 {denied} 个 · 每请求约省 {saved} token（工具表合计 ≈{total}）',
      gateLoading: '正在读取工具表…',
      gateUnavailable: '读不到工具表：宿主未提供 tools 服务，或设置路由未注册。',
      gateRefresh: '刷新',
      gateEmpty: '当前没有任何可见工具。',
      gateSaving: '保存中…',
      gateAgents: '生效范围：{n} 个活动会话',
      gateGroupMeta: '{count} 个工具 · 激活 {active} · 隐藏 {denied} · ≈{tokens} token',
      gateGroupHide: '隐藏本栏所有工具注入',
      gateGroupRestore: '全部激活',
      gateSortLabel: '排序',
      gateSortName: '按名称',
      gateSortState: '按激活情况',
      gateSortAsc: '正序',
      gateSortDesc: '倒序',
      gateExpand: '展开',
      gateCollapse: '折叠',
      gateReason_capture: '来源：运行时捕获',
      gateReason_learned: '来源：历史记录',
      gateReason_table: '来源：内置对照表',
      gateReason_prefix: '来源：名称前缀',
      gateReason_none: '来源未识别',
      gateCritical: '核心',
      gateFuncPrefix: '功能：',
      gateNoSummary: '（该工具没有描述）',
      gateHiddenTag: '已隐藏',
      // 已卸载插件的残留条目：勾选它不省任何 token，界面必须如实标出来。
      gateStaleTag: '已卸载',
      gateStaleNote: '该工具当前不在任何注册表里（插件已卸载或未加载），勾选不产生任何效果，仅保留配置以便恢复。',
      gateStaleSummary: '{n} 项工具来自已卸载的插件（勾选无效），可一键清理其名单配置',
      gatePruneStale: '清理已卸载项',
      gatePruneDone: '已清理 {n} 项',

      // 技能注入名单
      skillGateTitle: '技能注入名单',
      skillGateHint: '逐条为技能选择注入方式。每条技能独立设置：激活（原样进入目录）、全隐藏（不进目录，skill 工具也加载不了，省得最彻底）、只留名字（目录里只留 `- \\`name\\`: `，模型仍能发现并加载正文）、名字+摘要（保留描述前若干字，判别力最好）。按技能来源分框；改动即时生效，下一轮目录按新规则装配。',
      skillGateEnable: '启用技能注入名单',
      skillGateEnableHint: '关闭后规则保留但不生效',
      skillGateModeLabel: '注入方式：',
      skillGateMode_active: '激活',
      skillGateMode_hide: '全隐藏',
      skillGateMode_name: '只留名字',
      skillGateMode_headline: '名字+摘要',
      skillGateModeHint_active: '原样下发：目录里保留完整描述，模型照常看到并可加载。',
      skillGateModeHint_hide: '整条从目录移除：模型看不到名字，也无法用 skill 工具加载。省 100%。',
      skillGateModeHint_name: '目录里只留技能名、描述清空：模型仍能发现它，并可用 skill 工具加载正文。约省 91%。',
      skillGateModeHint_headline: '目录里保留名字 + 描述前 {n} 字：留住功能摘要，砍掉触发词长尾，约省 75%。',
      skillGateHeadlineLabel: '摘要字数：',
      skillGateHeadlineHint: '对「名字+摘要」档的技能生效',
      skillGateGestureNote: '边界：用户显式输入 /技能名 属于直接点名，仍会照常注入该技能正文；本门只控制模型可见的目录与 skill 工具加载。',
      skillGateScopeNote: '清单范围：全局视图 + 各活动会话的技能并集。只注册在会话预设里的技能（例如文件系统技能）需要有活动会话才会列出；已设置的规则始终按名字生效，不受此处是否列出影响。',
      skillGateSummary: '共 {count} 个技能 · 已激活 {active} 个 · 已隐藏 {hidden} 个 · 每请求约省 {saved} token（目录合计 ≈{total}）',
      skillGateLoading: '正在读取技能目录…',
      skillGateUnavailable: '读不到技能目录：宿主未提供 skills 服务，或设置路由未注册。',
      skillGateRefresh: '刷新',
      skillGateEmpty: '当前没有任何可用技能。',
      skillGateSaving: '保存中…',
      skillGateAgents: '生效范围：{n} 个活动会话',
      skillGateGroupMeta: '{count} 个技能 · 激活 {active} · 隐藏 {hidden} · ≈{tokens} token',
      skillGateGroupHide: '本栏全部全隐藏',
      skillGateGroupRestore: '本栏全部激活',
      skillGateGroupMode: '本栏统一设为：',
      skillGateReason_registry: '来源：技能注册表',
      skillGateReason_none: '来源未识别',
      skillGateFuncPrefix: '说明：',
      skillGateProviderPrefix: '提供者：',
      skillGateNoSummary: '（该技能没有描述）',
      skillGateHiddenTag: '已隐藏',
      skillGateModelOnly: '仅用户可调用',
      // 一键清理（全隐藏技能）
      skillGatePurgeOpen: '一键清理全隐藏（{n}）',
      skillGatePurgeOpenTitle: '共 {total} 项全隐藏，其中 {deletable} 项为可删文件技能；其余为随包/运行时技能，保持隐藏即可',
      skillGatePurgeTitle: '清理「全隐藏」技能',
      skillGatePurgeHint: '勾选的技能会被移到 Windows 回收站，可从回收站还原。右侧 tok 是隐藏前估算；「全隐藏」已从模型技能目录移除，隐藏后约 0 上下文成本。随插件安装或运行时提供的 bundled 技能不能删除源，保持「全隐藏」即可。',
      skillGatePurgeEmpty: '当前没有处于「全隐藏」的技能。',
      skillGatePurgeSelectAll: '全选',
      skillGatePurgeSelectNone: '全不选',
      skillGatePurgeExit: '收起',
      skillGatePurgeConfirm: '确认清理已勾选的 {n} 个可删技能',
      skillGatePurgeNothing: '没有勾选任何技能。',
      skillGatePurgeSummary: '共 {total} 项全隐藏：{deletable} 项可删除（当前勾选 {picked}），{blocked} 项为 bundled/不可删且已隐藏（约 0 上下文成本）',
      skillGatePurgeBlocked_external: '随插件安装/运行时提供的 bundled 技能：源不在文件系统，不能删除；“全隐藏”后约 0 上下文成本，保持隐藏即可',
      skillGatePurgeBlocked_unsafe: '路径不在 .dsh/skills 等可清理目录内，不能删除；隐藏后约 0 上下文成本，保持隐藏即可',
      skillGatePurgeTokenBaseline: '≈{n} tok（隐藏前）',
      skillGatePurgeConfirmTitle: '确认清理技能',
      skillGatePurgeConfirmBody: '即将把 {n} 个技能移到回收站：{names}',
      skillGatePurgeConfirmYes: '确认删除',
      skillGatePurgeConfirmNo: '取消',
      skillGatePurgeRunning: '清理中…',
      skillGatePurgeDone: '已把 {n} 个技能移到回收站',
      skillGatePurgeFailed: '{n} 项失败：{names}',
      skillGatePurgeSkipped: '{n} 项跳过：{names}',
    };

    var en = {
      tab: 'Injection Tune',
      title: 'Injection Tune',
      intro: 'Trim repeated injections at system-prompt assembly and in the per-turn pre-step waterfall. Six modules; click a heading to expand, or use the controls above to expand or collapse all.',
      catAutoTitle: 'Automatic trimming',
      catAutoHint: 'Rewrites injected content automatically; tool and skill availability never changes. Changes apply immediately.',
      catListTitle: 'Injection lists',
      catListHint: 'Pick exactly which entries reach the model. Both lists are off by default and take effect once enabled.',
      foldAll: 'Collapse all',
      unfoldAll: 'Expand all',
      foldState: '{n}/{total} expanded',
      badgeOn: '{on}/{total} on',
      badgeGateOff: 'List disabled',
      badgeGateOn: '{count} entries · {denied} hidden',
      badgeLoading: 'Loading…',
      badgeGateFail: 'Unavailable',
      sectionSup: 'External plugin injection blockers',
      sectionSupHint: 'Strip four kinds of auto-injected content at system-prompt assembly, per-turn assembly and request derivation. Four independent toggles: the first three are on by default, the model-switch notice is off.',
      fieldSupAutoMem: 'auto-memory runtime snapshot',
      fieldSupAutoMemHint: 'A ~1-2KB <memory_system> block is appended every turn; only that injection is removed, write-back/tools/config stay intact.',
      fieldSupSessionKit: 'session-kit task board',
      fieldSupSessionKitHint: 'A ~200-char unfinished-task reminder is appended every turn; auto-injection stops, but task_list / task_inject remain usable.',
      fieldSupModelSel: 'Model-switch notice ([model changed: …])',
      fieldSupModelSelHint: 'When you switch models mid-session the kernel appends a user message explaining that earlier replies came from the previous model. Check this to keep it out of every model request; already logged history stays untouched but is no longer replayed.',
      sectionDedupe: 'Runtime-context dedup',
      sectionDedupeHint: 'Collapse paragraphs fully repeated within one runtime-context message into pointer lines (only whole repeats ≥ 400 chars).',
      fieldDedupe: 'Enable runtime-context dedup',
      sectionSkill: 'Incremental skill catalog',
      sectionSkillHint: 'First render sends the full catalog; later renders list only added or changed entries with an "all other N entries unchanged" note.',
      fieldSkill: 'Enable incremental catalog',
      fieldSkillKeepDesc: 'Keep each entry description body (off = name-only)',
      sectionInstr: 'Deferred agent instructions',
      sectionInstrHint: 'Keep only the first 2 sections of agent-instructions inline; the rest collapse into pointer lines with source path + read-tool suggestion.',
      fieldInstr: 'Enable deferred injection',

      // Named injection source ordering (layer A)
      orderListTitle: 'Injection source management',
      orderListHint: 'Detect current named injection entries; reorder, edit full text, reset to default, or uncheck to stop injecting entirely. Every change is saved immediately — no save button. Covers system prompt sections and runtime contexts only.',
      orderHint: 'Named entries registered via systemPrompt.section()/context(). Drag cards to change delivery order; every change is saved immediately and applies next turn. Only named entries are covered; event-driven injections such as soft-cut anchors are out of scope.',
      orderRefresh: 'Detect now',
      orderRefreshing: 'Detecting…',
      orderRefreshHint: 'Trigger one real assembly to refresh the registry list (no extra session needed).',
      orderSaved: 'Auto-saved',
      orderReset: 'Reset to default',
      orderSections: 'System prompt sections',
      orderContexts: 'Runtime contexts',
      orderEmpty: 'No injection entries captured yet. Click "Detect now" to trigger an assembly.',
      orderLoading: 'Loading…',
      orderUnavailable: 'Ordering unavailable: the host does not expose systemPrompt or webServer.',
      orderCaptured: 'Captured at {time}',
      orderUp: 'Move up',
      orderDown: 'Move down',
      orderDrag: 'Drag to reorder',
      orderRank: 'order {n}',
      orderSummary: 'summary',
      orderHideHint: 'Uncheck to stop injecting this entry entirely',
      orderExpand: 'Expand to view full text',
      orderCollapse: 'Collapse',
      orderResetOne: 'Reset this entry to default',
      orderResetAll: 'Reset all to default',
      orderEdited: 'edited',
      orderFullText: 'Full text',
      orderEdit: 'Edit',
      orderCancelEdit: 'Cancel edit',
      orderEmptyText: '(empty text)',

      save: 'Save',
      saving: 'Saving…',
      saveFailed: 'Save failed',
      readOnly: 'Inherited from an upstream layer; read only here.',
      unavailable: 'Unavailable',

      // Tool injection list
      gateTitle: 'Tool injection list',
      gateHint: 'Disable tools one by one: a disabled tool drops its whole schema from the request (saved on every turn, and it is not covered by prompt caching). Grouped by the plugin that registered it. All tools start checked (= active); unchecking hides one. Changes apply immediately.',
      gateEnable: 'Enable the tool injection list',
      gateEnableHint: 'List is kept but inactive while off',
      gateSlim: 'Slim mode',
      gateSlimHint: 'Descriptions are trimmed by keyword weighting: hard-discipline sentences (must/never/refused) are kept first, the rest fit into the budget (parameters untouched); tools checked "Exempt" keep their full description. Shrinks the tool table only, never availability.',
      gateBudget: 'Slim budget',
      gateBudgetApply: 'Apply',
      gateBudgetInEffect: 'Current budget {budget} chars (in effect)',
      gateBudgetPending: 'Current budget {budget} chars (unapplied change: {draft})',
      gateBudgetOff: 'Budget applies only while slim mode is on',
      gateBudgetInvalid: 'Budget must be an integer between 80 and 4000',
      gatePrevSlim: 'Slim preview',
      gatePrevOrig: 'Original',
      gatePrevLoading: 'Computing…',
      gatePrevNotFound: '(original description unavailable)',
      gatePrevIneffective: '(exempt or slim mode off — the full description is sent as-is)',
      gateParamSlim: 'Trim parameter schema',
      gateParamSlimHint: 'Purely mechanical annotation removal: field descriptions, defaults, pattern / length / numeric range / format are stripped at every level; only structure remains (field names, types, required, enum, nested fields). Collapsing starts at field level 3, and array element objects / map value types count as the same level, so field names survive and every array keeps a valid items. No model calls, no stored lists — computed per step, so tools from newly installed plugins are covered automatically. Tools whose meaning lives in field descriptions (memory_note and the like) are better marked "Exempt".',
      gateParamSummary: 'Actually sent with the current switches: tool table ≈{effective} tokens (≈{full} without trimming; hidden tools excluded from both)',
      gateExempt: 'Exempt',
      gateExemptTitle: 'Keep this tool fully intact under slim mode / parameter trimming (clickable only when a trimming switch is on and the tool is not hidden)',
      gateSummary: '{count} tools · {active} active · {denied} hidden · ≈{saved} tokens saved per request (tool table ≈{total})',
      gateLoading: 'Reading the tool table…',
      gateUnavailable: 'Tool table unavailable: the host exposes no tools service, or the settings route is not registered.',
      gateRefresh: 'Refresh',
      gateEmpty: 'No visible tools.',
      gateSaving: 'Saving…',
      gateAgents: 'Applies to: {n} live session(s)',
      gateGroupMeta: '{count} tools · {active} active · {denied} hidden · ≈{tokens} tokens',
      gateGroupHide: 'Hide this group',
      gateGroupRestore: 'Activate all',
      gateSortLabel: 'Sort',
      gateSortName: 'By name',
      gateSortState: 'By state',
      gateSortAsc: 'Ascending',
      gateSortDesc: 'Descending',
      gateExpand: 'Expand',
      gateCollapse: 'Collapse',
      gateReason_capture: 'source: captured at runtime',
      gateReason_learned: 'source: learned',
      gateReason_table: 'source: built-in table',
      gateReason_prefix: 'source: name prefix',
      gateReason_none: 'source unknown',
      gateCritical: 'core',
      gateFuncPrefix: 'Role: ',
      gateNoSummary: '(no description)',
      gateHiddenTag: 'hidden',
      gateStaleTag: 'uninstalled',
      gateStaleNote: 'This tool is no longer in any registry (its plugin was uninstalled or is not loaded). Toggling it has no effect; the entry is kept only so the config can be restored.',
      gateStaleSummary: '{n} tool(s) belong to uninstalled plugins (toggling them does nothing) — clean up their config',
      gatePruneStale: 'Prune uninstalled',
      gatePruneDone: 'Pruned {n}',

      // Skill injection list
      skillGateTitle: 'Skill injection list',
      skillGateHint: 'Pick an injection mode per skill. Each skill is set independently: active (in the catalog as-is), hide entirely (drops out of the catalog and cannot be loaded through the skill tool — saves the most), name only (the catalog keeps `- \\`name\\`: `, so the model can still discover it and load the body), or name + summary (keeps the first N characters of the description — best for judging relevance). Grouped by skill source; changes apply on the next catalog render.',
      skillGateEnable: 'Enable the skill injection list',
      skillGateEnableHint: 'Rules are kept but inactive while off',
      skillGateModeLabel: 'Injection mode: ',
      skillGateMode_active: 'Active',
      skillGateMode_hide: 'Hide entirely',
      skillGateMode_name: 'Name only',
      skillGateMode_headline: 'Name + summary',
      skillGateModeHint_active: 'Shipped as-is: the catalog keeps the full description and the model sees and loads it normally.',
      skillGateModeHint_hide: 'Removed from the catalog entirely: the model cannot see the name and cannot load it with the skill tool. Saves 100%.',
      skillGateModeHint_name: 'The catalog keeps only the name with an empty description: the model can still discover it and load the body with the skill tool. Saves ~91%.',
      skillGateModeHint_headline: 'The catalog keeps the name plus the first {n} characters of the description: the role summary survives, the trigger-word tail does not. Saves ~75%.',
      skillGateHeadlineLabel: 'Summary chars: ',
      skillGateHeadlineHint: 'Applies to skills set to "Name + summary"',
      skillGateGestureNote: 'Boundary: an explicit /skill-name typed by the user still injects that skill body; this gate only controls the model-facing catalog and skill tool loading.',
      skillGateScopeNote: 'List scope: the global view plus skills from all live sessions. Skills registered only in a session preset (for example filesystem skills) appear while a session is active; configured rules always stay in effect even when a skill is not listed here.',
      skillGateSummary: '{count} skills · {active} active · {hidden} hidden · ≈{saved} tokens saved per request (catalog ≈{total})',
      skillGateLoading: 'Reading the skill catalog…',
      skillGateUnavailable: 'Skill catalog unavailable: the host exposes no skills service, or the settings route is not registered.',
      skillGateRefresh: 'Refresh',
      skillGateEmpty: 'No skills available.',
      skillGateSaving: 'Saving…',
      skillGateAgents: 'Applies to: {n} live session(s)',
      skillGateGroupMeta: '{count} skills · {active} active · {hidden} hidden · ≈{tokens} tokens',
      skillGateGroupHide: 'Hide this group entirely',
      skillGateGroupRestore: 'Activate all',
      skillGateGroupMode: 'Set group to: ',
      skillGateReason_registry: 'source: skill registry',
      skillGateReason_none: 'source unknown',
      skillGateFuncPrefix: 'Role: ',
      skillGateProviderPrefix: 'Provider: ',
      skillGateNoSummary: '(no description)',
      skillGateHiddenTag: 'hidden',
      skillGateModelOnly: 'user-only',
      // One-click purge (fully hidden skills)
      skillGatePurgeOpen: 'Clean up hidden skills ({n})',
      skillGatePurgeOpenTitle: '{total} hidden skills: {deletable} are cleanable file skills; the rest are bundled/runtime skills and only need to stay hidden',
      skillGatePurgeTitle: 'Clean up "hide entirely" skills',
      skillGatePurgeHint: 'Checked skills are moved to the Windows Recycle Bin and can be restored. The tok value is the pre-hide estimate; "hide entirely" already removes the skill from the model-visible catalog, so its current context cost is ~0. Bundled/runtime skills cannot be deleted — keep them hidden.',
      skillGatePurgeEmpty: 'No skill is currently set to "hide entirely".',
      skillGatePurgeSelectAll: 'Select all',
      skillGatePurgeSelectNone: 'Select none',
      skillGatePurgeExit: 'Close',
      skillGatePurgeConfirm: 'Delete {n} checked cleanable skill(s)',
      skillGatePurgeNothing: 'No skill is checked.',
      skillGatePurgeSummary: '{total} hidden skills: {deletable} cleanable ({picked} checked), {blocked} bundled/blocked and already hidden (~0 context cost)',
      skillGatePurgeBlocked_external: 'Bundled/runtime skill: source is not a filesystem file and cannot be deleted; "hide entirely" already makes it ~0 context cost, so keep it hidden',
      skillGatePurgeBlocked_unsafe: 'Not inside a cleanable skill root such as .dsh/skills — cannot be deleted; hidden skills cost ~0 context, so keep them hidden',
      skillGatePurgeTokenBaseline: '≈{n} tok (before hide)',
      skillGatePurgeConfirmTitle: 'Confirm skill cleanup',
      skillGatePurgeConfirmBody: 'About to move {n} skill(s) to the Recycle Bin: {names}',
      skillGatePurgeConfirmYes: 'Delete',
      skillGatePurgeConfirmNo: 'Cancel',
      skillGatePurgeRunning: 'Cleaning…',
      skillGatePurgeDone: 'Moved {n} skill(s) to the Recycle Bin',
      skillGatePurgeFailed: '{n} failed: {names}',
      skillGatePurgeSkipped: '{n} skipped: {names}',
    };

    // ── Config namespace ────────────────────────────────────────────────────
    // Host 端 dsh.settings.describe() 会把每个 fiber 的 entry.options.id 作为
    // "ns" 字段返回，这个值就是 bundle id，也就是 npm 包名。
    var PLUGIN_NS = 'dsh-injection-tune';

    // ── 简单内联样式（避免额外 css 依赖） ──────────────────────────────────
    var s = {
      section: { width: '100%', maxWidth: '760px', display: 'flex', flexDirection: 'column', gap: '10px' },
      intro: { margin: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px', lineHeight: '20px' },
      heading: { margin: 0, fontSize: '15px', fontWeight: 600 },
      block: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px' },
      blockTitle: { margin: 0, fontSize: '14px', fontWeight: 600 },
      blockHint: { margin: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: '12px', lineHeight: '18px' },
      actions: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '4px' },
      btn: { border: '1px solid var(--dsw-alias-border-l2)', color: 'var(--dsw-alias-label-primary)', font: 'inherit', cursor: 'pointer', background: 'transparent', borderRadius: '6px', padding: '6px 14px', fontSize: '13px' },
      btnPrimary: { border: '1px solid var(--dsw-alias-state-business-primary)', background: 'var(--dsw-alias-state-business-primary)', color: '#fff', font: 'inherit', cursor: 'pointer', borderRadius: '6px', padding: '6px 14px', fontSize: '13px' },
      btnDisabled: { opacity: 0.5, cursor: 'not-allowed' },
      status: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' },
      error: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-state-error-primary)' },
      unavailableBox: { padding: '20px', color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px', textAlign: 'center', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px' },

      // ── 面板框架：总折叠条 + 分类标题 + 可折叠卡片 ──────────────────────
      // 卡片头自己承担内边距，body 折叠时用 display:none 而不是条件渲染：
      // 两扇门的数据请求与内部折叠状态必须保持挂载，否则每次展开都要重读名单。
      panelBar: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' },
      panelBarText: { flex: 1, minWidth: '260px' },
      panelBarBtns: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
      smallBtn: { border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent', color: 'var(--dsw-alias-label-secondary)', font: 'inherit', fontSize: '11px', lineHeight: '16px', padding: '2px 8px', borderRadius: '5px', cursor: 'pointer' },
      foldCount: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' },
      catHead: { display: 'flex', flexDirection: 'column', gap: '2px', marginTop: '2px', paddingTop: '10px', borderTop: '1px solid var(--dsw-alias-border-l2)' },
      catTitle: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      catHint: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' },
      card: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', padding: '0 14px', display: 'flex', flexDirection: 'column' },
      cardHead: {
        display: 'flex', alignItems: 'center', gap: '8px', width: '100%',
        padding: '9px 10px', margin: '6px 0',
        border: '1px solid var(--dsw-alias-state-business-primary)', borderRadius: '6px',
        background: 'var(--dsw-alias-state-business-primary-bg, rgba(64, 156, 255, 0.10))',
        color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer',
      },
      cardHeadHover: {
        background: 'var(--dsw-alias-state-business-primary-bg-hover, rgba(64, 156, 255, 0.18))',
      },
      cardArrow: {
        fontSize: '13px', fontWeight: 700, lineHeight: '18px', textAlign: 'center',
        color: 'var(--dsw-alias-state-business-primary)',
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-state-business-primary)', borderRadius: '4px',
        width: '20px', height: '20px', flex: '0 0 auto',
      },
      cardTitle: { fontSize: '14px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      cardBadge: { marginLeft: 'auto', fontSize: '11px', color: 'var(--dsw-alias-state-business-primary)', whiteSpace: 'nowrap' },
      cardBadgeMuted: { marginLeft: 'auto', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' },
      cardBody: { display: 'flex', flexDirection: 'column', gap: '10px', padding: '2px 0 14px' },
      cardBodyHidden: { display: 'none' },
      gateEmbedded: { display: 'flex', flexDirection: 'column', gap: '10px' },

      // ── 工具注入名单 ────────────────────────────────────────────────────
      gateSummary: { margin: 0, fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' },
      gateToolbar: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      // 排序条：与刷新按钮同一行，靠右收起。
      sortBar: { display: 'flex', alignItems: 'center', gap: '6px', marginLeft: 'auto', flexWrap: 'wrap' },
      sortLabel: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' },
      segBtn: { border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent', color: 'var(--dsw-alias-label-secondary)', font: 'inherit', fontSize: '11px', lineHeight: '16px', padding: '2px 8px', borderRadius: '5px', cursor: 'pointer' },
      segBtnOn: { border: '1px solid var(--dsw-alias-state-business-primary)', background: 'var(--dsw-alias-state-business-primary)', color: '#fff' },
      // 分框：加深底色 + 亮色边框，与页面底区分开。
      // 底色 = layer-2 再压一层 16% 黑色渐变：这样明暗两种主题下都是"更深"，
      // 不依赖 token 在某个主题里恰好比页面底色暗（token 缺失时也只剩这层淡灰，不会消失）。
      groupBox: {
        background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base, transparent))',
        backgroundImage: 'linear-gradient(rgba(0, 0, 0, 0.16), rgba(0, 0, 0, 0.16))',
        border: '1px solid var(--dsw-alias-state-business-primary)',
        borderRadius: '10px',
        padding: '10px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      },
      groupHead: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      collapseBtn: {
        // 圆角方形底：深色主题下透明按钮几乎看不见，加一层浅底 + 细边框定位点击区。
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: '20px', height: '20px', flex: '0 0 auto',
        borderRadius: '5px',
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l2)',
        color: 'var(--dsw-alias-label-secondary)',
        cursor: 'pointer', font: 'inherit', fontSize: '11px', lineHeight: '1',
        padding: '0', textAlign: 'center',
      },
      groupTitle: { fontSize: '15px', fontWeight: 700, fontFamily: '"Microsoft YaHei", "微软雅黑", "PingFang SC", sans-serif', color: 'var(--dsw-alias-label-primary)' },
      groupMeta: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' },
      linkBtn: { marginLeft: 'auto', border: 'none', background: 'transparent', color: 'var(--dsw-alias-state-business-primary)', cursor: 'pointer', font: 'inherit', fontSize: '11px', padding: 0 },
      toolRow: { display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '4px 0' },
      toolRowHidden: { opacity: 0.55 },
      // 逐技能档位下拉菜单：固定宽度避免长技能名把布局挤歪。
      modeSelect: { flexShrink: 0, width: '96px', marginTop: '1px', fontSize: '11px', padding: '2px 4px', borderRadius: '4px', border: '1px solid var(--dsw-alias-border-secondary)', background: 'var(--dsw-alias-bg-primary)', color: 'var(--dsw-alias-label-primary)', cursor: 'pointer' },
      modeSelectActive: { borderColor: 'var(--dsw-alias-border-secondary)', color: 'var(--dsw-alias-label-secondary)' },
      hiddenTag: { fontSize: '10px', lineHeight: '14px', padding: '0 4px', borderRadius: '3px', border: '1px solid var(--dsw-alias-state-warn-primary)', color: 'var(--dsw-alias-state-warn-primary)', marginLeft: '6px' },
      // 残留条目徽标：用三级灰 + 虚线边，比「已隐藏」更弱 —— 它是「不存在」，不是「被关掉」。
      staleTag: { fontSize: '10px', lineHeight: '14px', padding: '0 4px', borderRadius: '3px', border: '1px dashed var(--dsw-alias-border-l2)', color: 'var(--dsw-alias-label-tertiary)', marginLeft: '6px' },
      // 残留条目整行降透明，但保持可点（用户仍能取消勾选清掉它）。
      toolRowStale: { opacity: 0.55 },
      staleBar: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', margin: '6px 0 0 0', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' },
      toolName: { fontSize: '13px', fontFamily: 'monospace', color: 'var(--dsw-alias-label-primary)' },
      // 功能说明：完整展示，超宽自动换行。nowrap/ellipsis 一律不加，
      // 长英文标识符用 break-word + anywhere 兜住，避免撑破分框。
      toolFunc: {
        fontSize: '10px',
        lineHeight: '15px',
        fontFamily: 'monospace',
        color: 'var(--dsw-alias-label-tertiary)',
        marginTop: '1px',
        whiteSpace: 'normal',
        wordBreak: 'break-word',
        overflowWrap: 'anywhere',
      },
      toolTok: { marginLeft: 'auto', fontSize: '11px', fontFamily: 'monospace', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' },
      badge: { fontSize: '10px', lineHeight: '14px', padding: '0 4px', borderRadius: '3px', border: '1px solid var(--dsw-alias-border-l2)', color: 'var(--dsw-alias-label-tertiary)', marginLeft: '6px' },
      // 预览子栏：展开才渲染、按需请求。浅黄透明底标出「精简后仍保留」的句子。
      subToggle: {
        // 亮色圆角矩形：10px 小蓝字在深色底上太弱，加边框把点击区显出来。
        display: 'inline-flex', alignItems: 'center',
        border: '1px solid var(--dsw-alias-state-business-primary)',
        borderRadius: '4px',
        background: 'transparent',
        color: 'var(--dsw-alias-state-business-primary)',
        cursor: 'pointer', font: 'inherit', fontSize: '10px', lineHeight: '16px',
        padding: '0 6px', marginRight: '6px',
      },
      subToggleDisabled: { borderColor: 'var(--dsw-alias-border-l2)', color: 'var(--dsw-alias-label-tertiary)', cursor: 'not-allowed', opacity: 0.5 },
      subBox: {
        fontSize: '10px', lineHeight: '15px', fontFamily: 'monospace', color: 'var(--dsw-alias-label-secondary)',
        marginTop: '4px', padding: '6px 8px', borderRadius: '4px',
        background: 'var(--dsw-alias-bg-layer-2)', border: '1px solid var(--dsw-alias-border-l2)',
        whiteSpace: 'normal', wordBreak: 'break-word', overflowWrap: 'anywhere',
      },
      hlMark: { background: 'rgba(255, 213, 79, 0.30)', borderRadius: '2px' },
      subNote: { fontSize: '10px', color: 'var(--dsw-alias-label-tertiary)', fontStyle: 'italic' },
      budgetInput: { width: '64px', fontSize: '12px', padding: '1px 4px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '3px', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)' },
      budgetBtn: { fontSize: '11px', padding: '1px 8px', cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '3px', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)' },
      gateEmpty: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', padding: '8px 0' },
      // 技能注入名单：边界说明单独一条浅底提示，避免和开关提示混在一起。
      skillGateNote: {
        fontSize: '11px', lineHeight: '17px', color: 'var(--dsw-alias-label-secondary)',
        background: 'var(--dsw-alias-bg-layer-2)', border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: '5px', padding: '6px 8px', margin: '2px 0 0 0',
      },
      // 注入源排序（A 层）：卡片用左侧色条标排序，拖拽高亮用虚线框。
      orderBar: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
      // 一键清理面板与二次确认弹窗：面板走浅底分框，弹窗覆盖整屏。
      purgePanel: {
        display: 'flex', flexDirection: 'column', gap: '6px',
        padding: '10px 12px', borderRadius: '8px',
        background: 'var(--dsw-alias-bg-layer-2)', border: '1px solid var(--dsw-alias-state-business-primary)',
      },
      purgeHead: { display: 'flex', flexDirection: 'column', gap: '2px' },
      purgeRow: { display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '3px 0' },
      purgeRowBlocked: { opacity: 0.55 },
      modalBackdrop: {
        position: 'fixed', inset: 0, zIndex: 1000,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'rgba(0, 0, 0, 0.45)',
      },
      modalCard: {
        display: 'flex', flexDirection: 'column', gap: '10px',
        width: 'min(520px, calc(100vw - 48px))', boxSizing: 'border-box',
        padding: '16px 18px', borderRadius: '10px',
        background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l2)',
        boxShadow: '0 12px 32px rgba(0, 0, 0, 0.35)',
      },
      modalTitle: { fontSize: '15px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      modalBody: { margin: 0, fontSize: '12px', lineHeight: '19px', color: 'var(--dsw-alias-label-secondary)', wordBreak: 'break-word' },
      modalActions: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px' },
      btnDanger: { border: '1px solid var(--dsw-alias-state-error-primary)', background: 'var(--dsw-alias-state-error-primary)', color: '#fff', font: 'inherit', cursor: 'pointer', borderRadius: '6px', padding: '6px 14px', fontSize: '13px' },      orderCaption: { fontSize: '11px', lineHeight: '17px', color: 'var(--dsw-alias-label-tertiary)', margin: '0 0 2px 0' },
      orderGroupTitle: { fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', margin: '6px 0 2px 0' },
      orderList: { display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '6px' },
      orderRow: {
        display: 'flex', alignItems: 'center', gap: '8px', padding: '5px 8px',
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '5px',
        background: 'var(--dsw-alias-bg-layer-2)', cursor: 'grab', userSelect: 'none',
      },
      orderRowDragging: { borderStyle: 'dashed', opacity: 0.6 },
      orderRowOver: { borderColor: 'var(--dsw-alias-state-business-primary)' },
      orderGrip: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', cursor: 'grab' },
      orderRank: { fontSize: '10px', fontFamily: 'monospace', color: 'var(--dsw-alias-label-tertiary)', minWidth: '34px' },
      orderName: { fontSize: '12px', fontFamily: 'monospace', color: 'var(--dsw-alias-label-primary)', wordBreak: 'break-all' },
      orderSummary: { fontSize: '10px', color: 'var(--dsw-alias-label-tertiary)', marginLeft: 'auto', maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      orderMove: {
        border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', font: 'inherit',
        fontSize: '11px', padding: '1px 6px', borderRadius: '4px',
      },
      orderStatus: { fontSize: '11px', color: 'var(--dsw-alias-state-business-primary)' },
      orderRowWrap: { display: 'flex', flexDirection: 'column', gap: '3px' },
      orderRowHidden: { opacity: 0.45, background: 'var(--dsw-alias-bg-layer-1)' },
      orderCheck: { cursor: 'pointer', flexShrink: 0 },
      orderBadge: {
        fontSize: '9px', padding: '0 4px', borderRadius: '3px',
        border: '1px solid var(--dsw-alias-state-business-primary)',
        color: 'var(--dsw-alias-state-business-primary)', flexShrink: 0,
      },
      orderDetail: {
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '5px',
        background: 'var(--dsw-alias-bg-layer-1)', padding: '6px 8px',
      },
      orderDetailBar: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px', flexWrap: 'wrap' },
      orderPre: {
        margin: 0, maxHeight: '260px', overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
        fontSize: '11px', lineHeight: '1.5', fontFamily: 'monospace', color: 'var(--dsw-alias-label-primary)',
      },
      orderTextarea: {
        width: '100%', minHeight: '120px', maxHeight: '320px', boxSizing: 'border-box',
        fontFamily: 'monospace', fontSize: '11px', lineHeight: '1.5', resize: 'vertical',
        background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)',
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '4px', padding: '6px',
      },
    };

    // ── 折叠状态（纯视图，不进配置、不落服务端） ──────────────────────────
    // true = 展开。默认空对象 = 全部折叠：6 个模块只占 6 行标题，一屏看完。
    // 存 localStorage 而不是 configForms，避免把界面偏好写进插件配置。
    var FOLD_STORAGE_KEY = 'dsh-injection-tune:fold-v1';
    var SECTION_KEYS = ['suppress', 'dedupe', 'skillCatalog', 'instructions', 'toolList', 'skillList', 'orderList'];

    /** 默认全折叠：所有模块初始状态一律 false。 */
    function allFolded() {
      var map = {};
      for (var i = 0; i < SECTION_KEYS.length; i += 1) map[SECTION_KEYS[i]] = false;
      return map;
    }

    /**
     * 读取折叠状态。默认全折叠：只有明确写成 true 的模块才展开，
     * 缺项、旧数据、无 localStorage（node 测试环境）一律按折叠处理。
     */
    function readFoldState() {
      var base = allFolded();
      try {
        if (typeof localStorage === 'undefined') return base;
        var raw = localStorage.getItem(FOLD_STORAGE_KEY);
        var parsed = raw ? JSON.parse(raw) : {};
        if (!parsed || typeof parsed !== 'object') return base;
        for (var i = 0; i < SECTION_KEYS.length; i += 1) {
          base[SECTION_KEYS[i]] = parsed[SECTION_KEYS[i]] === true;
        }
        return base;
      } catch (err) {
        return base;
      }
    }

    /** 写入折叠状态；隐私模式 / 配额满时不影响界面。 */
    function writeFoldState(next) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(FOLD_STORAGE_KEY, JSON.stringify(next));
      } catch (err) { /* 忽略存储不可用 */ }
    }

    // ── 组件：InjectOrderSection（设置页「注入源排序」） ───────────────────
    // 数据经本插件自己的 GET/POST 路由读写；拖拽/上下移调整 rank，保存后下一轮生效。
    var ORDER_API = '/plugins/injection-tune/inject-order';

    function InjectOrderSection(props) {
      var t = props.t;
      var s = props.styles;
      var h = react.createElement;

      var dataPair = react.useState(null);
      var data = dataPair[0];
      var setData = dataPair[1];
      var errPair = react.useState('');
      var err = errPair[0];
      var setErr = errPair[1];
      var busyPair = react.useState(false);
      var busy = busyPair[0];
      var setBusy = busyPair[1];
      var statusPair = react.useState('');
      var status = statusPair[0];
      var setStatus = statusPair[1];
      var aliveRef = react.useRef(true);
      // 草案：{ sections:[name...], contexts:[name...], texts:{name:text}, hidden:{name:bool}, edits:{name:true}, reset:[name] }
      var draftPair = react.useState(null);
      var draft = draftPair[0];
      var setDraft = draftPair[1];
      // 逐行展开 / 编辑态：{ [group:name]: true }
      var expandPair = react.useState({});
      var expanded = expandPair[0];
      var setExpanded = expandPair[1];
      var editPair = react.useState({});
      var editing = editPair[0];
      var setEditing = editPair[1];
      var dragRef = react.useRef(null); // { group, name }

      function namesOf(list) {
        return (list || []).map(function (item) { return item.name; });
      }

      function initialDraft(json) {
        var texts = {};
        var hidden = {};
        var groups = [json.sections, json.contexts];
        for (var g = 0; g < groups.length; g += 1) {
          var list = groups[g] || [];
          for (var i = 0; i < list.length; i += 1) {
            texts[list[i].name] = typeof list[i].text === 'string' ? list[i].text : '';
            hidden[list[i].name] = list[i].hidden === true;
          }
        }
        return {
          sections: namesOf(json.sections), contexts: namesOf(json.contexts),
          texts: texts, hidden: hidden,
        };
      }

      function post(body, done) {
        setBusy(true);
        setStatus('');
        return fetch(ORDER_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
          .then(function (r) { return r.json(); })
          .then(function (json) {
            if (!aliveRef.current) return;
            if (json && json.ok === true) {
              if (done) done(json);
              setErr('');
            } else {
              setErr((json && json.error) || t('saveFailed'));
            }
          })
          .catch(function (e) {
            if (!aliveRef.current) return;
            setErr(String((e && e.message) || e));
          })
          .then(function () { if (aliveRef.current) setBusy(false); });
      }

      function load() {
        setBusy(true);
        return fetch(ORDER_API, { method: 'GET' })
          .then(function (r) { return r.json(); })
          .then(function (json) {
            if (!aliveRef.current) return;
            if (json && json.ok === true) {
              setData(json);
              setDraft(initialDraft(json));
              setExpanded({});
              setEditing({});
              setErr('');
            } else {
              setErr((json && json.error) || t('orderUnavailable'));
            }
          })
          .catch(function (e) {
            if (!aliveRef.current) return;
            setErr(String((e && e.message) || e));
          })
          .then(function () { if (aliveRef.current) setBusy(false); });
      }

      react.useEffect(function () {
        aliveRef.current = true;
        load();
        return function () { aliveRef.current = false; };
      }, []);

      function detect() {
        post({ action: 'refresh' }, function (json) {
          setData(json);
          setDraft(initialDraft(json));
          setExpanded({});
          setEditing({});
          setStatus(t('orderRefreshHint'));
        });
      }

      /** 由草案的顺序构造排序表：两份清单共用一个序号空间，先出现者优先。 */
      function tableOf(d) {
        var table = {};
        var groups = [d.sections, d.contexts];
        for (var g = 0; g < groups.length; g += 1) {
          var list = groups[g] || [];
          for (var i = 0; i < list.length; i += 1) {
            if (table[list[i]] === undefined) table[list[i]] = i;
          }
        }
        return table;
      }

      /**
       * 立即提交一次改动：payload 只带改动的字段（服务端按字段增量合并），
       * 返回后用服务端快照刷新展示数据。这就是「即时保存」——不再有保存按钮。
       */
      function commit(payload, nextDraft) {
        if (nextDraft) setDraft(nextDraft);
        post(payload, function (json) {
          setData(json);
          setStatus(t('orderSaved'));
        });
      }

      function resetAll() {
        post({ resetAll: true }, function (json) {
          setData(json);
          setDraft(initialDraft(json));
          setExpanded({});
          setEditing({});
          setStatus(t('orderSaved'));
        });
      }

      function resetOne(name) {
        if (!data || !draft) return;
        var original = null;
        var all = (data.sections || []).concat(data.contexts || []);
        for (var i = 0; i < all.length; i += 1) {
          if (all[i].name === name) { original = all[i].originalText; break; }
        }
        var texts = Object.assign({}, draft.texts);
        texts[name] = typeof original === 'string' ? original : '';
        var hidden = Object.assign({}, draft.hidden);
        hidden[name] = false;
        var next = Object.assign({}, draft, { texts: texts, hidden: hidden });
        setEditing(function (prev) {
          var p = Object.assign({}, prev);
          delete p[name];
          return p;
        });
        // reset 会清掉该项的覆盖/隐藏/排序，随后补发整张排序表把位置留在原处。
        commit({ reset: [name], table: tableOf(next) }, next);
      }

      function move(group, index, delta) {
        if (!draft) return;
        var list = draft[group].slice();
        var target = index + delta;
        if (target < 0 || target >= list.length) return;
        var tmp = list[index];
        list[index] = list[target];
        list[target] = tmp;
        var patch = {};
        patch[group] = list;
        var next = Object.assign({}, draft, patch);
        commit({ table: tableOf(next) }, next);
      }

      function onDragStart(group, name, event) {
        dragRef.current = { group: group, name: name };
        if (event && event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          try { event.dataTransfer.setData('text/plain', name); } catch (e) { /* 忽略 */ }
        }
      }

      function onDrop(group, targetIndex, event) {
        if (event && event.preventDefault) event.preventDefault();
        var drag = dragRef.current;
        dragRef.current = null;
        if (!drag || drag.group !== group || !draft) return;
        var list = draft[group].slice();
        var from = list.indexOf(drag.name);
        if (from < 0 || from === targetIndex) return;
        list.splice(from, 1);
        list.splice(targetIndex, 0, drag.name);
        var patch = {};
        patch[group] = list;
        var next = Object.assign({}, draft, patch);
        commit({ table: tableOf(next) }, next);
      }

      function toggleExpand(group, name) {
        var key = group + ':' + name;
        setExpanded(function (prev) {
          var next = Object.assign({}, prev);
          next[key] = !next[key];
          return next;
        });
      }

      function toggleEdit(group, name) {
        var key = group + ':' + name;
        setEditing(function (prev) {
          var next = Object.assign({}, prev);
          next[key] = !next[key];
          return next;
        });
      }

      function setHidden(name, value) {
        if (!draft) return;
        var next = Object.assign({}, draft.hidden);
        next[name] = value;
        var hiddenPatch = {};
        hiddenPatch[name] = value;
        commit({ hidden: hiddenPatch }, Object.assign({}, draft, { hidden: next }));
      }

      /** 文本框编辑：只改草稿，失焦时才落盘（避免每敲一键都发请求）。 */
      function setText(name, value) {
        if (!draft) return;
        var texts = Object.assign({}, draft.texts);
        texts[name] = value;
        setDraft(Object.assign({}, draft, { texts: texts }));
        setStatus('');
      }

      /** 失焦提交：内容与注册原文一致时撤销覆盖（服务端 null = 删除该条覆盖）。 */
      function commitText(name) {
        if (!data || !draft) return;
        var text = draft.texts[name];
        if (typeof text !== 'string') return;
        var original = '';
        var all = (data.sections || []).concat(data.contexts || []);
        for (var i = 0; i < all.length; i += 1) {
          if (all[i].name === name) {
            original = typeof all[i].originalText === 'string' ? all[i].originalText : '';
            break;
          }
        }
        var patch = {};
        patch[name] = text === original ? null : text;
        commit({ overrides: patch });
      }

      function renderGroup(group, titleKey, items) {
        var names = draft ? draft[group] : [];
        var byName = {};
        for (var i = 0; i < items.length; i += 1) byName[items[i].name] = items[i];
        var rows = names.map(function (name, index) {
          var item = byName[name] || { name: name, summary: '', text: '', originalText: '', overridden: false, hidden: false };
          var key = group + ':' + name;
          var isOpen = expanded[key] === true;
          var isEdit = editing[key] === true;
          var isHidden = draft.hidden[name] === true;
          var text = draft.texts[name] !== undefined ? draft.texts[name] : (item.text || '');
          return h('div', { key: name, style: s.orderRowWrap },
            h('div', {
              draggable: true,
              onDragStart: function (e) { onDragStart(group, name, e); },
              onDragOver: function (e) { if (e && e.preventDefault) e.preventDefault(); },
              onDrop: function (e) { onDrop(group, index, e); },
              style: isHidden ? Object.assign({}, s.orderRow, s.orderRowHidden) : s.orderRow,
              title: t('orderDrag'),
            },
              h('span', { style: s.orderGrip }, '↕'),
              h('input', {
                type: 'checkbox',
                checked: !isHidden,
                onChange: function (e) { setHidden(name, !e.target.checked); },
                title: t('orderHideHint'),
                style: s.orderCheck,
              }),
              h('span', { style: s.orderRank }, t('orderRank', { n: index + 1 })),
              h('span', { style: s.orderName }, name),
              item.overridden ? h('span', { style: s.orderBadge }, t('orderEdited')) : null,
              h('span', { style: s.orderSummary, title: item.summary || '' }, item.summary || ''),
              h('button', {
                type: 'button', style: s.orderMove, title: isOpen ? t('orderCollapse') : t('orderExpand'),
                onClick: function () { toggleExpand(group, name); },
              }, isOpen ? '▾' : '▸'),
              h('button', {
                type: 'button', style: s.orderMove, title: t('orderUp'),
                onClick: function () { move(group, index, -1); },
              }, '↑'),
              h('button', {
                type: 'button', style: s.orderMove, title: t('orderDown'),
                onClick: function () { move(group, index, 1); },
              }, '↓'),
            ),
            isOpen ? h('div', { style: s.orderDetail },
              h('div', { style: s.orderDetailBar },
                h('span', { style: s.orderCaption }, t('orderFullText')),
                h('button', {
                  type: 'button', style: s.smallBtn,
                  onClick: function () { toggleEdit(group, name); },
                }, isEdit ? t('orderCancelEdit') : t('orderEdit')),
                h('button', {
                  type: 'button', style: s.smallBtn,
                  onClick: function () { resetOne(name); },
                }, t('orderResetOne')),
              ),
              isEdit
                ? h('textarea', {
                    value: text,
                    onChange: function (e) { setText(name, e.target.value); },
                    onBlur: function () { commitText(name); },
                    style: s.orderTextarea,
                    spellCheck: false,
                  })
                : h('pre', { style: s.orderPre }, text || t('orderEmptyText')),
            ) : null,
          );
        });
        return h('div', { key: group },
          h('div', { style: s.orderGroupTitle }, t(titleKey) + '（' + rows.length + '）'),
          rows.length > 0
            ? h('div', { style: s.orderList }, rows)
            : h('div', { style: s.orderEmpty }, t('orderEmpty')),
        );
      }

      if (err && !data) {
        return h('div', null,
          h('p', { style: s.blockHint }, err),
          h('button', { type: 'button', style: s.smallBtn, onClick: load }, t('gateRefresh')),
        );
      }

      var captured = data && data.capturedAt
        ? new Date(data.capturedAt).toLocaleTimeString()
        : '';

      return h('div', null,
        h('p', { style: s.blockHint }, t('orderHint')),
        h('div', { key: 'bar', style: s.orderBar },
          h('button', {
            type: 'button', style: s.smallBtn, disabled: busy,
            onClick: detect, title: t('orderRefreshHint'),
          }, busy ? t('orderRefreshing') : t('orderRefresh')),
          h('button', {
            type: 'button', style: s.smallBtn, disabled: busy || !draft,
            onClick: resetAll,
          }, t('orderResetAll')),
          status ? h('span', { style: s.orderStatus }, status) : null,
          captured ? h('span', { style: s.orderCaption }, t('orderCaptured', { time: captured })) : null,
        ),
        err ? h('p', { style: s.blockHint }, err) : null,
        !data
          ? h('div', { style: s.orderLoading }, t('orderLoading'))
          : h('div', null,
              renderGroup('sections', 'orderSections', data.sections),
              renderGroup('contexts', 'orderContexts', data.contexts),
            ),
      );
    }

    // ── 组件：InjectionTuneTab ────────────────────────────────────────────
    function InjectionTuneTab({ t, scope }) {
      var h = react.createElement;
      // 两个视图 state 必须在任何 early return 之前无条件调用，保证 hook 顺序稳定。
      var openPair = react.useState(readFoldState());
      var openMap = openPair[0];
      var setOpenMap = openPair[1];
      var statsPair = react.useState({ tools: null, skills: null });
      var gateStats = statsPair[0];
      var setGateStats = statsPair[1];

      var snap = scope.getSnapshot();
      var formValue = snap.value ?? {};
      var userValue = snap.user ?? {};

      // 布尔开关：与 config.js 的默认值一致（三项拦截默认开，模型切换提示默认关，其余默认关）。
      var dedupe = typeof formValue.dedupeRuntimeContext === 'boolean' ? formValue.dedupeRuntimeContext : false;
      var incSkill = typeof formValue.incrementalSkillCatalog === 'boolean' ? formValue.incrementalSkillCatalog : false;
      var keepDesc = typeof formValue.skillCatalogKeepDescription === 'boolean' ? formValue.skillCatalogKeepDescription : true;
      var deferInstr = typeof formValue.deferredAgentInstructions === 'boolean' ? formValue.deferredAgentInstructions : false;
      var supAutoMem = typeof formValue.suppressAutoMemoryRuntimeContext === 'boolean' ? formValue.suppressAutoMemoryRuntimeContext : true;
      var supSessionKit = typeof formValue.suppressSessionKitTasks === 'boolean' ? formValue.suppressSessionKitTasks : true;
      var supModelSel = typeof formValue.suppressModelSelectionNotice === 'boolean' ? formValue.suppressModelSelectionNotice : false;

      function toggle(path, current) {
        scope.mutate([{ op: 'set', path: path, value: !current }], snap.revision);
      }

      function renderSwitch(label, hint, path, current, disabled) {
        var isUserOverride = userValue[path[path.length - 1]] !== undefined;
        return h('div', { key: path.join('.'), style: { display: 'flex', alignItems: 'flex-start', gap: '10px' } },
          h('label', {
            style: { cursor: disabled ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'flex-start', gap: '8px', flex: 1 },
          },
            h('input', {
              type: 'checkbox',
              checked: current,
              disabled: disabled,
              onChange: function () { if (!disabled) toggle(path, current); },
              style: { marginTop: '3px', cursor: disabled ? 'not-allowed' : 'pointer' },
            }),
            h('div', null,
              h('div', { style: { fontSize: '13px' } }, label,
                isUserOverride ? h('span', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '12px', marginLeft: '6px' } }, '（已覆盖继承层）') : null,
              ),
              hint ? h('div', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '12px', marginTop: '2px' } }, hint) : null,
            )
          ),
        );
      }

      // ── 总折叠开关 ──────────────────────────────────────────────────────
      function setAll(open) {
        var next = {};
        for (var i = 0; i < SECTION_KEYS.length; i += 1) next[SECTION_KEYS[i]] = open;
        setOpenMap(next);
        writeFoldState(next);
      }

      function toggleSection(key) {
        var next = Object.assign({}, openMap);
        next[key] = next[key] !== true;
        setOpenMap(next);
        writeFoldState(next);
      }

      function openCount() {
        var n = 0;
        for (var i = 0; i < SECTION_KEYS.length; i += 1) {
          if (openMap[SECTION_KEYS[i]] === true) n += 1;
        }
        return n;
      }

      /** 自动精简卡片的状态徽标：x/y 项启用，0 项时用弱化色。 */
      function switchBadge(on, total) {
        return { text: t('badgeOn', { on: on, total: total }), muted: on === 0 };
      }

      /** 名单卡片的状态徽标：门面板异步上报 enabled/count/denied。 */
      function gateBadge(stats) {
        if (!stats) return { text: t('badgeLoading'), muted: true };
        if (stats.error) return { text: t('badgeGateFail'), muted: true };
        if (!stats.enabled) return { text: t('badgeGateOff'), muted: true };
        return { text: t('badgeGateOn', { count: stats.count, denied: stats.denied }), muted: false };
      }

      function onToolsStats(stats) {
        setGateStats(function (prev) { return Object.assign({}, prev, { tools: stats }); });
      }

      function onSkillsStats(stats) {
        setGateStats(function (prev) { return Object.assign({}, prev, { skills: stats }); });
      }

      function renderCategory(titleKey, hintKey) {
        return h('div', { key: titleKey, style: s.catHead },
          h('span', { style: s.catTitle }, t(titleKey)),
          h('span', { style: s.catHint }, t(hintKey)),
        );
      }

      /**
       * 可折叠卡片。折叠时 body 只切 display，不卸载 children：
       * 两扇门的数据与内部分框折叠状态必须跨折叠保留，也避免每次展开重发 GET。
       */
      function renderCard(key, title, badge, children) {
        var isOpen = openMap[key] === true;
        return h('div', { key: key, style: s.card },
          h('button', {
            type: 'button',
            style: s.cardHead,
            title: isOpen ? t('gateCollapse') : t('gateExpand'),
            onClick: function () { toggleSection(key); },
          },
            h('span', { style: s.cardArrow }, isOpen ? '▾' : '▸'),
            h('span', { style: s.cardTitle }, title),
            badge ? h('span', { style: badge.muted ? s.cardBadgeMuted : s.cardBadge }, badge.text) : null,
          ),
          h('div', { style: isOpen ? s.cardBody : s.cardBodyHidden }, children),
        );
      }

      if (snap.status === 'unavailable') {
        return h('div', { style: s.section },
          h('div', { style: s.unavailableBox }, t('unavailable')),
        );
      }

      var subOptDisabled = !incSkill; // skillCatalogKeepDescription 只有增量下发开启时才有意义
      var supOn = [supAutoMem, supSessionKit, supModelSel].filter(function (on) { return on === true; }).length;

      // 顺序：自动精简（默认开、影响面最大的在前）→ 注入名单（默认关、列表最长，放最后）。
      return h('div', { style: s.section },
        h('div', { key: 'bar', style: s.panelBar },
          h('div', { style: s.panelBarText },
            h('p', { style: s.intro }, t('intro')),
          ),
          h('div', { style: s.panelBarBtns },
            h('button', {
              key: 'expand', type: 'button', style: s.smallBtn,
              onClick: function () { setAll(true); },
            }, t('unfoldAll')),
            h('button', {
              key: 'collapse', type: 'button', style: s.smallBtn,
              onClick: function () { setAll(false); },
            }, t('foldAll')),
            h('span', { key: 'count', style: s.foldCount },
              t('foldState', { n: openCount(), total: SECTION_KEYS.length })),
          ),
        ),

        renderCategory('catAutoTitle', 'catAutoHint'),

        renderCard('suppress', t('sectionSup'), switchBadge(supOn, 3), [
          h('p', { key: 'hint', style: s.blockHint }, t('sectionSupHint')),
          renderSwitch(t('fieldSupAutoMem'), t('fieldSupAutoMemHint'), ['suppressAutoMemoryRuntimeContext'], supAutoMem, !snap.writable),
          renderSwitch(t('fieldSupSessionKit'), t('fieldSupSessionKitHint'), ['suppressSessionKitTasks'], supSessionKit, !snap.writable),
          renderSwitch(t('fieldSupModelSel'), t('fieldSupModelSelHint'), ['suppressModelSelectionNotice'], supModelSel, !snap.writable),
        ]),

        renderCard('dedupe', t('sectionDedupe'), switchBadge(dedupe ? 1 : 0, 1), [
          h('p', { key: 'hint', style: s.blockHint }, t('sectionDedupeHint')),
          renderSwitch(t('fieldDedupe'), null, ['dedupeRuntimeContext'], dedupe, !snap.writable),
        ]),

        renderCard('skillCatalog', t('sectionSkill'), switchBadge(incSkill ? 1 : 0, 1), [
          h('p', { key: 'hint', style: s.blockHint }, t('sectionSkillHint')),
          renderSwitch(t('fieldSkill'), null, ['incrementalSkillCatalog'], incSkill, !snap.writable),
          renderSwitch(t('fieldSkillKeepDesc'), null, ['skillCatalogKeepDescription'], keepDesc, subOptDisabled || !snap.writable),
        ]),

        renderCard('instructions', t('sectionInstr'), switchBadge(deferInstr ? 1 : 0, 1), [
          h('p', { key: 'hint', style: s.blockHint }, t('sectionInstrHint')),
          renderSwitch(t('fieldInstr'), null, ['deferredAgentInstructions'], deferInstr, !snap.writable),
        ]),

        renderCategory('catListTitle', 'catListHint'),

        renderCard('toolList', t('gateTitle'), gateBadge(gateStats.tools), [
          react.createElement(ToolGateSection, {
            key: 'tools', t: t, styles: s, embedded: true, onStats: onToolsStats,
          }),
        ]),

        renderCard('skillList', t('skillGateTitle'), gateBadge(gateStats.skills), [
          react.createElement(SkillGateSection, {
            key: 'skills', t: t, styles: s, embedded: true, onStats: onSkillsStats,
          }),
        ]),

        renderCard('orderList', t('orderListTitle'), null, [
          h('p', { key: 'hint', style: s.blockHint }, t('orderListHint')),
          react.createElement(InjectOrderSection, {
            key: 'order', t: t, styles: s,
          }),
        ]),
      );
    }

    // ── 组件：ToolGateSection（设置页「工具注入名单」） ───────────────────
    // 与上面的自动精简开关不同，这里的数据不进 configForms —— 它是「逐工具一行」
    // 的结构化列表，走本插件自己的设置路由（GET 读、POST 写，写完整名单）。
    var GATE_API = '/plugins/injection-tune/tool-gate';

    function ToolGateSection(props) {
      var t = props.t;
      var s = props.styles;
      var h = react.createElement;

      /** 把名单状态上报给外层卡片：折叠时也能显示「N 项 · 隐藏 M」。 */
      function reportStats(json) {
        if (typeof props.onStats !== 'function') return;
        props.onStats({
          enabled: json.enabled === true,
          count: json.totals ? json.totals.count : 0,
          // 工具门后端（tool-gate.js snapshot）只给 deniedCount；hiddenCount 是技能门
          // 的字段名。两个都读，任一存在即可，避免字段改名后徽标静默归零。
          denied: json.totals ? (json.totals.deniedCount ?? json.totals.hiddenCount ?? 0) : 0,
        });
      }

      function reportError() {
        if (typeof props.onStats === 'function') props.onStats({ error: true });
      }

      var dataPair = react.useState(null);
      var data = dataPair[0];
      var setData = dataPair[1];
      var errorPair = react.useState('');
      var error = errorPair[0];
      var setError = errorPair[1];
      var busyPair = react.useState(false);
      var busy = busyPair[0];
      var setBusy = busyPair[1];
      var aliveRef = react.useRef(true);
      // 排序与折叠都是纯视图状态：不进名单、不落盘、不影响不同分框之间的内容。
      var sortPair = react.useState('name'); // 'name' | 'state'
      var sortKey = sortPair[0];
      var setSortKey = sortPair[1];
      var descPair = react.useState(false);
      var descending = descPair[0];
      var setDescending = descPair[1];
      var collapsedPair = react.useState({}); // { [groupKey]: true }
      var collapsed = collapsedPair[0];
      var setCollapsed = collapsedPair[1];

      function request(method, body) {
        var init = { method: method };
        if (body !== undefined) {
          init.headers = { 'Content-Type': 'application/json' };
          init.body = JSON.stringify(body);
        }
        setBusy(true);
        return fetch(GATE_API, init)
          .then(function (response) { return response.json(); })
          .then(function (json) {
            if (!aliveRef.current) return;
            if (json && json.ok === true) {
              var firstLoad = data === null;
              setData(json);
              setError('');
              if (firstLoad && typeof json.budget === 'number') setBudgetDraft(String(json.budget));
              reportStats(json);
              // 预算 / 豁免 / 精简开关变化后，重算展开中的预览（收起的不算）。
              refreshExpandedPreviews(json);
            } else {
              setError((json && json.error) || t('saveFailed'));
              reportError();
            }
          })
          .catch(function (err) {
            if (!aliveRef.current) return;
            setError(String((err && err.message) || err));
            reportError();
          })
          .then(function () { if (aliveRef.current) setBusy(false); });
      }

      react.useEffect(function () {
        aliveRef.current = true;
        request('GET');
        return function () { aliveRef.current = false; };
      }, []);

      /** 名单增删：单纯拼数组，隐藏 = 进 deny。 */
      function withHidden(denyList, names, hidden) {
        var next = denyList.slice();
        for (var i = 0; i < names.length; i += 1) {
          var index = next.indexOf(names[i]);
          if (hidden) {
            if (index < 0) next.push(names[i]);
          } else if (index >= 0) {
            next.splice(index, 1);
          }
        }
        return next;
      }

      function toggleTool(name, hidden) {
        if (!data) return;
        request('POST', { deny: withHidden(data.deny || [], [name], hidden) });
      }

      function toggleGroup(group, hidden) {
        if (!data) return;
        var names = group.tools.map(function (tool) { return tool.name; });
        request('POST', { deny: withHidden(data.deny || [], names, hidden) });
      }

      /** 豁免切换：精简模式下保留该工具的完整 description。 */
      function toggleExempt(name, exempt) {
        if (!data) return;
        request('POST', { exemptToggle: { name: name, exempt: exempt } });
      }

      // ── 预览子栏（按需现算：只在展开状态下才请求服务端） ────────────────
      var expandedPair = react.useState({}); // { [name]: { slim: bool, orig: bool } }
      var expanded = expandedPair[0];
      var setExpanded = expandedPair[1];
      var previewCachePair = react.useState({}); // { [name]: { key, resp } }
      var previewCache = previewCachePair[0];
      var setPreviewCache = previewCachePair[1];
      var budgetDraftPair = react.useState('');
      var budgetDraft = budgetDraftPair[0];
      var setBudgetDraft = budgetDraftPair[1];
      // 同步 ref：request() 的闭包里要读最新的展开/缓存状态做失效重算。
      var expandedRef = react.useRef({});
      var previewCacheRef = react.useRef({});
      react.useEffect(function () { expandedRef.current = expanded; }, [expanded]);
      react.useEffect(function () { previewCacheRef.current = previewCache; }, [previewCache]);

      /** 预览缓存键：预算 / 精简开关 / 豁免任一变化都要重算。 */
      function previewKeyOf(budgetValue, slimOn, exempt) {
        return [budgetValue, slimOn, exempt].join('|');
      }

      /** 展开/收起一个预览子栏；展开时若缓存缺失或已过期则按需请求。 */
      function togglePreview(name, which, tool) {
        var current = expanded[name] || {};
        var opening = current[which] !== true;
        setExpanded(function (prev) {
          var next = Object.assign({}, prev);
          next[name] = Object.assign({}, prev[name] || {});
          next[name][which] = !(prev[name] && prev[name][which] === true);
          return next;
        });
        if (opening && data) {
          var cached = previewCache[name];
          var wantedKey = previewKeyOf(data.budget, data.slim === true, tool.exempt === true);
          if (!cached || cached.loading || cached.fetchedKey !== wantedKey) {
            fetchPreviewWithKey(name, wantedKey);
          }
        }
      }

      function fetchPreviewWithKey(name, wantedKey) {
        setPreviewCache(function (prev) {
          var next = Object.assign({}, prev);
          next[name] = { loading: true, wantedKey: wantedKey };
          return next;
        });
        var init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ preview: name }) };
        fetch(GATE_API, init)
          .then(function (response) { return response.json(); })
          .then(function (json) {
            if (!aliveRef.current) return;
            setPreviewCache(function (prev) {
              var next = Object.assign({}, prev);
              next[name] = { fetchedKey: wantedKey, resp: json };
              return next;
            });
          })
          .catch(function () {
            if (!aliveRef.current) return;
            setPreviewCache(function (prev) {
              var next = Object.assign({}, prev);
              next[name] = { fetchedKey: wantedKey, resp: { ok: false, error: 'fetch failed' } };
              return next;
            });
          });
      }

      /** 预算 / 豁免变化后重算所有已展开的预览（收起状态的不算，省资源）。 */
      function refreshExpandedPreviews(nextData) {
        var names = Object.keys(expandedRef.current || {});
        for (var i = 0; i < names.length; i += 1) {
          var name = names[i];
          var state = expandedRef.current[name] || {};
          if (state.slim !== true && state.orig !== true) continue;
          var tool = null;
          var groups = (nextData && nextData.groups) || [];
          for (var g = 0; g < groups.length; g += 1) {
            for (var ti = 0; ti < groups[g].tools.length; ti += 1) {
              if (groups[g].tools[ti].name === name) { tool = groups[g].tools[ti]; break; }
            }
            if (tool) break;
          }
          if (!tool) continue;
          var cached = previewCacheRef.current[name];
          var wantedKey = [
            nextData && nextData.budget,
            nextData && nextData.slim === true,
            tool.exempt === true,
          ].join('|');
          if (!cached || cached.loading || cached.fetchedKey !== wantedKey) fetchPreviewWithKey(name, wantedKey);
        }
      }

      /** 应用预算输入。 */
      function applyBudget() {
        if (!data) return;
        var parsed = Number(budgetDraft);
        if (!Number.isFinite(parsed) || String(Math.round(parsed)) !== String(budgetDraft).trim()) {
          setError(t('gateBudgetInvalid'));
          return;
        }
        request('POST', { budget: Math.round(parsed) });
      }

      function renderTool(tool) {
        var hidden = tool.denied === true;
        var slimOn = data !== null && data.slim === true;
        var paramSlimOn = data !== null && data.paramSlim === true;
        // 豁免框只有在「任一裁剪开关开着、工具未被隐藏」时才可交互；隐藏工具名下全部交互框置灰。
        var exemptInteractive = (slimOn || paramSlimOn) && !hidden && !busy;
        // 已卸载插件的残留条目：勾选它不会有任何效果（宿主根本拿不到这个工具），
        // 所以整行降透明 + 标「已卸载」，但仍保持可点 —— 用户要能把它取消勾选清掉。
        var stale = tool.stale === true;
        // token 徽标动态化：按当前开关实际下发的体积（服务端已把豁免算进去了）。
        var shownTokens = (slimOn || paramSlimOn) && tool.effectiveTokens !== undefined
          ? tool.effectiveTokens
          : tool.tokens;
        var rowStyle = Object.assign({}, s.toolRow,
          hidden ? s.toolRowHidden : {},
          stale ? s.toolRowStale : {});
        return h('div', { key: tool.name, style: rowStyle },
          h('input', {
            type: 'checkbox',
            // 勾选 = 激活。取消勾选才把它加进 deny 名单。
            checked: !hidden,
            disabled: busy,
            style: { marginTop: '3px', cursor: busy ? 'not-allowed' : 'pointer' },
            onChange: function (event) { toggleTool(tool.name, !event.target.checked); },
          }),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: s.toolName }, tool.name,
              tool.critical ? h('span', { style: s.badge }, t('gateCritical')) : null,
              stale ? h('span', { style: s.staleTag, title: t('gateStaleNote') }, t('gateStaleTag')) : null,
              hidden ? h('span', { style: s.hiddenTag }, t('gateHiddenTag')) : null,
            ),
            // 与 step-governor 的「源码键」同一种小字：10px、等宽、三级文字色。
            h('div', { style: s.toolFunc }, t('gateFuncPrefix') + (tool.summary || t('gateNoSummary'))),
            renderPreviews(tool),
          ),
          h('label', {
            title: t('gateExemptTitle'),
            style: {
              display: 'flex', alignItems: 'center', gap: '3px', fontSize: '10px', whiteSpace: 'nowrap',
              color: 'var(--dsw-alias-label-tertiary)',
              cursor: exemptInteractive ? 'pointer' : 'not-allowed',
              opacity: exemptInteractive ? 1 : 0.4,
            },
          },
            h('input', {
              type: 'checkbox',
              checked: tool.exempt === true,
              disabled: !exemptInteractive,
              onChange: function (event) { toggleExempt(tool.name, event.target.checked); },
            }),
            t('gateExempt'),
          ),
          h('span', { style: s.toolTok }, '≈' + shownTokens + ' tok'),
        );
      }

      /**
       * 工具行下方的两个预览子栏：精简预览 + 原文对照（保留句浅黄高亮）。
       *
       * 只在展开状态下才渲染内容并按需请求（要求 4：省资源）；精简未开启或
       * 工具被隐藏时开关置灰不可点，已展开的内容如实显示「未生效」。
       */
      function renderPreviews(tool) {
        var hidden = tool.denied === true;
        var slimOn = data !== null && data.slim === true;
        var interactive = slimOn && !hidden;
        var state = expanded[tool.name] || {};
        // 开关本身常驻渲染（否则折叠时连「展开」按钮都没有，永远点不开）；
        // 内容只在展开状态渲染并请求，收起时零开销。
        var cached = previewCache[tool.name];
        var resp = cached && !cached.loading ? cached.resp : null;
        var loading = !resp || cached.loading === true;

        function subToggle(which, labelKey) {
          var open = state[which] === true;
          return h('button', {
            key: which,
            type: 'button',
            style: interactive ? s.subToggle : Object.assign({}, s.subToggle, s.subToggleDisabled),
            disabled: !interactive,
            onClick: function () { if (interactive) togglePreview(tool.name, which, tool); },
          }, (open ? '▾ ' : '▸ ') + t(labelKey));
        }

        var slimText;
        if (loading) slimText = h('div', { style: s.subNote }, t('gatePrevLoading'));
        else if (!resp.ok || resp.found === false) slimText = h('div', { style: s.subNote }, resp.found === false ? t('gatePrevNotFound') : String(resp.error || 'error'));
        else if (resp.exempt === true) slimText = h('div', null, h('span', { style: s.subNote }, t('gatePrevIneffective')), resp.original);
        else slimText = resp.slim;

        function originalWithMarks() {
          if (!resp || !resp.ok || !Array.isArray(resp.parts)) {
            return resp && resp.original ? resp.original : t('gatePrevNotFound');
          }
          if (resp.exempt === true) return resp.original;
          var nodes = [];
          for (var i = 0; i < resp.parts.length; i += 1) {
            var part = resp.parts[i];
            nodes.push(part.kept
              ? h('span', { key: i, style: s.hlMark }, part.text)
              : part.text);
          }
          return nodes;
        }

        return h('div', { style: { marginTop: '2px' } },
          h('div', null, subToggle('slim', 'gatePrevSlim'), subToggle('orig', 'gatePrevOrig')),
          state.slim === true ? h('div', { style: s.subBox }, slimText) : null,
          state.orig === true ? h('div', { style: s.subBox }, originalWithMarks()) : null,
        );
      }

      /**
       * 对**单个分框内**的工具排序。
       *
       * 只在 group.tools 的副本上操作，排序永远不跨框 —— 不同来源的工具在
       * 「名称」「激活情况」两个维度上都可能与别的框交错，一旦跨框排序就会把
       * 归属关系打散。
       *
       * @param {object} group 一个来源分组。
       * @returns {Array<object>} 排好序的工具副本。
       */
      function sortedTools(group) {
        var list = group.tools.slice();
        list.sort(function (a, b) {
          var delta = 0;
          if (sortKey === 'state') {
            delta = (a.denied === true ? 1 : 0) - (b.denied === true ? 1 : 0);
          }
          if (delta === 0) {
            delta = a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
          }
          return descending ? -delta : delta;
        });
        return list;
      }

      function toggleCollapsed(key) {
        var next = Object.assign({}, collapsed);
        if (next[key]) delete next[key];
        else next[key] = true;
        setCollapsed(next);
      }

      function renderGroup(group) {
        var hiddenAll = group.deniedCount >= group.tools.length;
        var activeCount = group.tools.length - group.deniedCount;
        var foldKey = group.label;
        var isCollapsed = collapsed[foldKey] === true;
        var head = h('div', { key: 'head', style: s.groupHead },
          h('button', {
            type: 'button',
            title: isCollapsed ? t('gateExpand') : t('gateCollapse'),
            style: s.collapseBtn,
            onClick: function () { toggleCollapsed(foldKey); },
          }, isCollapsed ? '▸' : '▾'),
          h('span', { style: s.groupTitle, title: group.label }, group.label),
          h('span', { style: s.groupMeta },
            t('gateGroupMeta', { count: group.tools.length, active: activeCount, denied: group.deniedCount, tokens: group.tokens })
              + ' · ' + t('gateReason_' + group.reason),
          ),
          group.staleCount > 0
            ? h('span', { style: s.staleTag, title: t('gateStaleNote') }, t('gateStaleTag') + ' ' + group.staleCount)
            : null,
          h('button', {
            type: 'button',
            style: Object.assign({}, s.linkBtn, busy ? s.btnDisabled : {}),
            disabled: busy,
            onClick: function () { toggleGroup(group, !hiddenAll); },
          }, hiddenAll ? t('gateGroupRestore') : t('gateGroupHide')),
        );
        var rows = isCollapsed ? [] : sortedTools(group).map(renderTool);
        return h('div', { key: group.label + ':' + group.tools.length, style: s.groupBox },
          [head].concat(rows),
        );
      }

      var body;
      if (data === null) {
        body = h('div', { style: s.gateEmpty }, error || (busy ? t('gateLoading') : t('gateUnavailable')));
      } else {
        body = [
          h('label', { key: 'master', style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: busy ? 'not-allowed' : 'pointer' } },
            h('input', {
              type: 'checkbox',
              checked: data.enabled === true,
              disabled: busy,
              onChange: function () { request('POST', { enabled: data.enabled !== true }); },
            }),
            h('span', { style: { fontSize: '13px' } }, t('gateEnable')),
            data.enabled === true
              ? null
              : h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, t('gateEnableHint')),
          ),
          h('label', { key: 'slim', style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px', cursor: busy ? 'not-allowed' : 'pointer' } },
            h('input', {
              type: 'checkbox',
              checked: data.slim === true,
              disabled: busy,
              onChange: function () { request('POST', { slim: data.slim !== true }); },
            }),
            h('span', { style: { fontSize: '13px' } }, t('gateSlim')),
          ),
          data.slim === true
            ? h('p', { key: 'slimHint', style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', margin: '2px 0 0 26px' } }, t('gateSlimHint'))
            : null,
          // 预算行常显：精简关闭时置灰不可编辑，避免「找不到这个设置」。
          h('div', { key: 'budget', style: { display: 'flex', alignItems: 'center', gap: '8px', margin: '4px 0 0 26px', opacity: data.slim === true ? 1 : 0.45 } },
            h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, t('gateBudget')),
            h('input', {
              type: 'number', min: 80, max: 4000, step: 10,
              value: budgetDraft,
              disabled: busy || data.slim !== true,
              style: s.budgetInput,
              onChange: function (event) { setBudgetDraft(event.target.value); },
            }),
            h('button', {
              type: 'button',
              style: Object.assign({}, s.budgetBtn, (busy || data.slim !== true) ? { cursor: 'not-allowed' } : {}),
              disabled: busy || data.slim !== true || String(data.budget) === String(budgetDraft).trim(),
              onClick: applyBudget,
            }, t('gateBudgetApply')),
            h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } },
              data.slim !== true
                ? t('gateBudgetOff')
                : (String(data.budget) === String(budgetDraft).trim()
                  ? t('gateBudgetInEffect', { budget: data.budget })
                  : t('gateBudgetPending', { budget: data.budget, draft: budgetDraft })),
            ),
          ),
          h('label', { key: 'paramSlim', style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px', cursor: busy ? 'not-allowed' : 'pointer' } },
            h('input', {
              type: 'checkbox',
              checked: data.paramSlim === true,
              disabled: busy,
              onChange: function () { request('POST', { paramSlim: data.paramSlim !== true }); },
            }),
            h('span', { style: { fontSize: '13px' } }, t('gateParamSlim')),
          ),
          data.paramSlim === true
            ? h('p', { key: 'paramSlimHint', style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', margin: '2px 0 0 26px' } }, t('gateParamSlimHint'))
            : null,
          h('p', { key: 'summary', style: s.gateSummary }, t('gateSummary', {
            count: data.totals.count,
            active: data.totals.count - data.totals.deniedCount,
            denied: data.totals.deniedCount,
            saved: data.totals.deniedTokens,
            total: data.totals.tokens,
          })),
          // 参数裁剪生效时补一行真实下发体积（含描述精简与豁免的联合效果）。
          data.paramSlim === true
            ? h('p', { key: 'paramSummary', style: s.gateSummary }, t('gateParamSummary', {
              effective: data.totals.effectiveTokens,
              full: data.totals.activeTokens !== undefined ? data.totals.activeTokens : data.totals.tokens,
            }))
            : null,
          // 已卸载插件的残留条目提示条：只在确实存在残留时出现，点一下把它们的
          // 名单配置清掉。清理是显式动作，绝不后台自动做 —— 用户可能故意留着。
          data.totals.staleCount > 0
            ? h('div', { key: 'stale', style: s.staleBar },
              h('span', { style: s.staleTag }, t('gateStaleTag') + ' ' + data.totals.staleCount),
              h('span', null, t('gateStaleSummary', { n: data.totals.staleCount })),
              h('button', {
                type: 'button',
                style: Object.assign({}, s.budgetBtn, busy ? { cursor: 'not-allowed' } : {}),
                disabled: busy,
                onClick: function () { request('POST', { pruneStale: true }); },
              }, t('gatePruneStale')),
            )
            : null,
          error ? h('p', { key: 'err', style: s.error }, error) : null,
          h('div', { key: 'toolbar', style: s.gateToolbar },
            h('button', {
              key: 'refresh',
              type: 'button',
              style: Object.assign({}, s.btn, busy ? s.btnDisabled : {}),
              disabled: busy,
              onClick: function () { request('GET'); },
            }, t('gateRefresh')),
            busy ? h('span', { key: 'busy', style: s.status }, t('gateSaving')) : null,
            h('span', { key: 'agents', style: s.status }, t('gateAgents', { n: data.agents })),
            // 排序：只影响每个分框内部的顺序，不改变分组归属。
            h('div', { key: 'sort', style: s.sortBar },
              h('span', { style: s.sortLabel }, t('gateSortLabel')),
              h('button', {
                type: 'button',
                style: Object.assign({}, s.segBtn, sortKey === 'name' ? s.segBtnOn : {}),
                onClick: function () { setSortKey('name'); },
              }, t('gateSortName')),
              h('button', {
                type: 'button',
                style: Object.assign({}, s.segBtn, sortKey === 'state' ? s.segBtnOn : {}),
                onClick: function () { setSortKey('state'); },
              }, t('gateSortState')),
              h('button', {
                type: 'button',
                style: s.segBtn,
                onClick: function () { setDescending(!descending); },
              }, descending ? t('gateSortDesc') : t('gateSortAsc')),
            ),
          ),
          data.groups.length === 0 ? h('div', { key: 'none', style: s.gateEmpty }, t('gateEmpty')) : null,
        ].concat(data.groups.map(renderGroup));
      }

      return h('div', { style: props.embedded ? s.gateEmbedded : s.block },
        props.embedded ? null : h('h4', { style: s.blockTitle }, t('gateTitle')),
        h('p', { style: s.blockHint }, t('gateHint')),
        body,
      );
    }

    // ── 组件：SkillGateSection（设置页「技能注入名单」） ───────────────────
    // 与工具门同骨架：独立设置路由、勾选=激活、按来源分框、框内排序/折叠、
    // 分框批量隐藏与恢复、实时体积徽标。技能描述由上游统一截到 500 字符，
    // 逐条裁剪属于另一项功能，不在「逐个控制注入」的范围内，故不做精简模式。
    var SKILL_GATE_API = '/plugins/injection-tune/skill-gate';

    function SkillGateSection(props) {
      var t = props.t;
      var s = props.styles;
      var h = react.createElement;

      /** 与工具门同构：把名单状态上报给外层卡片徽标。 */
      function reportStats(json) {
        if (typeof props.onStats !== 'function') return;
        props.onStats({
          enabled: json.enabled === true,
          count: json.totals ? json.totals.count : 0,
          denied: json.totals ? json.totals.deniedCount : 0,
        });
      }

      function reportError() {
        if (typeof props.onStats === 'function') props.onStats({ error: true });
      }

      var dataPair = react.useState(null);
      var data = dataPair[0];
      var setData = dataPair[1];
      var errorPair = react.useState('');
      var error = errorPair[0];
      var setError = errorPair[1];
      var busyPair = react.useState(false);
      var busy = busyPair[0];
      var setBusy = busyPair[1];
      var aliveRef = react.useRef(true);
      // 档位下拉菜单的固定顺序（'active' 单独排在最前，不在此列）。
      var MODE_ORDER = ['hide', 'name', 'headline'];
      // 排序与折叠都是纯视图状态：不进名单、不落盘、不跨分框。
      var sortPair = react.useState('name'); // 'name' | 'state'
      var sortKey = sortPair[0];
      var setSortKey = sortPair[1];
      var descPair = react.useState(false);
      var descending = descPair[0];
      var setDescending = descPair[1];
      var collapsedPair = react.useState({}); // { [groupLabel]: true }
      var collapsed = collapsedPair[0];
      var setCollapsed = collapsedPair[1];
      // 一键清理：面板开合 / 逐条勾选 / 二次确认弹窗 / 结果提示，都是视图状态。
      var purgePair = react.useState({ open: false, pick: {}, confirm: false, note: '' });
      var purge = purgePair[0];
      var setPurge = purgePair[1];

      function request(method, body, done) {
        var init = { method: method };
        if (body !== undefined) {
          init.headers = { 'Content-Type': 'application/json' };
          init.body = JSON.stringify(body);
        }
        setBusy(true);
        return fetch(SKILL_GATE_API, init)
          .then(function (response) { return response.json(); })
          .then(function (json) {
            if (!aliveRef.current) return;
            if (json && json.ok === true) {
              setData(json);
              setError('');
              reportStats(json);
              if (typeof done === 'function') done(json);
            } else {
              setError((json && json.error) || t('saveFailed'));
              reportError();
            }
          })
          .catch(function (err) {
            if (!aliveRef.current) return;
            setError(String((err && err.message) || err));
            reportError();
          })
          .then(function () { if (aliveRef.current) setBusy(false); });
      }

      react.useEffect(function () {
        aliveRef.current = true;
        request('GET');
        return function () { aliveRef.current = false; };
      }, []);

      /** 单条技能改档位：mode 为 null 表示恢复激活（从规则表删除）。 */
      function setSkillMode(name, mode) {
        if (!data) return;
        request('POST', { setMode: { name: name, mode: mode } });
      }

      /** 分框批量设置：整框统一成某个档位（null = 全部恢复激活）。 */
      function setGroupMode(group, mode) {
        if (!data) return;
        var next = Object.assign({}, data.rules || {});
        for (var i = 0; i < group.skills.length; i += 1) {
          var name = group.skills[i].name;
          if (mode === null) delete next[name];
          else next[name] = mode;
        }
        request('POST', { rules: next });
      }

      /** 调整 headline 模式的摘要字数（失焦时提交，避免每敲一键都落盘）。 */
      function commitHeadlineChars(value) {
        if (!data) return;
        var next = parseInt(value, 10);
        if (!isFinite(next) || next === data.headlineChars) return;
        request('POST', { headlineChars: next });
      }

      /** 单个分框内排序：永远不跨框，避免把来源归属打散。 */
      function sortedSkills(group) {
        var list = group.skills.slice();
        list.sort(function (a, b) {
          var delta = 0;
          if (sortKey === 'state') {
            // 按档位排序：激活在前，然后 hide → name → headline。
            var order = { active: 0, hide: 1, name: 2, headline: 3 };
            delta = (order[a.mode || 'active'] || 0) - (order[b.mode || 'active'] || 0);
          }
          if (delta === 0) {
            delta = a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
          }
          return descending ? -delta : delta;
        });
        return list;
      }

      function toggleCollapsed(key) {
        var next = Object.assign({}, collapsed);
        if (next[key]) delete next[key];
        else next[key] = true;
        setCollapsed(next);
      }

      // ── 一键清理：所有档位为「全隐藏」的技能 ──────────────────────────────
      /** 收集当前处于「全隐藏」的技能（带所属分框，用于显示来源）。 */
      function hiddenSkills() {
        var out = [];
        var groups = (data && data.groups) || [];
        for (var g = 0; g < groups.length; g += 1) {
          var list = groups[g].skills || [];
          for (var i = 0; i < list.length; i += 1) {
            if (list[i].mode === 'hide') out.push({ skill: list[i], label: groups[g].label });
          }
        }
        return out;
      }

      /** 已勾选且可清理的技能名。 */
      function pickedNames(state) {
        var current = state || purge;
        var out = [];
        var entries = hiddenSkills();
        for (var i = 0; i < entries.length; i += 1) {
          var skill = entries[i].skill;
          if (skill.deletable === true && current.pick[skill.name] === true) out.push(skill.name);
        }
        return out;
      }

      /** 打开清理面板：默认勾选全部可清理的技能（不可清理的置灰不可勾）。 */
      function openPurge() {
        var pick = {};
        var entries = hiddenSkills();
        for (var i = 0; i < entries.length; i += 1) {
          if (entries[i].skill.deletable === true) pick[entries[i].skill.name] = true;
        }
        setPurge({ open: true, pick: pick, confirm: false, note: '' });
      }

      function closePurge() {
        setPurge({ open: false, pick: {}, confirm: false, note: '' });
      }

      function togglePick(name) {
        var pick = Object.assign({}, purge.pick);
        if (pick[name] === true) delete pick[name];
        else pick[name] = true;
        setPurge(Object.assign({}, purge, { pick: pick }));
      }

      function setAllPicks(value) {
        var pick = {};
        if (value) {
          var entries = hiddenSkills();
          for (var i = 0; i < entries.length; i += 1) {
            if (entries[i].skill.deletable === true) pick[entries[i].skill.name] = true;
          }
        }
        setPurge(Object.assign({}, purge, { pick: pick }));
      }

      /** 二次确认后真正执行：服务端逐个移到回收站，并回报成功 / 失败 / 跳过。 */
      function runPurge() {
        var names = pickedNames();
        if (names.length === 0) {
          setPurge(Object.assign({}, purge, { confirm: false, note: t('skillGatePurgeNothing') }));
          return;
        }
        setPurge(Object.assign({}, purge, { confirm: false }));
        request('POST', { action: 'purgeHidden', names: names }, function (json) {
          var result = (json && json.purge) || {};
          var purged = result.purged || [];
          var failed = result.failed || [];
          var skipped = result.skipped || [];
          var note = t('skillGatePurgeDone', { n: purged.length });
          if (failed.length > 0) {
            note += ' · ' + t('skillGatePurgeFailed', {
              n: failed.length,
              names: failed.map(function (item) { return item.name; }).join('、'),
            });
          }
          if (skipped.length > 0) {
            note += ' · ' + t('skillGatePurgeSkipped', {
              n: skipped.length,
              names: skipped.map(function (item) { return item.name; }).join('、'),
            });
          }
          setPurge({ open: false, pick: {}, confirm: false, note: note });
        });
      }

      /** 清理面板：逐条复选框（默认全勾），不可清理的行置灰并写明原因。 */
      function renderPurgePanel() {
        var entries = hiddenSkills();
        var picked = pickedNames().length;
        var deletableCount = 0;
        var blockedCount = 0;
        for (var e = 0; e < entries.length; e += 1) {
          if (entries[e].skill.deletable === true) deletableCount += 1;
          else blockedCount += 1;
        }
        var rows = entries.map(function (entry) {
          var skill = entry.skill;
          var deletable = skill.deletable === true;
          return h('div', {
            key: 'purge:' + skill.name,
            style: deletable ? s.purgeRow : Object.assign({}, s.purgeRow, s.purgeRowBlocked),
          },
            h('input', {
              type: 'checkbox',
              checked: deletable && purge.pick[skill.name] === true,
              disabled: !deletable || busy,
              onChange: function () { togglePick(skill.name); },
            }),
            h('div', { style: { flex: 1, minWidth: 0 } },
              h('div', { style: s.toolName }, skill.name,
                h('span', { style: s.badge }, entry.label)),
              h('div', { style: s.toolFunc },
                deletable
                  ? (skill.summary || t('skillGateNoSummary'))
                  : t('skillGatePurgeBlocked_' + (skill.blocked || 'unsafe'))),
            ),
            h('span', { style: s.toolTok }, t('skillGatePurgeTokenBaseline', { n: skill.tokens })),
          );
        });
        var head = h('div', { key: 'head', style: s.purgeHead },
          h('strong', { style: { fontSize: '13px' } }, t('skillGatePurgeTitle')),
          h('span', { style: s.status }, t('skillGatePurgeHint')),
          h('span', { style: s.status }, t('skillGatePurgeSummary', {
            total: entries.length,
            deletable: deletableCount,
            picked: picked,
            blocked: blockedCount,
          })),
        );
        var actions = h('div', { key: 'actions', style: s.gateToolbar },
          h('button', {
            type: 'button', style: s.smallBtn, disabled: busy,
            onClick: function () { setAllPicks(true); },
          }, t('skillGatePurgeSelectAll')),
          h('button', {
            type: 'button', style: s.smallBtn, disabled: busy,
            onClick: function () { setAllPicks(false); },
          }, t('skillGatePurgeSelectNone')),
          h('button', {
            type: 'button',
            style: Object.assign({}, s.btnPrimary, (busy || picked === 0) ? s.btnDisabled : {}),
            disabled: busy || picked === 0,
            onClick: function () { setPurge(Object.assign({}, purge, { confirm: true })); },
          }, t('skillGatePurgeConfirm', { n: picked })),
          h('button', {
            type: 'button', style: s.smallBtn, disabled: busy,
            onClick: closePurge,
          }, t('skillGatePurgeExit')),
        );
        var body = rows.length === 0
          ? [h('div', { key: 'none', style: s.gateEmpty }, t('skillGatePurgeEmpty'))]
          : rows;
        return h('div', { key: 'purgePanel', style: s.purgePanel }, [head].concat(body, [actions]));
      }

      /** 二次确认弹窗：点遮罩或取消都不删，只有「确认删除」才动文件。 */
      function renderPurgeConfirm() {
        var names = pickedNames();
        var shown = names.slice(0, 8).join('、') + (names.length > 8 ? ' …' : '');
        return h('div', {
          key: 'purgeConfirm',
          style: s.modalBackdrop,
          onClick: function (event) {
            if (event && event.target === event.currentTarget) {
              setPurge(Object.assign({}, purge, { confirm: false }));
            }
          },
        },
          h('div', { style: s.modalCard },
            h('div', { style: s.modalTitle }, t('skillGatePurgeConfirmTitle')),
            h('p', { style: s.modalBody }, t('skillGatePurgeConfirmBody', { n: names.length, names: shown })),
            h('div', { style: s.modalActions },
              h('button', {
                type: 'button', style: s.smallBtn,
                onClick: function () { setPurge(Object.assign({}, purge, { confirm: false })); },
              }, t('skillGatePurgeConfirmNo')),
              h('button', {
                type: 'button', style: s.btnDanger, disabled: busy,
                onClick: runPurge,
              }, busy ? t('skillGatePurgeRunning') : t('skillGatePurgeConfirmYes')),
            ),
          ),
        );
      }

      /** 档位下拉菜单：激活 / 全隐藏 / 只留名字 / 名字+摘要，逐技能独立。 */
      function renderModeSelect(skill) {
        var current = skill.mode || 'active';
        var options = [{ value: 'active', label: t('skillGateMode_active') }];
        for (var i = 0; i < MODE_ORDER.length; i += 1) {
          options.push({ value: MODE_ORDER[i], label: t('skillGateMode_' + MODE_ORDER[i]) });
        }
        return h('select', {
          title: t('skillGateModeHint_' + current, { n: (data && data.headlineChars) || 60 }),
          value: current,
          disabled: busy,
          style: Object.assign({}, s.modeSelect, current === 'active' ? s.modeSelectActive : null),
          onChange: function (event) {
            var next = event.target.value;
            setSkillMode(skill.name, next === 'active' ? null : next);
          },
        }, options.map(function (option) {
          return h('option', { key: option.value, value: option.value, selected: option.value === current }, option.label);
        }));
      }

      function renderSkill(skill) {
        var hidden = skill.mode !== null && skill.mode !== undefined;
        return h('div', {
          key: skill.name,
          style: hidden ? Object.assign({}, s.toolRow, s.toolRowHidden) : s.toolRow,
        },
          renderModeSelect(skill),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: s.toolName }, skill.name,
              skill.modelInvocable === false ? h('span', { style: s.badge }, t('skillGateModelOnly')) : null,
              hidden ? h('span', { style: s.hiddenTag }, t('skillGateHiddenTag')) : null,
            ),
            h('div', { style: s.toolFunc }, t('skillGateFuncPrefix') + (skill.summary || t('skillGateNoSummary'))),
            skill.provider
              ? h('div', { style: s.toolFunc }, t('skillGateProviderPrefix') + skill.provider)
              : null,
          ),
          h('span', { style: s.toolTok },
            // 隐藏的条目显示该档位投影后实际仍占用的体积（hide=0 时显示 0）。
            hidden && skill.keptTokens !== undefined
              ? (skill.keptTokens === 0 ? '≈0 tok' : '≈' + skill.keptTokens + ' tok')
              : '≈' + skill.tokens + ' tok'),
        );
      }

      function renderGroup(group) {
        var hiddenAll = group.hiddenCount >= group.skills.length;
        var activeCount = group.skills.length - group.hiddenCount;
        var foldKey = group.label;
        var isCollapsed = collapsed[foldKey] === true;
        var head = h('div', { key: 'head', style: s.groupHead },
          h('button', {
            type: 'button',
            title: isCollapsed ? t('gateExpand') : t('gateCollapse'),
            style: s.collapseBtn,
            onClick: function () { toggleCollapsed(foldKey); },
          }, isCollapsed ? '▸' : '▾'),
          h('span', { style: s.groupTitle, title: group.label }, group.label),
          h('span', { style: s.groupMeta },
            t('skillGateGroupMeta', { count: group.skills.length, active: activeCount, hidden: group.hiddenCount, tokens: group.tokens })
              + ' · ' + t('skillGateReason_' + group.reason),
          ),
          h('button', {
            type: 'button',
            style: Object.assign({}, s.linkBtn, busy ? s.btnDisabled : {}),
            disabled: busy,
            onClick: function () { setGroupMode(group, hiddenAll ? null : 'hide'); },
          }, hiddenAll ? t('skillGateGroupRestore') : t('skillGateGroupHide')),
        );
        var rows = isCollapsed ? [] : sortedSkills(group).map(renderSkill);
        return h('div', { key: group.label + ':' + group.skills.length, style: s.groupBox },
          [head].concat(rows),
        );
      }

      var totals = (data && data.totals) || { count: 0, hiddenCount: 0, hiddenTokens: 0, tokens: 0 };
      var groups = (data && data.groups) || [];
      // 「一键清理」按钮只统计档位为「全隐藏」的技能（不含只留名字/名字+摘要）。
      var hideCount = hiddenSkills().length;
      var body;
      if (data === null) {
        body = h('div', { style: s.gateEmpty }, error || (busy ? t('skillGateLoading') : t('skillGateUnavailable')));
      } else {
        body = [
          h('label', { key: 'master', style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: busy ? 'not-allowed' : 'pointer' } },
            h('input', {
              type: 'checkbox',
              checked: data.enabled === true,
              disabled: busy,
              onChange: function () { request('POST', { enabled: data.enabled !== true }); },
            }),
            h('span', { style: { fontSize: '13px' } }, t('skillGateEnable')),
            data.enabled === true
              ? null
              : h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, t('skillGateEnableHint')),
          ),
          h('p', { key: 'note', style: s.skillGateNote }, t('skillGateGestureNote')),
          h('p', { key: 'scopeNote', style: s.skillGateNote }, t('skillGateScopeNote')),
          // 每条技能各自选档位（下拉菜单在每行左侧）；此处只保留 headline 字数。
          h('div', { key: 'mode', style: s.sortBar },
            h('span', { style: s.sortLabel }, t('skillGateHeadlineLabel')),
            h('input', {
              key: 'charsInput',
              type: 'number',
              min: 10,
              max: 500,
              defaultValue: data.headlineChars,
              disabled: busy,
              style: { width: '64px', padding: '2px 4px', fontSize: '12px' },
              onBlur: function (event) { commitHeadlineChars(event.target.value); },
            }),
            h('span', { key: 'charsHint', style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } },
              t('skillGateHeadlineHint')),
          ),
          h('p', { key: 'summary', style: s.gateSummary }, t('skillGateSummary', {
            count: totals.count,
            active: totals.count - (totals.hiddenCount || 0),
            hidden: totals.hiddenCount || 0,
            saved: totals.savedTokens !== undefined ? totals.savedTokens : totals.hiddenTokens,
            total: totals.tokens,
          })),
          error ? h('p', { key: 'err', style: s.error }, error) : null,
          h('div', { key: 'toolbar', style: s.gateToolbar },
            h('button', {
              key: 'refresh',
              type: 'button',
              style: Object.assign({}, s.btn, busy ? s.btnDisabled : {}),
              disabled: busy,
              onClick: function () { request('GET'); },
            }, t('skillGateRefresh')),
            hideCount > 0
              ? h('button', {
                  key: 'purge',
                  type: 'button',
                  style: Object.assign({}, s.btn, busy ? s.btnDisabled : {}),
                  disabled: busy,
                  title: t('skillGatePurgeOpenTitle', { total: hideCount, deletable: hiddenSkills().filter(function (entry) { return entry.skill.deletable === true; }).length }),
                  onClick: openPurge,
                }, t('skillGatePurgeOpen', { n: hideCount }))
              : null,
            busy ? h('span', { key: 'busy', style: s.status }, t('skillGateSaving')) : null,
            h('span', { key: 'agents', style: s.status }, t('skillGateAgents', { n: data.agents })),
            h('div', { key: 'sort', style: s.sortBar },
              h('span', { style: s.sortLabel }, t('gateSortLabel')),
              h('button', {
                type: 'button',
                style: Object.assign({}, s.segBtn, sortKey === 'name' ? s.segBtnOn : {}),
                onClick: function () { setSortKey('name'); },
              }, t('gateSortName')),
              h('button', {
                type: 'button',
                style: Object.assign({}, s.segBtn, sortKey === 'state' ? s.segBtnOn : {}),
                onClick: function () { setSortKey('state'); },
              }, t('gateSortState')),
              h('button', {
                type: 'button',
                style: s.segBtn,
                onClick: function () { setDescending(!descending); },
              }, descending ? t('gateSortDesc') : t('gateSortAsc')),
            ),
          ),
          purge.note ? h('p', { key: 'purgeNote', style: s.orderStatus }, purge.note) : null,
          purge.open ? renderPurgePanel() : null,
          purge.confirm ? renderPurgeConfirm() : null,
          groups.length === 0 ? h('div', { key: 'none', style: s.gateEmpty }, t('skillGateEmpty')) : null,
        ].concat(groups.map(renderGroup));
      }

      return h('div', { style: props.embedded ? s.gateEmbedded : s.block },
        props.embedded ? null : h('h4', { style: s.blockTitle }, t('skillGateTitle')),
        h('p', { style: s.blockHint }, t('skillGateHint')),
        body,
      );
    }

    // ── apply（cordis client 入口） ────────────────────────────────────────
    function apply(ctx) {
      var t = ctx.locale.bind(NS);
      ctx.effect(function () { return ctx.locale.register(NS, { zh: zh, en: en }); }, 'dsh-injection-tune: locale');

      // 等 Host 端服务真的注册了这个 namespace 再挂载
      ctx.effect(
        function () {
          return ctx.configForms.whileServed(
            [PLUGIN_NS],
            function () {
              var scope = ctx.configForms.get(PLUGIN_NS);

              // 用真正的组件节点（而非直接调用）承载 InjectionTuneTab 的 hooks，
              // 让折叠状态在 configForms 订阅触发的重渲染之间保持不变。
              var InjectionTuneTabWithHooks = function () {
                react.useSyncExternalStore(
                  function (cb) { return scope.subscribe(cb); },
                  function () { return scope.getSnapshot(); },
                  function () { return scope.getSnapshot(); },
                );
                return react.createElement(InjectionTuneTab, { t: t, scope: scope });
              };

              // 注册为设置面板的一级独立页面（settings.section），而非
              // 「内置插件」页里的标签（settings.plugins.tab），使其在导航栏
              // 拥有与「通用 / 模型 / 插件」并列的独立入口。
              var dispose = ctx.slots.inject(
                'settings.section',
                function () {
                  return ctx.slots.register({
                    name: 'settings.section',
                    id: 'injection-tune',
                    order: 25,
                    label: function () { return t('tab'); },
                    locale: NS,
                  }, InjectionTuneTabWithHooks);
                },
              );
              return dispose;
            },
          );
        },
        'dsh-injection-tune: settings tab',
      );
    }

    exports.NS = NS;
    exports.PLUGIN_NS = PLUGIN_NS;
    // 供结构测试按引用比对卡片折叠态（bundle 多一个导出无副作用）。
    exports.STYLES = s;
    exports.apply = apply;
    // 供测试渲染（client bundle 里多几个导出无副作用，不影响 settings 挂载）。
    exports.InjectionTuneTab = InjectionTuneTab;
    exports.InjectOrderSection = InjectOrderSection;
    exports.ToolGateSection = ToolGateSection;
    exports.SkillGateSection = SkillGateSection;
    exports.inject = ['slots', 'locale', 'configForms'];

    return module.exports;
  },
});
