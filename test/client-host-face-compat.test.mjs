/**
 * MAINT-022 回归守护：DSH 0.1.2-rc.1 客户端面演进——connection.api 移除。
 *
 * 宿主事实（三方实证，2026-09-05）：
 *  · dsh-client-connection 0.1.2-rc.1 lib/client.js:4754-4825——connection
 *    handle 仅 isLoopback/generation/state/rpc/reconnect/registerGenerationSource/
 *    start，无 api 字段；旧实现 `const api = ctx.get('connection').api` →
 *    undefined → 页面首次数据调用同步抛 TypeError → dsh-client-ui-renderer
 *    SlotErrorBoundary 捕获（渲染空 div + 条目退位）→ 设置页内容区整页空白
 *    （用户截图 sha256:f3515191，导航项在、内容空）。
 *  · 新面 = dsh-api-remotes typed remote 命名空间：remote.settings
 *    （describe L5051/mutate L5069/replace L5166/update L5216，参数位置化、
 *    响应 {ok, value|error} 直面）+ remote.session.modelCatalog（L8267，
 *    ModelCatalog {default, routableProviders, groups}——groups 形状与旧
 *    api.llm.models 一致）。官方同款先例 dsh-client-ui-settings-models
 *    静态 inject remote.*。
 *  · 同源修复先例：dsh-agent-router FIX-028（f0438f9，用户 2026-09-05 复验
 *    通过）。
 *
 * 本测试以「新宿主形状」fixture 驱动真实 lib/client.js：apply(ctx) 在
 * 无 connection.api、有 remote.settings/remote.session 的 ctx 下必须
 * 注册 settings.section，页面经适配层完成 describe/models/update/mutate
 * 全链；命名空间缺失必须 fail-loud（P8：结构化错误而非裸 TypeError）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'
import { HOST_REMOTE_CONTRACT } from '../lib/host-compat.js'
import { isStructuredFaceError, loadClientFactory } from './host-probes.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// ── 最小 React 桩（与 client-probe-summary.test.mjs 同构）─────────────────
const stores = new Map()
let currentComponent = ''
let hookIndex = 0
function slots() {
  if (!stores.has(currentComponent)) stores.set(currentComponent, [])
  return stores.get(currentComponent)
}
function resetHooks(name) {
  currentComponent = name
  hookIndex = 0
}
const react = {
  createElement(tag, props, ...children) {
    return { $$: typeof tag === 'function' ? 'component' : String(tag), tag, props: props ?? {}, children: children.flat(Infinity) }
  },
  useState(initial) {
    const store = slots()
    if (store[hookIndex] === undefined) store[hookIndex] = { state: typeof initial === 'function' ? initial() : initial }
    const slot = store[hookIndex]
    hookIndex += 1
    return [slot.state, (value) => { slot.state = typeof value === 'function' ? value(slot.state) : value }]
  },
  useEffect(effect) {
    slots()[hookIndex] = true
    hookIndex += 1
    setTimeout(() => { effect() }, 0)
  },
  useRef(initial) {
    const store = slots()
    if (store[hookIndex] === undefined) store[hookIndex] = { ref: { current: initial } }
    const slot = store[hookIndex]
    hookIndex += 1
    return slot.ref
  },
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ── 新宿主形状 fixture（0.1.2-rc.1 typed remote 直面）────────────────────
// settings describe 值锚定 dsh-api-remotes settings/describe result schema
// （writable/hasDocument/namespaces[{ns, schema, value, base?, user?, applies,
// secrets[{path,set}], revision}]——R0-F5：必填字段全量保真）。
const DESCRIBE_VALUE = {
  writable: true,
  hasDocument: true,
  namespaces: [
    { ns: 'llm-reasoning', schema: null, value: { enabled: true, level: 'high', models: { 'demo/m1': 'low' }, purposes: {}, syncDefaultAgent: false, statsPublic: false }, applies: 'live', secrets: [], revision: 1 },
    { ns: 'llm-pi-ai', schema: null, value: { providers: { demo: { reasoning: 'high', models: [{ id: 'm1', reasoningEfforts: { low: 'low', high: 'high' } }] } } }, applies: 'live', secrets: [], revision: 1 },
    { ns: 'llm-deepseek', schema: null, value: { reasoningEffort: 'max' }, applies: 'live', secrets: [], revision: 1 },
  ],
}
// modelCatalog 值锚定 session/modelCatalog result schema（groups 形状与旧
// api.llm.models 的 groups 一致：id/name/models[].reasoning.efforts[].id）。
// MAINT-049 F4a：0.3.0 的 ModelCatalog 类型**包含** failures 字段
// （dsh-api-settings-controller/src/types.ts 87-92）——fixture 带非空 failures，
// 归一必须透传（旧用例把它写死 []，等于看护「写死空数组」的缺陷实现）。
const CATALOG_VALUE = {
  default: { provider: 'demo', model: 'm1', reasoningEffort: 'high' },
  routableProviders: ['demo'],
  groups: [{ id: 'demo', name: 'Demo', models: [{ id: 'm1', name: 'M1', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' } }] }],
  failures: [{ provider: 'demo', message: 'demo adapter unavailable' }],
}
// legacy 面 spy 的返回值——故意与新面不同（不同 provider），F2b 据此证明
// 「两面并存时结果取新面」；若客户端回退/混用 legacy，groups 断言即红。
const LEGACY_CATALOG_VALUE = {
  default: { provider: 'legacy', model: 'l1', reasoningEffort: 'low' },
  routableProviders: ['legacy'],
  groups: [{ id: 'legacy', name: 'Legacy', models: [{ id: 'l1' }] }],
  failures: [],
}

function newHostCtx({ calls } = {}) {
  // MAINT-025 F3：桩升级为元数记录桩——rest 参数记录 [方法, 实传元数, ...实参]。
  // 旧桩 `async (ns, patch)` 是普通 JS 函数，多传少传都不报错（元数盲区 =
  // MAINT-025 假绿机理，RCA 5-Why 第 3 层）；元数断言在用例内完成，违约即红。
  // 桩形状锚定宿主描述符（dsh-api-remotes 0.1.2-rc.1：update/mutate 三参），
  // 非适配层假设；真实工件判别另见 test/host-face-contract.test.mjs。
  const remoteSettings = {
    describe: async () => (calls?.push('settings.describe'), { ok: true, value: DESCRIBE_VALUE }),
    update: async (...args) => (calls?.push(['settings.update', args.length, ...args]), { ok: true, value: { ns: args[0], value: args[1] } }),
    mutate: async (...args) => (calls?.push(['settings.mutate', args.length, ...args]), { ok: true, value: { ns: args[0], value: {} } }),
  }
  const remoteSession = {
    modelCatalog: async () => (calls?.push('session.modelCatalog'), { ok: true, value: CATALOG_VALUE }),
  }
  return {
    get: (name) => {
      if (name === 'remote.settings') return remoteSettings
      if (name === 'remote.session') return remoteSession
      if (name === 'locale') return { getSnapshot: () => ({ active: 'zh' }) }
      // 0.1.2-rc.1：connection 服务仍在（isLoopback/state/...），但无 api 字段
      if (name === 'connection') return { isLoopback: true, reconnect() {} }
      return undefined
    },
    slots: null,
  }
}

const fetchStub = async () => ({ ok: true, status: 200, json: async () => ({ since: Date.now(), totalCalls: 0, models: {}, recent: [], blacklist: {} }) })

function loadClient(options = {}) {
  // 每个用例 = 一次独立挂载：页面 hook 数量随 UX-003 页面骨架增长，若沿用同一
  // store，上一用例的 view/stats 会串到下一用例（React 真实挂载不会这样）。
  stores.clear()
  const sandbox = {
    window: {
      __ModuleLoader__: { load(def) { sandbox.__loaded = def } },
      setInterval: () => 0,
      clearInterval: () => {},
      // freezeTimers：端点超时/Toast 定时器不真正调度——「fetch 永不 resolve」类
      // 用例不应留下 15s 挂起定时器拖慢测试进程。
      setTimeout: options.freezeTimers === true ? () => 0 : (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (t) => clearTimeout(t),
    },
    fetch: typeof options.fetch === 'function' ? options.fetch : fetchStub,
    AbortController,
  }
  vm.runInNewContext(readFileSync(join(root, 'lib', 'client.js'), 'utf8'), sandbox, { filename: 'lib/client.js' })
  const client = sandbox.__loaded
  assert.ok(client && client.id === 'dsh-reasoning-level', 'client module must load')
  return client.factory((name) => {
    if (name === 'react') return react
    throw new Error('client required unexpected module: ' + name)
  })
}

function applyToRegistry(factoryExports, ctx) {
  const registered = []
  ctx.slots = {
    inject: (_slot, provider) => provider(),
    register: (meta, render) => { registered.push({ meta, render }); return () => {} },
  }
  factoryExports.apply(ctx)
  return registered
}

function collectComponents(node, into) {
  if (node === null || node === undefined || typeof node !== 'object') return
  if (node.$$ === 'component' && typeof node.tag === 'function' && node.tag.name && !into.some(([n]) => n === node.tag.name)) {
    into.push([node.tag.name, node.tag, node.props])
  }
  for (const child of node.children ?? []) collectComponents(child, into)
  collectComponents(node.props?.children, into)
}

function findText(node, needle, depth = 0) {
  if (node === null || node === undefined || depth > 40) return false
  if (typeof node === 'string') return node.includes(needle)
  if (typeof node !== 'object') return false
  // 卡片标题经组件 prop 传递（el(Card, { title })），不在文本子树里
  if (typeof node.props?.title === 'string' && node.props.title.includes(needle)) return true
  // FEAT-004：错误反馈统一经 Toast 组件（message 在 props 里，未渲染树的文本遍历
  // 读不到）；与 Card.title 同理按 props 兜底，语义仍是「错误文本对用户可见」。
  if (typeof node.props?.message === 'string' && node.props.message.includes(needle)) return true
  for (const child of node.children ?? []) if (findText(child, needle, depth + 1)) return true
  return findText(node.props?.children, needle, depth + 1)
}

function findButton(node, label) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (node.$$ === 'button' && (node.children ?? []).includes(label) && typeof node.props?.onClick === 'function') return node
  // UX-003：按钮统一经 Button 基元（component 元素）；测试遍历的是未渲染树，
  // 因此把 Button 元素本身当作可点击按钮（onClick 透传，语义与原生一致）。
  if (node.$$ === 'component' && node.tag?.name === 'Button'
    && (node.children ?? []).includes(label) && typeof node.props?.onClick === 'function') return node
  for (const child of node.children ?? []) { const r = findButton(child, label); if (r) return r }
  return findButton(node.props?.children, label)
}

/** UX-003：全局等级控件从 <select> 升级为 SegmentedControl（radiogroup）。 */
function findSegmented(node) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (node.$$ === 'component' && node.tag?.name === 'SegmentedControl' && typeof node.props?.onChange === 'function') return node
  for (const child of node.children ?? []) { const r = findSegmented(child); if (r) return r }
  return findSegmented(node.props?.children)
}

test('(MAINT-022) 模块 inject 声明新面命名空间、不再依赖 connection — // TDD-GUARD-MAINT-022', () => {
  const factoryExports = loadClient()
  // FEAT-002：期望值消费 lib/host-compat.js 契约常量（单一清单——本断言是
  // client 工件导出面 vs 注册表的跨工件一致性检查，与镜像段单源域同向）。
  assert.deepEqual(
    [...factoryExports.inject].sort(),
    [...HOST_REMOTE_CONTRACT.clientInject].sort(),
    'client inject must wait on remote.settings/remote.session (官方先例 dsh-client-ui-settings-models) and drop the dead connection path',
  )
})

test('(MAINT-022) apply 在新宿主形状（connection 无 api）下注册 settings.section — // TDD-GUARD-MAINT-022', () => {
  const factoryExports = loadClient()
  const ctx = newHostCtx()
  const registered = applyToRegistry(factoryExports, ctx)
  assert.equal(registered.length, 1, 'exactly one settings.section must register (旧实现在此早退 → 0，即用户截图的空白页)')
  assert.equal(registered[0].meta.name, 'settings.section')
  assert.equal(registered[0].meta.id, 'reasoning-level')
})

test('(MAINT-022) 页面经适配层完成 describe 全链（设置卡渲染、非 loading 态）— // TDD-GUARD-MAINT-022', async () => {
  const factoryExports = loadClient()
  const calls = []
  const ctx = newHostCtx({ calls })
  const registered = applyToRegistry(factoryExports, ctx)
  const pageElement = registered[0].render({})
  const pageTag = pageElement.tag
  const pageProps = pageElement.props

  resetHooks('ReasoningPage'); pageTag(pageProps); await sleep(10)
  resetHooks('ReasoningPage')
  const tree = pageTag(pageProps)
  await sleep(10)

  assert.ok(calls.includes('settings.describe'), 'remote.settings.describe 必须被调用')
  assert.ok(!findText(tree, '加载中'), '页面必须离开 loading 态（describe 数据经旧信封正确落入 view）')
  assert.ok(findText(tree, '全局设置'), '全局设置卡必须渲染')
  assert.ok(findText(tree, '模型级默认'), '模型级默认卡必须渲染')
})

test('(MAINT-022) ModelDefaults 经 session.modelCatalog 加载模型列表 — // TDD-GUARD-MAINT-022', async () => {
  const factoryExports = loadClient()
  const calls = []
  const ctx = newHostCtx({ calls })
  const registered = applyToRegistry(factoryExports, ctx)
  const pageElement = registered[0].render({})
  const pageTag = pageElement.tag
  const pageProps = pageElement.props

  resetHooks('ReasoningPage'); pageTag(pageProps); await sleep(10)
  resetHooks('ReasoningPage')
  const pageTree = pageTag(pageProps)
  await sleep(10)

  const components = []
  collectComponents(pageTree, components)
  const modelDefaults = components.find(([name]) => name === 'ModelDefaults')
  assert.ok(modelDefaults, 'ModelDefaults must be reachable')
  const [, fn, props] = modelDefaults
  resetHooks('ModelDefaults'); fn(props); await sleep(10)
  resetHooks('ModelDefaults')
  const tree = fn(props)
  await sleep(10)
  assert.ok(calls.includes('session.modelCatalog'), 'remote.session.modelCatalog 必须被调用（ModelDefaults 数据面）')
  // 空输入不再铺候选（2026-10-21 真机反馈）：先确认空态无候选，再模拟输入触发过滤，
  // 断言 catalog 里的模型可被搜到并可点击添加（载体 = data-model-key）。
  const collectCandidatesIn = (root) => {
    const found = []
    ;(function walk(node) {
      if (node === null || node === undefined || typeof node !== 'object') return
      if (typeof node.props?.['data-model-key'] === 'string') found.push(node.props['data-model-key'])
      for (const child of node.children ?? []) walk(child)
      walk(node.props?.children)
    })(root)
    return found
  }
  assert.deepEqual(collectCandidatesIn(tree), [], '空输入不得渲染候选列表（噪音）')
  const searchFields = []
  ;(function walk(node) {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (node.$$ === 'component' && node.tag?.name === 'SearchField') searchFields.push(node)
    for (const child of node.children ?? []) walk(child)
    walk(node.props?.children)
  })(tree)
  assert.equal(searchFields.length, 1, 'ModelDefaults 必须渲染一个搜索框')
  searchFields[0].props.onChange('demo')
  resetHooks('ModelDefaults')
  const typedTree = fn(props)
  await sleep(10)
  const candidates = collectCandidatesIn(typedTree)
  assert.ok(candidates.includes('demo/m1'), '输入后搜索结果必须包含 catalog 中的 demo/m1，实际：' + JSON.stringify(candidates))
})

test('(MAINT-022) change 经 remote.settings.update（全局等级变更）— // TDD-GUARD-MAINT-022', async () => {
  const factoryExports = loadClient()
  const calls = []
  const ctx = newHostCtx({ calls })
  const registered = applyToRegistry(factoryExports, ctx)
  const pageElement = registered[0].render({})
  const pageTag = pageElement.tag
  const pageProps = pageElement.props

  resetHooks('ReasoningPage'); pageTag(pageProps); await sleep(10)
  resetHooks('ReasoningPage')
  pageTag(pageProps); await sleep(10)

  const updateCall = calls.find((c) => Array.isArray(c) && c[0] === 'settings.update')
  assert.ok(!updateCall, '无变更不应触发 update（前置）')

  // 从树中找到 SegmentedControl 的 onChange（全局默认等级选择器，UX-003 §3.3）
  resetHooks('ReasoningPage')
  const segmented = findSegmented(pageTag(pageProps))
  assert.ok(segmented, '全局等级分段控件必须存在')
  segmented.props.onChange('medium')
  await sleep(20)
  const update = calls.find((c) => Array.isArray(c) && c[0] === 'settings.update')
  assert.ok(update, '选择等级必须经 remote.settings.update')
  // MAINT-025 F3：记录形状 = [kind, 实传元数, ...实参]
  assert.equal(update[2], 'llm-reasoning', 'update ns 必须是 llm-reasoning')
  assert.equal(update[3].level, 'medium', 'update patch 必须携带新等级')
})

test('(MAINT-025) 写路径三参判别：update/mutate 必须按宿主 0.1.2-rc.1 元数契约三参转发（第三参显式占位）— // TDD-GUARD-MAINT-025', async () => {
  const factoryExports = loadClient()
  const calls = []
  const ctx = newHostCtx({ calls })
  const registered = applyToRegistry(factoryExports, ctx)
  const pageElement = registered[0].render({})
  const pageTag = pageElement.tag
  const pageProps = pageElement.props

  resetHooks('ReasoningPage'); pageTag(pageProps); await sleep(10)
  resetHooks('ReasoningPage')
  pageTag(pageProps); await sleep(10)

  // 写路径①：全局等级分段控件 → update（change({level})，UX-003 后由 SegmentedControl 承担）
  resetHooks('ReasoningPage')
  const segmented = findSegmented(pageTag(pageProps))
  assert.ok(segmented, '全局等级分段控件必须存在')
  segmented.props.onChange('low')
  await sleep(20)

  // 元数契约：宿主描述符 update = [ns, patch, expectedRevision]（api-remotes:5216-5253），
  // 客户端网关严格守卫（dsh-api-gateway lib/client.js:1626-1633）——2 参转发即
  // RPC 前 throw「expected 3 argument(s), got 2」（MAINT-025 根因本体）。
  const update = calls.find((c) => Array.isArray(c) && c[0] === 'settings.update')
  assert.ok(update, '等级变更必须经 remote.settings.update')
  assert.equal(update[1], 3, 'update 实传元数必须为 3（ns, patch, expectedRevision）——2 参转发 = MAINT-025 根因')
  assert.equal(update[2], 'llm-reasoning', 'update ns 必须是 llm-reasoning')
  assert.equal(update[3].level, 'low', 'update patch 必须携带新等级')
  assert.equal(update[4], undefined, 'expectedRevision 占位值 undefined = 无条件写入（dsh-api-settings-controller lib/index.js:443；乐观并发为后续独立任务）')

  // 写路径②：删除模型级默认 → mutate（removeEntry 调用形状锚定 lib/client.js:770-771）
  const settings = ctx.get('remote.settings')
  settings.describe = async () => ({ ok: true, value: DESCRIBE_VALUE })
  resetHooks('ReasoningPage')
  const tree = pageTag(pageProps)
  await sleep(10)
  const components = []
  collectComponents(tree, components)
  const modelDefaults = components.find(([name]) => name === 'ModelDefaults')
  assert.ok(modelDefaults, 'ModelDefaults must be reachable')
  const [, fn, props] = modelDefaults
  resetHooks('ModelDefaults'); fn(props); await sleep(10)
  resetHooks('ModelDefaults')
  const mdTree = fn(props)
  await sleep(10)
  const delBtn = findButton(mdTree, '删除')
  assert.ok(delBtn, '删除按钮必须存在（models 配置行）')
  delBtn.props.onClick()
  await sleep(20)

  const mutate = calls.find((c) => Array.isArray(c) && c[0] === 'settings.mutate')
  assert.ok(mutate, '删除模型默认必须经 remote.settings.mutate')
  assert.equal(mutate[1], 3, 'mutate 实传元数必须为 3（ns, ops, expectedRevision）——2 参转发 = MAINT-025 根因')
  assert.equal(mutate[2], 'llm-reasoning', 'mutate ns 必须是 llm-reasoning')
  assert.equal(
    JSON.stringify(mutate[3]),
    JSON.stringify([{ op: 'unset', path: ['models', 'demo/m1'] }]),
    'mutate ops 必须是 unset [models, key]（形状锚定 api-remotes:4771-4774）',
  )
  assert.equal(mutate[4], undefined, 'expectedRevision 占位值 undefined（无条件写入）')
})

test('(MAINT-022) remote 命名空间缺失时 fail-loud（结构化错误，非裸 TypeError）— // TDD-GUARD-MAINT-022', async () => {
  const factoryExports = loadClient()
  const ctx = newHostCtx()
  // 剥离 remote.*（模拟宿主版本不兼容：命名空间未挂载）
  const get = ctx.get
  ctx.get = (name) => (name.startsWith('remote.') ? undefined : get(name))
  const registered = applyToRegistry(factoryExports, ctx)
  assert.equal(registered.length, 1, '注册不受影响（适配层惰性解析）')

  // 适配层 api 在命名空间缺失时的行为：Promise 拒绝并携带结构化原因
  // （页面 .catch 显示「读取失败」；禁止裸 "Cannot read properties of undefined"）
  // FEAT-002：结构化判据消费 test/host-probes.mjs 的唯一实现点（与 doctor 条目
  // 11 同源——判据零分叉）；本用例保留页面级驱动路径（render → props.api）。
  const api = registered[0].render({}).props.api
  assert.ok(api && api.settings, '渲染 props 必须携带适配层 api')
  await assert.rejects(
    () => api.settings.describe({}),
    (error) => {
      assert.ok(isStructuredFaceError(error), `错误必须可归属本插件并指明宿主命名空间缺失：${String(error?.message).slice(0, 120)}`)
      return true
    },
  )
})

test('(MAINT-022/R0-F2) 删除模型默认经 remote.settings.mutate（ns + unset ops 位置参数）— // TDD-GUARD-MAINT-022', async () => {
  const factoryExports = loadClient()
  const calls = []
  const ctx = newHostCtx({ calls })
  const registered = applyToRegistry(factoryExports, ctx)
  const pageElement = registered[0].render({})
  const pageTag = pageElement.tag
  const pageProps = pageElement.props

  // describe 值含 models: {'demo/m1':'low'} → 模型级默认表有配置行
  resetHooks('ReasoningPage'); pageTag(pageProps); await sleep(10)
  resetHooks('ReasoningPage')
  const tree1 = pageTag(pageProps)
  await sleep(10)

  const components = []
  collectComponents(tree1, components)
  const modelDefaults = components.find(([name]) => name === 'ModelDefaults')
  assert.ok(modelDefaults, 'ModelDefaults must be reachable')
  const [, fn, props] = modelDefaults
  resetHooks('ModelDefaults'); fn(props); await sleep(10)
  resetHooks('ModelDefaults')
  const mdTree = fn(props)
  await sleep(10)

  // 找到 demo/m1 配置行的「删除」按钮（按钮文案 '删除'）
  const delBtn = findButton(mdTree, '删除')
  assert.ok(delBtn, '删除按钮必须存在（models 配置行）')
  delBtn.props.onClick()

  const mutate = calls.find((c) => Array.isArray(c) && c[0] === 'settings.mutate')
  assert.ok(mutate, '删除模型默认必须经 remote.settings.mutate（update 深合并无法删键）')
  // MAINT-025 F3：记录形状 = [kind, 实传元数, ...实参]
  assert.equal(mutate[2], 'llm-reasoning', 'mutate ns 必须是 llm-reasoning')
  // ops 数组产自 vm 沙箱内（原型域不同），deepStrictEqual 误报——用 JSON 形状比较
  assert.equal(
    JSON.stringify(mutate[3]),
    JSON.stringify([{ op: 'unset', path: ['models', 'demo/m1'] }]),
    'mutate ops 必须是 unset [models, key]（形状锚定 api-remotes:4771-4774）',
  )
})

test('(MAINT-022/R0-F1) describe 失败时错误文本进入页面（loading 态渲染 notice，不停在「加载中…」）— // TDD-GUARD-MAINT-022', async () => {
  const factoryExports = loadClient()
  const ctx = newHostCtx()
  // 覆写 describe 为信封失败（ok:false + error.message）
  const settings = ctx.get('remote.settings')
  settings.describe = async () => ({ ok: false, error: { message: '宿主 settings 命名空间拒绝：演示错误' } })
  const registered = applyToRegistry(factoryExports, ctx)
  const pageElement = registered[0].render({})
  const pageTag = pageElement.tag

  resetHooks('ReasoningPage'); pageTag(pageElement.props); await sleep(10)
  resetHooks('ReasoningPage')
  const tree = pageTag(pageElement.props)
  await sleep(10)

  // view 恒 null（describe 失败）→ 页面必须渲染「读取失败：…」而非永远「加载中…」
  assert.ok(findText(tree, '读取失败'), '错误提示必须可见（R0-F1：notice 需在 loading 态渲染）')
  assert.ok(findText(tree, '演示错误'), '宿主错误文本必须透出（信封 error.message）')
  assert.ok(!findText(tree, '加载中'), '失败后不得停留在无差别 loading 态')
})

// ── MAINT-049：DSH 0.3.0 模型目录面（session.modelCatalog → models.catalog）──
// 判据锚点：0.3.0-rc.2 asar 描述符 `@deepseek-ai/dsh-api-settings-controller#models/catalog`
// （0 参），返回值经 api-gateway invoke 收敛为 {ok,value|error} 信封；官方消费
// 先例 dsh-client-ui-settings-models `await ctx.remote.models.catalog()`。
// 适配层要求「新面优先、仅命名空间/方法缺席才回退 legacy；两绑定皆缺 = 结构化
// 错误点名两条绑定 + 宿主版本不兼容」。

/**
 * 0.3.0 形态 ctx：remote.models.catalog 在场。**默认同时挂 legacy session spy**
 * （F2c：只把 remote.session 置 undefined 时，「新面在场不得回退 legacy」断言
 * 恒真、无判别性——spy 在场才能证明客户端确实没走回退链）；`session:false`
 * 才模拟 0.3.0 真实形状（方法已移除），传对象则用自定义 legacy 桩。
 */
function newCatalogCtx({ calls, catalog, session } = {}) {
  const ctx = newHostCtx({ calls })
  const baseGet = ctx.get
  const modelsFace = {
    catalog: async (...args) => {
      calls?.push(['models.catalog', args.length])
      return typeof catalog === 'function' ? catalog() : { ok: true, value: CATALOG_VALUE }
    },
  }
  const sessionFace = session === false
    ? undefined
    : (session !== undefined
        ? session
        : {
            modelCatalog: async (...args) => {
              calls?.push(['session.modelCatalog', args.length])
              return { ok: true, value: LEGACY_CATALOG_VALUE }
            },
          })
  ctx.get = (name) => {
    if (name === 'remote.models') return modelsFace
    if (name === 'remote.session') return sessionFace
    return baseGet(name)
  }
  return ctx
}

/** calls 中的 legacy session.modelCatalog 调用（兼容字符串/元组两种桩形态）。 */
function legacyCatalogCalls(calls) {
  return calls.filter((entry) => entry === 'session.modelCatalog'
    || (Array.isArray(entry) && entry[0] === 'session.modelCatalog'))
}

function pageOf(factoryExports, ctx) {
  const registered = applyToRegistry(factoryExports, ctx)
  assert.equal(registered.length, 1)
  const pageElement = registered[0].render({})
  return { pageElement, pageTag: pageElement.tag, pageProps: pageElement.props }
}

const PROBE_BUTTON_LABEL = '一键探测思考档位（写回模型能力声明）'

function probeButtonOf(pageTree) {
  const components = []
  collectComponents(pageTree, components)
  const header = components.find(([name]) => name === 'PageHeader')
  assert.ok(header, 'PageHeader must be reachable')
  const headerTree = header[1](header[2])
  const button = findButton(headerTree, PROBE_BUTTON_LABEL)
  assert.ok(button, 'PageHeader 必须渲染探测按钮')
  return button
}

/** 端点 fetch 桩：/reasoning-level-models 返回给定目录，其余（stats）返回空统计。 */
function feedFetch(feed) {
  return async (url) => (url === '/reasoning-level-models'
    ? { ok: true, status: 200, json: async () => feed }
    : { ok: true, status: 200, json: async () => ({ since: Date.now(), totalCalls: 0, models: {}, recent: [], blacklist: {} }) })
}

function diagnosticsTreeOf(tree) {
  const components = []
  collectComponents(tree, components)
  const diagnostics = components.find(([name]) => name === 'DiagnosticsPanel')
  assert.ok(diagnostics, 'DiagnosticsPanel must be reachable')
  return diagnostics[1](diagnostics[2])
}

test('(MAINT-049) 0.3.0 形态：remote.models.catalog 信封归一为 {groups,failures}（failures 透传），探测按钮可用 — // TDD-GUARD-MAINT-049', async () => {
  const calls = []
  const factoryExports = loadClient()
  const ctx = newCatalogCtx({ calls })
  const { pageElement, pageTag, pageProps } = pageOf(factoryExports, ctx)
  const api = pageElement.props.api

  const response = await api.llm.models()
  assert.equal(response.result.ok, true, '0.3.0 形态必须成功')
  assert.equal(
    JSON.stringify(response.result.value),
    JSON.stringify({ groups: CATALOG_VALUE.groups, failures: CATALOG_VALUE.failures }),
    '新面归一：groups 与 failures 均原样透传（F4a：0.3.0 ModelCatalog 类型含 failures，禁止写死 []）',
  )
  assert.ok(calls.some((entry) => Array.isArray(entry) && entry[0] === 'models.catalog'), '必须调用 remote.models.catalog')
  assert.deepEqual(legacyCatalogCalls(calls), [], '新面在场时不得回退 legacy（ctx 挂有 legacy spy——断言非恒真）')

  resetHooks('ReasoningPage'); pageTag(pageProps); await sleep(10)
  resetHooks('ReasoningPage')
  const tree = pageTag(pageProps)
  await sleep(10)
  const button = probeButtonOf(tree)
  assert.equal(button.props.disabled, false, 'catalog 提供目标时探测按钮必须可用')
  assert.ok(!findText(tree, '模型目录不可用'), '成功路径不得出现降级告警')
})

test('(MAINT-049) 0.3.0 形态裸值兜底：catalog 直接返回 {groups}（非信封）仍归一成功 — // TDD-GUARD-MAINT-049', async () => {
  const calls = []
  const factoryExports = loadClient()
  const ctx = newCatalogCtx({ calls, catalog: () => CATALOG_VALUE })
  const { pageElement } = pageOf(factoryExports, ctx)
  const response = await pageElement.props.api.llm.models()
  assert.equal(response.result.ok, true, '裸值形状必须被兜底兼容')
  assert.equal(JSON.stringify(response.result.value.groups), JSON.stringify(CATALOG_VALUE.groups))
})

test('(MAINT-049) 0.2.x 形态：session.modelCatalog 回退链原样保留（failures 透传） — // TDD-GUARD-MAINT-049', async () => {
  const calls = []
  const factoryExports = loadClient()
  const ctx = newHostCtx({ calls })
  const { pageElement } = pageOf(factoryExports, ctx)
  const response = await pageElement.props.api.llm.models()
  assert.equal(response.result.ok, true)
  assert.equal(JSON.stringify(response.result.value.groups), JSON.stringify(CATALOG_VALUE.groups))
  assert.equal(legacyCatalogCalls(calls).length, 1, 'legacy 绑定必须被调用恰一次')
  assert.equal(calls.some((entry) => Array.isArray(entry) && entry[0] === 'models.catalog'), false, 'legacy 宿主不得调用不存在的 models.catalog')
})

test('(MAINT-049/R3) 双绑定皆缺：结构化错误点名两条绑定，页面显示可见降级告警 + 按钮禁用原因 — // TDD-GUARD-MAINT-049', async () => {
  const factoryExports = loadClient()
  const ctx = newHostCtx()
  const baseGet = ctx.get
  ctx.get = (name) => ((name === 'remote.models' || name === 'remote.session') ? undefined : baseGet(name))
  const { pageElement, pageTag, pageProps } = pageOf(factoryExports, ctx)

  const response = await pageElement.props.api.llm.models()
  assert.equal(response.result.ok, false, '两绑定皆缺必须结构化失败（禁裸 TypeError）')
  const message = response.result.error.message
  assert.match(message, /remote\.models\.catalog/, '错误必须点名新面绑定')
  assert.match(message, /remote\.session\.modelCatalog/, '错误必须点名 legacy 绑定')
  assert.match(message, /宿主版本不兼容/, '错误必须传达宿主版本不兼容含义（P8 可操作）')

  resetHooks('ReasoningPage'); pageTag(pageProps); await sleep(20)
  resetHooks('ReasoningPage')
  const tree = pageTag(pageProps)
  await sleep(20)
  // 可见降级（R3）：不只在 title 里——页面根必须有 role=alert 文本行。
  assert.ok(findText(tree, '模型目录不可用'), '空目标必须渲染可解释告警行')
  assert.ok(findText(tree, 'remote.models.catalog') && findText(tree, 'remote.session.modelCatalog'), '告警必须点名两条绑定')
  const button = probeButtonOf(tree)
  assert.equal(button.props.disabled, true, '无目标时按钮必须禁用')
  assert.match(button.props.title, /模型目录不可用/, '按钮 title 必须带不可用原因')
})

// F1（复审 BLOCKER）：旧用例的 feed 只有 catalog 已有的 demo/m1 + 被跳过的
// demo-router/m9，期望 2 完全能被 catalog 单独满足——删掉 client.js 的 feed
// 循环仍全绿（无判别性）。现在 feed 提供 catalog 没有的 demo/m3，期望 3；
// 并新增「catalog 为空、feed 独供目标」用例（期望 1、按钮可用）。
test('(MAINT-049/R2) 目标合并：feed 提供 catalog 没有的 demo/m3 → 去重/跳过后共 3 个 — // TDD-GUARD-MAINT-049', async () => {
  const feed = {
    version: 1,
    routes: [],
    models: [
      { provider: 'demo', model: 'm1' },
      { provider: 'demo', model: 'm1' },       // 同源重复
      { provider: 'demo', model: 'm3' },       // catalog 没有的模型——feed 循环被删即 3→2
      { provider: 'demo-router', model: 'm9' }, // -router 组必须跳过
    ],
    params: [],
    modalities: [],
  }
  const factoryExports = loadClient({ fetch: feedFetch(feed) })
  // 目录只有 demo/m1 + demo/m2（无 m3）——不是「空目录」，变量与标题如实描述。
  const catalogWithM1M2 = { ok: true, value: { groups: [{ id: 'demo', name: 'Demo', models: [{ id: 'm1' }, { id: 'm2' }] }] } }
  const ctx = newCatalogCtx({ catalog: () => catalogWithM1M2 })
  const { pageTag, pageProps } = pageOf(factoryExports, ctx)

  resetHooks('ReasoningPage'); pageTag(pageProps); await sleep(30)
  resetHooks('ReasoningPage')
  const tree = pageTag(pageProps)
  await sleep(30)

  const diagnosticsTree = diagnosticsTreeOf(tree)
  // feed: demo/m1（与目录重复，跨源去重）+ demo/m3（目录没有）；catalog: demo/m2；
  // -router 组跳过 → 3。
  assert.ok(findText(diagnosticsTree, '可探测模型：3 个'), `目标必须为 3（feed 独供 m3 + 跨源去重 + 跳过 -router），实际树：${JSON.stringify(diagnosticsTree).slice(0, 400)}`)
  const button = probeButtonOf(tree)
  assert.equal(button.props.disabled, false, '两源合并后按钮必须可用')
})

test('(MAINT-049/R2) catalog 为空数组、feed 独供 demo/m3 → 1 个目标且探测按钮可用（不依赖远端目录）— // TDD-GUARD-MAINT-049', async () => {
  const feed = { version: 1, routes: [], models: [{ provider: 'demo', model: 'm3' }], params: [], modalities: [] }
  const factoryExports = loadClient({ fetch: feedFetch(feed) })
  const emptyGroupsCatalog = { ok: true, value: { groups: [] } }
  const ctx = newCatalogCtx({ catalog: () => emptyGroupsCatalog })
  const { pageTag, pageProps } = pageOf(factoryExports, ctx)

  resetHooks('ReasoningPage'); pageTag(pageProps); await sleep(30)
  resetHooks('ReasoningPage')
  const tree = pageTag(pageProps)
  await sleep(30)

  const diagnosticsTree = diagnosticsTreeOf(tree)
  assert.ok(findText(diagnosticsTree, '可探测模型：1 个'), `catalog 为空时 feed 必须独立供给目标（期望 1），实际树：${JSON.stringify(diagnosticsTree).slice(0, 400)}`)
  const button = probeButtonOf(tree)
  assert.equal(button.props.disabled, false, '远端目录为空但端点有目标时按钮必须可用')
  assert.ok(!findText(tree, '模型目录不可用'), '有目标时不得出现降级告警')
})

test('(MAINT-049/F2) 新面调用抛错且 legacy 在场：result.ok=false、文案点名 remote.models.catalog 调用失败、legacy spy 零调用（不得静默回退）— // TDD-GUARD-MAINT-049', async () => {
  const calls = []
  const factoryExports = loadClient()
  const ctx = newCatalogCtx({ calls, catalog: () => { throw new Error('gateway exploded') } })
  const { pageElement } = pageOf(factoryExports, ctx)
  const response = await pageElement.props.api.llm.models()
  assert.equal(response.result.ok, false, '新面抛出的业务错误必须原样上报（不得回退成 legacy 成功）')
  assert.match(response.result.error.message, /remote\.models\.catalog 调用失败/, '错误必须点名新面绑定与「调用失败」性质')
  assert.match(response.result.error.message, /gateway exploded/, '错误必须保留原始报错文本')
  assert.equal(legacyCatalogCalls(calls).length, 0, 'legacy spy 调用次数必须为 0——新面失败时静默回退会掩盖真实失败')
})

test('(MAINT-049/F2) 两面并存且都成功：只调用 models.catalog，结果取新面（legacy spy 零调用）— // TDD-GUARD-MAINT-049', async () => {
  const calls = []
  const factoryExports = loadClient()
  const ctx = newCatalogCtx({ calls })
  const { pageElement } = pageOf(factoryExports, ctx)
  const response = await pageElement.props.api.llm.models()
  assert.equal(response.result.ok, true)
  assert.equal(
    JSON.stringify(response.result.value.groups),
    JSON.stringify(CATALOG_VALUE.groups),
    '结果必须取新面目录（legacy spy 返回的是 legacy/l1——混入即证明回退链错误）',
  )
  assert.equal(calls.filter((entry) => Array.isArray(entry) && entry[0] === 'models.catalog').length, 1, 'models.catalog 必须被调用恰一次')
  assert.equal(legacyCatalogCalls(calls).length, 0, '两面并存时不得调用 legacy')
})

test('(MAINT-049/F4) groups 非数组 → 形状错误（不静默成空目录）；failures 非数组 → 归一 [] — // TDD-GUARD-MAINT-049', async () => {
  const factoryExports = loadClient()
  // groups 是对象（非数组）：必须 FAIL，不得静默成 {groups:[]}。
  const badGroups = newCatalogCtx({ catalog: () => ({ ok: true, value: { groups: { demo: [] } } }) })
  const badResponse = await pageOf(factoryExports, badGroups).pageElement.props.api.llm.models()
  assert.equal(badResponse.result.ok, false, 'groups 非数组必须按形状错误失败')
  assert.match(badResponse.result.error.message, /groups 字段不是数组/, '错误必须点名 groups 非数组')

  // failures 非数组：归一为 []（数组才透传，上一条用例已断言非空透传）。
  const badFailures = newCatalogCtx({ catalog: () => ({ ok: true, value: { groups: [], failures: { bad: true } } }) })
  const failuresResponse = await pageOf(factoryExports, badFailures).pageElement.props.api.llm.models()
  assert.equal(failuresResponse.result.ok, true)
  assert.equal(JSON.stringify(failuresResponse.result.value.failures), '[]', 'failures 非数组必须归一 []')
})

test('(MAINT-049/F4) 抛错载荷无字符串 message：JSON.stringify 保真，不得出现 [object Object] — // TDD-GUARD-MAINT-049', async () => {
  const factoryExports = loadClient()
  const ctx = newCatalogCtx({ catalog: () => { throw { code: 'E_GATEWAY' } } })
  const response = await pageOf(factoryExports, ctx).pageElement.props.api.llm.models()
  assert.equal(response.result.ok, false)
  const message = response.result.error.message
  assert.doesNotMatch(message, /\[object Object\]/, '错误文本不得退化成 [object Object]')
  assert.match(message, /E_GATEWAY/, '纯对象错误必须经 JSON.stringify 保真透出')
})

test('(MAINT-049/F3) 自有端点仍在加载（fetch 永不 resolve）且 catalog 已失败：不得误报「模型目录不可用」— // TDD-GUARD-MAINT-049', async () => {
  const neverFetch = async (url) => {
    if (url === '/reasoning-level-models') return new Promise(() => {})
    return { ok: true, status: 200, json: async () => ({ since: Date.now(), totalCalls: 0, models: {}, recent: [], blacklist: {} }) }
  }
  const factoryExports = loadClient({ fetch: neverFetch, freezeTimers: true })
  const ctx = newCatalogCtx({ catalog: () => { throw new Error('catalog gateway down') } })
  const { pageTag, pageProps } = pageOf(factoryExports, ctx)

  resetHooks('ReasoningPage'); pageTag(pageProps); await sleep(30)
  resetHooks('ReasoningPage')
  const tree = pageTag(pageProps)
  await sleep(30)
  // probeSourcesSettled 必须是 &&：modelsFeed 仍为 null（加载中）时，即便 catalog
  // 已失败也不得提前下「模型目录不可用」结论（变异成 || 此处必红）。
  assert.ok(!findText(tree, '模型目录不可用'), '自有端点加载中不得提前告警（probeSourcesSettled 必须 && 而非 ||）')
})

test('(MAINT-049/F3) 空目标文案按事实分支：目录返回组但全被过滤 → 点名组数；两源都成功且目录为空 → 暂无可探测模型 — // TDD-GUARD-MAINT-049', async () => {
  const emptyFeed = { version: 1, routes: [], models: [], params: [], modalities: [] }
  // 分支②：目录成功返回 1 组，但该组是 -router（唯一模型被过滤）。
  const factoryExports = loadClient({ fetch: feedFetch(emptyFeed) })
  const filteredCtx = newCatalogCtx({
    catalog: () => ({ ok: true, value: { groups: [{ id: 'demo-router', models: [{ id: 'm9' }] }] } }),
  })
  const filteredPage = pageOf(factoryExports, filteredCtx)
  resetHooks('ReasoningPage'); filteredPage.pageTag(filteredPage.pageProps); await sleep(30)
  resetHooks('ReasoningPage')
  const filteredTree = filteredPage.pageTag(filteredPage.pageProps)
  await sleep(30)
  assert.ok(findText(filteredTree, '返回 1 组，但组内模型全部被过滤'), '分支②必须如实说明「返回 N 组但均被过滤」')
  assert.ok(findText(filteredTree, '模型目录不可用'), '目标为 0 时告警行仍须可见')

  // 分支③：两源都成功、目录为空 → 「暂无可探测模型」。
  const factoryExports2 = loadClient({ fetch: feedFetch(emptyFeed) })
  const emptyCtx = newCatalogCtx({ catalog: () => ({ ok: true, value: { groups: [] } }) })
  const emptyPage = pageOf(factoryExports2, emptyCtx)
  resetHooks('ReasoningPage'); emptyPage.pageTag(emptyPage.pageProps); await sleep(30)
  resetHooks('ReasoningPage')
  const emptyTree = emptyPage.pageTag(emptyPage.pageProps)
  await sleep(30)
  assert.ok(findText(emptyTree, '暂无可探测模型'), '分支③必须说明「暂无可探测模型」')
})

test('(MAINT-049/F7) REMOTE_MODEL_CATALOG_BINDINGS 集合 === HOST_REMOTE_CONTRACT.methods 中带 since/until 的目录方法集（双写清单机器锚定）— // TDD-GUARD-MAINT-049', () => {
  const factorySource = loadClientFactory().factory.toString()
  const match = /const REMOTE_MODEL_CATALOG_BINDINGS = Object\.freeze\(\[([\s\S]*?)\]\)/.exec(factorySource)
  assert.ok(match, 'client.js 工厂内必须保留 REMOTE_MODEL_CATALOG_BINDINGS 数据字面量')
  const literal = vm.runInNewContext('[' + match[1] + ']', {})
  const contractBindings = Object.entries(HOST_REMOTE_CONTRACT.methods)
    .filter(([key]) => /catalog$/i.test(key))
    .filter(([, spec]) => typeof spec.since === 'string' || typeof spec.until === 'string')
    .map(([key]) => 'remote.' + key)
  assert.deepEqual([...literal].sort(), contractBindings.sort(), '页头绑定清单与契约 methods 的目录方法集必须一致（F7 双写漂移守护）')
  assert.equal(new Set(literal).size, literal.length, 'REMOTE_MODEL_CATALOG_BINDINGS 不得含重复项')
})

test('(MAINT-049 NIT) 页面刷新一并重拉模型目录：onRefresh 必须同步触发一次 models.catalog（目录告警可随刷新消除）— // TDD-GUARD-MAINT-049', async () => {
  const calls = []
  const factoryExports = loadClient()
  const ctx = newCatalogCtx({ calls })
  const { pageTag, pageProps } = pageOf(factoryExports, ctx)

  resetHooks('ReasoningPage'); pageTag(pageProps); await sleep(30)
  resetHooks('ReasoningPage')
  const tree = pageTag(pageProps)
  const components = []
  collectComponents(tree, components)
  const header = components.find(([name]) => name === 'PageHeader')
  assert.ok(header, 'PageHeader must be reachable')
  const countCatalogCalls = () => calls.filter((entry) => Array.isArray(entry) && entry[0] === 'models.catalog').length
  const before = countCatalogCalls()
  // 同步判据：models.catalog 在 api.llm.models() 的首个 await 之前同步发起，
  // 因此 onRefresh() 返回时计数必须 +1（不靠等待定时器，避免假绿）。
  header[2].onRefresh()
  assert.equal(countCatalogCalls(), before + 1, 'refresh() 必须重拉目录（否则目录失败告警只能靠重挂载页面消失）')
})
