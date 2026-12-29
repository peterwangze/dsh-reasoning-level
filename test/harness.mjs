/**
 * 测试夹具（F8）：stub ctx 注入 + 通过真实 HTTP 路由处理器驱动。
 *
 * 原理：lib/index.js 的 apply(ctx) 把全部探测/固化逻辑装在闭包里，唯一可观察
 * 面是 webServer 注册的路由处理器与 settings/llm 桩。这里用最小 stub ctx
 * （内存版 SettingsForms 桩 + llm stream/resolveModelInfo + webServer register
 * 捕获 + logger/effect/on/timeout/inject 空实现）调用真实 apply，再向捕获的
 * 处理器投递模拟 req/res（EventEmitter + 捕获 writeHead/end），与真实运行
 * 完全同一执行路径（parseProbeInput -> probeModelLevels -> probeLevelOnce ->
 * llm.stream 等）。ctx.on 记录事件处理器（agent/request、agent/request-error
 * legacy、agent/request-finish、llm/stream、settings/document-updated + 历史
 * settings/updated 候选），测试可驱动真实钩子路径（MAINT-013 自愈黑名单仅
 * 内存态验证）。ctx.effect 记录返回的 disposer（state.effects），测试可显式
 * dispose 以验证清理语义（MAINT-051 boot 重试定时器）。
 *
 * MAINT-017 增强：settings.replace 更新 state.piAiSection 以支持临时声明
 * 机制的校验语义模拟；validatingStream 辅助函数提供符合真实 DSH 校验行为的
 * llm.stream 桩——在 effort 不在模型声明时抛出 UNSUPPORTED_REASONING_EFFORT。
 *
 * MAINT-035（0.2.0-rc.2）迁移：settings 桩改为 SettingsForms 形状——
 * describe() 返回描述符数组 [{ns, value, user, revision}]（value = defaults ∪
 * user 投影，等价旧 get 的 resolved 语义；user = 用户覆盖层，rawSection 消费）；
 * register/get 移除；update/replace/mutate 写 user 层 + bump revision；
 * configure 记录调用。ctx.inject(['settings'], cb) 同步触发（服务就绪即调，
 * cordis 4.0.5 语义），cb 收到的 child 携带 settings + effect。
 *
 * 0.2.x 代序 webServer 晚到（RCA 2026-10-20）：ctx.inject 改为**按依赖名分派**
 * ——['settings'] 交付 settings child，['webServer'] 交付 webServer child（同一
 * 服务面 + effect/on）；deferWebServer=true 模拟 apply 期 webServer 尚不可见
 * （ctx.get('webServer') 恒 undefined 且 ['webServer'] 注入回调登记不触发），
 * 由 state.provideWebServer() 触发迟到挂载；state.restartWebServer() 模拟服务
 * 重启（销毁旧 child effect + 新实例重投递）。默认行为不变：mount 后同步拿到
 * 五条路由（stats / 模型信息 / test / probe / probe-apply；FEAT-007 起模型信息
 * 端点同批挂载）。withoutInject=true 移除 ctx.inject 表面（回退路径用例）。
 */
import { register } from 'node:module'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 环境隔离（MAINT-035）：boot 迁移路径会读写 $DSH_HOME（settings.yaml.imported
// 读 + storages/reasoning-level-migrated.json 标记写）。测试进程缺省重定向到每
// 进程唯一临时目录，杜绝触碰真实 ~/.dsh（route-default-restart.test.mjs 先例；
// 文件自行设置 DSH_HOME 的不受影响——仅在未设置时兜底）。
if (process.env.DSH_HOME === undefined) {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-rl-test-home-'))
}

let pluginPromise = null

/** 注册 ESM 回退钩子并动态加载插件模块（每个测试进程执行一次）。 */
export function loadPlugin() {
  if (pluginPromise === null) {
    register(new URL('./resolve-fallback.mjs', import.meta.url).href)
    pluginPromise = import('../lib/index.js').catch((error) => {
      pluginPromise = null
      throw error
    })
  }
  return pluginPromise
}

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))

/**
 * llm-reasoning 的缺省值投影基线（= Config schema 的 .default() 集；0.2.0
 * describe().value = defaults ∪ user）。与 lib/index.js 的 Config 声明同源——
 * settings-face-2.test.mjs 用 Config({}) resolve 输出锚定本表不漂移。
 */
export const RL_DEFAULTS = Object.freeze({
  enabled: true,
  level: 'high',
  models: {},
  syncDefaultAgent: false,
  purposes: {},
  statsPublic: false,
  probeBlacklist: {},
  probeEfforts: {},
  // FEAT-007（设计 §3）：全部可选、默认空包——桩投影与真实 describe().value 同形
  defaults: { params: {} },
  modelParams: {},
  modelInput: {},
  appliedInputs: {},
})

/** 构造一个完整 stub ctx；options 覆盖桩行为。 */
export function makeCtx(options = {}) {
  const nsConfig = clone(options.nsConfig ?? { enabled: false, statsPublic: true })
  const piAiSection = clone(options.piAiSection)
  // MAINT-041：DeepSeek 系两条独立适配器路由各有自己的设置节（llm-deepseek /
  // llm-deepseek-account）。默认 undefined = 该适配器未安装（插件必须跳过、不写）。
  //
  // ⚠ 桩与生产的形状差异（REVIEW-REL-012-R0 P1 的漏网原因，务必知情）：
  // 真实宿主经 schemastery 解析后，`applied` 里**缺席的嵌套 object 会被物化成 `{}`**
  // （`Config['~standard'].validate(旧配置)` → `applied.deepseekAccount === {}`）。
  // 本桩不会自动物化——`applied` 只有被插件真正写过才出现对应键。
  // 于是：
  //   · 依赖「台账缺席 vs 存在」语义的用例，必须**显式**把生产形状喂进
  //     `nsConfig.applied`（见 deepseek-account-sync 的 account-7/8/9）；
  //   · 不要把桩改成自动物化——大量既有用例建立在「applied 缺席」的前提上。
  const deepseekSection = clone(options.deepseekSection)
  const deepseekAccountSection = clone(options.deepseekAccountSection)
  const state = {
    nsConfig,            // llm-reasoning user 层（replace 写入时同步更新）
    piAiSection,         // llm-pi-ai user 层（replace 时同步更新，供 validatingStream 读取当前声明）
    deepseekSection,     // llm-deepseek user 层（mutate set/unset reasoningEffort 时同步更新）
    deepseekAccountSection, // llm-deepseek-account user 层（同上）
    routes: new Map(),   // path -> handler
    routeRegistrations: [], // 每次 webServer.register 调用记录 path（双注册判别观察面）
    schemas: new Map(),  // ns -> registered schema（历史面记录，0.2.0 起插件不再调用）
    replaceCalls: [],    // { ns, value }
    mutateCalls: [],     // { ns, ops }
    updateCalls: [],     // { ns, patch }（0.2.0 面——插件服务端暂不消费，面完整性保留）
    configureCalls: [],  // { presentation, owner }（0.2.0 configure 记录）
    injectCalls: [],     // [deps]（ctx.inject 调用记录）
    describeCalls: 0,    // describe() 调用计数（R0-P1-1 缓存判别测试观察面）
    events: [],          // 'replace:<ns>' / 'mutate:<ns>' 顺序记录（F2 断言）
    handlers: new Map(), // event -> callback（测试驱动钩子路径用）
    logs: [],            // { level, args }：logger 面（apply 次数/错误观测）
    eventHandlerErrors: [], // emitSettingsEvents 时 handler 同步抛出的错误
    settings: undefined, // 设置桩本体（live-apply 用例经真实写 API 驱动 handler）
    effects: [],         // { label, dispose }：ctx.effect 登记的清理器（MAINT-051 显式 dispose 用）
  }
  const revisions = new Map([['llm-pi-ai', 0], ['llm-reasoning', 0], ['llm-deepseek', 0], ['llm-deepseek-account', 0], ['agent-default-model', 0]])
  const bump = (ns) => revisions.set(ns, (revisions.get(ns) ?? 0) + 1)
  /**
   * 写守卫（opt-in）：模拟宿主写失败/HMR 事务拒绝。回调收到写请求
   * `{ kind: 'mutate'|'replace', ns, ops|value }`，可按 ns 定向拒绝（例如只拒
   * llm-deepseek、放行 llm-reasoning 台账写）；返回 Error 即拒绝本次写。
   * 默认不传 guard = 不拒绝；既有 `() => error` 写法语义不变（忽略参数、全拒）。
   */
  const writeGuardError = (request) => (typeof options.writeGuard === 'function' ? options.writeGuard(request) : undefined)
  /** opt-in：第一次 mutate/replace 抛宿主 HMR 事务拒绝文本，第二次成功（重试路径判别）。 */
  let hmrNestedOncePending = options.hmrNestedOnce === true
  const takeHmrNestedOnce = () => {
    if (!hmrNestedOncePending) return undefined
    hmrNestedOncePending = false
    return new Error('HMR transactions cannot be nested')
  }
  /**
   * 真实宿主在 settings 写落定后 emit `settings/document-updated`（dsh-settings
   * lib/index.js L435/L461，同步派发）。opt-in：既有用例的即时计数语义不变；
   * live-apply 事件路径用例显式打开，验证「写事件 → 真实 handler → apply」整链
   * （不手工调用 handler）。
   */
  function emitSettingsUpdated(ns) {
    if (options.emitSettingsEvents !== true) return
    for (const [eventName, handler] of state.handlers) {
      if (eventName !== 'settings/document-updated' && eventName !== 'settings/updated') continue
      if (typeof handler !== 'function') continue
      try { handler(ns) } catch (error) { state.eventHandlerErrors.push(error) }
    }
  }
  // 内存版 SettingsForms 桩（0.2.0-rc.2 形状）：
  //  · describe() → 描述符数组（value 投影 / user 覆盖层 / revision 计数）
  //  · update/replace/mutate → 记录 + 写 user 层 + bump revision（piAi 的
  //    replaceImpl 失败语义保留——MAINT-017 收敛回滚测试依赖）
  //  · configure(presentation, owner) → 记录（返回 disposer）
  const builtInSettings = {
    configure(presentation, owner) {
      state.configureCalls.push({ presentation: clone(presentation), owner })
      return () => {}
    },
    describe() {
      state.describeCalls += 1
      return [
        { ns: 'llm-pi-ai', user: clone(state.piAiSection), value: state.piAiSection === undefined ? {} : clone(state.piAiSection), revision: revisions.get('llm-pi-ai') },
        { ns: 'llm-reasoning', user: clone(state.nsConfig), value: { ...RL_DEFAULTS, ...state.nsConfig }, revision: revisions.get('llm-reasoning') },
        { ns: 'llm-deepseek', user: clone(state.deepseekSection), value: state.deepseekSection === undefined ? undefined : clone(state.deepseekSection), revision: revisions.get('llm-deepseek') },
        { ns: 'llm-deepseek-account', user: clone(state.deepseekAccountSection), value: state.deepseekAccountSection === undefined ? undefined : clone(state.deepseekAccountSection), revision: revisions.get('llm-deepseek-account') },
        { ns: 'agent-default-model', user: undefined, value: undefined, revision: revisions.get('agent-default-model') },
      ]
    },
    update(ns, patch) {
      // update = 「宿主自己」的写（live-apply 用例在 HMR 事务里模拟用户改设置），
      // 不套 writeGuard；guard 只拦插件写（mutate/replace）。
      state.updateCalls.push({ ns, patch: clone(patch) })
      state.events.push('update:' + ns)
      bump(ns)
      // 真实宿主 update = 用户层深合并；本桩对 llm-reasoning 顶层浅合并（live-apply
      // 用例需让 level 真正进入 configOf 的读面）。
      if (ns === 'llm-reasoning') state.nsConfig = { ...state.nsConfig, ...clone(patch) }
      emitSettingsUpdated(ns)
      return Promise.resolve()
    },
    mutate(ns, ops) {
      const guard = writeGuardError({ kind: 'mutate', ns, ops })
      if (guard !== undefined) return Promise.reject(guard)
      const nestedOnce = takeHmrNestedOnce()
      if (nestedOnce !== undefined) return Promise.reject(nestedOnce)
      const apply = () => {
        state.mutateCalls.push({ ns, ops })
        state.events.push('mutate:' + ns)
        bump(ns)
        // MAINT-041：DeepSeek 系设置节的 reasoningEffort 写要反映到 state，后续 describe
        // 才读得到最新值（插件的幂等判定 `section.reasoningEffort !== level` 依赖它）。
        const target = ns === 'llm-deepseek' ? 'deepseekSection' : (ns === 'llm-deepseek-account' ? 'deepseekAccountSection' : undefined)
        if (target !== undefined && state[target] !== undefined && Array.isArray(ops)) {
          for (const op of ops) {
            if (op === null || typeof op !== 'object' || !Array.isArray(op.path) || op.path.length !== 1 || op.path[0] !== 'reasoningEffort') continue
            if (op.op === 'set') state[target] = { ...state[target], reasoningEffort: op.value }
            else if (op.op === 'unset') { const next = { ...state[target] }; delete next.reasoningEffort; state[target] = next }
          }
        }
        // 所有权台账（applied）写也要落到 nsConfig：插件的台账是 read-modify-write，
        // 若桩只记调用不回写，第二次写永远从 {} 起步（删除分支恒 changed=false），
        // 「还原后清除所有权」这类语义就测不出来。
        if (ns === 'llm-reasoning' && Array.isArray(ops)) {
          for (const op of ops) {
            if (op === null || typeof op !== 'object' || !Array.isArray(op.path) || op.path.length !== 1) continue
            // FEAT-007：能力写回台账 appliedInputs 同样是持久面 read-modify-write
            // （写入后登记 / 撤销后清除），必须回写 nsConfig 才可判别。
            if (op.path[0] !== 'applied' && op.path[0] !== 'appliedInputs') continue
            if (op.op === 'set') state.nsConfig = { ...state.nsConfig, [op.path[0]]: clone(op.value) }
          }
        }
        emitSettingsUpdated(ns)
        return Promise.resolve()
      }
      // MAINT-051 F1：可选写前异步门闩（mutateGate）——用例可把某次 mutate 挂起，
      // 验证 dispose 后在途 applyLevel 晚到落定时不再排程/重试。缺省路径保持同步记录。
      if (typeof options.mutateGate === 'function') {
        return Promise.resolve()
          .then(() => options.mutateGate({ ns, ops }))
          .then(apply)
      }
      return apply()
    },
    replace(ns, value) {
      const guard = writeGuardError({ kind: 'replace', ns, value })
      if (guard !== undefined) return Promise.reject(guard)
      const nestedOnce = takeHmrNestedOnce()
      if (nestedOnce !== undefined) return Promise.reject(nestedOnce)
      state.replaceCalls.push({ ns, value })
      state.events.push('replace:' + ns)
      bump(ns)
      const promise = options.replaceImpl ? options.replaceImpl(ns, value) : undefined
      if (ns === 'llm-pi-ai') {
        // 仅在 replaceImpl 未抛出时更新 piAiSection（若抛出则保留原值）
        return Promise.resolve(promise).then(() => {
          state.piAiSection = clone(value)
          emitSettingsUpdated(ns)
        }).catch((error) => {
          state.replaceCalls.pop() // 移除失败记录
          state.events.pop()
          throw error
        })
      }
      if (ns === 'llm-reasoning') {
        return Promise.resolve(promise).then(() => {
          state.nsConfig = clone(value)
          emitSettingsUpdated(ns)
        })
      }
      // FEAT-007：多模态写回走 settings.replace 整节写入（deepseek 系两代适配器
      // 各一节）。桩必须把 replace 结果反映到 state，才能驱动「写→读→撤销」链路。
      const sectionTarget = ns === 'llm-deepseek'
        ? 'deepseekSection'
        : (ns === 'llm-deepseek-account' ? 'deepseekAccountSection' : undefined)
      if (sectionTarget !== undefined) {
        return Promise.resolve(promise).then(() => {
          state[sectionTarget] = clone(value)
          emitSettingsUpdated(ns)
        })
      }
      return Promise.resolve(promise).then(() => { emitSettingsUpdated(ns) })
    },
  }
  const llm = {
    resolveModelInfo: options.resolveModelInfo ?? (async () => undefined),
    stream: options.stream ?? (async function* () {}),
    // FEAT-007：模型信息端点枚举面（真实宿主 0.2.1/0.2.2 均在场）。只在显式注入
    // 时提供方法，保留「旧宿主形态缺席 → 端点降级」负相可测。
    ...(options.listProviders !== undefined ? { listProviders: options.listProviders } : {}),
    ...(options.listModels !== undefined ? { listModels: options.listModels } : {}),
  }
  // MAINT-036：settingsImpl 允许整体替换设置桩（契约自检负相——缺方法/缺 entry
  // 的旧宿主形态）。timeoutImpl 是 MAINT-051 之前的遗留观测面（boot 重试当时经
  // ctx.timeout 驱动）；插件现改用普通 setTimeout，测试用 node:test mock timers
  // 驱动。withoutTimeout=true 移除 ctx.timeout，证明插件不再依赖该表面。
  const settings = options.settingsImpl ?? builtInSettings
  state.settings = settings
  /** 内存 webServer 桩：register 捕获 path -> handler；disposer 只卸载自己注册的处理器。 */
  const makeWebServer = () => ({
    register({ kind, path, handler }) {
      state.routes.set(path, handler)
      state.routeRegistrations.push(path)
      return () => {
        if (state.routes.get(path) === handler) state.routes.delete(path)
      }
    },
  })
  let activeWebServer = options.webServerImpl ?? makeWebServer()
  // webServer 可见性：deferWebServer=true = apply 期服务尚未挂载（0.2.x 代序常态）。
  let webServerVisible = options.deferWebServer !== true
  /** 登记的 ['webServer'] 注入回调（deferWebServer 期登记、provideWebServer 投递）。 */
  const webServerInjectCallbacks = []
  /** 每次注入投递产生的 child（服务重启模拟时按序销毁其 effect）。 */
  const webServerChildren = []
  const ctx = {
    settings,
    llm,
    fiber: {}, // cordis fiber（configure(presentation, owner) 的 owner 参数面）
    logger: {
      warn(...args) { state.logs.push({ level: 'warn', args }) },
      info(...args) { state.logs.push({ level: 'info', args }) },
      error(...args) { state.logs.push({ level: 'error', args }) },
    },
    get(key) {
      if (key === 'webServer') return webServerVisible ? activeWebServer : undefined
      // MAINT-042：可注入额外宿主服务（agents registry）——未提供时保持 undefined，
      // 既有 0.2.1 路径用例（无 AgentModel）不受影响。
      return options.services?.[key]
    },
    effect(fn, label) {
      const dispose = fn()
      state.effects.push({ label, dispose })
      return dispose
    },
    on(eventName, callback) {
      /** 记录事件处理器（agent/request、agent/request-error legacy、agent/request-finish、llm/stream、settings 候选名），测试驱动真实钩子路径。 */
      state.handlers.set(eventName, callback)
    },
    inject(dependencies, callback) {
      /** 按依赖名分派注入回调（cordis 4.0.5：服务就绪即调）；child 携带对应
       * 服务 + effect + on。deferInject=true 模拟极简 profile 无 settings 服务
       * （回调永不触发——数据面自禁用负相）；deferWebServer=true 模拟 webServer
       * 晚到（['webServer'] 回调登记不触发，provideWebServer() 投递——见下）。
       * R0-P2-1：child.on 转接主 ctx.on（产品代码事件挂注入子 fiber；记录面
       * 仍进 state.handlers 供测试驱动）。 */
      state.injectCalls.push([...dependencies])
      if (dependencies.includes('webServer')) {
        webServerInjectCallbacks.push(callback)
        if (!webServerVisible) return undefined
        const child = makeInjectChild({ webServer: activeWebServer })
        webServerChildren.push(child)
        callback(child)
        return child
      }
      if (options.deferInject === true) return undefined
      const child = makeInjectChild({ settings })
      callback(child)
      return child
    },
    timeout(fn, ms) {
      if (options.timeoutImpl !== undefined) options.timeoutImpl(fn, ms)
    },
  }
  /**
   * 注入 child：服务面 + effect/on。effect 立即执行并按 disposer 登记——服务重启
   * 模拟（restartWebServer）据此销毁旧 child 的全部 effect（路由随 disposer 卸载）。
   */
  function makeInjectChild(services) {
    const disposers = []
    return {
      ...services,
      effect(fn, label) {
        const dispose = ctx.effect(fn, label)
        if (typeof dispose === 'function') disposers.push(dispose)
        return dispose
      },
      on(eventName, callback) {
        ctx.on(eventName, callback)
      },
      disposeEffects() {
        for (const dispose of disposers.splice(0)) dispose()
      },
    }
  }
  /**
   * 触发迟到挂载（0.2.x 代序 webServer 晚于插件 apply 到货）。每次调用都重投递
   * 注入回调：覆盖首次迟到挂载，也用作"同一实例重复投递"的幂等守卫负相（真实
   * cordis 的服务重启 = 新实例 + 子 fiber unload/reload，见 restartWebServer）。
   */
  state.provideWebServer = (impl) => {
    if (impl !== undefined) activeWebServer = impl
    webServerVisible = true
    for (const callback of webServerInjectCallbacks) {
      const child = makeInjectChild({ webServer: activeWebServer })
      webServerChildren.push(child)
      callback(child)
    }
  }
  /**
   * 服务重启模拟（新实例）：销毁旧 child 的全部 effect（cordis fiber epoch 变化
   * → unload），再以新实例重投递注入回调（reload）——旧路由必须随 disposer 消失、
   * 新实例重挂，不得残留旧处理器。
   */
  state.restartWebServer = (impl) => {
    for (const child of webServerChildren.splice(0)) child.disposeEffects()
    state.provideWebServer(impl ?? makeWebServer())
  }
  if (options.withoutInject === true) delete ctx.inject
  if (options.withoutTimeout === true) delete ctx.timeout
  return { ctx, state }
}

/** apply + 等待 boot/applyLevel 的异步链落定。 */
export async function mount(ctx) {
  const mod = await loadPlugin()
  mod.apply(ctx)
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

/** 向捕获的路由处理器投递模拟请求，返回 { code, payload }。
 *  host 可覆盖（403 门控测试需要非回环 Host）；text/plain 响应折叠为 { text }。 */
export async function callRoute(state, path, body, host = '127.0.0.1') {
  const handler = state.routes.get(path)
  if (handler === undefined) throw new Error('no route registered: ' + path)
  const req = new EventEmitter()
  req.headers = { host }
  const res = {
    writeHead(code, hdrs) {
      this.code = code
      this.hdrs = hdrs
    },
    end(payload) {
      this.payload = payload
      if (this._resolve) this._resolve()
    },
  }
  const done = new Promise((resolve) => {
    res._resolve = resolve
  })
  handler(req, res)
  req.emit('data', typeof body === 'string' ? body : JSON.stringify(body ?? {}))
  req.emit('end')
  await done
  let payload
  try {
    payload = JSON.parse(res.payload)
  } catch {
    payload = { text: res.payload } // 403 等 text/plain 响应
  }
  return { code: res.code, payload }
}

/** llm.stream 桩：按 reason 生成一个立即结束的 finish 流。 */
export function statusChunks(reason) {
  return async function* (options) {
    yield { type: 'finish', reason }
  }
}

/** llm.stream 桩：延迟 delayMs 后 yield finish，用于并发计数（onEnter/onExit 钩子跟踪在途数）。 */
export function latencyChunks(reason, delayMs = 5, onEnter, onExit) {
  return async function* () {
    onEnter?.()
    try {
      await new Promise((resolve) => setTimeout(resolve, delayMs))
      yield { type: 'finish', reason }
    } finally {
      onExit?.()
    }
  }
}

export function blacklistMutates(state) {
  return state.mutateCalls.filter((c) => JSON.stringify(c.ops[0]?.path) === '["probeBlacklist"]')
}

export function probeEffortsMutates(state) {
  return state.mutateCalls.filter((c) => JSON.stringify(c.ops[0]?.path) === '["probeEfforts"]')
}

/** 读取 llm-pi-ai 中某模型的当前 reasoningEfforts（从 state.piAiSection 实时取）。 */
export function getModelReasoningEfforts(state, provider, model) {
  const piAi = state.piAiSection
  if (piAi === undefined) return undefined
  const profile = piAi.providers !== undefined ? piAi.providers[provider] : undefined
  if (profile === undefined || !Array.isArray(profile.models)) return undefined
  const entry = profile.models.find((m) => m.id === model)
  return entry !== undefined ? entry.reasoningEfforts : undefined
}

/** 筛选指定命名空间的 replace 调用。 */
export function replaceCallsFor(ns, state) {
  return state.replaceCalls.filter((c) => c.ns === ns)
}

/**
 * 创建模拟 DSH 校验行为的 llm.stream 桩：检查 reasoningEffort 是否在模型声明内，
 * 不在则抛出 UNSUPPORTED_REASONING_EFFORT（模拟 resolveCallWithInfo 本地校验）。
 * behaviors 映射 effort -> finish reason；缺省 behavior 的 effort 返回 { stop }。
 *
 * 用于 MAINT-017 临时声明机制测试——断言"声明外档不通过校验"的真实语义。
 *
 * stateOrGetter 可以是 state 对象，也可以是返回 state 的函数（用于 state 在
 * makeCtx 之后才可用的场景：先传递 getter，makeCtx 返回后赋值 state）。
 */
export function validatingStream(stateOrGetter, behaviors = {}) {
  const getState = typeof stateOrGetter === 'function' ? stateOrGetter : () => stateOrGetter
  return async function* (opts) {
    const state = getState()
    const effort = opts.reasoningEffort
    // 从 state.piAiSection 读取当前声明
    const decl = getModelReasoningEfforts(state, opts.provider, opts.model)
    const declLevels = decl !== undefined ? Object.keys(decl) : []
    if (effort !== undefined && declLevels.length > 0 && !declLevels.includes(effort)) {
      throw Object.assign(
        new Error(`reasoning effort "${effort}" is not supported by this model`),
        { code: 'UNSUPPORTED_REASONING_EFFORT' }
      )
    }
    const behavior = behaviors[effort]
    if (behavior !== undefined) {
      yield { type: 'finish', reason: behavior }
    } else {
      yield { type: 'finish', reason: { kind: 'stop', failure: null } }
    }
  }
}
