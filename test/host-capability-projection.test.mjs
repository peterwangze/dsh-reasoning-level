/**
 * FEAT-010 切片 B：运行时在场投影测试（lib/host-capabilities.js
 * projectHostCapabilities，设计 docs/host-compat/design-0.12.0.md §3.3）。
 *
 * 守护对象：
 *  · 在场层与窗口层分离——本函数不消费宿主版本，只消费 boot 期观测到的
 *    presence 事实；只有显式 false 才是 absent，字段缺席一律 unknown；
 *  · 只投影 plane !== 'client-remote' 的能力（客户端 remote 面由诊断页自报）；
 *  · 表驱动完整性——全在场输入下每个非 client-remote 能力都必须命中已登记的
 *    presence 路径（新增能力漏登记 → unknown → 本文件必红；删除某条映射亦然）；
 *  · 三平面映射——host-service 看 services、host-event 看 events、loader-seam
 *    看 loader；S12 原生选择面按 AND 同时依赖 agents 服务、agent/status 监听器
 *    与 AgentModel.current/select 的实测观测（selection.nativeSelection）；
 *  · required 缺席的「缺失：」前缀、optional 缺席不加前缀；
 *  · summary 计数与 rows 一致。
 *
 * 零环境依赖：只读仓库内纯模块，不读宿主树、不读环境变量、无条件 skip。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HOST_CAPABILITIES, projectHostCapabilities } from '../lib/host-capabilities.js'

const NON_CLIENT = HOST_CAPABILITIES.filter((capability) => capability.plane !== 'client-remote')
const CLIENT_REMOTE = HOST_CAPABILITIES.filter((capability) => capability.plane === 'client-remote')

/** 全在场输入（boot 期所有服务/事件/接缝都已观测到 true）。 */
const ALL_PRESENT = Object.freeze({
  services: Object.freeze({ llm: true, settings: true, webServer: true, agents: true }),
  events: Object.freeze({ agentRequest: true, agentStatus: true }),
  loader: Object.freeze({ peerResolution: true }),
  selection: Object.freeze({ nativeSelection: true }),
})

/** 以全在场为基线覆盖某一 section 的字段（值为 undefined 即模拟「未观测」）。 */
function presenceWith(section, values) {
  const presence = {
    services: { ...ALL_PRESENT.services },
    events: { ...ALL_PRESENT.events },
    loader: { ...ALL_PRESENT.loader },
    selection: { ...ALL_PRESENT.selection },
  }
  Object.assign(presence[section], values)
  return presence
}

const rowOf = (result, id) => result.rows.find((row) => row.id === id)

// ── 全在场 / 投影边界 ───────────────────────────────────────────────────────
test('(FEAT-010/projection-1) 全 present：rows 恰为全部非 client-remote 能力，summary 全 present、无 absent/unknown', () => {
  const result = projectHostCapabilities(ALL_PRESENT)
  assert.deepEqual(
    result.rows.map((row) => row.id),
    NON_CLIENT.map((capability) => capability.id),
    '投影行必须逐条对应注册表的非 client-remote 能力（顺序 = 注册表展示顺序）',
  )
  for (const row of result.rows) {
    const capability = HOST_CAPABILITIES.find((entry) => entry.id === row.id)
    assert.equal(row.detected, 'present', `${row.id} 在全在场输入下必须是 present`)
    assert.equal(row.title, capability.title, `${row.id}.title 必须透传注册表标题`)
    assert.equal(row.plane, capability.plane, `${row.id}.plane 必须透传注册表平面`)
    assert.equal(row.level, capability.level, `${row.id}.level 必须透传注册表级别`)
    assert.equal(row.degrade, capability.degrade, `${row.id}.degrade 必须透传注册表降级说明`)
    assert.equal(typeof row.detail, 'string', `${row.id}.detail 必须是字符串`)
    assert.ok(row.detail.length > 0, `${row.id}.detail 不得为空（必须给出一句在场依据）`)
  }
  assert.deepEqual(result.summary, {
    present: NON_CLIENT.length,
    absent: 0,
    unknown: 0,
    total: NON_CLIENT.length,
  })
  assert.ok(Object.isFrozen(result.rows), 'rows 只读（诊断快照不得被消费方改写）')
  assert.ok(Object.isFrozen(result.summary), 'summary 只读')
  assert.ok(result.rows.every((row) => Object.isFrozen(row)), '每条能力行只读')
})

test('(FEAT-010/projection-2) client-remote 能力不出现在宿主投影（客户端自报面）', () => {
  const result = projectHostCapabilities(ALL_PRESENT)
  const ids = new Set(result.rows.map((row) => row.id))
  assert.deepEqual(
    CLIENT_REMOTE.map((capability) => capability.id).filter((id) => ids.has(id)),
    [],
    'client-remote 能力（modelCatalog/settingsRead/settingsWrite/clientRemoteNamespace）必须由页面自报，不得混进宿主投影',
  )
  for (const capability of CLIENT_REMOTE) {
    assert.equal(rowOf(result, capability.id), undefined, `${capability.id} 不得出现在宿主 rows`)
  }
})

// ── absent：required 前缀 / optional 不加前缀 ───────────────────────────────
test('(FEAT-010/projection-3) required 服务缺席：行 absent 且 detail 带「缺失：」前缀', () => {
  const result = projectHostCapabilities(presenceWith('services', { settings: false }))
  const row = rowOf(result, 'settingsStorage')
  assert.equal(row.level, 'required', '前置：settingsStorage 在注册表中是 required')
  assert.equal(row.detected, 'absent')
  assert.ok(row.detail.startsWith('缺失：'), `required 缺席 detail 必须以「缺失：」开头（实得 ${row.detail}）`)
  assert.ok(row.detail.includes('settings 服务未注入'), 'detail 必须点名缺席的服务与可选注入依据')
  assert.equal(result.summary.absent, 1)
  assert.equal(result.summary.unknown, 0)
  assert.equal(result.summary.present, NON_CLIENT.length - 1)
})

test('(FEAT-010/projection-4) optional 能力缺席：absent 但不得加「缺失：」（不夸大严重度）', () => {
  const result = projectHostCapabilities(presenceWith('services', { llm: false }))
  const row = rowOf(result, 'llmModelInfo')
  assert.equal(row.level, 'optional', '前置：llmModelInfo 在注册表中是 optional')
  assert.equal(row.detected, 'absent')
  assert.ok(!row.detail.startsWith('缺失：'), `optional 缺席不得加「缺失：」前缀（实得 ${row.detail}）`)
  assert.ok(row.detail.includes('llm 服务不在场'), 'detail 必须说明缺席依据')
  // 规则通用性：所有 absent 行，required 前缀 iff required —— 不只覆盖单点。
  const mixed = projectHostCapabilities({
    services: { llm: false, settings: false, webServer: false, agents: true },
    events: { agentRequest: false, agentStatus: true },
    loader: { peerResolution: false },
  })
  for (const absentRow of mixed.rows.filter((entry) => entry.detected === 'absent')) {
    assert.equal(
      absentRow.detail.startsWith('缺失：'),
      absentRow.level === 'required',
      `${absentRow.id}（${absentRow.level}）的「缺失：」前缀必须由级别唯一决定`,
    )
  }
})

// ── unknown：缺席字段不是 absent（变异 ① 的判别点）─────────────────────────
test('(FEAT-010/projection-5) presence 缺字段/非布尔 = unknown（绝不当作 absent）', () => {
  for (const input of [undefined, null, {}, { services: {} }, 'garbage', []]) {
    const result = projectHostCapabilities(input)
    assert.equal(result.rows.length, NON_CLIENT.length, `输入 ${JSON.stringify(input)} 仍须投影全部非 client-remote 能力`)
    for (const row of result.rows) {
      assert.equal(row.detected, 'unknown', `输入 ${JSON.stringify(input)} 下 ${row.id} 必须是 unknown（未观测 ≠ 缺席）`)
      assert.ok(row.detail.includes('未观测到'), `${row.id}.detail 必须说明「未观测到」（实得 ${row.detail}）`)
      assert.ok(!row.detail.startsWith('缺失：'), 'unknown 不是缺失，不得带「缺失：」前缀')
    }
    assert.deepEqual(result.summary, {
      present: 0,
      absent: 0,
      unknown: NON_CLIENT.length,
      total: NON_CLIENT.length,
    })
  }
  // 单字段缺席：只有依赖它的能力变 unknown，其余仍 present（不污染全表）。
  const partial = presenceWith('services', { llm: undefined })
  const result = projectHostCapabilities(partial)
  assert.equal(rowOf(result, 'llmModelInfo').detected, 'unknown')
  assert.equal(rowOf(result, 'settingsStorage').detected, 'present')
  assert.equal(result.summary.unknown, 1)
  assert.equal(result.summary.absent, 0, '缺字段不得计入 absent')
  // 非布尔脏值同样只能是 unknown（true/false 才是观测事实）。
  const dirty = projectHostCapabilities(presenceWith('services', { llm: 'yes' }))
  assert.equal(rowOf(dirty, 'llmModelInfo').detected, 'unknown')
})

// ── 三平面映射（表驱动覆盖：漏登记即红 —— 变异 ② 的判别点）─────────────────
test('(FEAT-010/projection-6) 表驱动完整性：全在场输入下每个非 client-remote 能力都必须命中已登记 presence 路径', () => {
  const result = projectHostCapabilities(ALL_PRESENT)
  for (const capability of NON_CLIENT) {
    const row = rowOf(result, capability.id)
    assert.ok(row !== undefined, `能力 ${capability.id} 必须有投影行`)
    assert.equal(
      row.detected,
      'present',
      `能力 ${capability.id} 未登记 presence 路径（或登记后未全部命中）：全在场输入下应为 present，实得 ${row.detected}——新增能力必须同步 CAPABILITY_PRESENCE`,
    )
    assert.ok(!row.detail.includes('未登记'), `能力 ${capability.id} 的 detail 不得出现「未登记在场映射」（实得 ${row.detail}）`)
  }
  assert.equal(result.summary.unknown, 0, '全在场输入不得有 unknown（漏登记会在此暴露）')
})

test('(FEAT-010/projection-7) 三平面逐类映射：服务/事件/接缝各自缺席只影响对应能力（AND 面缺一即 absent）', () => {
  const cases = [
    ['services', { webServer: false }, 'webEndpoint', 'webServer 服务不在场'],
    ['events', { agentRequest: false }, 'reasoningEffortChannel', 'agent/request 事件监听器未注册'],
    ['loader', { peerResolution: false }, 'peerResolution', '加载器 peer 解析存在失败'],
    ['loader', { peerResolution: false }, 'clientBundleForm', '加载器 peer 解析存在失败'],
    ['events', { agentStatus: false }, 'agentNativeSelection', 'agent/status 事件监听器未注册'],
    ['services', { agents: false }, 'agentNativeSelection', 'agents 服务不在场'],
  ]
  for (const [section, patch, id, expected] of cases) {
    const result = projectHostCapabilities(presenceWith(section, patch))
    assert.equal(rowOf(result, id).detected, 'absent', `${section}.${Object.keys(patch)[0]} 缺席必须让 ${id} absent`)
    assert.ok(rowOf(result, id).detail.includes(expected), `${id}.detail 必须点名缺席的绑定面（实得 ${rowOf(result, id).detail}）`)
  }
  // AND 语义：两个源都 unknown（而非 false）时是 unknown，不是 absent。
  const unknownBoth = { services: { agents: undefined }, events: { agentStatus: undefined } }
  const bothUnknown = projectHostCapabilities({
    ...ALL_PRESENT,
    services: { ...ALL_PRESENT.services, ...unknownBoth.services },
    events: { ...ALL_PRESENT.events, ...unknownBoth.events },
  })
  assert.equal(rowOf(bothUnknown, 'agentNativeSelection').detected, 'unknown')
  // 客户端工件形态：接缝在场不等于工件合格——caveat 必须在 detail 里如实标注。
  const all = projectHostCapabilities(ALL_PRESENT)
  assert.ok(rowOf(all, 'clientBundleForm').detail.includes('探针 #8'), 'C1 客户端工件形态必须标注「探针 #8 判别」caveat（不得把接缝在场冒充工件合格）')
})

test('(FEAT-010/projection-8) summary 与 rows 三态计数一致（含多源 AND 合成后的状态）', () => {
  const result = projectHostCapabilities({
    services: { llm: true, settings: false, webServer: undefined, agents: true },
    events: { agentRequest: true, agentStatus: false },
    loader: { peerResolution: true },
  })
  const counted = { present: 0, absent: 0, unknown: 0 }
  for (const row of result.rows) counted[row.detected] += 1
  assert.deepEqual({ ...result.summary }, { ...counted, total: result.rows.length })
  assert.equal(result.summary.present + result.summary.absent + result.summary.unknown, result.summary.total)
})

test('(FEAT-010/projection-9) 原生选择面三源 AND：服务/监听器在场但方法面未观测 → unknown（不 over-claim 可用）', () => {
  const noSelection = {
    services: { ...ALL_PRESENT.services },
    events: { ...ALL_PRESENT.events },
    loader: { ...ALL_PRESENT.loader },
  }
  const unknown = projectHostCapabilities(noSelection)
  const unknownRow = rowOf(unknown, 'agentNativeSelection')
  assert.equal(unknownRow.detected, 'unknown', '方法面未观测时不得仅凭服务/监听器判 present')
  assert.ok(unknownRow.detail.includes('AgentModel.current/select 原生选择面未观测到'), `detail 必须点名方法级观测缺失（实得 ${unknownRow.detail}）`)
  assert.ok(!unknownRow.detail.startsWith('缺失：'), 'unknown 不是缺失，不得带「缺失：」前缀')
  assert.equal(unknown.summary.absent, 0, '未观测不得计入缺席')
  // 任一端显式 false → absent；三源里只有方法面 false 也要缺席（不能拿服务在场冒充）。
  const methodAbsent = presenceWith('selection', { nativeSelection: false })
  const absentRow = rowOf(projectHostCapabilities(methodAbsent), 'agentNativeSelection')
  assert.equal(absentRow.detected, 'absent', 'AgentModel.current/select 明确缺席 → absent')
  assert.ok(absentRow.detail.includes('原生选择面明确缺席'))
  // 非布尔脏值 → unknown（true/false 才是观测事实）。
  assert.equal(rowOf(projectHostCapabilities(presenceWith('selection', { nativeSelection: 'yes' })), 'agentNativeSelection').detected, 'unknown')
})

test('(FEAT-010/projection-10) 恶意/畸形输入 fail-soft：抛错 getter 与 revoked Proxy 都退化为 unknown（绝不抛出）', () => {
  const throwing = {
    services: { get llm() { throw new Error('boom') } },
    events: {},
    loader: {},
    selection: {},
  }
  const first = projectHostCapabilities(throwing)
  assert.equal(first.rows.length, NON_CLIENT.length)
  assert.equal(rowOf(first, 'llmModelInfo').detected, 'unknown', '抛错 getter 只影响对应能力，且必须是 unknown')
  assert.equal(first.summary.absent, 0, '异常不是缺席证据')

  const { proxy, revoke } = Proxy.revocable({}, {})
  revoke()
  const second = projectHostCapabilities(proxy)
  assert.equal(second.rows.length, NON_CLIENT.length)
  assert.deepEqual(second.summary, {
    present: 0,
    absent: 0,
    unknown: NON_CLIENT.length,
    total: NON_CLIENT.length,
  })
  assert.ok(second.rows.every((row) => row.detected === 'unknown'))
})
