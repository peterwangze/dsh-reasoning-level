/**
 * MAINT-036 判别测试：宿主契约自检 fail-loud + settings 可选注入。
 *
 * 防护目标（三次升级事故的共性形态——「升级即静默失效」）：
 *  · 服务面漂移（方法缺失/改名）→ 旧形态 = 调用恒 throw 或恒 undefined、
 *    钩子永不触发；新形态 = boot 契约自检捕获 → log error + contractHealth
 *    降级 + 数据面自禁用（stats 端点仍活），宿主进程零伤害。
 *  · 0.1.x 旧宿主（register/get 形态，Config 导出不接线）→ describe() 永无
 *    llm-reasoning 描述符 → boot 重试耗尽 fail-loud 自禁用。
 *  · settings 服务缺席（极简 profile）→ 静态 inject 不再含 'settings'，
 *    插件行可加载，数据面自禁用，contractHealth 如实上报。
 *
 * 实证基座：0.2.0-rc.2 SettingsForms 方法面 = configure/describe/update/
 * replace/mutate（dsh-settings lib/index.js L322-497）；cordis 4.0.5 ctx.inject
 * 回调式可选注入（dsh-llm-pi-ai L2532 先例）。
 *
 * 桩说明：settingsMissing 经一次性 makeCtx 取内建 SettingsForms 桩再摘方法
 * （记录面落在此抛弃态上——负相路径本就自禁用，无写调用发生，断言不受影响；
 * 挂载态 state（routes/handlers/configureCalls）来自测试自己的 makeCtx）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { makeCtx, mount, loadPlugin, callRoute } from './harness.mjs'
import * as hostCompat from '../lib/host-compat.js'

const STATS = '/reasoning-level-stats'

/** 契约完整的内建桩上摘除若干 settings 方法（模拟服务面漂移）。 */
function settingsMissing(...methods) {
  const { ctx } = makeCtx()
  for (const method of methods) delete ctx.settings[method]
  return ctx.settings
}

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

// ── A. 消费面方法缺失 → 自禁用 + contractHealth 上报 ────────────────────────
test('(guard-1) settings.mutate 缺席 → 数据面自禁用（无事件注册/无迁移）+ health 上报', async () => {
  // MAINT-039（测试隔离）：原断言硬编码「迁移标记不存在」，在真实 $DSH_HOME
  // （如 C:\Users\peter\.dsh）下恒红——该文件是真实运行留下的合法产物，与被测的
  // 自禁用路径无关。改为「本次 mount 前后快照对比」：自禁用路径不得新建标记；
  // 标记原本存在时也不得被本次运行重写（mtime/size 不变）。两条都保留原语义
  // 「自禁用路径零落盘」，且结果不依赖测试机 home 的初始状态。
  const migrationMarker = join(process.env.DSH_HOME, 'storages', 'reasoning-level-migrated.json')
  const markerBefore = existsSync(migrationMarker) ? statSync(migrationMarker) : undefined
  const { ctx, state } = makeCtx({ settingsImpl: settingsMissing('mutate') })
  await mount(ctx)
  const { payload } = await callRoute(state, STATS)
  assert.equal(payload.contractHealth.ok, false)
  assert.ok(payload.contractHealth.missing.includes('settings.mutate'))
  // 自禁用：事件候选未注册、configure 未调用、迁移标记未落盘
  assert.equal(state.handlers.has('settings/document-updated'), false)
  assert.equal(state.handlers.has('settings/updated'), false)
  assert.equal(state.configureCalls.length, 0)
  if (markerBefore === undefined) {
    assert.equal(existsSync(migrationMarker), false, '自禁用路径不得新建迁移标记（本次 mount 零落盘，MAINT-039）')
  } else {
    const markerAfter = statSync(migrationMarker)
    assert.equal(markerAfter.mtimeMs, markerBefore.mtimeMs, '自禁用路径不得重写已存在的迁移标记（本次 mount 零落盘，MAINT-039）')
    assert.equal(markerAfter.size, markerBefore.size, '自禁用路径不得改写迁移标记内容（本次 mount 零落盘，MAINT-039）')
  }
})

test('(guard-2) llm.stream 非函数 → 同一自禁用路径（llm 面纳入自检）', async () => {
  const { ctx, state } = makeCtx({ stream: 'not-a-function' })
  await mount(ctx)
  const { payload } = await callRoute(state, STATS)
  assert.equal(payload.contractHealth.ok, false)
  assert.ok(payload.contractHealth.missing.includes('llm.stream'))
  assert.equal(state.handlers.has('settings/document-updated'), false)
})

// ── B. 旧宿主（entry 永不出现）→ boot 重试耗尽 fail-loud ────────────────────
test('(guard-3) describe 永无 llm-reasoning 描述符（0.1.x 形态）→ 无 timer 服务下 1s×5 重试耗尽自禁用 + health 降级', async (t) => {
  // MAINT-051：插件不再调用 ctx.timeout（0.4.0-alpha.2 起 timer 服务键迁至
  // std:timer）。用 node:test mock timers 驱动普通 setTimeout：5 次 1s 重试。
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const { ctx, state } = makeCtx({ settingsImpl: legacyHostSettings(), withoutTimeout: true })
    await mount(ctx)
    assert.equal(ctx.timeout, undefined, '前置：宿主无 ctx.timeout 表面（timer 服务已移除）')
    for (let i = 0; i < 4; i += 1) t.mock.timers.tick(1000)
    const beforeExhaustion = (await callRoute(state, STATS)).payload.contractHealth
    assert.equal(beforeExhaustion.ok, true, '4s 时仍在前 4 次重试窗口内（尚未耗尽）')
    t.mock.timers.tick(1000)
    const { payload } = await callRoute(state, STATS)
    assert.equal(payload.contractHealth.ok, false)
    assert.ok(payload.contractHealth.missing.some((m) => m.includes('llm-reasoning')))
  } finally {
    t.mock.timers.reset()
  }
})

// ── C. settings 服务缺席（可选注入不触发）→ 端点仍活 + health 如实降级 ──────
test('(guard-4) 极简 profile 无 settings 服务 → stats 端点仍响应 + contractHealth 降级', async () => {
  const { ctx, state } = makeCtx({ deferInject: true })
  await mount(ctx)
  const { payload } = await callRoute(state, STATS)
  assert.equal(payload.contractHealth.ok, false)
  assert.ok(payload.contractHealth.missing.some((m) => m.includes('settings service')))
})

// ── D. 正常路径 + 静态/可选注入声明（MAINT-036 解耦面 + MAINT-051 timer 移除）──
test('(guard-5) 正常路径 contractHealth.ok=true；静态 inject = [llm]（无 timer/std:timer；settings 可选化）', async () => {
  const mod = await loadPlugin()
  assert.deepEqual(mod.inject, ['llm'])
  assert.deepEqual([...hostCompat.HOST_SERVICES.serverInject], ['llm'])
  assert.equal(Object.isFrozen(hostCompat.HOST_SERVICES.serverInject), true, 'serverInject 必须是冻结数组（防运行时改写注入面）')
  assert.equal(mod.inject.includes('timer'), false, '静态注入不得再含旧 timer 键（0.4.0-alpha.2 起该键不再激活）')
  assert.equal(mod.inject.includes('std:timer'), false, '也不得注入 std:timer（≤0.3.x 旧宿主无此服务键，会阻断加载）')
  assert.deepEqual([...hostCompat.HOST_SERVICES.optionalInject], ['settings'])
  assert.deepEqual([...hostCompat.HOST_SERVICES.webServerInject], ['webServer'])
  const { ctx, state } = makeCtx()
  await mount(ctx)
  // 注入面分派（RCA 2026-10-20）：settings 可选注入 + webServer 注入等待（0.2.x 服务晚到）
  assert.deepEqual(state.injectCalls.filter((deps) => deps.includes('settings')), [['settings']])
  assert.deepEqual(state.injectCalls.filter((deps) => deps.includes('webServer')), [['webServer']])
  const { payload } = await callRoute(state, STATS)
  assert.equal(payload.contractHealth.ok, true)
  assert.deepEqual(payload.contractHealth.missing, [])
  assert.ok(typeof payload.contractHealth.checkedAt === 'number')
})

// ── E. FEAT-008：peer 解析观测（contractHealth.peers fail-soft 投影）──────────
// 形状判据：4 peer 逐名解析事实——成功 {resolved: <URL>, version: string|null}、
// 失败 {resolved: null, reason: string}；观测失败绝不阻断启动（apply 恒完成、
// stats 恒响应）；settings 缺席分支同投影（观测面不因数据面自禁用而丢字段）。
test('(guard-6) contractHealth.peers：4 peer 解析事实投影（resolved+version 或 null+reason），settings 缺席分支同投影（fail-soft）', async () => {
  const expectPeersShape = (peers, label) => {
    assert.deepEqual(Object.keys(peers).sort(), [...hostCompat.HOST_LOADER_SEAM.peers].sort(), `${label}：键集必须 = 4 peer 名单`)
    for (const [name, entry] of Object.entries(peers)) {
      if (entry.resolved === null) {
        assert.ok(typeof entry.reason === 'string' && entry.reason.length > 0, `${label}：${name} 解析失败必须带 reason（实得 ${JSON.stringify(entry)}）`)
      } else {
        assert.ok(typeof entry.resolved === 'string', `${label}：${name} resolved 必须是 URL 字符串`)
        assert.ok(entry.version === null || typeof entry.version === 'string', `${label}：${name} version 必须是 string|null`)
      }
    }
  }
  // 正常路径：mount 完成（观测不阻断启动的第一重证明）+ 4 peer 全形状
  const normal = makeCtx()
  await mount(normal.ctx)
  const normalPayload = (await callRoute(normal.state, STATS)).payload
  expectPeersShape(normalPayload.contractHealth.peers, '正常路径')
  // 本仓 devDeps 四 peer 全在场（CI npm ci 保证）——正常分支全部解析成功
  for (const [name, entry] of Object.entries(normalPayload.contractHealth.peers)) {
    assert.notEqual(entry.resolved, null, `正常路径 ${name} 必须解析成功（devDeps 在场；实得 ${JSON.stringify(entry)}）`)
  }
  // settings 缺席（可选注入未触发 → 数据面自禁用）分支：peers 同样投影——
  // 观测面与数据面解耦，fail-soft 语义不因降级丢字段
  const minimal = makeCtx({ deferInject: true })
  await mount(minimal.ctx)
  const minimalPayload = (await callRoute(minimal.state, STATS)).payload
  assert.equal(minimalPayload.contractHealth.ok, false, '前置：settings 缺席分支确实处于降级态')
  expectPeersShape(minimalPayload.contractHealth.peers, 'settings 缺席分支')
})
