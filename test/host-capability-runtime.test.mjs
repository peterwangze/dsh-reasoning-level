/**
 * FEAT-010 切片 B 运行时回归（F1 覆盖真空补丁）：stats 两分支 + models feed 形状。
 *
 * 背景（复审 F1）：`lib/index.js` 的 statsSnapshot 有「settings 已就绪 / settings
 * 未注入」两个 health 分支——只把 deferInject 分支的 hostCapabilities 删掉时，
 * 原全量测试仍全绿（该分支没有自动看护）。本文件用既有 harness 假宿主（不起真
 * 宿主、不读安装树）钉住：
 *  · normal / deferInject / withoutInject 三种场景下
 *    `stats.contractHealth.hostCapabilities` 必须存在，rows=7、summary.total=7；
 *  · settingsStorage 三态：present / unknown（未观测≠缺席）/ absent（无 inject
 *    表面 = 确定拿不到，说明带「缺失：」）；
 *  · models feed 的 contractHealth 形状保持 `{ok,missing}`（hostCapabilities 只
 *    增量在 stats 侧，feed 不得多键）——删掉任一 stats 分支的 hostCapabilities
 *    或往 feed 加字段都必须让本文件红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeCtx, mount, callRoute } from './harness.mjs'

const STATS_PATH = '/reasoning-level-stats'
const MODELS_PATH = '/reasoning-level-models'
const NON_CLIENT_ROWS = 7

/** 挂载插件并读取 stats 端点（三种宿主形态由 options 控制）。 */
async function statsOf(options = {}) {
  const { ctx, state } = makeCtx(options)
  await mount(ctx)
  const { code, payload } = await callRoute(state, STATS_PATH)
  assert.equal(code, 200, `stats 端点必须 200（场景 ${JSON.stringify(options)}）`)
  return { state, payload }
}

/** 取出并校验矩阵骨架：字段存在、7 行、summary.total=7、三态合法。 */
function matrixOf(payload) {
  const matrix = payload?.contractHealth?.hostCapabilities
  assert.ok(matrix !== null && typeof matrix === 'object', 'stats.contractHealth.hostCapabilities 必须存在（两分支都要带）')
  assert.ok(Array.isArray(matrix.rows), 'hostCapabilities.rows 必须是数组')
  assert.equal(matrix.rows.length, NON_CLIENT_ROWS, '矩阵必须恰好投影 7 条非 client-remote 能力')
  assert.equal(matrix.summary?.total, NON_CLIENT_ROWS, 'summary.total 必须与 rows 一致')
  for (const row of matrix.rows) {
    assert.ok(['present', 'absent', 'unknown'].includes(row.detected), `行 ${row.id} 的三态非法：${row.detected}`)
  }
  return matrix
}

const rowOf = (matrix, id) => matrix.rows.find((row) => row.id === id)

test('(FEAT-010/runtime-1) normal：stats 带 hostCapabilities，7 行，settingsStorage=present — // TDD-GUARD-FEAT-010', async () => {
  const { payload } = await statsOf()
  const matrix = matrixOf(payload)
  const storage = rowOf(matrix, 'settingsStorage')
  assert.ok(storage, 'settingsStorage 行必须在场')
  assert.equal(storage.level, 'required')
  assert.equal(storage.detected, 'present', 'settings 注入回调已触发 → 必须 present')
  assert.ok(storage.detail.includes('settings 服务在场'))
})

test('(FEAT-010/runtime-2) deferInject：settingsStorage=unknown（未观测≠缺席），矩阵骨架仍完整 — // TDD-GUARD-FEAT-010', async () => {
  const { payload } = await statsOf({ deferInject: true })
  const matrix = matrixOf(payload)
  const storage = rowOf(matrix, 'settingsStorage')
  assert.equal(storage.detected, 'unknown', 'settings 服务未到货 = unknown，不得伪造成 absent')
  assert.ok(storage.detail.includes('未观测到'), `unknown detail 必须说明「未观测到」（实得 ${storage.detail}）`)
  assert.ok(!storage.detail.startsWith('缺失：'), 'unknown 不是缺失，不得带「缺失：」前缀')
  assert.equal(matrix.summary.absent, 0, 'deferInject 场景没有已确认缺席的能力')
})

test('(FEAT-010/runtime-3) withoutInject：settingsStorage=absent（无 inject 面=确定拿不到）且 stats 降级 health 仍带矩阵 — // TDD-GUARD-FEAT-010', async () => {
  const { payload } = await statsOf({ withoutInject: true })
  assert.equal(payload.contractHealth?.ok, false, '无 inject 表面时数据面自禁用，stats health 必须如实降级')
  const matrix = matrixOf(payload)
  const storage = rowOf(matrix, 'settingsStorage')
  assert.equal(storage.detected, 'absent', '无 ctx.inject 表面 = settings 确定拿不到 → absent')
  assert.ok(storage.detail.startsWith('缺失：'), 'required 缺席 detail 必须带「缺失：」前缀')
})

test('(FEAT-010/runtime-4) models feed 形状零变化：contractHealth 键仍只有 {ok,missing}，矩阵只在 stats 侧 — // TDD-GUARD-FEAT-010', async () => {
  for (const options of [{}, { deferInject: true }, { withoutInject: true }]) {
    const { state } = await statsOf(options)
    const { code, payload } = await callRoute(state, MODELS_PATH)
    assert.equal(code, 200, `models feed 必须 200（场景 ${JSON.stringify(options)}）`)
    assert.ok(payload.contractHealth !== null && typeof payload.contractHealth === 'object')
    assert.deepEqual(
      Object.keys(payload.contractHealth).sort(),
      ['missing', 'ok'],
      `models feed 的 contractHealth 形状必须保持 {ok,missing}（场景 ${JSON.stringify(options)}；hostCapabilities 不得进 feed）`,
    )
    assert.equal(payload.contractHealth.hostCapabilities, undefined, 'feed 不得携带 hostCapabilities（客户端回落 stats 读取）')
  }
})

test('(FEAT-010/runtime-5) 原生选择面三源接线：AgentModel.current/select 实测后 agentNativeSelection 由 unknown→present — // TDD-GUARD-FEAT-010', async () => {
  const agent = {
    id: 'native-agent',
    model: { current: () => ({ provider: 'demo', model: 'm1', reasoningEffort: 'high' }), select: () => {} },
    get() { return { provider: 'demo', model: 'm1', reasoningEffort: 'high' } },
  }
  const { state, payload } = await statsOf({
    nsConfig: { enabled: false, statsPublic: true },
    services: { agents: { list: () => [agent], roots: () => [agent] } },
  })
  // status 监听器尚未触发：服务/监听器在场，但方法面未观测 → 三源 AND 只能是 unknown。
  assert.equal(rowOf(matrixOf(payload), 'agentNativeSelection').detected, 'unknown', '未观测到 AgentModel.current/select 前不得宣称 present')
  state.handlers.get('agent/status')({ status: 'running', agent })
  const after = matrixOf((await callRoute(state, STATS_PATH)).payload)
  const row = rowOf(after, 'agentNativeSelection')
  assert.equal(row.detected, 'present', 'AgentModel.current/select 实测 + agents 服务 + 监听器 → present')
  assert.ok(row.detail.includes('AgentModel.current/select'), 'present detail 必须点名方法级证据')
})
