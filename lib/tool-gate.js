/**
 * lib/tool-gate.js —— 「工具可见性门」：按工具逐条停用，让它整份 schema 不进请求。
 *
 * 与 AI-1~AI-3 的区别在于省钱的量级：那三个改的是注入正文（每请求约 2k 字符），
 * 这里改的是工具表本身 —— 108 条 schema 合计约 90k 字符（≈31k token），**每个请求
 * 都随提示词重发一次**。停用一条就少一条，且不占缓存前缀的便宜。
 *
 * 上游契约（0.2.0-rc.2 实测，勿跨版本复用）：
 *   · `tools.restrict({deny})` **要求 agent 作用域**，插件级 ctx 调用直接抛
 *     "requires a scoped context"。因此本模块对每个 agent 各自装一层限制。
 *   · `restrict()` 对**未知工具名**直接抛错，所以下发前必须与
 *     `view(agent).restrictableNames` 取交集（工具可能被插件卸载或改名）。
 *   · 限制是**叠加**的（`dsh-scope` 的 AnonymousEntries 以 Symbol 键 append、
 *     admits() 遍历取 AND），所以本插件与 tool-management 之类共存不会互相覆盖。
 *   · 限制只作用于**继承来的**工具（全局层与祖先层），agent 自己注册的工具不受
 *     影响 —— 这正是"不能把子代理应答机制一起摘掉"所需要的语义。
 *   · 每个 agent 一条有效限制：名单变化时必须先撤旧层再装新层，否则越叠越多。
 *
 * 注册来源（UI 的分框依据）三层解析，优先级从高到低，判定依据随条目一起回传，
 * 便于界面上如实标注"这条归属是怎么来的"：
 *   1. capture —— 运行时包裹 `tools.register`，取 `this.ctx.fiber.name`（Cordis 的
 *      fiber 名称会向上继承到最近一个有名字的祖先，即插件名）。只有在本插件加载
 *      **之后**注册的工具才抓得到；
 *   2. learned —— 上一条抓到的结果落盘，跨重启复用；
 *   3. table/prefix —— 内置对照表，仅收录已按注册调用点核过的包；
 *   4. none —— 都不命中，归入「未识别来源」，仍可正常停用。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/** 侧车目录：与本插件其它状态放在一起，便于整体备份/回滚。 */
function stateFilePath() {
  return path.join(os.homedir(), '.dsh', 'injection-tune', 'tool-gate.json');
}

/** 归属学习结果（跨重启复用）。 */
function sourcesFilePath() {
  return path.join(os.homedir(), '.dsh', 'injection-tune', 'tool-sources.json');
}

/** 出厂状态：门关着、空名单（= 行为与未安装本特性完全一致）。 */
const DEFAULT_STATE = { version: 1, enabled: false, deny: [], slim: false, exempt: [], budget: 320, paramSlim: false, updatedAt: null };

/**
 * 内置「工具名 → 注册它的包」对照表。
 *
 * 只收已核对过注册调用点的条目（例如 `@deepseek-ai/dsh-tool-fs/lib/index.js`
 * 里 `ctx.tools.register(defineTool({ name: "read" …`）。**名字由代码拼接出来的
 * 工具（如 `browser_*`、`task_board_*`、`acp_*`、子代理一族）不写在这里** ——
 * 它们靠运行时捕获，写死会造出错误的归属。
 */
const TOOL_SOURCE_TABLE = Object.freeze({
  read: '@deepseek-ai/dsh-tool-fs',
  write: '@deepseek-ai/dsh-tool-fs',
  edit: '@deepseek-ai/dsh-tool-fs',
  read_image: '@deepseek-ai/dsh-tool-fs',
  glob: '@deepseek-ai/dsh-tool-fs-search',
  grep: '@deepseek-ai/dsh-tool-fs-search',
  pwsh: '@deepseek-ai/dsh-tool-pwsh',
  present: '@deepseek-ai/dsh-tool-present',
  web_fetch: '@deepseek-ai/dsh-tool-web',
  web_search: '@deepseek-ai/dsh-tool-web',
  ask_user_question: '@deepseek-ai/dsh-tool-ask-user',
  todo_write: '@deepseek-ai/dsh-tool-todo',
  get_goal: '@deepseek-ai/dsh-tool-goal',
  update_goal: '@deepseek-ai/dsh-tool-goal',
  job_list: '@deepseek-ai/dsh-tool-jobs',
  job_output: '@deepseek-ai/dsh-tool-jobs',
  job_kill: '@deepseek-ai/dsh-tool-jobs',
  skill: '@deepseek-ai/dsh-tool-skill',
  exit_plan_mode: '@deepseek-ai/dsh-plan-mode',
  // dsh-proactive-compaction 的三个上下文压块工具：名字不带 acp_ 前缀，前缀表兜不住，
  // 已按 `dist/index.js` 的 `COMPRESS_TOOL_NAME` 与工具注册处核对。
  compress: 'dsh-proactive-compaction',
  decompress: 'dsh-proactive-compaction',
  search_context: 'dsh-proactive-compaction',
});

/**
 * 前缀对照表：仅用于「运行时没抓到」时的兜底，且只收录单值、无歧义的前缀
 * （`browser_*` 只可能来自内置浏览器；`task_board_*` 只可能来自 fusion-board）。
 */
const PREFIX_SOURCE_TABLE = Object.freeze([
  // 内置浏览器注册的名字带 `dsh_browser_` 前缀（模型侧呈现时才去掉 dsh_），
  // 长前缀必须排在短前缀前面，否则会被 `browser_` 规则先吃掉（这里顺序有意义）。
  ['dsh_browser_', 'dsh-builtin-browser'],
  ['browser_', 'dsh-builtin-browser'],
  ['task_board_', 'dsh-fusion-board'],
  ['memory_', '@a9i5k4/dsh-auto-memory'],
  ['calendar_', '@a9i5k4/dsh-auto-memory'],
  ['acp_', 'dsh-proactive-compaction'],
]);

/**
 * 核心工具：停用后 agent 会明显变瘸，界面上标一个「核心」徽章，
 * 但不阻断 —— 用户要的就是完全控制权，这里只负责说清楚代价。
 */
const CRITICAL_TOOLS = Object.freeze(new Set([
  'read', 'write', 'edit', 'glob', 'grep', 'pwsh', 'present', 'ask_user_question',
]));

/** 运行时捕获用的原型标记：同一进程内多个实例（HMR/多 profile）共用一张表。 */
const WRAP_MARK = Symbol.for('dsh-injection-tune.tool-register-wrap');

/** 投影包装的原型标记。 */
const SCHEMA_PROJ_MARK = Symbol.for('dsh-injection-tune.schema-projection-wrap');

/**
 * 当前生效的「工具名 → 是否精简」判定（由 createToolGate 设置 / dispose 清除）。
 * null = 透传（不精简任何工具）。模块级单槽：多个 gate 实例（HMR）后建者接管，
 * dispose 只在自己仍是活跃判定时才清除。
 */
let activeSchemaSlim = null;

/** 当前生效的精简预算（与 activeSchemaSlim 同生命周期）。 */
let activeSlimBudget = null;

/**
 * 当前生效的「参数 schema 裁剪」判定（与 activeSchemaSlim 同生命周期但**互不耦合**：
 * 描述精简关着时参数裁剪照样能开，反之亦然）。
 */
let activeParamSlim = null;

/**
 * 已经包过 `describe()` 的 executor 实例。
 *
 * header 组装每步只调用一次 describe，是**唯一必须裁剪**的窄出口；而
 * `definitions()` / `schemas()` 会被界面高频轮询（工具列表、上下文视图），
 * 在那里裁剪等于每次刷新都把 73 个工具（含 chrome-devtools 的巨型 schema）
 * 重算一遍，事件循环会被占满——表现为 web 端会话加载不出、工作区点不动。
 */
const DESCRIBE_PATCHED = new WeakSet();

/**
 * 精简结果缓存：`工具名 → {description, budget, slim}`。
 *
 * 宿主每步 assembly 都会把 provider 产出的 schema **重新克隆**一份，所以缓存不能
 * 按对象身份建键；这里按「名字 + 原始 description 文本 + 预算」校验，description
 * 是字符串，比较是逐字节短路，成本远低于重跑一遍切句 + 23 条词典打分。
 *
 * 为什么必须有这层缓存：descriptions 合计可达数十万字符（含 chrome-devtools 一族
 * 的超长说明），每步重算会在事件循环里打出秒级停顿，表现为会话发不出消息。
 * 名字被复用时（插件升级后描述变化）旧条目会因文本不等而自然失效，无需显式清理；
 * 上限只是防止长跑进程里积累已卸载插件的残留条目。
 */
const SLIM_CACHE = new Map();
const SLIM_CACHE_LIMIT = 512;

/** 带缓存的 `slimDescription`。 */
function slimDescriptionCached(name, description, budget) {
  const hit = SLIM_CACHE.get(name);
  if (hit !== undefined && hit.description === description && hit.budget === budget) return hit.slim;
  const slim = slimDescription(description, budget);
  if (SLIM_CACHE.size >= SLIM_CACHE_LIMIT) SLIM_CACHE.clear();
  SLIM_CACHE.set(name, { description, budget, slim });
  return slim;
}

/** 清空精简缓存（开关/预算变化时不需要，但换插件实例时顺手丢掉旧文本）。 */
function resetSlimCache() {
  SLIM_CACHE.clear();
}

/**
 * 把一条已投影的工具 schema 按当前开关改写成下发形态（纯函数，不改入参）。
 *
 * @param {object} projected 宿主给出的一条 `{name, description, parameters}`。
 * @returns {object} 原对象（无需改写时）或改写后的新对象。
 */
function applySchemaProjection(projected) {
  if (!projected || typeof projected.name !== 'string') return projected;
  const slim = activeSchemaSlim !== null && activeSchemaSlim(projected.name) === true;
  const trim = activeParamSlim !== null && activeParamSlim(projected.name) === true;
  if (!slim && !trim) return projected;
  const next = { ...projected };
  if (slim) {
    next.description = slimDescriptionCached(
      projected.name,
      projected.description,
      activeSlimBudget ?? SLIM_DEFAULT_BUDGET,
    );
  }
  // parameters 不缓存：裁剪是线性重建，且宿主每步都给出新克隆，没有可用的校验键。
  if (trim) next.parameters = trimParameterSchema(projected.parameters);
  return next;
}

/**
 * 包裹 `SystemPrompt.assemble()`：0.3.0 起，工具 schema 离开内核的**唯一出口**
 * 就是它 —— provider 产出的 `{name, description, parameters}` 快照被放进返回值
 * 的 `tools` 字段，agent-loop 直接把它塞进请求头（`buildRequest(config, call,
 * assembly.tools)`）。
 *
 * 为什么不再钩 `tools.getAll()`（0.7.7 的做法，0.7.8 修掉）：
 *   · **身份契约**：`ToolStep.capture()` 就是 `resolveToolList(tools.getAll(agent))`，
 *     而 `ToolStep.declares(entry)` 用对象身份判定（`entries.get(name) === entry`）。
 *     getAll 返回 `{...definition}` 副本后，执行期从 root 解析出的原对象永远判定
 *     成"本步没声明"，工具一调用就 UNKNOWN_TOOL，会话直接废掉。
 *   · **热路径**：getAll 同时服务界面轮询与内核解析，在那里扫正文等于把事件循环
 *     占满（实测 100% 占用、发消息连 turn/start 都落不了盘）。
 * assemble 每步只调一次，且它的 `tools` 已经是宿主自己 `structuredClone` 出来的
 * 下发快照，没有任何身份/回溯契约 —— 这才是唯一正确的裁剪点。
 *
 * @param {object} systemPrompt 宿主 systemPrompt 服务实例（用它的原型）。
 * @returns {'assemble'|null} 实际钩住的点；null = 原型上没有 assemble。
 */
function wrapAssembleProjection(systemPrompt) {
  const prototype = Object.getPrototypeOf(systemPrompt);
  if (prototype === null) return null;
  if (prototype[SCHEMA_PROJ_MARK] !== undefined) return prototype[SCHEMA_PROJ_MARK];
  if (typeof prototype.assemble !== 'function') return null;
  const original = prototype.assemble;
  prototype.assemble = async function patchedAssemble() {
    const result = await original.apply(this, arguments);
    try {
      if (!result || !Array.isArray(result.tools)) return result;
      if (activeSchemaSlim === null && activeParamSlim === null) return result;
      return { ...result, tools: result.tools.map(applySchemaProjection) };
    } catch { /* 投影失败按原样发，绝不让工具表打不开 */ }
    return result;
  };
  Object.defineProperty(prototype, SCHEMA_PROJ_MARK, { value: 'assemble', enumerable: false });
  return 'assemble';
}

/** 读原始工具定义（设置页/预览用：原封不动的注册表视图）。 */
function rawGetAll(toolsService, scope) {
  const prototype = Object.getPrototypeOf(toolsService);
  const current = prototype?.getAll;
  if (typeof current === 'function' || typeof toolsService?.getAll === 'function') {
    const fn = typeof current === 'function' ? current : toolsService.getAll;
    try {
      return scope === undefined ? fn.call(toolsService) : fn.call(toolsService, scope);
    } catch {
      return null;
    }
  }
  // 旧宿主（≤0.2.x）：view(scope).visible 是 Map/数组。
  try {
    const view = typeof toolsService?.view === 'function'
      ? (scope === undefined ? toolsService.view() : toolsService.view(scope))
      : null;
    const visible = view?.visible;
    if (visible instanceof Map) return [...visible.values()];
    if (Array.isArray(visible)) return visible;
  } catch { /* 忽略 */ }
  return null;
}

/**
 * 把一条工具 **definition**（不是投影后的 schema）按当前开关改写成下发形态。
 *
 * 与 applySchemaProjection 的差别只在输入形态：definition 还带着执行回调等字段，
 * 这里浅拷贝后**只替换** description / parameters，其余字段原样保留（执行链路不动）。
 *
 * @param {object} definition 宿主注册表里的一条工具定义。
 * @returns {object} 原对象（无需改写时）或改写后的新对象。
 */
function applyDefinitionProjection(definition) {
  if (!definition || typeof definition.name !== 'string') return definition;
  const slim = activeSchemaSlim !== null && activeSchemaSlim(definition.name) === true;
  const trim = activeParamSlim !== null && activeParamSlim(definition.name) === true;
  if (!slim && !trim) return definition;
  const next = { ...definition };
  if (slim) {
    next.description = slimDescriptionCached(
      definition.name,
      definition.description,
      activeSlimBudget ?? SLIM_DEFAULT_BUDGET,
    );
  }
  if (trim) next.parameters = trimParameterSchema(definition.parameters);
  return next;
}

/**
 * 包裹工具表的**投影出口**，让「说明精简 / 参数裁剪」在发往模型前生效（每步现算）。
 *
 * 钩子的选择随宿主版本变过，这里按可用性挑**唯一安全的那一个**（顺序有意义）：
 *   · 宿主 0.3.0+：`SystemPrompt.assemble()` 返回的 `tools` 就是请求头工具表，
 *     是唯一既在热路径之外、又没有身份契约的出口 → 钩 `assemble`（见
 *     wrapAssembleProjection 里为什么不能钩 `getAll`）。
 *   · 宿主 0.2.2-rc.5：真实请求头的工具表由
 *     `executor.describe(tools.definitions(scope, toolSet))` 生成，describe 内部再
 *     `projectToolSchema(definition, false)`。`definitions()` 同时是 header、提示词
 *     工具说明、`schemas()` 三者的共同上游 → 钩 `definitions` 一次全覆盖。
 *     注意 `schemas()` **不是** header 出口：它只服务界面/检查方，钩它等于没钩，
 *     这正是 0.7.0（钩已删除的 schemaOf）与 0.7.1（钩 schemas）两版都"界面正常、
 *     真实会话零痕迹"的原因。
 *   · 宿主 ≤ 0.2.0-rc.2：没有 `definitions()`，退回钩 `schemaOf(definition, detach)`。
 *   · 都钩不到：返回 null，由调用方告警（不再静默）。
 *
 * 投影返回的是新对象（宿主每次调用都重新快照 parameters），所以这里 spread 一层、
 * 替换 description / parameters，**注册表里的 definition 原封不动**——开关与豁免都在
 * 下一步请求自动生效，无需任何恢复动作。也因为每步现算，后来新装插件注册的工具自动
 * 纳入，不需要预先登记的清单（丙档零 LLM 的关键）。隐藏的工具在 restrict 层就被过滤，
 * 根本走不到这里，与可见性门天然正交。
 *
 * @param {object} toolsService 宿主 tools 服务实例。
 * @param {object|null} [systemPrompt] 宿主 systemPrompt 服务实例（0.3.0+ 的出口）。
 * @returns {'assemble'|'selectExecutor.describe'|'definitions'|'schemaOf'|null} 实际钩住的点；null = 一个都没有。
 */
function instrumentSchemaProjection(toolsService, systemPrompt) {
  const prototype = Object.getPrototypeOf(toolsService);
  if (prototype === null) return null;
  // 0.3.0 的下发出口在 systemPrompt 的原型上，先试它（wrapAssembleProjection 自带
  // 幂等标记）；命中后顺带在 tools 原型上留痕，供 HMR 重入时快速短路。
  if (systemPrompt) {
    const viaAssemble = wrapAssembleProjection(systemPrompt);
    if (viaAssemble !== null) {
      if (prototype[SCHEMA_PROJ_MARK] === undefined) {
        Object.defineProperty(prototype, SCHEMA_PROJ_MARK, { value: viaAssemble, enumerable: false });
      }
      return viaAssemble;
    }
  }
  if (prototype[SCHEMA_PROJ_MARK] !== undefined) return prototype[SCHEMA_PROJ_MARK];
  let hooked = null;
  if (typeof prototype.selectExecutor === 'function') {
    // 最窄出口：只有 header 组装会 `selectExecutor(scope).describe(definitions)`。
    // 界面高频调用的 definitions()/schemas() 一概不动，避免把事件循环占满。
    const originalSelect = prototype.selectExecutor;
    prototype.selectExecutor = function patchedSelectExecutor() {
      const executor = originalSelect.apply(this, arguments);
      try {
        if (executor && !DESCRIBE_PATCHED.has(executor) && typeof executor.describe === 'function') {
          const originalDescribe = executor.describe;
          executor.describe = function patchedDescribe() {
            const result = originalDescribe.apply(this, arguments);
            try {
              if (!result || !Array.isArray(result.schemas)) return result;
              if (activeSchemaSlim === null && activeParamSlim === null) return result;
              return { ...result, schemas: result.schemas.map(applySchemaProjection) };
            } catch { /* 裁剪失败按原样发，绝不让界面功能弄坏工具表 */ }
            return result;
          };
          DESCRIBE_PATCHED.add(executor);
        }
      } catch { /* 包装失败按未包装返回 */ }
      return executor;
    };
    hooked = 'selectExecutor.describe';
  } else if (typeof prototype.definitions === 'function') {
    const original = prototype.definitions;
    prototype.definitions = function patchedDefinitions() {
      const list = original.apply(this, arguments);
      try {
        if (!Array.isArray(list)) return list;
        if (activeSchemaSlim === null && activeParamSlim === null) return list;
        return list.map(applyDefinitionProjection);
      } catch { /* 裁剪失败按原样发，绝不让界面功能弄坏工具表 */ }
      return list;
    };
    hooked = 'definitions';
  } else if (typeof prototype.schemaOf === 'function') {
    const original = prototype.schemaOf;
    prototype.schemaOf = function patchedSchemaOf() {
      const projected = original.apply(this, arguments);
      try {
        return applySchemaProjection(projected);
      } catch { /* 精简失败按原样发，绝不让界面功能弄坏工具表 */ }
      return projected;
    };
    hooked = 'schemaOf';
  }
  if (hooked === null) return null;
  Object.defineProperty(prototype, SCHEMA_PROJ_MARK, { value: hooked, enumerable: false });
  return hooked;
}

/**
 * 摘要长度硬上限：仅用于挡住异常体量的描述（整篇文档级说明），正常工具描述
 * 一律完整下发给界面。界面侧会自动换行，不再做省略号截断。
 */
const SUMMARY_HARD_LIMIT = 2000;

/**
 * 描述正文 → 功能说明：去掉 Markdown 记号后**完整**返回（压成单段纯文本）。
 *
 * 早先这里按 58 字符截断并补省略号，界面上一行放不下就看不见后半句，
 * 而摘要正是"要不要隐藏这个工具"的唯一判据，截断等于让人盲选。
 * 现在只保留 Markdown 清洗，换行交给界面（CSS 自动换行 + 断词）。
 */
function summarizeDescription(description) {
  if (typeof description !== 'string') return '';
  const flat = description
    .replace(/\r/g, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#*_>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= SUMMARY_HARD_LIMIT) return flat;
  return `${flat.slice(0, SUMMARY_HARD_LIMIT - 1)}…`;
}

/** 与宿主同一把尺子（`ceil(字符数 / 4) + 4`）粗略折算 token，仅供界面比较用。 */
function estimateTokens(chars) {
  return chars > 0 ? Math.ceil(chars / 4) + 4 : 0;
}

/**
 * description → 精简版：**关键词加权保留**。
 *
 * 规则（2026-10-31 与用户在真实 50 条描述上四轮迭代定稿）：
 *   1. 切句：单遍扫描，反引号代码段内不切；`.?!` 前后是数字不切（保护 0.2 / b1.）；
 *      单字母 + 句号 + 空白不切（保护 e.g. / i.e.）；`;` 是句内成分不切（否则
 *      「MSYS 会坏」会和它的「药方 use ipconfig //all」被劈开）。
 *   2. 打分：词典权重（硬纪律 5 > 警示 4 > 条件/验证 3 > 参数 2 > 弱叙述 -2）
 *      + 结构分（行内代码 +2、全大写词 +2、列表项 +1）；>250 字长句加倍惩罚。
 *   3. 选择：第 1 句恒留（「是什么」），其余按分从高到低装入字符预算，按原顺序输出。
 *   4. 拼接：CJK 相邻不加空格。
 *
 * 精简只动 description，parameters 一概不碰 —— 参数结构是模型正确调用的硬信息。
 * 中英混合描述都适用（词典双语覆盖）。预算由界面可调，落盘持久化。
 */

/** 默认字符预算：实测 320 是质量拐点（纪律句全保、全表 description 43%）。 */
const SLIM_DEFAULT_BUDGET = 320;
/** 预算允许范围：再小必然裁掉停止条件级纪律，再大失去裁剪意义。 */
const SLIM_BUDGET_MIN = 80;
const SLIM_BUDGET_MAX = 4000;

const SLIM_WEIGHTS = [
  // 5：硬纪律
  [/\b(must|never|stop condition|do not|don't)\b/gi, 5],
  [/(不要|必须|禁止|绝不|不允许|不得|切勿|严禁|务必|不需要)/g, 5],
  [/\b(only (?:when|if|for|use|after|before)|ONLY)\b/g, 4],
  [/(仅当|只在|只有在|除非)/g, 4],
  // 4：错误用法警示 / 停止条件
  [/\b(instead of|rather than|avoid|wrong|mistake|pitfall|misus\w*|bypass)\b/gi, 4],
  [/(避免|以防|以免|谨防|误用)/g, 4],
  [/\b(refus\w*|reject\w*|forbidden|prohibited)\b/gi, 5],
  [/(拒绝|驳回)/g, 5],
  // 3：使用条件、失败语义、验证要求
  [/\b(when|before|after|until|prefer|ensure|make sure|verify|check|note that|important|cannot|fails? with|guard)\b/gi, 3],
  [/(先.{0,6}再|注意|留意|确保|校验|核实|检查|失败|无法|不能|不可)/g, 3],
  [/\b(if|whether|otherwise)\b/gi, 2],
  [/(如果|若|否则|假如)/g, 2],
  // 2：参数/格式/转换说明
  [/\b(param\w*|argument\w*|default|format|schema|field|convert\w*|encoding|path)\b/gi, 2],
  [/(参数|默认|格式|字段|转换|必填|编码)/g, 2],
  // -2：叙述性弱信息
  [/\b(simply|just|easy|powerful|flexible|convenient)\b/gi, -2],
  [/(简单|方便|快捷|强大|灵活)/g, -2],
];

function slimStructuralScore(sentence) {
  let score = 0;
  if (/`[^`]+`/.test(sentence)) score += 2;
  if (/\b[A-Z][A-Z0-9_]{2,}\b/.test(sentence)) score += 2;
  if (/^\s*[-*•]\s|^\s*\d+\.\s/.test(sentence)) score += 1;
  return score;
}

/** 单遍扫描切句：反引号内不切。 */
function slimSplitSentences(text) {
  const out = [];
  let start = 0;
  let inCode = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '`') inCode = !inCode;
    if (inCode) continue;
    if ('。！？!?'.includes(ch)) {
      let end = i + 1;
      if ('.?!'.includes(ch)) {
        while (end < text.length && /\s/.test(text[end])) end++;
      }
      const seg = text.slice(start, end);
      if (seg.trim().length > 0) out.push(seg);
      start = end;
    } else if (ch === '.' && !/\d/.test(text[i - 1] ?? '') && !/\d/.test(text[i + 1] ?? '')) {
      // 缩写保护：句号前是单个字母（e.g. / i.e.）不切。
      const prevChar = text[i - 1] ?? '';
      const prevPrev = text[i - 2] ?? '';
      if (/[a-zA-Z]/.test(prevChar) && !/[a-zA-Z]/.test(prevPrev)) continue;
      let end = i + 1;
      while (end < text.length && /\s/.test(text[end]) && text[end] !== '\n') end++;
      // 句号后无空白 → 不是句末（如 e.g.、缩写）；但后跟换行算句末。
      if (end === i + 1 && (text[end] ?? '') !== '' && text[end] !== '\n') continue;
      const seg = text.slice(start, end);
      if (seg.trim().length > 0) out.push(seg);
      start = end;
    }
  }
  const tail = text.slice(start);
  if (tail.trim().length > 0) out.push(tail);
  return out;
}

function slimScoreSentence(sentence) {
  let score = slimStructuralScore(sentence);
  for (const [re, weight] of SLIM_WEIGHTS) {
    const hits = sentence.match(re);
    if (hits) score += weight * Math.min(hits.length, 3);
  }
  if (sentence.length > 250) score -= Math.floor((sentence.length - 250) / 100) * 2;
  return score;
}

/** CJK 智能拼接：中文字符相邻不加空格。 */
function slimSmartJoin(parts) {
  const isCJK = (ch) => /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch);
  let out = '';
  for (const raw of parts) {
    const seg = raw.trim();
    if (seg.length === 0) continue;
    if (out.length > 0) {
      const lastCh = out[out.length - 1];
      const needSpace = !(isCJK(lastCh) && isCJK(seg[0]));
      if (needSpace && !/\s/.test(lastCh)) out += ' ';
    }
    out += seg;
  }
  return out.trim();
}

/**
 * 加权裁剪的共享实现：返回「句片段 + 是否保留」明细，界面预览与投影共用一套结果。
 *
 * @param {string} description 原始描述。
 * @param {number} budget 字符预算。
 * @returns {{parts: Array<{text: string, kept: boolean}>, slim: string}} 明细与拼接结果。
 */
function slimParts(description, budget) {
  if (typeof description !== 'string' || description.length === 0) return { parts: [], slim: '' };
  const raw = slimSplitSentences(description);
  // 孤儿句并入前句：仅当前句以问号/冒号收尾（设问/引导后随的短答句，如
  // "…will I need to re-verify? If yes, keep it live."）。中文「。」句都是
  // 完整句，不能按长度并入——否则中文描述会被并成一整句而完全失去裁剪粒度。
  const sentences = [];
  for (const seg of raw) {
    const prev = sentences[sentences.length - 1];
    if (prev && seg.trim().length < 25 && /[?:：？]\s*$/.test(prev)) {
      sentences[sentences.length - 1] = `${prev} ${seg}`;
    } else {
      sentences.push(seg);
    }
  }
  if (sentences.length <= 1 || description.length <= budget) {
    return { parts: [{ text: description, kept: true }], slim: description };
  }
  const scored = sentences.map((sentence, index) => ({
    index,
    score: index === 0 ? Infinity : slimScoreSentence(sentence),
  }));
  const kept = new Set([0]);
  let used = sentences[0].length;
  for (const item of scored.slice(1).sort((a, b) => b.score - a.score)) {
    if (used + sentences[item.index].length > budget) continue;
    kept.add(item.index);
    used += sentences[item.index].length;
  }
  const parts = sentences.map((text, index) => ({ text, kept: kept.has(index) }));
  return { parts, slim: slimSmartJoin(parts.filter((part) => part.kept).map((part) => part.text)) };
}

function slimDescription(description, budget = SLIM_DEFAULT_BUDGET) {
  return slimParts(description, budget).slim;
}

// ── 参数 schema 裁剪（丙档：纯机械、零 LLM）───────────────────────────────────
/**
 * 参数 schema 裁剪：**只删注解、不动结构**的纯机械过程。
 *
 * 为什么可以零 LLM：工具参数的正确调用靠的是结构（字段名、类型、必填、枚举），
 * 而请求里绝大部分字符是**字段级说明**这类注解。注解删掉不改变 schema 的接受域
 * 形状，因此规则可以完全写死成「删哪些键、到第几层折叠」，不需要任何模型参与，
 * 也不需要预先为每个工具跑一次离线精简并落盘——每步请求现算，后来新装插件的
 * 工具自动纳入，新增工具零成本。
 *
 * 规则（三层，全部确定性）：
 *   1. 删注解/格式类关键字：字段说明、标题、默认值、示例、pattern、长度/数值
 *      范围、format、deprecated、$schema 等（见 PARAM_TRIM_DROP）。
 *   2. 保留结构：properties 的**键名**一律不动，type / required / enum / const /
 *      additionalProperties / items / oneOf|anyOf|allOf / $ref / $defs 全部保留
 *      （`$defs` 与 `$ref` 一起留，否则引用会悬空）。数组元素对象与 map 值类型
 *      都算同一层的字段结构，不会被折掉（见 PARAM_TRIM_MAX_DEPTH）。
 *   3. 有界：字段层级到第 3 层（顶层算第 0 层）及更深的节点折叠成类型占位
 *      `{type}`（数组补一个合法 `items`），并带 enum/const/$ref；另有递归层数
 *      硬上限，任何形状的输入都在有界步数内结束。
 *
 * 三条工程性质（有用例守着）：
 *   · 确定性：只按 `Object.keys` 的插入顺序重建对象，不排序、不带时间戳，
 *     同一输入连算两次 `JSON.stringify` 逐字节相同（否则每步都会打穿缓存前缀）。
 *   · 幂等：`trim(trim(x))` 与 `trim(x)` 逐字节相同。
 *   · 不改入参：结果里的对象一律新建，入参（definition.parameters）一个字节都不动，
 *     所以关掉开关下一步就恢复原样。少数**只读共用**的标量数组（`enum`/`required`
 *     等）按引用透出以省一次深拷贝，任何调用方都不得就地改写它们。
 */

/** 参数裁剪删除的键：注解、人读说明、格式与取值范围约束（不改变结构形状）。 */
const PARAM_TRIM_DROP = Object.freeze(new Set([
  'description', 'title', 'default', 'examples', 'example', 'deprecated', '$comment',
  '$schema', '$id', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum',
  'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'format', 'contentMediaType',
  'contentEncoding', 'readOnly', 'writeOnly',
]));

/**
 * 保留结构的最大**字段层级**：顶层 0，字段 1，字段的字段 2，再下一层 3。
 *
 * 这里只数「字段名层级」（`properties` 一类映射的成员），`items` /
 * `additionalProperties` / `oneOf` 这些**不加深**：数组元素对象与 map 的值类型
 * 仍是同一层的字段结构。否则 `todos: {type:'array', items:{type:'object', properties:{content,status}}}`
 * 会被折成 `{type:'array', items:{type:'object'}}` —— 字段名整块消失，模型只能瞎猜
 * （实测真实 73 个工具里会丢掉 8 个工具、24 个字段名，而多省的那点字符只占全部
 * 节省的 4%，明显不划算）。
 *
 * 取 3 而不是 2 也是实测结果：真实 schema 的字段层级最深正好是 3
 * （如 `workflow.phases[].title`、`ask_user_question.questions[].options[].label`），
 * 卡在 2 会再丢 2 个工具、6 个字段名，只多省 386 字符（≈96 token）——不值。
 */
const PARAM_TRIM_MAX_DEPTH = 3;

/**
 * 递归层数硬上限：与字段层级无关，纯粹为了「任何形状的输入都在有界步数内结束」
 * （例如 items 套 items 的长链、畸形 schema）。超限就按最深处的折叠形态收口。
 */
const PARAM_TRIM_MAX_LEVEL = 256;

/**
 * 输出规模硬上限（按访问到的对象节点计）。
 *
 * 正常 JSON 解析出来的 schema 是树，节点数就是体积；但如果某插件用**同一个子
 * schema 对象**在多个键上复用（内存里的 DAG），逐路径展开会让输出指数膨胀 ——
 * 这是唯一能突破「层数上限」的写法。真实工具定义没有这种形状（实测 0 例），
 * 但本插件的契约是「绝不让精简弄坏工具表」，所以这里再上一道闸：超预算的节点
 * 一律折叠成类型占位。遍历顺序确定 → 收口位置确定 → 仍然幂等、字节稳定。
 *
 * 取 2000：实测真实抓包里单个工具最多 33 个节点（76 个工具合计 527），余量 60 倍；
 * 而 DAG 病态输入下最坏输出约 170KB，不会把宿主内存打爆。
 */
const PARAM_TRIM_MAX_NODES = 2000;

/** 值是「一组子 schema」的键（子键名是数据，不是 schema 关键字，必须原样保留）。 */
const PARAM_TRIM_SCHEMA_MAPS = Object.freeze(new Set([
  'properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions',
]));

/** 值是「单个子 schema」的键。 */
const PARAM_TRIM_SCHEMA_SINGLE = Object.freeze(new Set([
  'items', 'additionalItems', 'additionalProperties', 'unevaluatedProperties',
  'not', 'contains', 'propertyNames', 'if', 'then', 'else',
]));

/** 值是「一组并列子 schema」的键。 */
const PARAM_TRIM_SCHEMA_LIST = Object.freeze(new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']));

/**
 * 数组的元素 schema（折叠形态）：**任何写法都必须给出合法的 `items`** ——
 * provider 对 `type: "array"` 缺 `items` 会直接 400。
 * 能带的信息尽量带（元素类型 / `$ref`），带上就会重复收敛出同一结果（幂等）。
 *
 * @param {any} items 原 items 值。
 * @param {number} depth 元素嵌套层数（只防自引用把递归打死）。
 * @returns {object} 合法的 items 值。
 */
function paramTrimItems(items, depth) {
  if (depth > 4) return {};
  if (items === null || typeof items !== 'object' || Array.isArray(items)) return {};
  if (items.type === 'array') {
    // 元素本身也是数组：同一规则继续收口，保证每一层都带 items。
    return { type: 'array', items: paramTrimItems(items.items, depth + 1) };
  }
  const brief = {};
  if (typeof items.type === 'string') brief.type = items.type;
  if (typeof items.$ref === 'string') brief.$ref = items.$ref;
  return brief;
}

/**
 * 折叠一个超深/自引用的节点：只留类型占位与最要紧的取值域（enum/const/$ref），
 * 数组一律补一个合法的 `items`。这个形状与 `paramTrimSchema` 的输出互相自洽，
 * 所以重复裁剪结果不变（幂等）。
 */
function paramTrimCollapse(node) {
  const out = {};
  if (typeof node.type === 'string') out.type = node.type;
  if (Array.isArray(node.enum)) out.enum = node.enum;
  if (Object.prototype.hasOwnProperty.call(node, 'const')) out.const = node.const;
  if (typeof node.$ref === 'string') out.$ref = node.$ref;
  if (out.type === 'array') out.items = paramTrimItems(node.items, 0);
  return out;
}

/**
 * 递归裁剪一个 schema 节点。
 *
 * @param {any} node 当前节点。
 * @param {number} depth 字段层级（只有 properties 一类映射的成员算一层）。
 * @param {number} level 递归层数（只为封死栈深，与字段层级无关）。
 * @param {Set<object>} path 当前递归栈上的对象（防止内存里的循环引用打死递归）。
 * @param {{left: number}} budget 剩余节点预算（只封死输出规模）。
 * @returns {any} 裁剪后的新节点（标量原样返回）。
 */
function paramTrimSchema(node, depth, level, path, budget) {
  if (node === null || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((item) => paramTrimSchema(item, depth, level, path, budget));
  if (depth >= PARAM_TRIM_MAX_DEPTH || level >= PARAM_TRIM_MAX_LEVEL
    || budget.left <= 0 || path.has(node)) {
    return paramTrimCollapse(node);
  }
  budget.left -= 1;
  path.add(node);
  try {
    const out = {};
    for (const key of Object.keys(node)) {
      if (PARAM_TRIM_DROP.has(key)) continue;
      const value = node[key];
      if (value === null || typeof value !== 'object') {
        out[key] = value;
        continue;
      }
      if (PARAM_TRIM_SCHEMA_MAPS.has(key)) {
        if (Array.isArray(value)) {
          out[key] = paramTrimSchema(value, depth, level + 1, path, budget);
          continue;
        }
        const child = {};
        for (const name of Object.keys(value)) {
          child[name] = paramTrimSchema(value[name], depth + 1, level + 1, path, budget);
        }
        out[key] = child;
        continue;
      }
      if (PARAM_TRIM_SCHEMA_SINGLE.has(key)) {
        // 值类型/元素类型与父同级：不算字段层级（见 PARAM_TRIM_MAX_DEPTH 的说明）。
        out[key] = paramTrimSchema(value, depth, level + 1, path, budget);
        continue;
      }
      if (PARAM_TRIM_SCHEMA_LIST.has(key)) {
        // 并列子 schema 与父同级：这样折叠后重复裁剪的结果不会漂移。
        out[key] = paramTrimSchema(value, depth, level + 1, path, budget);
        continue;
      }
      // 不认识的键（例如 enum、required 这类数组）原样带上：宁可不裁，也不猜着删结构。
      // 这些值按引用共用、只读序列化，绝不就地改写（见 trimParameterSchema 的说明）。
      out[key] = value;
    }
    return out;
  } finally {
    path.delete(node);
  }
}

/**
 * 参数 schema → 结构骨架（丙档）。纯函数、无副作用、无 I/O。
 *
 * @param {any} parameters 工具定义里的 parameters（JSON Schema 片段）。
 * @returns {any} 裁剪后的新对象；非对象入参原样返回。
 */
function trimParameterSchema(parameters) {
  if (parameters === null || typeof parameters !== 'object') return parameters;
  return paramTrimSchema(parameters, 0, 0, new Set(), { left: PARAM_TRIM_MAX_NODES });
}

/** 读 JSON 文件，任何异常都退回默认值（fail-safe：读不出来就当没配过）。 */
function readJsonFile(file, fallback) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/** 原子写 JSON：先写临时文件再 rename，避免半截文件把下一次读取带崩。 */
function writeJsonFile(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.renameSync(temp, file);
    return true;
  } catch {
    return false;
  }
}

/** 状态归一：只保留布尔开关、去重后的非空字符串名单与夹紧后的预算。 */
function normalizeState(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const toNameList = (value) => Array.isArray(value)
    ? [...new Set(value.filter((name) => typeof name === 'string' && name.length > 0))]
    : [];
  const budgetRaw = Number(source.budget);
  const budget = Number.isFinite(budgetRaw)
    ? Math.min(SLIM_BUDGET_MAX, Math.max(SLIM_BUDGET_MIN, Math.round(budgetRaw)))
    : SLIM_DEFAULT_BUDGET;
  return {
    version: 1,
    enabled: source.enabled === true,
    deny: toNameList(source.deny),
    slim: source.slim === true,
    exempt: toNameList(source.exempt),
    budget,
    paramSlim: source.paramSlim === true,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : null,
  };
}

/**
 * 从调用栈推断注册来源的**包名**。
 *
 * 比 fiber 名可靠：bundle 化之后，有些插件的 fiber 名是模块导出函数名
 * （实测 session-kit 半边报的是 `Include`），而调用栈里一定带着真实文件路径
 * `…/node_modules/<包名>/lib/…`。取第一个在 node_modules 下、且不是 dsh-tools
 * 自己的栈帧。
 *
 * @returns {string|null} 包名（含 scope），推断不出返回 null。
 */
function sourceFromStack() {
  // 这些包是"中间人"：工具注册调用常常发生在它们的回调/包装里，取到它们
  // 只会把归属记成框架名，所以要继续往深处找真正的调用方。
  const FRAMEWORK = new Set(['@deepseek-ai/cordis', '@deepseek-ai/dsh-tools', '@deepseek-ai/schemastery']);
  try {
    const stack = new Error().stack;
    if (typeof stack !== 'string') return null;
    for (const line of stack.split('\n')) {
      if (!line.includes('node_modules')) continue;
      if (line.includes('dsh-injection-tune')) continue;
      // pnpm 布局的路径形如 `.pnpm/<pkg>@<ver>/node_modules/<pkg>/lib/…`，
      // 第一段 node_modules 后面跟的是 `.pnpm`，真正的包在**最后**一段，
      // 所以取所有匹配里的最后一个。
      const segments = [...line.replace(/\\/g, '/').matchAll(/node_modules\/((?:@[^/]+\/)?[^/]+)(?=\/)/g)];
      const last = segments[segments.length - 1];
      if (!last || last[1] === '.pnpm' || FRAMEWORK.has(last[1])) continue;
      return last[1];
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 从上下文取注册来源（插件名）—— 调用栈推断失败时的兜底。
 *
 * 取**最外层**有名字的 fiber：Cordis 的 `fiber.name` 只向上找到最近一个有名字的
 * 祖先，插件内部再 `ctx.plugin(...)` 注册子插件时拿到的是子插件名（实测
 * auto-memory 半边叫 `auto-memory-pre`、内置浏览器半边叫 `tool-browser`），
 * 按来源分框要的是包级名字，所以一路走到根，取最外层那个。
 *
 * `Loader` / `Include` 这类不算名字：它们是加载器/模块导出名，不是"来源"，
 * 遇到就退到就近的子插件名，实在没有就返回 null。
 */
function sourceOfContext(context) {
  const IGNORED = new Set(['root', 'Loader', 'Include', 'Plugin', 'default']);
  try {
    let fiber = context?.fiber;
    if (fiber === undefined || fiber === null) return null;
    let found = null;
    let nearest = null;
    for (let depth = 0; depth < 32 && fiber; depth += 1) {
      const raw = fiber.runtime?.name;
      if (typeof raw === 'string') {
        const name = raw.trim();
        if (name.length > 0 && !IGNORED.has(name)) {
          found = name;
          if (nearest === null) nearest = name;
        }
      }
      const parent = fiber.parent?.fiber;
      if (parent === undefined || parent === null || parent === fiber) break;
      fiber = parent;
    }
    return found ?? nearest;
  } catch {
    return null;
  }
}

/**
 * 包裹 `tools.register`，把「工具名 → 注册它的插件」记下来。
 *
 * 只包裹原型一次（进程级共享表），本插件卸载时不还原 —— 还原会把后加载插件的
 * 捕获一起切断，而这里只是读多写一，留着无害。捕获失败一律静默：这是界面
 * 归属信息，不能因为拿不到就让工具注册失败。
 *
 * @param {object} toolsService 任意一个 tools 服务实例（用它的原型）。
 * @param {(name: string, source: string) => void} onCapture 捕获回调。
 * @returns {() => void} 摘掉本回调的清理函数。
 */
function instrumentRegistry(toolsService, onCapture) {
  const prototype = Object.getPrototypeOf(toolsService);
  if (prototype === null || typeof prototype.register !== 'function') return () => {};
  if (prototype[WRAP_MARK] === undefined) {
    const listeners = new Set();
    const original = prototype.register;
    prototype.register = function patchedRegister(definition) {
      try {
        const name = definition?.name;
        const source = sourceFromStack() ?? sourceOfContext(this?.ctx);
        if (typeof name === 'string' && source !== null) {
          for (const listener of listeners) {
            try { listener(name, source); } catch { /* 归属信息失败不影响注册 */ }
          }
        }
      } catch { /* 同上 */ }
      return original.apply(this, arguments);
    };
    Object.defineProperty(prototype, WRAP_MARK, { value: listeners, enumerable: false });
  }
  const listeners = prototype[WRAP_MARK];
  listeners.add(onCapture);
  return () => { listeners.delete(onCapture); };
}

/**
 * 创建工具可见性门。
 *
 * @param {object} scope 已注入 `tools` / `agents` 的 Cordis 上下文（`ctx.inject` 回调参数）。
 * @param {object} [logger] 日志器（缺省用 scope.logger）。
 * @returns {{snapshot: Function, update: Function, refresh: Function, dispose: Function}} 控制器。
 */
function createToolGate(scope, logger) {
  // 服务必须来自**已声明注入**的上下文：未声明时 `ctx.get` 查的是 isolate 映射，
  // 拿不到实例，`ctx.tools` 更是直接抛 "cannot get property without inject"。
  const ctx = scope;
  // 0.3.0：getAll(scope?) / restrict / register，不再有 view()；
  // 旧宿主：view()。两者取其一即可视为工具服务存在（版本兼容）。
  const toolsService = scope?.tools
    && (typeof scope.tools.getAll === 'function' || typeof scope.tools.view === 'function')
    ? scope.tools
    : null;
  const log = logger ?? scope?.logger ?? { info() {}, warn() {} };
  if (toolsService === null) {
    // 没有工具服务：门不成立，返回一个只读空壳，让界面如实显示"读不到工具表"。
    const emptySnapshot = () => ({
      ok: false,
      error: 'host exposes no tools service',
      enabled: false,
      deny: [],
      slim: false,
      exempt: [],
      budget: SLIM_DEFAULT_BUDGET,
      paramSlim: false,
      updatedAt: null,
      groups: [],
      agents: 0,
      totals: { count: 0, deniedCount: 0, chars: 0, tokens: 0, deniedTokens: 0, activeTokens: 0, effectiveTokens: 0 },
    });
    return { snapshot: emptySnapshot, update: emptySnapshot, refresh: emptySnapshot, dispose: () => {} };
  }

  /** 当前生效状态（内存权威，落盘只是持久化）。 */
  let state = normalizeState(readJsonFile(stateFilePath(), DEFAULT_STATE));
  /** 运行时捕获到的归属（本次进程）。 */
  const captured = new Map();
  /** 上一次抓到的归属（跨重启），仅在没有新捕获时使用。 */
  const learned = new Map(
    Object.entries(readJsonFile(sourcesFilePath(), {})).filter(
      ([name, source]) => typeof name === 'string' && typeof source === 'string',
    ),
  );
  /** agent → 撤掉本插件那层限制的 disposer。 */
  const appliedByAgent = new Map();
  /** agent → 已应用的名单键（相同则跳过，避免自激式重装）。 */
  const appliedKeyByAgent = new Map();
  /** 归属表落盘节流。 */
  let persistTimer = null;
  /** 工具表变化后的重放节流。 */
  let refreshTimer = null;
  /** 当前开启时应当被拒绝执行的工具名（执行侧兜底，见下面的 guard）。 */
  let deniedNow = new Set(state.enabled ? state.deny : []);

  function schedulePersistSources() {
    if (persistTimer !== null) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      const merged = { ...Object.fromEntries(learned) };
      for (const [name, source] of captured) merged[name] = source;
      writeJsonFile(sourcesFilePath(), merged);
    }, 1500);
    persistTimer.unref?.();
  }

  const detach = instrumentRegistry(toolsService, (name, source) => {
    if (captured.get(name) === source) return;
    captured.set(name, source);
    schedulePersistSources();
    // 新归属可能改变分框，通知界面数据已过期；节流后重放限制。
    scheduleRefresh();
  });

  // 精简投影：包装一次性装好，判定随 state 变量自动更新（闭包读的是变量本身）。
  // 0.3.0 的下发出口在 systemPrompt.assemble()，所以两个服务都要看。
  const hooked = instrumentSchemaProjection(toolsService, scope?.systemPrompt ?? null);
  if (hooked === null && typeof logger?.warn === 'function') {
    // 宿主换了投影 API（例如 0.2.2-rc.5 删掉 schemaOf）时，这里必须留下可见痕迹，
    // 否则「说明精简 / 参数裁剪」会静默失效、界面却一切正常。
    logger.warn('[injection-tune] 找不到 systemPrompt.assemble()/definitions()/schemaOf() 投影出口，说明精简与参数裁剪不会生效（宿主投影 API 可能已改名）');
  }
  const mySchemaSlim = (name) => state.slim === true && !state.exempt.includes(name);
  activeSchemaSlim = mySchemaSlim;
  activeSlimBudget = state.budget;
  // 参数裁剪独立于描述精简（两个开关互不牵连），但沿用同一份「豁免」名单：
  // 豁免 = 这个工具的 schema 原样下发，用户不必记两套例外。
  const myParamSlim = (name) => state.paramSlim === true && !state.exempt.includes(name);
  activeParamSlim = myParamSlim;

  /** 当前所有 agent（拿不到就当成空列表：不影响设置读写）。 */
  function listAgents() {
    try {
      const agents = scope.agents;
      if (agents && typeof agents.list === 'function') return agents.list();
    } catch { /* 忽略 */ }
    return [];
  }

  /** 解析一条工具的注册来源。 */
  function resolveSource(name) {
    if (captured.has(name)) return { source: captured.get(name), reason: 'capture' };
    if (learned.has(name)) return { source: learned.get(name), reason: 'learned' };
    if (Object.prototype.hasOwnProperty.call(TOOL_SOURCE_TABLE, name)) {
      return { source: TOOL_SOURCE_TABLE[name], reason: 'table' };
    }
    for (const [prefix, source] of PREFIX_SOURCE_TABLE) {
      if (name.startsWith(prefix)) return { source, reason: 'prefix' };
    }
    return { source: null, reason: 'none' };
  }

  /**
   * 工具定义的内存缓存：被 `restrict({deny})` 隐藏的工具会从 `getAll()` 里
   * 整体消失，但设置页仍须把它列出来（置灰、可恢复），体积统计也依赖它的
   * definition。只在看得见时更新，绝不因隐藏而删除 —— 隐藏是状态，不是删除。
   */
  const definitionCache = new Map();

  /**
   * 由一条 definition 生成清单条目；definition 缺失时退化为可恢复的占位条目。
   * 占位条目不编造体积：工具当前不可见就是「体积未知」，按 0 计，免得把
   * 「已节省 N token」这种统计撑虚。
   *
   * `registered` 区分两件本质不同的事（0.6.5 起）：
   *   · true  —— 工具此刻**真的注册在**某个作用域里，只是可能被 deny 隐藏；
   *   · false —— 工具**根本不存在了**（插件已卸载 / 换了 profile / 子代理没在跑），
   *     它只是从落盘的 deny 名单或归属表里被「回忆」出来的残留条目。
   * 两者的界面语义完全不同：前者勾掉能省 token，后者勾着不省任何东西、只会
   * 让「已卸载插件」永久占据列表（用户 2026-12-09 报的正是这个）。
   *
   * @param {string} name 工具名。
   * @param {object|null} definition 定义（可缺失）。
   * @param {boolean} [registered] 此刻是否真注册；缺省按「有定义即注册」推断。
   */
  function makeToolEntry(name, definition, registered) {
    const known = definition !== null && typeof definition === 'object';
    const description = known ? definition.description : undefined;
    const chars = (() => {
      if (!known) return 0;
      try {
        return JSON.stringify({
          name: definition.name ?? name,
          description: description ?? '',
          parameters: definition.parameters ?? {},
        }).length;
      } catch {
        return 0;
      }
    })();
    // 精简后的体积：同口径，仅 description 换成前 3 句（parameters 不动）。
    const slimChars = (() => {
      if (!known) return 0;
      try {
        return JSON.stringify({
          name: definition.name ?? name,
          description: slimDescription(description, state.budget),
          parameters: definition.parameters ?? {},
        }).length;
      } catch {
        return chars;
      }
    })();
    // 按**当前开关**实际下发时的体积（描述精简与参数裁剪各自独立，与投影同一判定）。
    const effectiveChars = (() => {
      if (!known) return 0;
      const useSlim = mySchemaSlim(name);
      const useTrim = myParamSlim(name);
      if (!useSlim && !useTrim) return chars;
      try {
        return JSON.stringify({
          name: definition.name ?? name,
          description: useSlim ? slimDescription(description, state.budget) : (description ?? ''),
          parameters: useTrim ? trimParameterSchema(definition.parameters ?? {}) : (definition.parameters ?? {}),
        }).length;
      } catch {
        return chars;
      }
    })();
    return {
      name,
      summary: summarizeDescription(description),
      chars,
      tokens: estimateTokens(chars),
      slimChars,
      slimTokens: estimateTokens(slimChars),
      effectiveChars,
      effectiveTokens: estimateTokens(effectiveChars),
      critical: CRITICAL_TOOLS.has(name),
      // 明确用 === true 收口：调用方传 undefined 时按「有定义即注册」推断，
      // 避免历史调用点（只传两个参数）意外把真工具标成残留。
      registered: typeof registered === 'boolean' ? registered : known,
    };
  }

  /**
   * 汇总一份工具清单：跨所有 agent 作用域并集，保留最完整的定义。
   * 全局视图取不到的工具（由 agent 预设注册的）只能从各 agent 的视图里补。
   *
   * 0.3.0 起 `getAll(scope)` 直接返回 `ToolDefinition[]`：对每个作用域取一遍，
   * 得到可见定义并回填缓存。已 deny 的工具会从 getAll 里消失，靠缓存和最后的
   * deny 兜底补回，保证设置页仍看得到已隐藏/已卸载条目（置灰、可恢复）。
   *
   * **registered 的判定（0.6.5）**：前两遍拿到的名字都是宿主**当下真实存在**的
   * 工具（getAll 来自当前注册表，隐藏即被过滤、卸载即消失；缓存条目在最近一次
   * 可见时来自注册表），一律 registered:true；只有从 `state.deny` 名单里
   * 「回忆」出来、且缓存里也没有的名字才 registered:false —— 它们已不在任何
   * 作用域中，留着只为让用户能把配置清掉，但界面必须标成「已卸载」。
   */
  function collectTools() {
    const byName = new Map();
    const scopes = [undefined, ...listAgents().map((agent) => agent)];

    for (const scope of scopes) {
      let definitions;
      try {
        definitions = rawGetAll(toolsService, scope);
      } catch {
        continue;
      }
      if (!Array.isArray(definitions)) continue;
      for (const definition of definitions) {
        const name = definition?.name;
        if (typeof name !== 'string') continue;
        if (definition && typeof definition === 'object') definitionCache.set(name, definition);
        if (byName.has(name)) continue;
        byName.set(name, makeToolEntry(name, definition, true));
      }
    }

    // deny 名单本身也是事实来源：工具被隐藏（缓存里有定义）或当前完全没注册
    // （插件卸载 / 换 profile，缓存里也没有）时，用户配置的名单项仍必须留在
    // 界面上 —— 否则连取消勾选、把配置清掉的入口都没有。
    // 缓存命中 = 真注册但被隐藏（registered:true）；缓存未命中 = 已卸载残留（false）。
    for (const name of state.deny) {
      if (typeof name !== 'string' || name.length === 0 || byName.has(name)) continue;
      const cached = definitionCache.get(name);
      byName.set(name, makeToolEntry(name, cached ?? null, cached !== undefined));
    }
    return byName;
  }

  /** 组装给界面用的快照：工具按注册来源分框，框内按体积降序。 */
  function snapshot() {
    const tools = collectTools();
    const denySet = new Set(state.deny);
    const groups = new Map();
    let totalChars = 0;
    let totalEffective = 0;
    // 只统计**真正会下发**的工具（deny 掉的不进请求），供「实际下发」口径使用。
    let activeChars = 0;
    let activeEffective = 0;
    let deniedChars = 0;
    let deniedCount = 0;
    let staleCount = 0;

    for (const tool of tools.values()) {
      const { source, reason } = resolveSource(tool.name);
      const key = source ?? '\u0000unknown';
      if (!groups.has(key)) {
        groups.set(key, {
          source,
          label: source ?? '未识别来源',
          reason,
          tools: [],
          tokens: 0,
          chars: 0,
          deniedCount: 0,
          staleCount: 0,
        });
      }
      const group = groups.get(key);
      const denied = denySet.has(tool.name);
      const exempt = state.exempt.includes(tool.name);
      const stale = tool.registered !== true;
      group.tools.push({ ...tool, denied, exempt, stale });
      group.tokens += tool.tokens;
      group.chars += tool.chars;
      if (stale) {
        group.staleCount += 1;
        staleCount += 1;
      }
      if (denied) {
        group.deniedCount += 1;
        // 残留条目的体积恒为 0（没有定义），计入也不会撑虚统计；这里照算，
        // 保持「deniedChars 是所有 deny 条目 chars 之和」这一条不变式。
        deniedChars += tool.chars;
        deniedCount += 1;
      }
      totalChars += tool.chars;
      totalEffective += tool.effectiveChars;
      if (!denied) {
        activeChars += tool.chars;
        activeEffective += tool.effectiveChars;
      }
    }

    const ordered = [...groups.values()]
      .map((group) => ({ ...group, tools: group.tools.sort((a, b) => b.tokens - a.tokens) }))
      .sort((a, b) => {
        if (a.source === null) return 1;
        if (b.source === null) return -1;
        return b.tokens - a.tokens;
      });

    return {
      ok: true,
      enabled: state.enabled,
      deny: state.deny,
      slim: state.slim,
      exempt: state.exempt,
      budget: state.budget,
      paramSlim: state.paramSlim,
      updatedAt: state.updatedAt,
      groups: ordered,
      agents: listAgents().length,
      totals: {
        count: tools.size,
        deniedCount,
        // 已卸载插件的残留条目数：界面用它显示「N 项已卸载」并给出清理按钮。
        staleCount,
        chars: totalChars,
        tokens: estimateTokens(totalChars),
        deniedTokens: estimateTokens(deniedChars),
        // 「实际下发」口径：不含已隐藏工具，且描述精简 / 参数裁剪 / 豁免都已计入。
        activeTokens: estimateTokens(activeChars),
        effectiveTokens: estimateTokens(activeEffective),
      },
    };
  }

  /** 把当前名单同步到每个 agent 作用域（先撤旧层，再按需装新层）。 */
  function applyRestrictions() {
    // 装新限制之前刷新定义缓存：此刻旧名单仍生效，即将被隐藏的工具还看得见。
    // 冷启动（尚无旧层）、新增 deny、agent 上线三种情况都由这一处覆盖。
    collectTools();
    const agents = listAgents();
    const seen = new Set();
    for (const agent of agents) {
      seen.add(agent);
      let scoped;
      try {
        scoped = agent?.ctx?.tools;
      } catch {
        continue;
      }
      if (!scoped || typeof scoped.restrict !== 'function') continue;

      // 0.3.0 的 restrict({deny}) 接受任意名字（含尚未注册的工具），不再需要
      // restrictableNames 交集；但保留的 run_code 是宿主级 PTC 入口，禁止下发。
      const names = (state.enabled ? state.deny : []).filter((name) => name !== 'run_code');
      const key = names.slice().sort().join('\u0000');
      if (appliedKeyByAgent.get(agent) === key) continue;

      const previous = appliedByAgent.get(agent);
      if (typeof previous === 'function') {
        appliedByAgent.delete(agent);
        appliedKeyByAgent.delete(agent);
        try { previous(); } catch { /* 已随 agent 销毁 */ }
      }
      if (names.length === 0) {
        appliedKeyByAgent.set(agent, key);
        continue;
      }
      try {
        const dispose = scoped.restrict({ deny: names });
        appliedByAgent.set(agent, typeof dispose === 'function' ? dispose : () => {});
        appliedKeyByAgent.set(agent, key);
        log.info(`dsh-injection-tune: 工具门已对 agent ${agent.id ?? '?'} 隐藏 ${names.length} 个工具`);
      } catch (error) {
        log.warn(`dsh-injection-tune: 工具门在 agent ${agent.id ?? '?'} 上未生效：%o`, error);
      }
    }
    // agent 已下线：撤层并清账，避免持有已销毁对象。
    for (const [agent, dispose] of [...appliedByAgent]) {
      if (seen.has(agent)) continue;
      appliedByAgent.delete(agent);
      appliedKeyByAgent.delete(agent);
      try { dispose(); } catch { /* 忽略 */ }
    }
  }

  function scheduleRefresh() {
    if (refreshTimer !== null) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      try { applyRestrictions(); } catch (error) { log.warn('dsh-injection-tune: 工具门重放失败 %o', error); }
    }, 250);
    refreshTimer.unref?.();
  }

  /** 落盘 + 立刻生效。 */
  function persist() {
    state = { ...state, updatedAt: new Date().toISOString() };
    activeSlimBudget = state.budget;
    deniedNow = new Set(state.enabled ? state.deny : []);
    writeJsonFile(stateFilePath(), state);
    applyRestrictions();
    return state;
  }

  /**
   * 处理界面提交：允许只带其中一个字段。
   *
   * @param {object} patch `{enabled?: boolean, deny?: string[], toggle?: {name, denied}}`
   * @returns {object} 应用后的完整快照。
   */
  function update(patch) {
    const source = patch && typeof patch === 'object' ? patch : {};
    if (typeof source.enabled === 'boolean') state = { ...state, enabled: source.enabled };
    if (Array.isArray(source.deny)) state = normalizeState({ ...state, deny: source.deny });
    if (typeof source.slim === 'boolean') state = normalizeState({ ...state, slim: source.slim });
    if (typeof source.paramSlim === 'boolean') state = normalizeState({ ...state, paramSlim: source.paramSlim });
    if (source.budget !== undefined) state = normalizeState({ ...state, budget: source.budget });
    // 清理已卸载插件的残留名单项：把当前「不在任何作用域里」的名字从 deny 中删掉。
    // 这是唯一会**自动**动名单的入口，必须由用户显式点击，绝不后台静默清理 ——
    // 用户可能就是故意留着某个暂时没加载的工具。
    if (source.pruneStale === true) {
      const registered = new Set();
      for (const tool of collectTools().values()) {
        if (tool.registered === true) registered.add(tool.name);
      }
      const kept = state.deny.filter((name) => registered.has(name));
      if (kept.length !== state.deny.length) {
        state = normalizeState({ ...state, deny: kept });
      }
    }
    if (source.exemptToggle && typeof source.exemptToggle === 'object') {
      const name = source.exemptToggle.name;
      if (typeof name === 'string' && name.length > 0) {
        const exemptSet = new Set(state.exempt);
        if (source.exemptToggle.exempt === true) exemptSet.add(name);
        else exemptSet.delete(name);
        state = normalizeState({ ...state, exempt: [...exemptSet] });
      }
    }
    if (source.toggle && typeof source.toggle === 'object') {
      const name = source.toggle.name;
      if (typeof name === 'string' && name.length > 0) {
        const denySet = new Set(state.deny);
        if (source.toggle.denied === true) denySet.add(name);
        else denySet.delete(name);
        state = normalizeState({ ...state, deny: [...denySet] });
      }
    }
    state = persist();
    return snapshot();
  }

  /**
   * 单工具裁剪预览：界面展开「精简预览 / 原文对照」子栏时按需调用。
   *
   * 按需现算（不缓存、不随快照下发）——预览只在展开状态下才花算力，
   * 豁免与预算变化后界面重新拉一次即可拿到新结果。
   *
   * @param {string} name 工具名。
   * @returns {object} `{ok, found, exempt, budget, parts, slim}`；找不到工具时 found:false。
   */
  function preview(name) {
    if (typeof name !== 'string' || name.length === 0) {
      return { ok: false, error: 'preview requires a tool name' };
    }
    let definition = null;
    for (const agentOrNull of [undefined, ...listAgents()]) {
      try {
        const definitions = rawGetAll(toolsService, agentOrNull);
        const candidate = Array.isArray(definitions)
          ? definitions.find((item) => item?.name === name)
          : null;
        if (candidate) { definition = candidate; break; }
      } catch { /* 下一个作用域再试 */ }
    }
    // 已隐藏的工具不在 visible 里；预览仍应能查到定义，别回 found:false。
    if (!definition) definition = definitionCache.get(name) ?? null;
    if (!definition) return { ok: true, found: false, name };
    const original = typeof definition.description === 'string' ? definition.description : '';
    const ineffective = state.exempt.includes(name) || state.slim !== true;
    // 未生效（豁免 / 精简关）时回传「全 kept」明细与原文，界面可以统一按 parts 渲染。
    if (ineffective) {
      return {
        ok: true,
        found: true,
        name,
        exempt: true,
        budget: state.budget,
        original,
        parts: [{ text: original, kept: true }],
        slim: original,
      };
    }
    const result = slimParts(original, state.budget);
    return {
      ok: true,
      found: true,
      name,
      exempt: false,
      budget: state.budget,
      original,
      parts: result.parts,
      slim: result.slim,
    };
  }

  // agent 上线：立刻装当前名单；下线：撤层。
  scope.on('agent/created', () => { scheduleRefresh(); });
  scope.on('agent/disposed', () => { scheduleRefresh(); });
  // 工具表变化（插件装载/卸载可能会重新注册工具）：节流后重放。
  scope.on('tools/change', () => { scheduleRefresh(); });

  /**
   * 执行侧兜底：`restrict()` 只过滤**继承来的**工具，agent 自己那一层注册的工具
   * 摘不掉。那种情况下可见性半边做不到，但至少不能让人以为"停用了却还能跑"——
   * 由全局 guard 拒绝执行并说明去哪儿恢复。
   */
  const releaseGuard = typeof toolsService.guard === 'function'
    ? toolsService.guard((exec) => {
      const name = typeof exec?.name === 'string' ? exec.name : '';
      if (name.length === 0 || !deniedNow.has(name)) return undefined;
      return `工具 "${name}" 已在「注入调优 → 工具可见性门」中停用；需要时到该设置页取消勾选。`;
    })
    : () => {};

  // 插件加载时若已有会话在跑，也要把当前名单装上。
  scheduleRefresh();

  return {
    snapshot,
    update,
    preview,
    refresh: () => { applyRestrictions(); return snapshot(); },
    dispose: () => {
      if (persistTimer !== null) clearTimeout(persistTimer);
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      persistTimer = null;
      refreshTimer = null;
      if (activeSchemaSlim === mySchemaSlim) {
        activeSchemaSlim = null;
        activeSlimBudget = null;
        resetSlimCache();
      }
      if (activeParamSlim === myParamSlim) activeParamSlim = null;
      detach();
      try { releaseGuard(); } catch { /* 忽略 */ }
      for (const dispose of appliedByAgent.values()) {
        try { dispose(); } catch { /* 忽略 */ }
      }
      appliedByAgent.clear();
      appliedKeyByAgent.clear();
    },
  };
}

export {
  createToolGate,
  summarizeDescription,
  slimDescription,
  slimParts,
  trimParameterSchema,
  SLIM_DEFAULT_BUDGET,
  SLIM_BUDGET_MIN,
  SLIM_BUDGET_MAX,
  estimateTokens,
  normalizeState,
  TOOL_SOURCE_TABLE,
  PREFIX_SOURCE_TABLE,
  CRITICAL_TOOLS,
  stateFilePath,
  sourcesFilePath,
};
