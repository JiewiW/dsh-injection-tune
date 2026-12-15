/**
 * test/tool-gate.test.mjs —— 工具可见性门的单元测试（node:test + ESM）。
 *
 * 为什么单独一个 .mjs：`test/host.test.js` 是 CJS 的 `require(...)`，而本包已转 ESM
 * （type: module），那个文件在 Node 22 下会直接报错。这里不再往坏掉的壳里加用例，
 * 用 `.mjs` + `npm run test:gate` 单独跑。
 *
 * 覆盖：
 *   1. 工具清单按注册来源分框（对照表 / 前缀 / 未识别）；
 *   2. 描述 → 完整功能说明（去 Markdown、压成单段、不截断）；
 *   3. 开启后对每个 agent 装 restrict({deny})，关闭后撤销；
 *   4. 未知工具名（已卸载）必须被交集筛掉，绝不把 restrict 打挂；
 *   5. toggle 单条、名单去重。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

/** 每个用例一个独立 HOME，避免用例之间共享 sidecar 状态。 */
function isolateHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gate-'));
  process.env.USERPROFILE = dir;
  process.env.HOME = dir;
  return dir;
}

/** tools 服务替身：0.3.0 契约，getAll(scope) 返回 ToolDefinition[]，restrict 可装 deny。 */
class FakeTools {
  constructor(views) {
    this.views = views;
    this.restrictCalls = [];
    this.active = null;
  }
  register(definition) { this.registered = definition?.name; return () => {}; }
  getAll(scope) {
    const map = scope === undefined ? this.views.global : this.views.agent;
    return [...map.values()];
  }
  restrict(filter) {
    this.restrictCalls.push(filter);
    this.active = filter;
    return () => { this.active = null; };
  }
  /**
   * 模拟 0.3.0 的 tools provider 输出（`systemPrompt.assemble()` 下发的就是它）。
   * 投影钩子装在这个 provider 结果之外，getAll 本身必须原样直通。
   */
  schemas() {
    // provider 每次 assembly 都带 agent scope 调 getAll，旧版这里写死 agent 视图。
    return this.getAll('agent-scope').map((definition) => ({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    }));
  }
}

const AGENT_DEFS = new Map([
  // 描述故意超过旧版 58 字符上限：断言完整下发，不补省略号（界面负责换行）。
  // 四个完整句：精简模式用例需要「多于 3 句」的夹具，3 句会按原样返回。
  ['read', { name: 'read', description: 'Read a UTF-8 text file. Use offset/limit to page.\n\nPaths are resolved against the workspace root; binary files are rejected. Never read files above the workspace root.', parameters: { type: 'object' } }],
  ['browser_open', { name: 'browser_open', description: '打开一个浏览器标签页并导航到指定 URL。', parameters: {} }],
  ['memory_note', { name: 'memory_note', description: 'Write a note into long-term memory. Notes persist across sessions. Keep each note short. Use tags to group related notes. Notes are visible to later sessions through recall.', parameters: {} }],
  ['mystery_tool', { name: 'mystery_tool', description: 'Something nobody claims.', parameters: {} }],
]);

/**
 * 0.3.0 宿主替身：`systemPrompt.assemble()` 是模型侧工具表的**唯一出口**
 * （本插件的投影钩子装在这个原型上）。`assemble` 必须挂在原型上才和真宿主同形。
 *
 * @param {object} tools 提供 `schemas()` 的工具服务替身。
 * @returns {object} systemPrompt 替身（同时挂到 `tools.systemPrompt` 上便于断言）。
 */
function attachSystemPrompt(tools) {
  class FakeSystemPrompt {
    async assemble() {
      return { sections: [], contexts: [], variables: {}, tools: tools.schemas() };
    }
  }
  tools.systemPrompt = new FakeSystemPrompt();
  return tools.systemPrompt;
}

/** 搭一个最小宿主：ctx.tools / ctx.systemPrompt / ctx.logger / ctx.on / ctx.get('agents')。 */
async function createHarness(moduleUrl) {
  const { createToolGate } = await import(moduleUrl);
  const scopedTools = new FakeTools({ global: new Map(), agent: AGENT_DEFS });
  const globalTools = new FakeTools({ global: new Map(), agent: AGENT_DEFS });
  const systemPrompt = attachSystemPrompt(globalTools);
  // 真宿主里全局 ctx.tools 与 agent.ctx.tools 是同一个服务、同一个 systemPrompt；
  // 这里两个替身共享同一个 systemPrompt 实例，投影断言才与真实下发一致。
  scopedTools.systemPrompt = systemPrompt;
  const agents = [{ id: 'a1', ctx: { tools: scopedTools } }];
  const logs = [];
  // createToolGate 收到的是 `ctx.inject` 回调里的上下文：服务直接挂在它上面。
  const scope = {
    tools: globalTools,
    systemPrompt,
    agents: { list: () => agents },
    logger: { info: (m) => logs.push(['info', m]), warn: (m) => logs.push(['warn', m]) },
    on: () => () => {},
  };
  return { gate: createToolGate(scope, scope.logger), scopedTools, globalTools, systemPrompt, logs };
}

const MODULE_URL = new URL('../lib/tool-gate.js', import.meta.url).href;

/**
 * 从宿主 `systemPrompt.assemble()` 出口按名字取一条投影 —— 与模型实际拿到的完全一致。
 * 0.3.0 起工具 schema 只经这一个出口下发（0.7.7 曾钩 getAll，会破坏 ToolStep 的
 * 对象身份判定，已修）。
 */
async function projectedOf(tools, name) {
  const { tools: schemas } = await tools.systemPrompt.assemble();
  return schemas.find((schema) => schema.name === name);
}

/**
 * 真实内核的 Tools 服务是**单实例**：agent.ctx.tools 与插件级 ctx.tools 指向它，
 * restrict 装在 layers 上，view(agent).visible 会过滤 deny，而 knownNames /
 * restrictableNames 保留限制之前的名字事实。上面那个 FakeTools 两个实例是老用例
 * 的历史夹具，这里另做一个能复现「已隐藏工具从 visible 消失」的替身。
 */
class ScopedFakeTools {
  constructor(allDefs, globalNames) {
    this.allDefs = allDefs;
    this.globalNames = globalNames;
    this.deny = new Set();
  }
  register() { return () => {}; }
  getAll(scope) {
    const isGlobal = scope === undefined;
    const names = isGlobal ? this.globalNames : [...this.allDefs.keys()];
    const result = [];
    for (const name of names) {
      if (!isGlobal && this.deny.has(name)) continue;
      const def = this.allDefs.get(name);
      if (def) result.push(def);
    }
    return result;
  }
  restrict(filter) {
    this.deny = new Set(filter.deny ?? []);
    return () => { this.deny = new Set(); };
  }
  schemas() {
    return this.getAll().map((definition) => ({
      name: definition.name, description: definition.description, parameters: definition.parameters,
    }));
  }
}

/** 只有 read 注册在全局层；mystery_tool 只活在 agent 层，且来源未识别。 */
async function createScopedHarness(moduleUrl) {
  const { createToolGate } = await import(moduleUrl);
  const defs = new Map([
    ['read', { name: 'read', description: 'Read a UTF-8 text file.', parameters: { type: 'object' } }],
    ['mystery_tool', { name: 'mystery_tool', description: 'Agent-plane only, source unknown.', parameters: {} }],
  ]);
  const tools = new ScopedFakeTools(defs, ['read']);
  const agents = [{ id: 'a1', ctx: { tools } }];
  const scope = {
    tools,
    agents: { list: () => agents },
    logger: { info: () => {}, warn: () => {} },
    on: () => () => {},
  };
  return { gate: createToolGate(scope, scope.logger), tools };
}

test('按注册来源分框、描述完整下发（不省略）', async () => {
  isolateHome();
  const { gate } = await createHarness(MODULE_URL);
  try {
    const snapshot = gate.snapshot();
    assert.equal(snapshot.totals.count, 4);
    const reasons = Object.fromEntries(snapshot.groups.map((g) => [g.label, g.reason]));
    assert.equal(reasons['@deepseek-ai/dsh-tool-fs'], 'table');
    assert.equal(reasons['dsh-builtin-browser'], 'prefix');
    assert.equal(reasons['@a9i5k4/dsh-auto-memory'], 'prefix');
    assert.equal(reasons['未识别来源'], 'none');

    const tools = snapshot.groups.flatMap((g) => g.tools);
    const read = tools.find((t) => t.name === 'read');
    // 跨行的 Markdown 正文压成单段，但内容一个字都不许少。
    assert.equal(read.summary, 'Read a UTF-8 text file. Use offset/limit to page. Paths are resolved against the workspace root; binary files are rejected. Never read files above the workspace root.');
    assert.ok(!read.summary.includes('…'), '长描述不得补省略号');
    assert.equal(read.critical, true);
    assert.equal(tools.find((t) => t.name === 'browser_open').summary, '打开一个浏览器标签页并导航到指定 URL。');
  } finally {
    gate.dispose();
  }
});

test('开启后装 restrict，关闭后撤销', async () => {
  isolateHome();
  const { gate, scopedTools } = await createHarness(MODULE_URL);
  try {
    const updated = gate.update({ enabled: true, deny: ['browser_open'] });
    assert.equal(updated.enabled, true);
    assert.deepEqual(scopedTools.restrictCalls, [{ deny: ['browser_open'] }]);
    assert.equal(updated.groups.flatMap((g) => g.tools).find((t) => t.name === 'browser_open').denied, true);
    assert.ok(updated.totals.deniedTokens > 0);

    gate.update({ enabled: false });
    assert.equal(scopedTools.active, null);
  } finally {
    gate.dispose();
  }
});

test('未知工具名也随 deny 下发（0.3.0 restrict 接受任意名字）', async () => {
  isolateHome();
  const { gate, scopedTools } = await createHarness(MODULE_URL);
  try {
    gate.update({ enabled: true, deny: ['read', 'ghost_tool'] });
    assert.deepEqual(scopedTools.restrictCalls[0], { deny: ['read', 'ghost_tool'] });
  } finally {
    gate.dispose();
  }
});

test('toggle 单条并去重落盘', async () => {
  isolateHome();
  const { gate } = await createHarness(MODULE_URL);
  try {
    const once = gate.update({ toggle: { name: 'memory_note', denied: true } });
    assert.deepEqual(once.deny, ['memory_note']);
    const twice = gate.update({ deny: ['memory_note', 'memory_note', ''] });
    assert.deepEqual(twice.deny, ['memory_note']);
    const off = gate.update({ toggle: { name: 'memory_note', denied: false } });
    assert.deepEqual(off.deny, []);
  } finally {
    gate.dispose();
  }
});

// ── 精简模式（slim）─────────────────────────────────────────────────────────

test('slimDescription：加权裁剪——预算内原样，超预算保纪律句、裁叙述句', async () => {
  const { slimDescription } = await import(MODULE_URL);
  const four = 'First sentence. Second one! Third? Fourth here. Fifth tail.';
  // 全文低于预算 → 原样返回（不引入空格虚胖）。
  assert.equal(slimDescription(four), four);
  // 压预算：第 1 句恒留，其余按分装预算。
  const tight = slimDescription(four, 30);
  assert.ok(tight.startsWith('First sentence.'), '第 1 句恒留');
  assert.ok(tight.length <= 30 + 15, '装入预算（允许最后一句整句略超出的空隙由实现决定，这里放宽到一句长）');
  assert.equal(slimDescription(undefined), '');
  assert.equal(slimDescription(null), '');
  assert.equal(slimDescription(''), '');
  // 纪律句加权：never 句优先于普通叙述句。
  const mixed = 'This tool paints pixels. You must close the file first. Colors look nice.';
  const picked = slimDescription(mixed, 60);
  assert.ok(picked.includes('must close the file'), 'must 纪律句应保留');
  assert.ok(!picked.includes('Colors look nice'), '弱叙述句被裁');
  // 中文纪律句。
  const zh = '这个工具用来整理目录。禁止删除系统文件。界面很美观。';
  const zhPicked = slimDescription(zh, 20);
  assert.ok(zhPicked.includes('禁止删除系统文件'), '中文禁止句应保留');
});

test('精简模式：预算可调且夹紧，update 落盘、snapshot 回传，schemas 投影按状态生效', async () => {
  isolateHome();
  const { gate, scopedTools, globalTools } = await createHarness(MODULE_URL);
  const definition = AGENT_DEFS.get('read');
  try {
    // 默认关：投影原样。
    assert.equal(gate.snapshot().slim, false);
    assert.equal(gate.snapshot().budget, 320);
    assert.equal((await projectedOf(scopedTools, 'read')).description, definition.description);

    // 预算夹紧：越界回落边界值。
    assert.equal(gate.update({ budget: 1 }).budget, 80);
    assert.equal(gate.update({ budget: 99999 }).budget, 4000);
    assert.equal(gate.update({ budget: 150 }).budget, 150);

    const slimOn = gate.update({ slim: true });
    assert.equal(slimOn.slim, true);
    // 同一原型：globalTools / scopedTools 共享同一个 systemPrompt 包装，都生效。
    const projected = await projectedOf(scopedTools, 'read');
    assert.notEqual(projected.description, definition.description);
    assert.ok(projected.description.length < definition.description.length);
    assert.ok(projected.description.includes('Never read files above'), 'never 纪律句按权重保留');
    assert.ok(!projected.description.includes('Use offset/limit'), '无权重叙述句被裁');
    // 投影是新对象，存储里的 definition 原封不动。
    assert.equal(definition.description.includes('workspace root'), true);
    assert.deepEqual(Object.keys(projected).sort(), ['description', 'name', 'parameters'].sort());

    // 豁免：read 恢复完整，其余仍精简。
    const withExempt = gate.update({ exemptToggle: { name: 'read', exempt: true } });
    assert.deepEqual(withExempt.exempt, ['read']);
    assert.equal((await projectedOf(scopedTools, 'read')).description, definition.description);
    const other = await projectedOf(scopedTools, 'memory_note');
    assert.notEqual(other.description, AGENT_DEFS.get('memory_note').description);

    // 豁免可撤销。
    gate.update({ exemptToggle: { name: 'read', exempt: false } });
    assert.notEqual((await projectedOf(scopedTools, 'read')).description, definition.description);

    // snapshot 每工具带 slimTokens 与 exempt。
    const snap = gate.snapshot();
    const row = snap.groups.flatMap((g) => g.tools).find((t) => t.name === 'read');
    assert.equal(typeof row.slimTokens, 'number');
    assert.equal(row.exempt, false);

    // 关掉精简：全体恢复原样；豁免名单与预算保留。
    const slimOff = gate.update({ slim: false });
    assert.equal(slimOff.slim, false);
    assert.equal((await projectedOf(scopedTools, 'read')).description, definition.description);
    assert.equal(slimOff.budget, 150);
    assert.deepEqual(globalTools === scopedTools, false);
  } finally {
    gate.dispose();
  }
});

test('preview：按需返回裁剪明细（kept 标记 + slim 文本），未知工具 found:false', async () => {
  isolateHome();
  const { gate } = await createHarness(MODULE_URL);
  try {
    gate.update({ slim: true, budget: 150 });
    const probe = gate.preview('read');
    assert.equal(probe.ok, true);
    assert.equal(probe.found, true);
    assert.equal(probe.budget, 150);
    assert.equal(probe.exempt, false, '精简开启且未豁免 → 生效中');
    assert.ok(Array.isArray(probe.parts) && probe.parts.length > 1, '原文切成多句');
    assert.equal(probe.parts[0].kept, true, '第 1 句恒留');
    assert.ok(probe.parts.some((p) => p.kept && p.text.includes('Never')), '纪律句标 kept');
    assert.ok(probe.parts.some((p) => !p.kept), '有被裁的句子才有对照意义');
    assert.ok(probe.slim.includes('Never'), 'slim 文本含纪律句');
    assert.ok(probe.slim.length < probe.original.length, 'slim 短于原文');

    // 豁免后：exempt=true，parts 仍是全 kept 之外的明细无关紧要，slim 应为原文。
    gate.update({ exemptToggle: { name: 'read', exempt: true } });
    const exempted = gate.preview('read');
    assert.equal(exempted.exempt, true);
    assert.equal(exempted.slim, AGENT_DEFS.get('read').description);

    // 精简关：同样视为未生效。
    gate.update({ slim: false, exemptToggle: { name: 'read', exempt: false } });
    assert.equal(gate.preview('read').exempt, true);

    // 未知工具。
    const missing = gate.preview('no_such_tool');
    assert.equal(missing.found, false);
  } finally {
    gate.dispose();
  }
});

test('dispose 后投影回到透传（精简不再生效）', async () => {
  isolateHome();
  const { gate, scopedTools } = await createHarness(MODULE_URL);
  gate.update({ slim: true, budget: 150 });
  assert.notEqual((await projectedOf(scopedTools, 'read')).description, AGENT_DEFS.get('read').description);
  gate.dispose();
  assert.equal((await projectedOf(scopedTools, 'read')).description, AGENT_DEFS.get('read').description);
});

test('精简缓存：描述变化立即失效，预算变化按新预算重算', async () => {
  isolateHome();
  const first = {
    name: 'cached_tool',
    description: 'First sentence here. Padding sentence one is quite long indeed. Padding sentence two is also long. Never skip the guard.',
    parameters: {},
  };
  const { gate, tools } = await createParamHarness({ cached_tool: first });
  try {
    gate.update({ slim: true, budget: 80 });
    const before = (await projectedOf(tools, 'cached_tool')).description;
    assert.ok(before.length < first.description.length, '超预算的叙述句被裁');
    assert.ok(before.includes('Never skip the guard.'), '纪律句按权重保留');

    // 同名工具换了描述（插件升级 / 换注册者）：缓存必须按文本失效，不能下发上一版。
    const second = 'Totally new first sentence. Another new sentence for padding and more filler words here. Never skip the guard.';
    tools.defs.set('cached_tool', { ...first, description: second });
    assert.equal(
      (await projectedOf(tools, 'cached_tool')).description,
      'Totally new first sentence. Never skip the guard.',
    );

    // 预算变化同样用新预算重算：放到 4000 后整段保留（只做空白归一）。
    gate.update({ budget: 4000 });
    assert.equal((await projectedOf(tools, 'cached_tool')).description, second);
  } finally {
    gate.dispose();
  }
});

// ── 回归：已停用的工具必须留在名单里，否则设置页连恢复入口都没有 ────────────

test('隐藏 agent 层工具：「未识别来源」分组不消失，置灰态与节省统计都在', async () => {
  isolateHome();
  const { gate } = await createScopedHarness(MODULE_URL);
  try {
    const before = gate.snapshot();
    assert.ok(before.groups.some((g) => g.reason === 'none' && g.tools.some((t) => t.name === 'mystery_tool')));

    const after = gate.update({ enabled: true, deny: ['mystery_tool'] });
    const unknown = after.groups.find((g) => g.reason === 'none');
    assert.ok(unknown, '「未识别来源」分组不得整体消失');
    const row = unknown.tools.find((t) => t.name === 'mystery_tool');
    assert.ok(row, '被隐藏的工具行仍在，用户才有恢复入口');
    assert.equal(row.denied, true, '界面据此把整行置灰');
    assert.ok(row.tokens > 0, '体积信息由定义缓存保留');
    assert.equal(row.summary, 'Agent-plane only, source unknown.', '描述也由缓存保留');
    assert.equal(after.totals.count, 2, '总数不受隐藏影响');
    assert.equal(after.totals.deniedCount, 1, '节省统计计入已隐藏工具');
    assert.ok(after.totals.deniedTokens > 0);
    assert.deepEqual(after.deny, ['mystery_tool']);

    // 全局层工具与 agent 层工具同时隐藏：两条采集路径都要能列出来。
    const both = gate.update({ deny: ['read', 'mystery_tool'] });
    assert.equal(both.totals.deniedCount, 2);
    assert.ok(both.groups.flatMap((g) => g.tools).some((t) => t.name === 'read' && t.denied === true));

    // 恢复：撤掉 deny 后重新可见，状态翻回激活。
    const restored = gate.update({ deny: [] });
    const restoredRow = restored.groups.flatMap((g) => g.tools).find((t) => t.name === 'mystery_tool');
    assert.equal(restoredRow.denied, false);
    assert.equal(restored.totals.deniedCount, 0);
  } finally {
    gate.dispose();
  }
});

test('名单里当前未注册的工具仍列出（可恢复、可清理），并随 deny 下发（0.3.0）', async () => {
  isolateHome();
  const { gate, tools } = await createScopedHarness(MODULE_URL);
  try {
    const snap = gate.update({ enabled: true, deny: ['ghost_agent_tool'] });
    const row = snap.groups.flatMap((g) => g.tools).find((t) => t.name === 'ghost_agent_tool');
    assert.ok(row, '当前不可见、但已写进名单的条目不得消失');
    assert.equal(row.denied, true, '界面据此置灰');
    assert.equal(row.tokens, 0, '体积未知就不编造');
    assert.equal(snap.totals.deniedCount, 1);
    assert.equal(tools.deny.has('ghost_agent_tool'), true, '0.3.0 restrict 接受尚未注册的名字，可直接下发');

    // 用户仍能从界面取消勾选把它从名单里清掉。
    const cleared = gate.update({ deny: [] });
    assert.equal(cleared.groups.flatMap((g) => g.tools).some((t) => t.name === 'ghost_agent_tool'), false);
    assert.equal(cleared.totals.deniedCount, 0);
  } finally {
    gate.dispose();
  }
});

test('已停用工具的 preview 仍能查到定义（不报 found:false）', async () => {
  isolateHome();
  const { gate } = await createScopedHarness(MODULE_URL);
  try {
    gate.update({ enabled: true, slim: true, deny: ['mystery_tool'] });
    const probe = gate.preview('mystery_tool');
    assert.equal(probe.ok, true);
    assert.equal(probe.found, true);
    assert.equal(probe.original, 'Agent-plane only, source unknown.');
    assert.equal(gate.preview('no_such_tool').found, false, '真·未知工具仍报未找到');
  } finally {
    gate.dispose();
  }
});

test('已卸载插件的残留条目被标成 stale，真注册的隐藏工具不标（0.6.5）', async () => {
  isolateHome();
  const { gate } = await createScopedHarness(MODULE_URL);
  try {
    const snap = gate.update({ enabled: true, deny: ['mystery_tool', 'ghost_agent_tool'] });
    const rows = snap.groups.flatMap((g) => g.tools);

    // mystery_tool 仍在 knownNames 里（注册表事实），只是被 deny 隐藏 —— 它真存在。
    const hidden = rows.find((t) => t.name === 'mystery_tool');
    assert.ok(hidden, '被隐藏的真工具行必须还在');
    assert.equal(hidden.denied, true);
    assert.equal(hidden.stale, false, '真注册的工具不得被标成已卸载');
    assert.equal(hidden.registered, true);

    // ghost_agent_tool 只从 deny 名单里被「回忆」出来，任何作用域都没有它。
    const ghost = rows.find((t) => t.name === 'ghost_agent_tool');
    assert.ok(ghost, '残留条目仍须列出，否则用户无法清理');
    assert.equal(ghost.stale, true, '界面据此标「已卸载」');
    assert.equal(ghost.registered, false);
    assert.equal(ghost.tokens, 0);

    // 统计口径：只数残留条目，不把被隐藏的真工具算进去。
    assert.equal(snap.totals.staleCount, 1);
    assert.equal(snap.totals.deniedCount, 2);
    const unknownGroup = snap.groups.find((g) => g.reason === 'none');
    assert.equal(unknownGroup.staleCount, 1, '分组级也要给出残留计数');
  } finally {
    gate.dispose();
  }
});

test('pruneStale 只清残留名单项，真注册的 deny 项原样保留', async () => {
  isolateHome();
  const { gate, tools } = await createScopedHarness(MODULE_URL);
  try {
    gate.update({ enabled: true, deny: ['mystery_tool', 'ghost_agent_tool', 'ghost_second'] });
    const pruned = gate.update({ pruneStale: true });

    assert.deepEqual(pruned.deny, ['mystery_tool'], '残留项被清掉，真工具项保留');
    assert.equal(pruned.totals.staleCount, 0, '清完不再有残留');
    assert.equal(pruned.totals.deniedCount, 1);
    const names = pruned.groups.flatMap((g) => g.tools).map((t) => t.name);
    assert.equal(names.includes('ghost_agent_tool'), false);
    assert.equal(names.includes('ghost_second'), false);
    assert.equal(names.includes('mystery_tool'), true, '真工具不能被顺手清掉');
    // 清理后 deny 名单只剩真工具，下发的 restrict 与之同步。
    assert.deepEqual([...tools.deny].sort(), ['mystery_tool']);

    // 幂等：没有残留时再点一次不改变任何东西。
    const again = gate.update({ pruneStale: true });
    assert.deepEqual(again.deny, ['mystery_tool']);
  } finally {
    gate.dispose();
  }
});

// ── 参数 schema 裁剪（丙档：纯机械、零 LLM）───────────────────────────────────

/**
 * 夹具：照着真实 bash / read 一类 schema 的形状写 —— 顶层注解、字段注解、
 * 数值/长度约束、嵌套对象、数组元素对象、additionalProperties:false 全都在。
 * 每次都返回新对象，避免用例之间互相改坏。
 */
function bashLikeSchema() {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: {
      command: { type: 'string', title: 'Command', description: 'Shell command to run', minLength: 1 },
      timeoutMs: { type: 'number', default: 120000, minimum: 1, maximum: 600000, description: 'Timeout in ms' },
      sandbox_permissions: { type: 'string', description: 'Sandbox level', enum: ['workspace-write', 'danger-full-access'] },
      options: {
        type: 'object',
        description: 'Nested options',
        properties: {
          retries: { type: 'integer', default: 3, description: 'Retry count' },
          deep: { type: 'object', description: 'Too deep', properties: { x: { type: 'string', description: 'deep field' } }, required: ['x'] },
        },
        required: ['retries'],
      },
      tags: { type: 'array', description: 'tags', items: { type: 'string', pattern: '^[a-z]+$' } },
      files: { type: 'array', items: { type: 'object', properties: { p: { type: 'string', description: 'path' } }, required: ['p'] } },
    },
    required: ['command'],
    additionalProperties: false,
  };
}

test('trimParameterSchema：只删注解、结构原样，三层以上折叠成类型占位', async () => {
  const { trimParameterSchema } = await import(MODULE_URL);
  const trimmed = trimParameterSchema(bashLikeSchema());
  assert.equal(JSON.stringify(trimmed), JSON.stringify({
    type: 'object',
    properties: {
      command: { type: 'string' },
      timeoutMs: { type: 'number' },
      sandbox_permissions: { type: 'string', enum: ['workspace-write', 'danger-full-access'] },
      options: {
        type: 'object',
        properties: {
          retries: { type: 'integer' },
          // 第 2 层还在结构内：字段名与 required 留住，只有更深的 x 被折叠。
          deep: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] },
        },
        required: ['retries'],
      },
      tags: { type: 'array', items: { type: 'string' } },
      // 数组元素对象属于同一层的字段结构：字段名 / required 必须留住（M1 回归）。
      files: { type: 'array', items: { type: 'object', properties: { p: { type: 'string' } }, required: ['p'] } },
    },
    required: ['command'],
    additionalProperties: false,
  }));
});

test('trimParameterSchema：数组元素对象不被折掉——字段名、enum、required 全部留住', async () => {
  const { trimParameterSchema } = await import(MODULE_URL);
  // 真实 todo_write 的形状，正是旧规则会整块丢掉 content/status 的那一类。
  const trimmed = trimParameterSchema({
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        description: '任务清单',
        items: {
          type: 'object',
          description: '单条任务',
          properties: {
            content: { type: 'string', description: '内容' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed'], description: '状态' },
          },
          required: ['content', 'status'],
          additionalProperties: false,
        },
      },
    },
    required: ['todos'],
  });
  assert.deepEqual(trimmed.properties.todos.items, {
    type: 'object',
    properties: { content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } },
    required: ['content', 'status'],
    additionalProperties: false,
  });
});

test('trimParameterSchema：折叠后的 array 仍是合法 schema（四种 items 写法都带 items）', async () => {
  const { trimParameterSchema } = await import(MODULE_URL);
  // 放在第 3 层（会折叠的位置）逐个验证 items 写法，包括 tuple / boolean / 嵌套数组。
  const trimmed = trimParameterSchema({
    type: 'object',
    properties: {
      l1: {
        type: 'object',
        properties: {
          l2: {
            type: 'object',
            properties: {
              tuple: { type: 'array', items: [{ type: 'string' }, { type: 'number' }], description: '元组写法' },
              boolItems: { type: 'array', items: false },
              nested: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
              byRef: { type: 'array', items: { $ref: '#/$defs/Thing' }, description: '引用元素' },
              bare: { type: 'array', description: '压根没写 items' },
              union: { type: 'array', items: { oneOf: [{ type: 'string' }, { type: 'number' }] } },
            },
          },
        },
      },
    },
    $defs: { Thing: { type: 'object', properties: { n: { type: 'string' } } } },
  });
  const inner = trimmed.properties.l1.properties.l2.properties;
  assert.deepEqual(inner.tuple, { type: 'array', items: {} });
  assert.deepEqual(inner.boolItems, { type: 'array', items: {} });
  assert.deepEqual(inner.nested, { type: 'array', items: { type: 'array', items: { type: 'string' } } });
  assert.deepEqual(inner.byRef, { type: 'array', items: { $ref: '#/$defs/Thing' } });
  assert.deepEqual(inner.bare, { type: 'array', items: {} });
  assert.deepEqual(inner.union, { type: 'array', items: {} });
  for (const key of Object.keys(inner)) {
    assert.ok(inner[key].items !== undefined, `${key} 的 array 必须带 items`);
  }
  // 幂等：折叠形态再裁一遍不能变。
  assert.equal(JSON.stringify(trimParameterSchema(trimmed)), JSON.stringify(trimmed));
});

test('trimParameterSchema：属性名与关键字同名时不被误删（properties 下只认键名）', async () => {
  const { trimParameterSchema } = await import(MODULE_URL);
  const schema = {
    type: 'object',
    properties: {
      description: { type: 'string', description: '字段名叫 description' },
      title: { type: 'string', description: '字段名叫 title' },
      format: { type: 'string', description: '字段名叫 format' },
      default: { type: 'boolean', default: false },
    },
    required: ['description'],
  };
  const trimmed = trimParameterSchema(schema);
  assert.deepEqual(Object.keys(trimmed.properties), ['description', 'title', 'format', 'default']);
  assert.deepEqual(trimmed.properties.description, { type: 'string' });
  assert.deepEqual(trimmed.properties.default, { type: 'boolean' }, '字段自己的 default 约束被删，但字段名保留');
  assert.deepEqual(trimmed.required, ['description']);
});

test('trimParameterSchema：$ref/$defs 一起保留，引用不悬空', async () => {
  const { trimParameterSchema } = await import(MODULE_URL);
  const trimmed = trimParameterSchema({
    type: 'object',
    properties: { thing: { $ref: '#/$defs/Thing', description: '引用' } },
    $defs: {
      Thing: { type: 'object', description: '被引用', properties: { n: { type: 'string', description: '名' } }, required: ['n'] },
    },
  });
  assert.equal(trimmed.properties.thing.$ref, '#/$defs/Thing');
  assert.deepEqual(trimmed.$defs.Thing, { type: 'object', properties: { n: { type: 'string' } }, required: ['n'] });
});

test('trimParameterSchema：超长 enum 原样保留，不截断不改写', async () => {
  const { trimParameterSchema } = await import(MODULE_URL);
  const values = Array.from({ length: 30 }, (_, i) => `v${i}`);
  const trimmed = trimParameterSchema({ type: 'object', properties: { mode: { type: 'string', enum: values, description: '30 个取值' } } });
  assert.deepEqual(trimmed.properties.mode.enum, values);
});

test('trimParameterSchema：幂等、字节稳定、不改入参、循环引用不死循环', async () => {
  const { trimParameterSchema } = await import(MODULE_URL);
  const schema = bashLikeSchema();
  const snapshot = JSON.stringify(schema);
  const once = trimParameterSchema(schema);
  const first = JSON.stringify(once);
  assert.equal(JSON.stringify(trimParameterSchema(once)), first, '幂等：trim(trim(x)) === trim(x)');
  assert.equal(JSON.stringify(trimParameterSchema(schema)), first, '确定性：同一输入连算两次逐字节相同');
  assert.equal(JSON.stringify(schema), snapshot, '入参一个字节都不许动');

  // 非对象入参原样返回（宿主偶尔给 boolean schema）。
  assert.equal(trimParameterSchema(undefined), undefined);
  assert.equal(trimParameterSchema(null), null);
  assert.equal(trimParameterSchema(true), true);

  // 内存里真有循环引用时也不能打死递归。
  const cyclic = { type: 'object', properties: {} };
  cyclic.properties.self = cyclic;
  const cyclicTrimmed = trimParameterSchema(cyclic);
  assert.equal(cyclicTrimmed.properties.self.type, 'object');
});

test('trimParameterSchema：共享子对象（DAG）不会指数膨胀，仍有界且幂等', async () => {
  const { trimParameterSchema } = await import(MODULE_URL);
  // 同一个子 schema 被 properties / items / oneOf 三处复用，逐层复用 14 次：
  // 逐路径展开会是指数级，必须有节点预算收口（否则每步投影就能把宿主内存打爆）。
  let shared = { type: 'object', properties: { x: { type: 'string', description: '叶子' } } };
  for (let i = 0; i < 14; i += 1) {
    shared = { type: 'object', properties: { a: shared }, items: shared, oneOf: [shared] };
  }
  const trimmed = trimParameterSchema(shared);
  assert.ok(JSON.stringify(trimmed).length < 150000, '输出规模必须有界');
  assert.equal(JSON.stringify(trimParameterSchema(trimmed)), JSON.stringify(trimmed), '收口后仍幂等');
  // 预算远大于真实 schema（实测单工具最多 33 个节点），所以正常输入不受影响。
  const normal = trimParameterSchema(bashLikeSchema());
  assert.equal(JSON.stringify(normal).includes('command'), true);
});

/** 每个用例一套独立原型：投影包装按原型只装一次，新类保证每次都是干净起点。 */
async function createParamHarness(defs) {
  const { createToolGate } = await import(MODULE_URL);
  class LocalTools {
    constructor(store) {
      this.defs = store;
      this.deny = new Set();
    }
    register() { return () => {}; }
    getAll() { return [...this.defs.values()]; }
    restrict() { return () => {}; }
    /** 0.3.0 provider 快照：assemble() 出口下发的就是这个形状。 */
    schemas() {
      return this.getAll().map((definition) => ({
        name: definition.name,
        description: definition.description,
        parameters: definition.parameters,
      }));
    }
  }
  const store = defs instanceof Map ? defs : new Map(Object.entries(defs));
  const tools = new LocalTools(store);
  const scope = {
    tools,
    systemPrompt: attachSystemPrompt(tools),
    agents: { list: () => [] },
    logger: { info: () => {}, warn: () => {} },
    on: () => () => {},
  };
  return { gate: createToolGate(scope, scope.logger), tools };
}

test('钩子自适应：有 definitions()（现行宿主）与只有 schemaOf()（旧宿主）都必须生效', async () => {
  isolateHome();
  const { createToolGate } = await import(MODULE_URL);
  const definition = {
    name: 'legacy_tool',
    description: 'Keeps the first sentence. Second sentence is decoration. Never skip the guard. Extra padding sentence here.',
    parameters: { type: 'object', properties: { p: { type: 'string', description: '参数说明' } } },
  };

  // ⓪ 当前宿主（0.3.0）：工具 schema 只经 systemPrompt.assemble() 下发；
  //    getAll() 是 ToolStep / 界面的读点，**必须原样**返回注册表对象。
  class ModernTools {
    constructor() { this.defs = new Map([['legacy_tool', definition]]); }
    register() { return () => {}; }
    getAll() { return [...this.defs.values()]; }
    restrict() { return () => {}; }
    schemas() {
      return this.getAll().map((d) => ({ name: d.name, description: d.description, parameters: d.parameters }));
    }
  }
  const modernAll = new ModernTools();
  const modernPrompt = attachSystemPrompt(modernAll);
  const scopeAll = {
    tools: modernAll,
    systemPrompt: modernPrompt,
    agents: { list: () => [] },
    logger: { info: () => {}, warn: () => {} },
    on: () => () => {},
  };
  const gateAll = createToolGate(scopeAll, scopeAll.logger);
  try {
    gateAll.update({ paramSlim: true, slim: true, budget: 60 });
    // assemble 出口被包：模型经它拿到的 schema 已裁剪。
    const { tools: slimmed } = await modernPrompt.assemble();
    assert.notEqual(slimmed[0].description, definition.description);
    assert.deepEqual(slimmed[0].parameters, { type: 'object', properties: { p: { type: 'string' } } });
    // 关键回归（0.7.7 的 bug）：getAll() 不得返回副本 —— ToolStep.declares() 用
    // 对象身份判定（entries.get(name) === entry），副本会让本步每个工具都判成
    // "未声明"，真实会话里一调用就 UNKNOWN_TOOL。
    assert.equal(modernAll.getAll()[0], definition, 'getAll() 必须原对象直通');
    // 存储原封不动，关掉可恢复。
    assert.equal(definition.description.includes('decoration'), true);
  } finally {
    gateAll.dispose();
  }

  // ① 现行宿主形态（0.2.2-rc.5）：header 由 executor.describe(definitions()) 生成，
  //    没有 schemaOf。必须钩 definitions，否则真实请求头拿到的是全量 schema。
  class OnlyDefinitions {
    constructor() { this.defs = new Map([['legacy_tool', definition]]); }
    register() { return () => {}; }
    view() { return { visible: this.defs, restrictableNames: new Set(this.defs.keys()) }; }
    restrict() { return () => {}; }
    definitions() { return [...this.defs.values()]; }
    /** 与 ToolsService 同形：header 组装唯一会调用的窄出口。 */
    selectExecutor() { return this; }
    /** 与 dsh-tool-executor-native 同形：header 工具表的真实出口。 */
    describe(tools) {
      return { schemas: tools.map((d) => ({ name: d.name, description: d.description, parameters: d.parameters })) };
    }
  }
  const modernTools = new OnlyDefinitions();
  const logs = [];
  const scopeA = {
    tools: modernTools,
    agents: { list: () => [] },
    logger: { info: () => {}, warn: (m) => logs.push(m) },
    on: () => () => {},
  };
  const gateA = createToolGate(scopeA, scopeA.logger);
  try {
    gateA.update({ paramSlim: true, slim: true, budget: 60 });
    // 关键断言：走 header 的真实链路 selectExecutor().describe()。
    const headerTools = modernTools.selectExecutor().describe(modernTools.definitions()).schemas;
    assert.deepEqual(headerTools[0].parameters, { type: 'object', properties: { p: { type: 'string' } } });
    assert.notEqual(headerTools[0].description, definition.description);
    // 前端高频路径必须保持原样：definitions() 不被改写，避免每次刷新重算裁剪。
    assert.equal(modernTools.definitions()[0].parameters.properties.p.description, '参数说明');
    assert.equal(modernTools.definitions()[0].description, definition.description);
    assert.equal(logs.some((m) => m.includes('definitions')), false, '钩住了就不该告警');
  } finally {
    gateA.dispose();
  }

  // ② 只有 schemaOf()（0.2.0-rc.2 等旧宿主）：退回包 schemaOf，仍然生效。
  class OnlySchemaOf {
    constructor() { this.defs = new Map([['legacy_tool', definition]]); }
    register() { return () => {}; }
    view() { return { visible: this.defs, restrictableNames: new Set(this.defs.keys()) }; }
    restrict() { return () => {}; }
    schemaOf(d) { return { name: d.name, description: d.description, parameters: d.parameters }; }
    /** 旧宿主的 schemas() 内部会经 schemaOf 出栈。 */
    schemas() { return [...this.defs.values()].map((d) => this.schemaOf(d)); }
  }
  const oldTools = new OnlySchemaOf();
  const scopeB = {
    tools: oldTools,
    agents: { list: () => [] },
    logger: { info: () => {}, warn: () => {} },
    on: () => () => {},
  };
  const gateB = createToolGate(scopeB, scopeB.logger);
  try {
    gateB.update({ paramSlim: true });
    assert.deepEqual(oldTools.schemas()[0].parameters, { type: 'object', properties: { p: { type: 'string' } } });
  } finally {
    gateB.dispose();
  }

  // ③ 两个出口都没有（宿主再次改名）：必须留下可见告警，而不是静默失效。
  class NoHook {
    register() { return () => {}; }
    view() { return { visible: new Map([['legacy_tool', definition]]), restrictableNames: new Set(['legacy_tool']) }; }
    restrict() { return () => {}; }
  }
  const warnLogs = [];
  const scopeC = {
    tools: new NoHook(),
    agents: { list: () => [] },
    logger: { info: () => {}, warn: (m) => warnLogs.push(m) },
    on: () => () => {},
  };
  const gateC = createToolGate(scopeC, scopeC.logger);
  try {
    assert.equal(warnLogs.some((m) => m.includes('assemble')), true, '钩不到任何投影出口时必须告警');
  } finally {
    gateC.dispose();
  }
});

test('参数裁剪：独立开关、默认关，开启后投影裁剪 parameters 而 description 不动', async () => {
  isolateHome();
  const readLike = {
    name: 'read',
    description: 'Read a UTF-8 text file. Use offset/limit to page. Never read files above the workspace root.',
    parameters: {
      type: 'object',
      properties: { file_path: { type: 'string', description: '绝对路径' }, limit: { type: 'number', default: 2000 } },
      required: ['file_path'],
    },
  };
  const { gate, tools } = await createParamHarness({ read: readLike });
  try {
    assert.equal(gate.snapshot().paramSlim, false, '出厂关闭');
    assert.equal((await projectedOf(tools, 'read')).parameters, readLike.parameters, '关着时 parameters 原引用直通');

    const on = gate.update({ paramSlim: true });
    assert.equal(on.paramSlim, true);
    const projected = await projectedOf(tools, 'read');
    assert.equal(projected.description, readLike.description, '描述精简是另一个开关，不许被牵连');
    assert.deepEqual(projected.parameters, {
      type: 'object',
      properties: { file_path: { type: 'string' }, limit: { type: 'number' } },
      required: ['file_path'],
    });
    // 存储里的定义原封不动：关掉下一步就恢复原样。
    assert.equal(readLike.parameters.properties.file_path.description, '绝对路径');
    assert.equal(JSON.stringify((await projectedOf(tools, 'read')).parameters).includes('绝对路径'), false);

    // 两个开关互不耦合：只开描述精简时 parameters 不裁。
    gate.update({ paramSlim: false, slim: true, budget: 60 });
    assert.equal((await projectedOf(tools, 'read')).parameters, readLike.parameters);
    assert.notEqual((await projectedOf(tools, 'read')).description, readLike.description);

    // dispose 后彻底透传。
    gate.update({ paramSlim: true });
    gate.dispose();
    assert.equal((await projectedOf(tools, 'read')).parameters, readLike.parameters);
  } finally {
    gate.dispose();
  }
});

test('参数裁剪：后注册的工具自动纳入（每步现算，无需任何清单）', async () => {
  isolateHome();
  const { gate, tools } = await createParamHarness({});
  try {
    gate.update({ paramSlim: true });
    // 模拟「本插件加载之后才装上的第三个插件」注册新工具。
    const late = {
      name: 'late_tool',
      description: 'Registered after the switch was turned on.',
      parameters: { type: 'object', properties: { p: { type: 'string', description: '后注册工具的参数' } } },
    };
    tools.defs.set('late_tool', late);
    assert.deepEqual((await projectedOf(tools, 'late_tool')).parameters, { type: 'object', properties: { p: { type: 'string' } } });
    // 快照里也能看到它的裁剪后体积，无需刷新或重算名单。
    const row = gate.snapshot().groups.flatMap((g) => g.tools).find((t) => t.name === 'late_tool');
    assert.equal(typeof row.effectiveTokens, 'number');
    assert.ok(row.effectiveTokens < row.tokens, '裁剪后体积必须小于原体积');
  } finally {
    gate.dispose();
  }
});

test('参数裁剪：豁免名单同样生效，快照给出按当前开关的真实体积', async () => {
  isolateHome();
  const fat = {
    name: 'fat_tool',
    description: 'A tool with a very long description. You must never skip it. Extra words here for padding.',
    parameters: { type: 'object', properties: { q: { type: 'string', description: '查询语句，很长很长的一段说明文字' } } },
  };
  const { gate, tools } = await createParamHarness({ fat_tool: fat });
  try {
    const on = gate.update({ paramSlim: true });
    const row = on.groups.flatMap((g) => g.tools).find((t) => t.name === 'fat_tool');
    assert.ok(row.effectiveTokens < row.tokens, '不豁免时按裁剪后计');
    assert.ok(on.totals.effectiveTokens <= on.totals.tokens);

    gate.update({ exemptToggle: { name: 'fat_tool', exempt: true } });
    assert.deepEqual((await projectedOf(tools, 'fat_tool')).parameters, fat.parameters, '豁免 = 完整 schema 原样下发');
    const exemptRow = gate.snapshot().groups.flatMap((g) => g.tools).find((t) => t.name === 'fat_tool');
    assert.equal(exemptRow.effectiveTokens, exemptRow.tokens, '豁免后两个口径一致');
  } finally {
    gate.dispose();
  }
});
