/**
 * MAINT-051 判别测试：DSH 0.4.0-rc.1 运行时接口兼容修复。
 *
 * 覆盖三组升级断点（均为「升级即静默失效」形态）：
 *  A. timer 服务静态依赖移除——0.4.0-alpha.2 起 timer 服务键迁至 std:timer，
 *     注入旧键的插件不再激活；注入 std:timer 又会阻断 ≤0.3.x 旧宿主。插件
 *     静态 inject 只含 llm，boot 重试改用普通 setTimeout（1s×5，两个独立计数）
 *     并由 ctx.effect 在 dispose 时清理（cleanup 后晚到的 applyLevel 不得再排程）。
 *  B. agent/request-finish 取代 agent/request-error（0.3.0-rc.4+）——新 payload
 *     失败尝试（error/aborted）仅当 failure 命中明确 reasoning-effort 拒绝证据
 *     （rejectionLevelOf）才记黑名单，普通取消的 aborted 不记（与 llm/stream
 *     同口径）；legacy 旧事件保留给旧宿主自愈；两个 waterfall handler 都必须
 *     原样 return next()。
 *  C. AgentRegistry.roots() 移除（0.2.1-rc.3+）——0.4.0 查询面只有 get()/list()；
 *     root 判定改读 agent.session.header / agent.options.subagentDepth（见
 *     agent-selection-integration.test.mjs）。
 *
 * 宿主实证（0.4.0-rc.1）：dsh-agent-loop lib/index.js L910-921（request-finish
 * 派发）、L1025-1032（agent/request + 等值守卫）；dsh-agent lib/index.js L183-206
 * （AgentModel）、L462-762（AgentRegistry 查询面仅 get/list）；dsh-subagent lib/index.js
 * L145-149（delegationDepthOf）、L303-313（childSessionMeta）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeCtx, mount, loadPlugin, callRoute, statusChunks } from './harness.mjs'
import * as hostCompat from '../lib/host-compat.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const STATS = '/reasoning-level-stats'
const PLUGIN_SOURCE = readFileSync(join(root, 'lib', 'index.js'), 'utf8')

/** describe() 永不含 llm-reasoning 描述符的旧宿主（0.1.x）形态桩。 */
function legacyHostSettings() {
  return {
    configure() { return () => {} },
    describe() {
      return [
        { ns: 'llm-pi-ai', user: undefined, value: {}, revision: 0 },
        { ns: 'llm-deepseek', user: undefined, value: undefined, revision: 0 },
        { ns: 'agent-default-model', user: undefined, value: undefined, revision: 0 },
      ]
    },
    update() { return Promise.resolve() },
    replace() { return Promise.resolve() },
    mutate() { return Promise.resolve() },
  }
}

/** 自愈路径夹具：a/b 默认 high，模型声明 low+high。 */
function recoveryCtx() {
  return makeCtx({
    nsConfig: { enabled: true, statsPublic: true, models: { 'a/b': 'high' } },
    resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }),
    stream: statusChunks({ kind: 'stop', failure: null }),
  })
}

async function blacklistOf(state) {
  return (await callRoute(state, STATS)).payload.blacklist
}

// ── A. timer 静态依赖移除 + boot 重试清理 ────────────────────────────────────
test('(MAINT-051/A) 静态注入面 = [llm]：无 timer/std:timer，lib/index.js 无 ctx.timeout( 调用', async () => {
  const mod = await loadPlugin()
  assert.deepEqual(mod.inject, ['llm'])
  assert.deepEqual([...hostCompat.HOST_SERVICES.serverInject], ['llm'])
  assert.equal(Object.isFrozen(hostCompat.HOST_SERVICES.serverInject), true)
  for (const service of ['timer', 'std:timer']) {
    assert.equal(mod.inject.includes(service), false, `静态 inject 不得含 ${service}（0.4.0 旧键不激活 / 旧宿主无新键）`)
    assert.equal(hostCompat.HOST_SERVICES.serverInject.includes(service), false, `HOST_SERVICES.serverInject 不得含 ${service}`)
  }
  assert.equal(/ctx\.timeout\s*\(/.test(PLUGIN_SOURCE), false, 'lib/index.js 不得再调用 ctx.timeout（0.4.0-alpha.2 起需注入 std:timer）')
})

test('(MAINT-051/A) 事件契约：agent/request-finish（0.3.0-rc.4+）与 legacy agent/request-error 双代登记', async () => {
  assert.equal(hostCompat.HOST_EVENTS.agentRequestFinish, 'agent/request-finish')
  assert.equal(hostCompat.HOST_EVENTS.agentRequestError, 'agent/request-error')
  assert.deepEqual(hostCompat.HOST_EVENT_CONTRACT.agentRequestFinish, { name: 'agent/request-finish', since: '0.3.0-rc.4' })
  assert.deepEqual(hostCompat.HOST_EVENT_CONTRACT.agentRequestError, { name: 'agent/request-error', since: '0.1.5-rc.2', until: '0.3.0-rc.4', legacy: true })
  const { ctx, state } = makeCtx()
  await mount(ctx)
  assert.equal(typeof state.handlers.get('agent/request-finish'), 'function', '0.4.0 唯一派发面必须注册监听器')
  assert.equal(typeof state.handlers.get('agent/request-error'), 'function', 'legacy 监听器保留给 <0.3.0-rc.4 旧宿主自愈')
})

test('(MAINT-051/A) boot 重试不依赖 timer 服务：无 ctx.timeout，1s 间隔 ×5 次后耗尽自禁用', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const { ctx, state } = makeCtx({ settingsImpl: legacyHostSettings(), withoutTimeout: true })
    await mount(ctx)
    assert.equal(ctx.timeout, undefined, '前置：宿主没有 ctx.timeout（timer 服务已移除）')
    assert.equal((await callRoute(state, STATS)).payload.contractHealth.ok, true, '初始 boot 仅排程，不提前降级')
    for (let i = 0; i < 4; i += 1) t.mock.timers.tick(1000)
    assert.equal((await callRoute(state, STATS)).payload.contractHealth.ok, true, '4 次重试后仍处于重试窗口内（第 5 次未触发）')
    t.mock.timers.tick(999)
    assert.equal((await callRoute(state, STATS)).payload.contractHealth.ok, true, '999ms 不足 1s，不应提前触发')
    t.mock.timers.tick(1)
    const health = (await callRoute(state, STATS)).payload.contractHealth
    assert.equal(health.ok, false)
    assert.ok(health.missing.some((m) => m.includes('llm-reasoning')))
    assert.equal(state.logs.some((entry) => String(entry.args[0]).includes('boot retry scheduling failed')), false, '普通 setTimeout 排程不应失败')
  } finally {
    t.mock.timers.reset()
  }
})

test('(MAINT-051/A) dispose 清理未触发的 boot 重试定时器：清理后 tick 不再 boot', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const { ctx, state } = makeCtx({ settingsImpl: legacyHostSettings(), withoutTimeout: true })
    await mount(ctx)
    const effects = state.effects.filter((entry) => entry.label === 'dsh-reasoning-level: boot retry timers')
    assert.equal(effects.length, 1, '必须注册恰好一个 boot 重试定时器清理 effect')
    assert.equal(typeof effects[0].dispose, 'function', 'ctx.effect 回调必须返回 disposer')
    effects[0].dispose()
    for (let i = 0; i < 10; i += 1) t.mock.timers.tick(1000)
    const health = (await callRoute(state, STATS)).payload.contractHealth
    assert.equal(health.ok, true, 'dispose 后未触发定时器不得再 boot（否则 5 次重试耗尽 → health.ok=false）')
    assert.equal(state.logs.some((entry) => entry.level === 'error' && String(entry.args[0]).includes('重试后仍未出现')), false, 'dispose 后不得出现耗尽错误日志')
  } finally {
    t.mock.timers.reset()
  }
})

test('(MAINT-051/A) dispose while applyLevel pending → 晚到落定不再排 boot 重试 timer/不再触发 boot', async (t) => {
  // F1（REVIEW-MAINT-051）：旧实现 cleanup 只清既有 timer；applyLevel() 在 dispose
  // 之后才落定时，其 .then 仍会 sweep 并调用 scheduleBootRetry 排新 timer（真实
  // Cordis 4.3.0 复现）。这里用 mutateGate 挂起 applyLevel，dispose 后释放并 tick
  // 3×1s，断言没有任何新的 1000ms 重试 timer 被排程。
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const mockedSetTimeout = globalThis.setTimeout
  const scheduledDelays = []
  globalThis.setTimeout = (fn, ms, ...args) => {
    scheduledDelays.push(ms)
    return mockedSetTimeout(fn, ms, ...args)
  }
  try {
    let releaseGate
    const gate = new Promise((resolve) => { releaseGate = resolve })
    let markGateReached
    const gateReached = new Promise((resolve) => { markGateReached = resolve })
    let delayedOnce = false
    const { ctx, state } = makeCtx({
      nsConfig: { enabled: true, level: 'high', syncDefaultAgent: true, statsPublic: true },
      deepseekSection: { reasoningEffort: 'low' },
      mutateGate: async ({ ns }) => {
        if (ns === 'llm-deepseek' && !delayedOnce) {
          delayedOnce = true
          markGateReached()
          await gate
        }
      },
    })
    await mount(ctx)
    await gateReached
    assert.equal(scheduledDelays.filter((ms) => ms === 1000).length, 0, '前置：applyLevel 在途，尚未排任何 boot 重试 timer')
    const effects = state.effects.filter((entry) => entry.label === 'dsh-reasoning-level: boot retry timers')
    assert.equal(effects.length, 1, '必须注册 boot 重试清理 effect')
    effects[0].dispose() // 模拟插件 dispose（Cordis 同步执行 effect cleanup）
    releaseGate()
    // 等挂起的 applyLevel 在 dispose 之后完整落定（写链 + applied 日志）。
    for (let i = 0; i < 20; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
      if (state.logs.some((entry) => String(entry.args[0]).includes('applied, level='))) break
    }
    assert.ok(state.logs.some((entry) => String(entry.args[0]).includes('applied, level=')), '前置：applyLevel 已在 dispose 之后落定')
    assert.equal(scheduledDelays.filter((ms) => ms === 1000).length, 0, 'dispose 后晚到的 applyLevel 不得再排 boot 重试 timer')
    for (let i = 0; i < 3; i += 1) t.mock.timers.tick(1000)
    assert.equal(scheduledDelays.filter((ms) => ms === 1000).length, 0, 'dispose 后 tick 3×1s 不得出现新的 boot 重试 timer')
    assert.equal(state.logs.some((entry) => String(entry.args[0]).includes('boot apply rejected')), false, 'dispose 后不得出现 boot 异常')
    assert.equal(state.logs.some((entry) => String(entry.args[0]).includes('boot failed')), false, 'dispose 后不得触发 boot')
  } finally {
    globalThis.setTimeout = mockedSetTimeout
    t.mock.timers.reset()
  }
})

// ── B. agent/request-finish 自愈双代兼容 ────────────────────────────────────
test('(MAINT-051/B) legacy agent/request-error 旧 payload 仍记黑名单并跳过注入', async () => {
  const { ctx, state } = recoveryCtx()
  await mount(ctx)
  const onError = state.handlers.get('agent/request-error')
  assert.ok(onError)
  const sentinel = { kind: 'retry' }
  let nextCalls = 0
  const result = await onError(
    { provider: 'a', agent: { options: { model: 'b' } }, failure: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'reasoning effort "high"' } },
    async () => { nextCalls += 1; return sentinel },
  )
  assert.equal(result, sentinel, 'legacy handler 必须原样 return next()')
  assert.equal(nextCalls, 1)
  assert.deepEqual(await blacklistOf(state), { 'a/b': ['high'] })
  const injected = await state.handlers.get('agent/request')({}, async () => ({ provider: 'a', model: 'b', maxTokens: 1 }))
  assert.equal(injected.reasoningEffort, undefined, '被拒绝档位后续注入必须跳过')
})

test('(MAINT-051/B) 新 agent/request-finish error 失败：config.provider/model 记入黑名单并跳过注入', async () => {
  const { ctx, state } = recoveryCtx()
  await mount(ctx)
  const onFinish = state.handlers.get('agent/request-finish')
  assert.ok(onFinish)
  const sentinel = { kind: 'retry' }
  let nextCalls = 0
  const result = await onFinish(
    {
      reason: { kind: 'error', failure: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'reasoning effort "high"' } },
      // config 优先于 agent 上的字段：agent.options.model / current().model 故意指向 other。
      config: { provider: 'a', model: 'b' },
      agent: { options: { model: 'other' }, model: { current: () => ({ provider: 'a', model: 'other' }) } },
    },
    async () => { nextCalls += 1; return sentinel },
  )
  assert.equal(result, sentinel, 'finish handler 必须原样 return next()')
  assert.equal(nextCalls, 1)
  assert.deepEqual(await blacklistOf(state), { 'a/b': ['high'] }, 'provider/model 必须取 config（不是 agent 字段）')
  const injected = await state.handlers.get('agent/request')({}, async () => ({ provider: 'a', model: 'b', maxTokens: 1 }))
  assert.equal(injected.reasoningEffort, undefined, '黑名单档位在 agent/request 注入时跳过')
})

test('(MAINT-051/B) 新事件 config.model 缺席时回退 agent.options.model / agent.model.current().model', async () => {
  // 回退 1：agent.options.model
  const first = recoveryCtx()
  await mount(first.ctx)
  await first.state.handlers.get('agent/request-finish')(
    { reason: { kind: 'error', failure: { message: 'reasoning effort "high"' } }, config: { provider: 'a' }, agent: { options: { model: 'b' } } },
    async () => undefined,
  )
  assert.deepEqual(await blacklistOf(first.state), { 'a/b': ['high'] })

  // 回退 2：agent.model.current().model（options 无 model）
  const second = recoveryCtx()
  await mount(second.ctx)
  await second.state.handlers.get('agent/request-finish')(
    {
      reason: { kind: 'error', failure: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'reasoning effort "high"' } },
      config: { provider: 'a' },
      agent: { options: {}, model: { current: () => ({ provider: 'a', model: 'b', reasoningEffort: 'low' }) } },
    },
    async () => undefined,
  )
  assert.deepEqual(await blacklistOf(second.state), { 'a/b': ['high'] })
})

test('(MAINT-051/B) 非失败结束原因（stop/max-tokens/tool-calls）不记黑名单且 next() 返回值原样透传', async () => {
  const { ctx, state } = recoveryCtx()
  await mount(ctx)
  const onFinish = state.handlers.get('agent/request-finish')
  const sentinel = { kind: 'retry', marker: 'waterfall-return' }
  const reasons = [
    { kind: 'stop', failure: { message: 'reasoning effort "high"' } }, // 成功结束即使带 failure 字段也不读
    { kind: 'max-tokens' },
    { kind: 'tool-calls' },
  ]
  for (const reason of reasons) {
    let nextCalls = 0
    const result = await onFinish(
      { reason, config: { provider: 'a', model: 'b' }, agent: { options: { model: 'b' } } },
      async () => { nextCalls += 1; return sentinel },
    )
    assert.equal(result, sentinel, `reason.kind=${reason.kind} 时 next() 返回值必须原样透传`)
    assert.equal(nextCalls, 1, `reason.kind=${reason.kind} 时 next() 必须被调用恰好一次`)
  }
  assert.deepEqual(await blacklistOf(state), {}, '非失败结束原因不得写入黑名单')
})

test('(MAINT-051/B) aborted 统一口径：无 rejection 证据不记；有证据记 high，且与真实 llm/stream 包装器结果一致', async () => {
  const sentinel = { kind: 'retry' }
  // 1) finish：普通用户取消（ABORTED 无 reasoning-effort 文案）→ 不记
  const plainCancel = recoveryCtx()
  await mount(plainCancel.ctx)
  let nextCalls = 0
  const plainResult = await plainCancel.state.handlers.get('agent/request-finish')(
    {
      reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Request was aborted' } },
      config: { provider: 'a', model: 'b' },
      agent: { options: { model: 'b' } },
    },
    async () => { nextCalls += 1; return sentinel },
  )
  assert.equal(plainResult, sentinel, 'aborted 时仍必须原样 return next()')
  assert.equal(nextCalls, 1)
  assert.deepEqual(await blacklistOf(plainCancel.state), {}, '普通取消的 aborted 无 rejection 证据 → 不记黑名单')

  // 2) finish：aborted + failure 明确命中 rejectionLevelOf → 记 high
  const evidenceFailure = { code: 'ABORTED', message: 'reasoning effort "high" was rejected before abort' }
  const withEvidence = recoveryCtx()
  await mount(withEvidence.ctx)
  await withEvidence.state.handlers.get('agent/request-finish')(
    {
      reason: { kind: 'aborted', failure: evidenceFailure },
      config: { provider: 'a', model: 'b' },
      agent: { options: { model: 'b' } },
    },
    async () => undefined,
  )
  assert.deepEqual(await blacklistOf(withEvidence.state), { 'a/b': ['high'] }, 'aborted 但 failure 命中明确档位拒绝证据 → 必须记黑名单')

  // 3) 真实 llm/stream 包装器（async generator finish chunk）：同一 failure → 同一 blacklist
  const viaStream = recoveryCtx()
  await mount(viaStream.ctx)
  const onStream = viaStream.state.handlers.get('llm/stream')
  assert.equal(typeof onStream, 'function')
  const stream = onStream(
    { provider: 'a', model: 'b', messages: [] },
    () => (async function* () {
      yield { type: 'finish', reason: { kind: 'aborted', failure: evidenceFailure } }
    })(),
  )
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  assert.equal(chunks.length, 1, 'llm/stream 包装器必须原样转发 finish chunk')
  assert.deepEqual(await blacklistOf(viaStream.state), { 'a/b': ['high'] }, 'llm/stream aborted+证据 与 finish 路径得到同一 blacklist')

  // 4) 真实 llm/stream：无证据的 aborted 同样不记（两边口径一致为空）
  const streamPlain = recoveryCtx()
  await mount(streamPlain.ctx)
  const plainStream = streamPlain.state.handlers.get('llm/stream')(
    { provider: 'a', model: 'b', messages: [] },
    () => (async function* () {
      yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Request was aborted' } } }
    })(),
  )
  for await (const chunk of plainStream) { /* drain */ }
  assert.deepEqual(await blacklistOf(streamPlain.state), {}, 'llm/stream 普通取消无证据 → 不记黑名单')
})

test('(MAINT-051/B) 畸形 payload 不抛、仍调用 next 并原样返回（两代 handler）', async () => {
  const { ctx, state } = recoveryCtx()
  await mount(ctx)
  const onFinish = state.handlers.get('agent/request-finish')
  const onError = state.handlers.get('agent/request-error')
  const sentinel = { kind: 'retry' }
  const throwingFailure = {}
  Object.defineProperty(throwingFailure, 'message', { get() { throw new Error('boom') } })
  const finishCases = [
    null,
    undefined,
    {},
    { reason: null, config: null },
    { reason: { kind: 'error', failure: null }, config: null },
    { reason: { kind: 'error', failure: throwingFailure }, config: { provider: 'a', model: 'b' } },
    { reason: { kind: 'error', failure: { message: 'reasoning effort "high"' } }, config: null, agent: null },
  ]
  for (const payload of finishCases) {
    let nextCalls = 0
    const result = await onFinish(payload, async () => { nextCalls += 1; return sentinel })
    assert.equal(result, sentinel, '畸形 finish payload 仍须原样 return next()')
    assert.equal(nextCalls, 1)
  }
  const legacyCases = [
    null,
    undefined,
    {},
    { failure: null },
    { failure: throwingFailure, provider: 'a', agent: { options: { model: 'b' } } },
  ]
  for (const payload of legacyCases) {
    let nextCalls = 0
    const result = await onError(payload, async () => { nextCalls += 1; return sentinel })
    assert.equal(result, sentinel, '畸形 legacy payload 仍须原样 return next()')
    assert.equal(nextCalls, 1)
  }
  assert.deepEqual(await blacklistOf(state), {}, '畸形 payload 不得写入黑名单')
})
