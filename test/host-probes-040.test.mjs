/**
 * MAINT-051 / FEAT-012：DSH 0.4.0-rc.1 宿主契约探针判别测试。
 *
 * 守护对象（全部用 os.tmpdir() 合成最小宿主树，不依赖本机 tmp 缓存/真实 DSH 安装）：
 *  · 探针 #2（S6 事件名）代次化：0.4 树走 agent/request-finish 锚 PASS；旧代树走
 *    agent/request-error 锚 PASS；窗口外事件不要求存在；移除适用锚 / 未知版本必须红；
 *  · 探针 #6（S8 payload schema）代次化：0.4 新锚在 dsh-agent；旧代旧锚在
 *    dsh-agent-loop；删新锚必须红；legacy/native 旧形状保持 PASS；
 *  · 探针 #12（S12 原生选择面）代次化：0.4 AgentModel 三锚在 dsh-agent；旧代 loop
 *    select 路径保持；0.2.1 legacy 路径保持（dsh-agent 是否存在都不影响）；
 *    删 dsh-agent select 锚 / 挪掉 loop status / 删 capture / 时序倒置必须红；
 *  · 探针 #14（S4 静态注入服务键）：HOST_SERVICES.serverInject 仅 llm 且可满足；
 *    未知键（timer/std:timer）必须 FAIL；llm 包不可解析按 BM-3 SKIP-UNRESOLVED；
 *    提供者锚缺失必须红。
 *
 * 说明：live 源的 T 级 rawFail 经 runEntry 分级为 DRIFT（BM-2）；断言同时覆盖
 * raw helper（FAIL）与 runEntry（DRIFT），判据零分叉。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PROBES, checkServerInjectKeys, runEntry } from './host-probes.mjs'
import { HOST_EVENTS, HOST_EVENT_CONTRACT, HOST_SERVICES } from '../lib/host-compat.js'

const probe = (id) => PROBES.find((candidate) => candidate.id === id)

/** 合成最小宿主树（os.tmpdir() 隔离，测试结束清理）。packages: { name: { version, files } }。 */
function forgeHostTree(t, packages) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-probes-040-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'node_modules')
  mkdirSync(join(root, '@deepseek-ai'), { recursive: true })
  for (const [name, spec] of Object.entries(packages)) {
    const pkgDir = join(root, '@deepseek-ai', name)
    mkdirSync(join(pkgDir, 'lib'), { recursive: true })
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${name}`, version: spec.version, type: 'module' }))
    for (const [file, text] of Object.entries(spec.files ?? {})) {
      const full = join(pkgDir, file)
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, text)
    }
  }
  return { kind: 'live', label: `合成树（${dir}）`, root }
}

// ── 合成宿主源码（锚文本为真实形态的最小摘录）────────────────────────────────
const SETTINGS_SOURCE = 'ctx.emit("settings/document-updated", ns, revision)\n'
const LLM_SOURCE = 'ctx.emit("llm/stream", options)\n'
const LOOP_EVENTS_04 = [
  'dispatch.waterfall("agent/request", payload);',
  'ctx.emit("agent/status", { status });',
  'dispatch.waterfall("agent/request-finish", info);',
].join('\n')
const LOOP_EVENTS_OLD = LOOP_EVENTS_04.replace('"agent/request-finish"', '"agent/request-error"')

const LOOP_EFFORT_04 = [
  'if (changed) throw new Error("use agent.model.select() before step preparation");',
].join('\n')
const AGENT_04 = [
  'const selectionSchema = z.object({',
  '  reasoningEffort: z.string().min(1).transform(brandString).exactOptional(),',
  '})',
  'var AgentModel = class {',
  '  current() { return this.session.current; }',
  '  select(selection) {',
  '    this.session.append("model/selection", toSelection(selection))',
  '  }',
  '}',
].join('\n')
const AGENT_04_NO_SCHEMA = AGENT_04.replace(
  'reasoningEffort: z.string().min(1).transform(brandString).exactOptional()',
  'reasoningEffort: z.string()',
)
const AGENT_04_NO_SELECT = AGENT_04.replace('select(selection)', 'select(sel)')

const LOOP_EFFORT_OLD = [
  'reasoningEffort: z.string().min(1),',
  ': { reasoningEffort },',
].join('\n')

const LOOP_SELECTION_04 = [
  'ctx.emit("agent/status", { status });',
  'const selection = this.model.current();',
  'if (changed) throw new Error("use agent.model.select() before step preparation");',
].join('\n')
const LOOP_SELECTION_04_REORDERED = [
  'const selection = this.model.current();',
  'ctx.emit("agent/status", { status });',
].join('\n')
const LOOP_SELECTION_04_NO_STATUS = [
  'const selection = this.model.current();',
].join('\n')
const LOOP_SELECTION_04_NO_CAPTURE = [
  'ctx.emit("agent/status", { status });',
].join('\n')
const LOOP_SELECTION_OLD = [
  'ctx.emit("agent/status", { status });',
  'const selection = this.model.current();',
  'agent.model.select(selection);',
].join('\n')
const LOOP_LEGACY_021 = [
  'ctx.emit("agent/status", { status });',
  ': { reasoningEffort },',
].join('\n')

const tree04 = (t, overrides = {}) => forgeHostTree(t, {
  dsh: { version: '0.4.0-rc.1' },
  'dsh-settings': { version: '0.4.0-rc.1', files: { 'lib/index.js': SETTINGS_SOURCE } },
  'dsh-llm': { version: '0.4.0-rc.1', files: { 'lib/index.js': `${LLM_SOURCE}class Llm extends Service { constructor(ctx) { super(ctx, "llm") } }\n` } },
  'dsh-agent-loop': { version: '0.4.0-rc.1', files: { 'lib/index.js': overrides.loop ?? LOOP_EVENTS_04 } },
  'dsh-agent': { version: '0.4.0-rc.1', files: { 'lib/index.js': overrides.agent ?? AGENT_04 } },
  ...overrides.packages,
})

// ── 探针注册表 ──────────────────────────────────────────────────────────────
test('(FEAT-012) PROBES 共 14 条；#14 为 S4 静态注入服务键探针（T 级 + requiresHostTree）', () => {
  assert.equal(PROBES.length, 14)
  assert.deepEqual(PROBES.map((entry) => entry.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])
  const entry14 = probe(14)
  assert.ok(entry14 !== undefined, '探针 #14 必须在注册表')
  assert.equal(entry14.level, 'T')
  assert.equal(entry14.requiresHostTree, true)
  assert.match(entry14.touchpoint, /^S4 /)
  assert.match(entry14.touchpoint, /HOST_SERVICES\.serverInject/)
  assert.match(probe(2).touchpoint, /agent\/request-finish/)
  assert.match(probe(2).touchpoint, /agent\/request-error\(legacy\)/)
})

// ── 探针 #2：S6 事件名代次化 ────────────────────────────────────────────────
test('(FEAT-012) #2 0.4 树：finish 锚命中 → PASS（不要求 legacy request-error）', async (t) => {
  const source = tree04(t)
  const result = await runEntry(probe(2), source)
  assert.equal(result.status, 'PASS', `0.4 树事件锚必须 PASS（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /agentRequestFinish\("agent\/request-finish"\) → 0\.4\.0-rc\.1/)
  assert.match(result.evidence, /agentRequest\("agent\/request"\) → 0\.4\.0-rc\.1/)
  assert.match(result.evidence, /代次事件 agentRequestFinish/)
  assert.equal(result.evidence.includes('agentRequestError("agent/request-error")'), false, '0.4 不要求 legacy 事件锚')
})

test('(FEAT-012) #2 旧代树（0.3.0-rc.2）：request-error 锚命中 → PASS（不要求 finish）', async (t) => {
  const source = forgeHostTree(t, {
    'dsh-settings': { version: '0.3.0-rc.2', files: { 'lib/index.js': SETTINGS_SOURCE } },
    'dsh-llm': { version: '0.3.0-rc.2', files: { 'lib/index.js': LLM_SOURCE } },
    'dsh-agent-loop': { version: '0.3.0-rc.2', files: { 'lib/index.js': LOOP_EVENTS_OLD } },
  })
  const result = await runEntry(probe(2), source)
  assert.equal(result.status, 'PASS', `旧代树事件锚必须 PASS（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /agentRequestError\("agent\/request-error"\) → 0\.3\.0-rc\.2/)
  assert.equal(result.evidence.includes('agentRequestFinish("agent/request-finish")'), false, '旧代不要求 finish 事件锚')
})

test('(FEAT-012) #2 窗口边界：0.3.0-rc.3 仍要求 request-error；0.3.0-rc.4 起要求 finish', async (t) => {
  assert.equal(HOST_EVENT_CONTRACT.agentRequestError.until, '0.3.0-rc.4')
  assert.equal(HOST_EVENT_CONTRACT.agentRequestFinish.since, '0.3.0-rc.4')
  const before = forgeHostTree(t, {
    'dsh-settings': { version: '0.3.0-rc.3', files: { 'lib/index.js': SETTINGS_SOURCE } },
    'dsh-llm': { version: '0.3.0-rc.3', files: { 'lib/index.js': LLM_SOURCE } },
    'dsh-agent-loop': { version: '0.3.0-rc.3', files: { 'lib/index.js': LOOP_EVENTS_OLD } },
  })
  assert.equal((await runEntry(probe(2), before)).status, 'PASS', '0.3.0-rc.3 走 legacy 事件窗口')
  const at = forgeHostTree(t, {
    'dsh-settings': { version: '0.3.0-rc.4', files: { 'lib/index.js': SETTINGS_SOURCE } },
    'dsh-llm': { version: '0.3.0-rc.4', files: { 'lib/index.js': LLM_SOURCE } },
    'dsh-agent-loop': { version: '0.3.0-rc.4', files: { 'lib/index.js': LOOP_EVENTS_04 } },
  })
  const atResult = await runEntry(probe(2), at)
  assert.equal(atResult.status, 'PASS', '0.3.0-rc.4 起走 finish 事件窗口')
  assert.match(atResult.evidence, /代次事件 agentRequestFinish/)
})

test('(FEAT-012) #2 判别性：0.4 删 finish 锚 → DRIFT；仅有 legacy 锚也不能放过', async (t) => {
  const noFinish = tree04(t, { loop: LOOP_EVENTS_04.replace('"agent/request-finish"', '"agent/request-completed"') })
  const result = await runEntry(probe(2), noFinish)
  assert.equal(result.status, 'DRIFT', `0.4 缺 finish 锚必须红（实得 ${result.status}）`)
  assert.match(result.evidence, /agentRequestFinish\("agent\/request-finish"\) ✗未命中/)
  // 0.4 源码即使还残留旧 request-error 字符串，也不能替代 finish 锚
  const onlyLegacy = tree04(t, { loop: LOOP_EVENTS_OLD })
  const legacyResult = await runEntry(probe(2), onlyLegacy)
  assert.equal(legacyResult.status, 'DRIFT', '0.4 仅命中 legacy 锚不能代替 finish 锚')
  assert.match(legacyResult.evidence, /agentRequestFinish\("agent\/request-finish"\) ✗未命中/)
})

test('(FEAT-012) #2 判别性：旧代树删 request-error 锚（仅留 finish）→ DRIFT', async (t) => {
  const source = forgeHostTree(t, {
    'dsh-settings': { version: '0.3.0-rc.2', files: { 'lib/index.js': SETTINGS_SOURCE } },
    'dsh-llm': { version: '0.3.0-rc.2', files: { 'lib/index.js': LLM_SOURCE } },
    'dsh-agent-loop': { version: '0.3.0-rc.2', files: { 'lib/index.js': LOOP_EVENTS_04 } },
  })
  const result = await runEntry(probe(2), source)
  assert.equal(result.status, 'DRIFT', '旧代缺 request-error 锚必须红')
  assert.match(result.evidence, /agentRequestError\("agent\/request-error"\) ✗未命中/)
})

test('(FEAT-012) #2 未知/不可解析宿主版本 fail-closed（不默认放过）', async (t) => {
  const source = forgeHostTree(t, {
    'dsh-settings': { version: '0.4.0-rc.1', files: { 'lib/index.js': SETTINGS_SOURCE } },
    'dsh-llm': { version: '0.4.0-rc.1', files: { 'lib/index.js': LLM_SOURCE } },
    'dsh-agent-loop': { version: 'not-a-version', files: { 'lib/index.js': LOOP_EVENTS_04 } },
  })
  const result = await runEntry(probe(2), source)
  assert.equal(result.status, 'DRIFT', `未知版本必须 fail-closed（实得 ${result.status}）`)
  assert.match(result.evidence, /宿主版本不可解析/)
  assert.match(result.hint, /fail-closed/)
})

test('(FEAT-012) #2 可解析但窗口外版本（0.1.0）→ DRIFT（fail-closed 分支真实可达）', async (t) => {
  const source = forgeHostTree(t, {
    'dsh-settings': { version: '0.1.0', files: { 'lib/index.js': SETTINGS_SOURCE } },
    'dsh-llm': { version: '0.1.0', files: { 'lib/index.js': LLM_SOURCE } },
    'dsh-agent-loop': { version: '0.1.0', files: { 'lib/index.js': LOOP_EVENTS_OLD } },
  })
  const result = await runEntry(probe(2), source)
  assert.equal(result.status, 'DRIFT', `0.1.0 早于两条事件窗口，必须 fail-closed（实得 ${result.status}）`)
  assert.match(result.evidence, /宿主版本 0\.1\.0 不在任何事件代次窗口内/)
})

test('(FEAT-012) #2 dsh 元包版本优先于 dsh-agent-loop（元包 0.4.0-rc.1 + loop 旧事件 → 按 finish 期望 → DRIFT）', async (t) => {
  const source = forgeHostTree(t, {
    dsh: { version: '0.4.0-rc.1' },
    'dsh-settings': { version: '0.3.0-rc.2', files: { 'lib/index.js': SETTINGS_SOURCE } },
    'dsh-llm': { version: '0.3.0-rc.2', files: { 'lib/index.js': LLM_SOURCE } },
    'dsh-agent-loop': { version: '0.3.0-rc.2', files: { 'lib/index.js': LOOP_EVENTS_OLD } },
  })
  const result = await runEntry(probe(2), source)
  assert.equal(result.status, 'DRIFT', `元包 0.4.0-rc.1 优先 → 期望 finish 锚（实得 ${result.status}）`)
  assert.match(result.evidence, /宿主 0\.4\.0-rc\.1；代次事件 agentRequestFinish/)
  assert.match(result.evidence, /agentRequestFinish\("agent\/request-finish"\) ✗未命中/)
})

test('(FEAT-012) #2 元包版本不可解析时回退 dsh-agent-loop 版本（loop 0.3.0-rc.2 → PASS）', async (t) => {
  const source = forgeHostTree(t, {
    dsh: { version: 'not-a-version' },
    'dsh-settings': { version: '0.3.0-rc.2', files: { 'lib/index.js': SETTINGS_SOURCE } },
    'dsh-llm': { version: '0.3.0-rc.2', files: { 'lib/index.js': LLM_SOURCE } },
    'dsh-agent-loop': { version: '0.3.0-rc.2', files: { 'lib/index.js': LOOP_EVENTS_OLD } },
  })
  const result = await runEntry(probe(2), source)
  assert.equal(result.status, 'PASS', `元包不可解析应回退 loop 版本 0.3.0-rc.2（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /宿主 0\.3\.0-rc\.2；代次事件 agentRequestError/)
  assert.match(result.evidence, /agentRequestError\("agent\/request-error"\) → 0\.3\.0-rc\.2/)
})

test('(FEAT-012) #2 控制（F6）：lib/typert.host.js 含 "llm/stream" 元数据 + lib/index.js 运行时 emit 完整 → PASS', async (t) => {
  const source = tree04(t, {
    packages: {
      'dsh-llm': {
        version: '0.4.0-rc.1',
        files: {
          'lib/index.js': `${LLM_SOURCE}class Llm extends Service { constructor(ctx) { super(ctx, "llm") } }\n`,
          'lib/typert.host.js': 'const meta = { "llm/stream": true }\n',
        },
      },
    },
  })
  const result = await runEntry(probe(2), source)
  assert.equal(result.status, 'PASS', `运行时 emit 完整时 #2 应 PASS（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /llmStream\("llm\/stream"\) → 0\.4\.0-rc\.1 lib\/index\.js:L1/)
})

test('(FEAT-012) #2 判别性（F6）：typert.host.js 保留 "llm/stream" 元数据、只删 lib/index.js 运行时 emit → DRIFT', async (t) => {
  const source = tree04(t, {
    packages: {
      'dsh-llm': {
        version: '0.4.0-rc.1',
        files: {
          'lib/index.js': 'class Llm extends Service { constructor(ctx) { super(ctx, "llm") } }\n',
          'lib/typert.host.js': 'const meta = { "llm/stream": true }\n',
        },
      },
    },
  })
  const result = await runEntry(probe(2), source)
  assert.equal(result.status, 'DRIFT', `只删 index.js emit 而 typert.host.js 保留元数据必须红（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /llmStream\("llm\/stream"\) ✗未命中（0\.4\.0-rc\.1）/)
})

// ── 探针 #6：S8 payload schema 代次化 ───────────────────────────────────────
test('(FEAT-012) #6 0.4 树：新 schema 锚在 dsh-agent 命中 + loop 守卫 → PASS native（证据带 dsh-agent 行号）', async (t) => {
  const source = tree04(t, { loop: LOOP_EFFORT_04 })
  const result = await runEntry(probe(6), source)
  assert.equal(result.status, 'PASS', `0.4 树 S8 必须 PASS（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /payload schema "reasoningEffort: z\.string\(\)\.min\(1\)\.transform\(brandString\)\.exactOptional\(\)" → dsh-agent@0\.4\.0-rc\.1 lib\/index\.js:L2/)
  assert.match(result.evidence, /native 代（守卫 → dsh-agent-loop@0\.4\.0-rc\.1 lib\/index\.js:L1）/)
})

test('(FEAT-012) #6 判别性：删 dsh-agent 新 schema 锚（loop 无旧锚）→ DRIFT', async (t) => {
  const source = tree04(t, { loop: LOOP_EFFORT_04, agent: AGENT_04_NO_SCHEMA })
  const result = await runEntry(probe(6), source)
  assert.equal(result.status, 'DRIFT', `删新 schema 锚必须红（实得 ${result.status}）`)
  assert.match(result.evidence, /reasoningEffort: z\.string\(\)\.min\(1\)/)
  assert.match(result.evidence, /dsh-agent@0\.4\.0-rc\.1 ✗"reasoningEffort: z\.string\(\)\.min\(1\)\.transform\(brandString\)\.exactOptional\(\)"/)
})

test('(FEAT-012) #6 判别性（F1）：lib/types 副本在场时，只删 lib/index.js 的新 schema 锚 → DRIFT', async (t) => {
  const source = tree04(t, {
    loop: LOOP_EFFORT_04,
    packages: {
      'dsh-agent': {
        version: '0.4.0-rc.1',
        files: { 'lib/index.js': AGENT_04_NO_SCHEMA, 'lib/types/model-selection.js': AGENT_04 },
      },
    },
  })
  const result = await runEntry(probe(6), source)
  assert.equal(result.status, 'DRIFT', `只删 index.js 锚而 lib/types 仍有副本必须红（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /dsh-agent@0\.4\.0-rc\.1 ✗"reasoningEffort: z\.string\(\)\.min\(1\)\.transform\(brandString\)\.exactOptional\(\)"/)
})

test('(FEAT-012) #6 旧代形状保持 PASS：0.2.1 legacy（loop 旧 schema + 注入点，无 dsh-agent）', async (t) => {
  const source = forgeHostTree(t, {
    'dsh-agent-loop': { version: '0.2.1-rc.2', files: { 'lib/index.js': LOOP_EFFORT_OLD } },
  })
  const result = await runEntry(probe(6), source)
  assert.equal(result.status, 'PASS', `0.2.1 legacy 形状必须 PASS（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /legacy 代（注入点/)
  assert.match(result.evidence, /dsh-agent-loop@0\.2\.1-rc\.2/)
})

test('(FEAT-012) #6 旧代形状保持 PASS：0.3.0-rc.2 native（loop 旧 schema + 守卫）', async (t) => {
  const source = forgeHostTree(t, {
    'dsh-agent-loop': { version: '0.3.0-rc.2', files: { 'lib/index.js': `${LOOP_EFFORT_04}\nreasoningEffort: z.string().min(1),\n` } },
  })
  const result = await runEntry(probe(6), source)
  assert.equal(result.status, 'PASS', `0.3.0 native 形状必须 PASS（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /payload schema "reasoningEffort: z\.string\(\)\.min\(1\)" → dsh-agent-loop@0\.3\.0-rc\.2/)
  assert.match(result.evidence, /native 代（守卫/)
})

test('(FEAT-012) #6 判别性：0.4 删守卫且无 legacy 注入点 → DRIFT', async (t) => {
  const source = tree04(t, { loop: 'const nothing = true\n' })
  const result = await runEntry(probe(6), source)
  assert.equal(result.status, 'DRIFT', 'schema 命中但守卫/注入点双缺席必须红')
  assert.match(result.evidence, /守卫锚与注入点锚均缺席/)
})

// ── 探针 #12：S12 原生选择面代次化 ──────────────────────────────────────────
test('(FEAT-012) #12 0.4 树：dsh-agent AgentModel 三锚 + loop status/capture 时序 → PASS（证据带行号）', async (t) => {
  const source = tree04(t, { loop: LOOP_SELECTION_04 })
  const result = await runEntry(probe(12), source)
  assert.equal(result.status, 'PASS', `0.4 树 S12 必须 PASS（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /"agent\/status" → dsh-agent-loop@0\.4\.0-rc\.1 lib\/index\.js:L1/)
  assert.match(result.evidence, /"var AgentModel = class" → dsh-agent@0\.4\.0-rc\.1 lib\/index\.js:L4/)
  assert.match(result.evidence, /"select\(selection\)" → dsh-agent@0\.4\.0-rc\.1 lib\/index\.js:L6/)
  assert.match(result.evidence, /"session\.append\("model\/selection"" → dsh-agent@0\.4\.0-rc\.1 lib\/index\.js:L7/)
  assert.match(result.evidence, /"this\.model\.current\(\)" → dsh-agent-loop@0\.4\.0-rc\.1 lib\/index\.js:L2/)
  assert.match(result.evidence, /native 代（dsh-agent AgentModel）：status 发射早于选择捕获/)
})

test('(FEAT-012) #12 判别性：删 dsh-agent select(selection) 锚 → DRIFT', async (t) => {
  const source = tree04(t, { loop: LOOP_SELECTION_04, agent: AGENT_04_NO_SELECT })
  const result = await runEntry(probe(12), source)
  assert.equal(result.status, 'DRIFT', `删 dsh-agent select 锚必须红（实得 ${result.status}）`)
  assert.match(result.evidence, /AgentModel 锚缺失：✗"select\(selection\)"/)
})

test('(FEAT-012) #6/#12 控制（F1）：lib/index.js 与 lib/types 副本同时在场且锚完整 → PASS', async (t) => {
  const source = tree04(t, {
    loop: LOOP_SELECTION_04,
    packages: {
      'dsh-agent': {
        version: '0.4.0-rc.1',
        files: { 'lib/index.js': AGENT_04, 'lib/types/model-selection.js': AGENT_04 },
      },
    },
  })
  const r6 = await runEntry(probe(6), source)
  assert.equal(r6.status, 'PASS', `锚在 lib/index.js 完整时 #6 应 PASS（实得 ${r6.status}）：${r6.evidence}`)
  const r12 = await runEntry(probe(12), source)
  assert.equal(r12.status, 'PASS', `锚在 lib/index.js 完整时 #12 应 PASS（实得 ${r12.status}）：${r12.evidence}`)
  assert.match(r12.evidence, /"select\(selection\)" → dsh-agent@0\.4\.0-rc\.1 lib\/index\.js:L6/)
})

test('(FEAT-012) #12 判别性（F1）：lib/types 副本在场时，只删 lib/index.js 的 select(selection) 锚 → DRIFT', async (t) => {
  const source = tree04(t, {
    loop: LOOP_SELECTION_04,
    packages: {
      'dsh-agent': {
        version: '0.4.0-rc.1',
        files: { 'lib/index.js': AGENT_04_NO_SELECT, 'lib/types/model-selection.js': AGENT_04 },
      },
    },
  })
  const result = await runEntry(probe(12), source)
  assert.equal(result.status, 'DRIFT', `只删 index.js 锚而 lib/types 仍有副本必须红（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /AgentModel 锚缺失：✗"select\(selection\)"/)
})

test('(FEAT-012) #12 判别性：挪掉 loop agent/status → DRIFT', async (t) => {
  const source = tree04(t, { loop: LOOP_SELECTION_04_NO_STATUS })
  const result = await runEntry(probe(12), source)
  assert.equal(result.status, 'DRIFT', `loop 缺 agent/status 必须红（实得 ${result.status}）`)
  assert.match(result.evidence, /"agent\/status" 事件缺席|agent\/status/)
  assert.match(result.evidence, /✗/)
})

test('(FEAT-012) #12 判别性：0.4 删 loop capture 或时序倒置 → DRIFT', async (t) => {
  const noCapture = tree04(t, { loop: LOOP_SELECTION_04_NO_CAPTURE })
  const captureResult = await runEntry(probe(12), noCapture)
  assert.equal(captureResult.status, 'DRIFT', '缺 this.model.current() 捕获锚必须红')
  assert.match(captureResult.evidence, /"this\.model\.current\(\)"/)

  const reordered = tree04(t, { loop: LOOP_SELECTION_04_REORDERED })
  const timingResult = await runEntry(probe(12), reordered)
  assert.equal(timingResult.status, 'DRIFT', 'status 晚于捕获必须红')
  assert.match(timingResult.evidence, /时序倒置/)
})

test('(FEAT-012) #12 旧代形状保持 PASS：0.2.1 legacy（loop 无 select、无 capture，注入点命中；dsh-agent 缺席）', async (t) => {
  const source = forgeHostTree(t, {
    'dsh-agent-loop': { version: '0.2.1-rc.2', files: { 'lib/index.js': LOOP_LEGACY_021 } },
  })
  const result = await runEntry(probe(12), source)
  assert.equal(result.status, 'PASS', `0.2.1 legacy 形状必须 PASS（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /legacy 代（无 AgentModel 面），仅依赖 ①（事件锚）/)
})

test('(FEAT-012) #12 0.2.1 legacy 分支不受 dsh-agent 包在场影响', async (t) => {
  const source = forgeHostTree(t, {
    'dsh-agent-loop': { version: '0.2.1-rc.2', files: { 'lib/index.js': LOOP_LEGACY_021 } },
    'dsh-agent': { version: '0.2.1-rc.2', files: { 'lib/index.js': AGENT_04 } },
  })
  const result = await runEntry(probe(12), source)
  assert.equal(result.status, 'PASS', 'legacy 注入点命中时 dsh-agent 是否存在都不影响分支')
  assert.match(result.evidence, /legacy 代/)
})

test('(FEAT-012) #12 旧代形状保持 PASS：0.2.2/0.3 loop select 路径（无 dsh-agent）', async (t) => {
  const source = forgeHostTree(t, {
    'dsh-agent-loop': { version: '0.3.0-rc.2', files: { 'lib/index.js': LOOP_SELECTION_OLD } },
  })
  const result = await runEntry(probe(12), source)
  assert.equal(result.status, 'PASS', `loop select 旧形状必须 PASS（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /"agent\.model\.select\(selection\)" → dsh-agent-loop@0\.3\.0-rc\.2/)
  assert.match(result.evidence, /native 代（loop select）/)
})

test('(FEAT-012) #12 判别性：loop 无 select、dsh-agent 缺席且无 legacy 锚 → DRIFT（不假绿）', async (t) => {
  const source = forgeHostTree(t, {
    'dsh-agent-loop': { version: '0.4.0-rc.1', files: { 'lib/index.js': LOOP_SELECTION_04 } },
  })
  const result = await runEntry(probe(12), source)
  assert.equal(result.status, 'DRIFT', 'dsh-agent 缺席 + loop 无 select 必须红')
  assert.match(result.evidence, /dsh-agent 在目标树不可解析/)
  assert.match(result.evidence, /选择面不可判别/)
})

// ── 探针 #14：S4 静态注入服务键可满足性 ─────────────────────────────────────
test('(FEAT-012) #14 当前声明只有 llm（不含 timer/std:timer），0.4 树 llm 提供者锚命中 → PASS', async (t) => {
  assert.deepEqual([...HOST_SERVICES.serverInject], ['llm'], '静态注入只允许 llm（0.4.0 timer 事故后）')
  assert.equal(HOST_SERVICES.serverInject.includes('timer'), false)
  assert.equal(HOST_SERVICES.serverInject.includes('std:timer'), false)
  const source = tree04(t)
  const result = await runEntry(probe(14), source)
  assert.equal(result.status, 'PASS', `#14 0.4 树必须 PASS（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /HOST_SERVICES\.serverInject = \[llm\]/)
  assert.match(result.evidence, /llm ✓ "super\(ctx, "llm"\)" → dsh-llm@0\.4\.0-rc\.1 lib\/index\.js:L2/)
})

test('(FEAT-012) #14 判别性：注入键为 timer / std:timer / llm+timer → FAIL（无已知服务提供者锚）', async (t) => {
  const source = tree04(t)
  for (const keys of [['timer'], ['std:timer'], ['llm', 'timer']]) {
    const raw = checkServerInjectKeys(keys, source)
    assert.equal(raw.status, 'FAIL', `serverInject=${JSON.stringify(keys)} 必须 FAIL`)
    assert.match(raw.evidence, /无已知服务提供者锚，静态注入会阻止插件激活/)
    for (const key of keys.filter((candidate) => candidate !== 'llm')) {
      assert.ok(raw.evidence.includes(`${key} ✗无已知服务提供者锚`), `证据必须点名键 ${key}`)
    }
  }
})

test('(FEAT-012) #14 判别性：llm 提供者锚缺失 → FAIL；llm 包不可解析 → SKIP-UNRESOLVED', async (t) => {
  const noAnchor = forgeHostTree(t, {
    'dsh-llm': { version: '0.4.0-rc.1', files: { 'lib/index.js': 'class Llm extends Service { constructor(ctx) { super(ctx, "llm-v2") } }\n' } },
  })
  const raw = checkServerInjectKeys(['llm'], noAnchor)
  assert.equal(raw.status, 'FAIL', 'llm 提供者锚缺失必须 FAIL')
  assert.match(raw.evidence, /llm ✗"super\(ctx, "llm"\)" 未命中/)

  const absent = forgeHostTree(t, { 'dsh-settings': { version: '0.4.0-rc.1', files: { 'lib/index.js': SETTINGS_SOURCE } } })
  const skipped = checkServerInjectKeys(['llm'], absent)
  assert.equal(skipped.status, 'SKIP', 'llm 包不可解析按 BM-3 SKIP-UNRESOLVED')
  assert.equal(skipped.skip, 'UNRESOLVED')
  assert.match(skipped.skipReason, /dsh-llm/)
  const liveSkipped = await runEntry(probe(14), absent)
  assert.equal(liveSkipped.status, 'SKIP')
  assert.equal(liveSkipped.skip, 'UNRESOLVED')
})

test('(FEAT-012) #14 基线形态（0.2.1-rc.2 dsh-llm）同样 PASS：llm 服务注册锚两代一致', async (t) => {
  const source = forgeHostTree(t, {
    'dsh-llm': { version: '0.2.1-rc.2', files: { 'lib/index.js': `${LLM_SOURCE}class Llm extends Service { constructor(ctx) { super(ctx, "llm") } }\n` } },
  })
  const result = await runEntry(probe(14), source)
  assert.equal(result.status, 'PASS', `基线形态 #14 必须 PASS（实得 ${result.status}）：${result.evidence}`)
  assert.match(result.evidence, /dsh-llm@0\.2\.1-rc\.2/)
})

// 事件契约常量单源自证（探针 #2 消费的窗口语义）
test('(FEAT-012) HOST_EVENT_CONTRACT 窗口与 HOST_EVENTS 名称一致', () => {
  assert.equal(HOST_EVENT_CONTRACT.agentRequestError.name, HOST_EVENTS.agentRequestError)
  assert.equal(HOST_EVENT_CONTRACT.agentRequestFinish.name, HOST_EVENTS.agentRequestFinish)
  assert.equal(HOST_EVENTS.agentRequestError, 'agent/request-error')
  assert.equal(HOST_EVENTS.agentRequestFinish, 'agent/request-finish')
})
