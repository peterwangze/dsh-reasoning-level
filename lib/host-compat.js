/**
 * host-compat — DSH 宿主依赖单点契约模块（FEAT-001，设计
 * docs/host-compat/design-0.7.6.md §3.3，ADR DEC-018，方案 A）。
 *
 * 职责边界（BM-5 硬约束）：登记本插件对 DSH 宿主的全部契约性依赖
 * （事件名/服务名/命名空间/方法面/元数/信封形状），每条携带宿主出处；
 * 提供 settingsNamespace 跨版本接缝、resolveDshHomeSafe 单源解析与
 * observePeerResolution 解析观测（S13 接缝的运行时投影）。
 * 供服务端代码（lib/index.js）、判别测试与 host-doctor 三方消费。
 * 不包含任何业务逻辑——导出面全部为 frozen 数据 + 上述三个函数。
 *
 * 准入标准：新增导出必须能回答「宿主出处 anchor 是什么」——答不出 = 不属
 * 此模块（BM-5：防上帝模块）；登记必须同步补 HOST_PROVENANCE 台账
 * （无出处的登记不许合入）。
 *
 * 客户端面（lib/client.js）不 import 本模块——宿主 makeRequire 的解析域只有
 * 平台 seed 词/已物化模块/已注册包工厂，无文件系统解析（dsh-client-modules
 * L300-310 实证，`require('./host-compat.js')` 必死）。客户端消费内嵌镜像段
 * （SINGLE-SOURCE-MIRROR，留在 client.js 工厂内——cordis 入口契约），由
 * test/host-compat-single-source.test.mjs 加载两平面真实工件 deep-equal 锚定
 * 一致；dsh 升级适配时本文件与镜像段必须同一变更单元同步修改。
 */
import * as dshSettings from '@deepseek-ai/dsh-settings'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

// ── 事件名契约（S6）── 消费方：lib/index.js 各处 ctx.on ──────────────────────
// MAINT-035（dsh 0.2.0-rc.2）：设置系统架构反转——settings/updated 消失，改为
// settings/document-updated（payload (ns, revision)；我们 handler 只消费首参 ns，
// 形状兼容 0.1.x 的 (ns, next, prev, source) 首参）。settingsUpdatedCandidates
// 注册「主名 + 历史名」两个事件（index.js 全量注册）——candidates 是跨代容错，
// 不是契约：判别探针（host-probes 条目 2）只锚主名。
export const HOST_EVENTS = Object.freeze({
  settingsUpdated: 'settings/document-updated',  // 出处：@deepseek-ai/dsh-settings lib/index.js L435/L461（0.2.0-rc.2 实证）
  agentRequest: 'agent/request',                 // @deepseek-ai/dsh-agent-loop lib/index.js L1025（0.4.0-rc.1；0.2.0-rc.2 L1179 同形）
  // legacy：<0.3.0-rc.4 存在（≤0.3.0-rc.3）；0.3.0-rc.4 起移除（0.4.0-rc.1 dsh-agent-loop 无此事件派发）。
  // 监听器仅为旧宿主自愈保留；新宿主走 agentRequestFinish。
  agentRequestError: 'agent/request-error',      // @deepseek-ai/dsh-agent-loop lib/index.js L1124（0.2.0-rc.2 实证）
  // 0.3.0-rc.4 起：每次模型请求尝试结束都派发（waterfall，不论成功/失败）。
  // 失败尝试 reason.kind 为 'error' 或 'aborted' 且带 reason.failure；是否记
  // 黑名单由 failure 是否含明确 reasoning-effort 拒绝证据（rejectionLevelOf）判定
  // ——普通用户取消的 aborted 无该文案，不记（MAINT-051 F2 与 llm/stream 统一）。
  // 出处：dsh-agent-loop lib/index.js L910-921（0.4.0-rc.1 实证；payload.agent
  // 由 dsh-agent agentEvents().waterfall 融合注入）。
  agentRequestFinish: 'agent/request-finish',
  // MAINT-042（0.2.2 原生选择面）：agent/created 在 setup/applyConfiguredRoute 之后、
  // 首次 turn 之前发出（dsh-agent 0.2.2 L710；0.2.1 L581 同形）；agent/status 在
  // agent-loop 每回合 setPhase 时同步发出（0.2.2 L562；0.2.1 L798）——两者的 payload
  // 都带 agent，且 running 早于 preStep 的选择捕获，是 select() 的合法窗口。
  agentCreated: 'agent/created',
  agentStatus: 'agent/status',
  llmStream: 'llm/stream',                       // @deepseek-ai/dsh-llm lib/index.js L2371（0.2.0-rc.2 实证）
  settingsUpdatedCandidates: Object.freeze(['settings/document-updated', 'settings/updated']),
})

// ── 事件代次窗口（S6 配套；单源，供探针/doctor/后续适配者消费）──────────────
// 键名与 HOST_EVENTS 对应；name = 事件名（与 HOST_EVENTS[key] 恒等）。
// 窗口语义沿用半开区间 [since, until)：since 缺省 = 基线代次即存在；until 缺省 = 至今。
// · agentRequestError：legacy，since 0.1.5-rc.2，until 0.3.0-rc.4（该版本起移除；
//   0.4.0-rc.1 dsh-agent-loop 仅派发 agent/request-finish，L910-921）。
// · agentRequestFinish：since 0.3.0-rc.4（dsh upgrade-guide v0.3.0-rc.4/
//   agent-request-finish-event；0.4.0-rc.1 源码实证 L910-921）。
export const HOST_EVENT_CONTRACT = Object.freeze({
  agentRequestError: Object.freeze({ name: HOST_EVENTS.agentRequestError, since: '0.1.5-rc.2', until: '0.3.0-rc.4', legacy: true }),
  agentRequestFinish: Object.freeze({ name: HOST_EVENTS.agentRequestFinish, since: '0.3.0-rc.4' }),
})

// ── 服务名/注入声明（S4）── 消费方：lib/index.js `export const inject = [...HOST_SERVICES.serverInject]`（拷贝）
//    MAINT-036（解耦二期）：settings 从静态依赖降为运行时可选注入——无
//    dsh-settings 的极简 profile 不再阻塞插件行加载（宿主先例 dsh-llm-pi-ai
//    0.2.0 README「the business plugin runs without Settings」）；settings 缺席
//    = 数据面自禁用（stats 端点仍活、contractHealth 如实上报），绝不阻塞宿主。
//    RCA 2026-10-20（0.2.x 代序服务晚到）：webServer 同理**必须经 ctx.inject
//    等待服务就绪**，不得在 apply 期一次性 ctx.get——cordis 4
//    `ReflectService.get/_getImpl`（lib/index.js L763-772）对 strict=true 的
//    读取在提供方 fiber 未 ACTIVE（state !== 2）时返回 undefined，而 DSH 0.2.x
//    代序中 webServer 常在 profile 行插件 apply 之后才挂载：旧实现因此整块路由
//    注册被静默跳过（四端点 404、零日志）。兄弟项目先例：writing-workflow
//    lib/host-boundary.js L155-165「webServer 等宿主服务常在本插件 apply 之后
//    才挂载」契约 + dsh-agent-router lib/index.js L66 static inject 含 webServer。
//    webServerInject 即该注入等待的依赖名单（webServer 本身仍可缺席：无 HTTP
//    面的部署只跳过端点，统计照常收集）。
export const HOST_SERVICES = Object.freeze({
  // 静态硬依赖仅 llm（0.4.0-rc.1 实证：dsh-llm 仍以 `llm` 注册）。MAINT-051
  // （0.4.0-alpha.2）：cordis 官方服务迁入 std 命名空间，timer 服务键变为
  // `std:timer`、ctx.timer 移除；ctx.timeout() helper 仍混入 ctx，但调用插件
  // 必须注入 `std:timer`（dsh upgrade-guide v0.4.0-alpha.2/cordis-std-timer）。
  // 注入旧键 `timer` 在 0.4.0 不再激活；注入 `std:timer` 又会让 ≤0.3.x 旧宿主
  // 永不激活（服务键不存在）。故不静态注入任何 timer 键：boot 重试改用普通
  // setTimeout（apply 内 ctx.effect 清理），两代宿主均可加载。
  serverInject: Object.freeze(['llm']),
  optionalInject: Object.freeze(['settings']),    // 运行时可选注入面（ctx.inject 回调；MAINT-035/036）
  webServer: 'webServer',                         // 可选服务：ctx.inject(['webServer']) 等待就绪（0.2.x 服务晚到）
  webServerInject: Object.freeze(['webServer']),  // 注入等待名单（RCA 2026-10-20；无 ctx.inject 表面时回退 ctx.get 一次性探测）
  // MAINT-042：AgentRegistry（0.2.1/0.2.2 同名 `agents`）。sweep 遍历用 list()。
  // MAINT-051：roots() 早在 0.2.1-rc.3 已移除（0.4.0-rc.1 dsh-agent lib/index.js
  // L462-762 查询面仅 get()/list()，无 roots()）——list() 返回全部活 agent（含子会话），不得充当
  // roots（恒真 → 子 agent 被误判 root）。root 判定见 lib/index.js isRootAgent：
  // 优先旧代 roots()，否则读 agent.session.header / agent.options.subagentDepth。
  // 服务缺席时执行器按 root 处理并只补缺省。
  agentRegistry: 'agents',
})

// ── 设置命名空间字符串（S5 配套）── 消费方：lib/index.js 16 处 settingsNamespace(...)
//    调用点收敛为 settingsNamespace(HOST_NAMESPACES.piAi) 等；字符串不再散落业务代码
//
//    deepseekAccount（MAINT-041，2026-10-22）：宿主账号版 DeepSeek 适配器的设置命名空间
//    = cordis entry id `llm-deepseek-account`（出处 @deepseek-ai/dsh-llm-deepseek-account
//    0.2.1-rc.2 README.zh.md「设置命名空间采用 Cordis entry id…产品保留 official 的
//    llm-deepseek entry id，账号使用 llm-deepseek-account」）。该路由的默认思考等级
//    同样由 config.reasoningEffort 控制（默认 high），**不写 llm-pi-ai 也不读 llm-deepseek**
//    ——所以必须与 official 一样单独同步，否则「全局默认等级」对该路由完全不生效
//    （用户 2026-10-22 报障：账号管理的模型设置 max 仍显示 High）。
export const HOST_NAMESPACES = Object.freeze({
  self: 'llm-reasoning',
  deepseek: 'llm-deepseek',
  deepseekAccount: 'llm-deepseek-account',
  piAi: 'llm-pi-ai',
  agentDefaultModel: 'agent-default-model',
})

// ── 服务方法名登记（S5/S7）── 登记+测试锚定用，不做逐调用点机械解引用（设计 §3.4 D2：
//    JS 属性访问无法被「导入收敛」，机械解引用增加噪声不改变漂移风险；真正看护在判别测试）
//    MAINT-035（0.2.0-rc.2）：SettingsForms 方法面 = configure/describe/update/replace/mutate
//    + writable/documentPath getter——register/get 彻底移除（自有设置改为插件入口
//    `export const Config`（volatile 字段）由 loader 接线，设置 ns = profile entry id）。
export const HOST_SETTINGS_METHODS = Object.freeze({
  configure: 'configure', describe: 'describe', update: 'update', replace: 'replace', mutate: 'mutate',
  mutateOps: Object.freeze(['set', 'unset']),  // ops 元素形状 {op:'set',path,value}|{op:'unset',path}（0.2.0 同形存续）
})
// FEAT-007：listProviders/listModels 是模型信息端点（GET /reasoning-level-models）
// 的宿主枚举面——0.2.1-rc.2 与 0.2.2-rc.1 的 dsh-llm 均导出（lib/index.js
// L1908-1909 listProviders / L2086-2095 listModels）；服务端按 typeof 探测降级，
// 不加入致命契约集（缺席只让端点返回空目录，不影响其余功能）。
export const HOST_LLM_METHODS = Object.freeze({
  resolveModelInfo: 'resolveModelInfo',
  stream: 'stream',
  listProviders: 'listProviders',
  listModels: 'listModels',
})
// MAINT-042：0.2.2 AgentModel 方法面（dsh-agent lib/index.js L181-204）。
// `current()` 同步返回当前/最近选择（含 startup selection），`select()` 同步写
// `session.append("model/selection")` 并去重完全相同的选择——两者都存在才是
// 「原生选择面」；0.2.1 无 AgentModel，只有 agent/request 瀑布。
export const HOST_AGENT_METHODS = Object.freeze({ current: 'current', select: 'select' })

/**
 * dsh-settings 命名空间品牌的跨版本接缝（S3，MAINT-021；自 lib/index.js L117-125 原样迁入，行为零变更）。
 *
 * 0.1.1-rc.2 公开导出 `settingsNamespace`（品牌化校验器）；0.1.2-rc.1 起
 * 该导出（连同 installSettingsSection / deepEqualJson）从公共面移除；0.2.0-rc.2
 * 起宿主内部同源函数 parseSettingsNamespace 亦不复存在（设置系统改为
 * SettingsForms + volatile 声明，ns = profile entry id）。本插件 peers 声明为
 * `*`，运行时探测包内导出（旧宿主），缺席时回退到语义完全一致（正则、报错
 * 文案、返回原值均同源）的本地校验器——在 0.2.0 上 local-fallback 是唯一
 * 常态路径（settingsNamespaceOrigin='local-fallback'，非降级态）。
 *
 * 为什么不用静态具名 import：具名 import 在导出缺席时是**模块加载期**
 * SyntaxError——插件行加载失败 → profile 挂载失败 → 整机 DSH 拉不起
 * （0.1.2-rc.1 升级实测，金丝雀 probe 复现 "does not provide an export
 * named 'settingsNamespace'"）。命名空间导入 + 运行时探测把断接缝从
 * 加载期推迟到可选路径，两代宿主均可加载。
 *
 * 签名：(value: string) => string；非法值 throw TypeError（与 0.1.1-rc.2 品牌
 * 校验器同源语义：正则、报错文案、返回原值；0.1.5-rc.2 逐字节核验仍一致；
 * 0.2.0-rc.2 宿主无同源函数可对照——本地校验器即唯一路径，MAINT-035 复核）。
 * 本文件是全插件唯一 `import * as dshSettings` 点（设计 §3.4 D4——存根测试的
 * 模块重定向钩子按 specifier 拦截，import 点迁移不影响其工作）。
 */
const NAMESPACE_PATTERN = /^[a-z][a-z0-9-]*$/
const packageSettingsNamespace = typeof dshSettings.settingsNamespace === 'function' ? dshSettings.settingsNamespace : undefined
export const settingsNamespace = packageSettingsNamespace !== undefined
  ? packageSettingsNamespace
  : (value) => {
    if (!NAMESPACE_PATTERN.test(value)) {
      throw new TypeError(`settings namespace "${value}" must match ${String(NAMESPACE_PATTERN)}`)
    }
    return value
  }
/** 诊断面：settingsNamespace 当前生效路径（'package-export' | 'local-fallback'）——doctor/测试输出用。 */
export const settingsNamespaceOrigin = packageSettingsNamespace !== undefined ? 'package-export' : 'local-fallback'

/**
 * DSH home 单源解析（F-3 单源裁决，REVIEW-FEAT-001-R0：自 lib/index.js L51-60
 * 原样迁入并导出）。消费方：lib/index.js（boot 重试路径的统计持久化）、
 * scripts/host-doctor.mjs、判别测试——同源单点，杜绝 doctor 复制解析规则的
 * 第三份拷贝。
 *
 * 与 @deepseek-ai/dsh-home-paths 同源的解析规则，但零外部接缝：
 * $DSH_HOME 显式优先（空串视为未设置），缺省 ~/.dsh（~ 展开）。解析失败返回
 * undefined（统计持久化降级为内存态，宿主与请求路径完全不受影响）。
 */
export function resolveDshHomeSafe() {
  try {
    const env = typeof process !== 'undefined' && typeof process.env?.DSH_HOME === 'string' && process.env.DSH_HOME !== ''
      ? process.env.DSH_HOME
      : undefined
    return env !== undefined ? env : join(homedir(), '.dsh')
  } catch (error) {
    return undefined
  }
}

// ── 加载器解析接缝（S13；FEAT-008）── 消费方：探针 #13（锚串单源）+
//    lib/index.js contractHealth.peers（observePeerResolution 名单单源）。
//    桌面时代（0.2.2-rc.1+ app.asar 全量内化）插件 peer 的模块解析完全依赖
//    宿主加载器内部机制——接缝语义/出处/失效模式见 HOST_PROVENANCE S13 台账行。
export const HOST_LOADER_SEAM = Object.freeze({
  // 观测名单 = package.json peerDependencies 键集（键集一致性由
  // test/loader-seam.test.mjs 单源守护）。cordis/dsh-llm 虽非静态 import
  // （框架/ctx 服务消费），仍入名单——它们与静态 import 面共用同一
  // installation 作用域，解析事实同等值得观测。
  peers: Object.freeze([
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-llm',
    '@deepseek-ai/dsh-settings',
    '@deepseek-ai/schemastery',
  ]),
  // 探针 #13 锚串（逐字出自 0.2.2-rc.5 宿主源码；行号括注 = 0.2.1-rc.2 对照——
  // app-boot 四锚串两代逐字一致（npm tarball 核对），无需双代判别）。三包均不在
  // devDeps 锁版（desktop-host npm 未发布 E404 实证；dsh/app-boot 未入锁）——
  // 探针对缺席包 SKIP-UNRESOLVED，绝不 fail-closed。
  packages: Object.freeze({
    'dsh-desktop-host': Object.freeze([
      'join(runtimeDir, "node_modules", "@deepseek-ai", "dsh", "package.json")', // lib/index.js L353 installAnchor 构造
    ]),
    'dsh': Object.freeze([
      'hostCtx.plugin(PluginPackages, { resolution:', // lib/profile-boot-*.js L317 resolution→PluginPackages 接线
    ]),
    'dsh-app-boot': Object.freeze([
      'async function createRuntimeResolution',       // L1550（0.2.1-rc.2 L766）
      'scope: "installation"',                        // L1574（0.2.1-rc.2 L790）
      'scope: "profile"',                             // L1580（0.2.1-rc.2 L796）
      'internal.import(specifier, bareModuleBaseUrl', // L4901（0.2.1-rc.2 L4134）mountRootInclude 裸包名委托
    ]),
  }),
})

/**
 * peer 解析观测（S13 运行时投影，FEAT-008；fail-soft 铁律）。
 *
 * 对名单（缺省 HOST_LOADER_SEAM.peers）逐名 import.meta.resolve：成功记录
 * resolved URL + 沿入口路径上溯 package.json 读到的 version（读不到记 null，
 * 不影响 resolved 事实）；失败/不可用（含宿主加载器无 import.meta.resolve
 * 表面、peer 不在解析表）记录 {resolved: null, reason}。逐名 try/catch 全
 * 吸收——**任何异常都不得逃逸**：观测面绝不阻断插件 apply/启动；全 null+reason
 * 同样是有效观测值（如实呈现「当前运行环境不可观测」而非假装健康）。
 *
 * 消费方：lib/index.js apply() 初始化 contractHealth.peers（stats 端点下发）。
 */
export function observePeerResolution(names = HOST_LOADER_SEAM.peers) {
  const out = {}
  for (const name of names) {
    try {
      const resolved = import.meta.resolve(name)
      out[name] = { resolved, version: peerVersionNearEntry(resolved) }
    } catch (error) {
      out[name] = { resolved: null, reason: String(error?.message ?? error) }
    }
  }
  return out
}

/** 沿 resolved 入口路径上溯（≤4 跳）找最近 package.json 的 version；不可读返回 null。 */
function peerVersionNearEntry(resolvedUrl) {
  try {
    let dir = dirname(fileURLToPath(resolvedUrl))
    for (let hop = 0; hop < 4; hop += 1) {
      const manifest = join(dir, 'package.json')
      if (existsSync(manifest)) {
        const version = JSON.parse(readFileSync(manifest, 'utf8')).version
        return typeof version === 'string' ? version : null
      }
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
    return null
  } catch (error) {
    return null
  }
}

// ── 客户端面契约注册（C2/C3/C4；客户端代码不 import 本模块——client.js 内嵌镜像段消费）──
//    消费方：单源一致性测试（host-compat-single-source）、host-face-contract 判别测试、host-doctor
//    namespaces 字段（REVIEW-FEAT-001-R1 R-1 处置，设计 §3.3 镜像段范围扩展）：值 = HOST_NAMESPACES
//    的镜像数据——客户端 5 处功能性命名空间消费点（describe find ×3 + write-path RPC ns ×2）
//    改读镜像段同名子对象后，两平面 ns 一致性并入单源 deep-equal 域自动锚定。
export const HOST_REMOTE_CONTRACT = Object.freeze({
  // 0.3.0-rc.2 新增 models 命名空间（MAINT-049）：模型目录新面 remote.models.catalog；
  // session 命名空间仍在（只是 modelCatalog 方法移除），故 clientInject 保持原名单
  // 不变——把 remote.models 加进 inject 会让 ≤0.2.x 宿主整插件不加载（runner 门控
  // 等待永不满足），适配层改为调用时惰性解析（hostApiFace faceOf('models')）。
  faces: Object.freeze({ settings: 'remote.settings', session: 'remote.session', models: 'remote.models' }),  // ctx.get('remote.'+name)
  clientInject: Object.freeze(['slots', 'locale', 'remote', 'remote.settings', 'remote.session']),
  namespaces: HOST_NAMESPACES,
  methods: Object.freeze({
    'settings.describe':    { arity: 0, params: [] },
    'settings.update':      { arity: 3, params: ['ns', 'patch', 'expectedRevision'], thirdParamAcceptsUndefined: true },
    'settings.replace':     { arity: 3, params: ['ns', 'section', 'expectedRevision'], thirdParamAcceptsUndefined: true },
    'settings.mutate':      { arity: 3, params: ['ns', 'ops', 'expectedRevision'], thirdParamAcceptsUndefined: true, opShapes: ['set', 'unset'] },
    // 代次窗口（MAINT-049）：since/until 是半开区间 [since, until)——since 缺省 =
    // 基线代次即存在；until 缺省 = 至今存在。host-probes 据此做代次化判据（基线
    // 0.2.1-rc.2 跳过 since > 基线的条目；0.3.0+ 要求 models.catalog 齐备）。
    // session.modelCatalog：legacy（0.2.x 及以前；0.3.0-rc.2 已移除），新面 =
    // models.catalog（0.3.0+）。
    'session.modelCatalog': { arity: 0, params: [], since: '0.1.2-rc.1', until: '0.3.0-rc.2', legacy: true },
    'models.catalog':       { arity: 0, params: [], since: '0.3.0-rc.2' },
  }),
  // 0.2.0-rc.2（MAINT-035）：settings 域 RPC 方法集 = describe/update/replace/mutate
  //（openAgentPresetDirectory/canOpenAgentPresetDirectory 移除，openSettingsDocument
  //  为宿主自有消费面）；describe RPC result 实证形状（dsh-api-remotes lib/client.js
  // settings describe result schema）= {writable, hasDocument, namespaces:[描述符]}——
  // 客户端消费 response.result.value.namespaces 包装不变；描述符字段为超集
  //（ns/schema/revision/value/base/user/autoGenerate/applies）。
  // MAINT-049（0.3.0-rc.2 实证）：模型目录两条绑定都经 dsh-api-gateway invoke()
  // 返回 {ok,value|error} 信封（gateway src/client/index.ts L446-476
  // `return { ok: true, value }`），不是裸 ModelCatalog——适配层仍做「信封优先、
  // 裸值兜底」双兼容。
  responseEnvelope: 'direct:{ok,value|error}',   // 宿主 typed remote 直面；适配层收敛为旧信封 {result:{ok,value|error}}
  legacyEnvelope: '{result:{ok,value|error}}',   // 页面消费面（保持不变——MAINT-022「页面零改动」语义）
})

// ── 出处台账（设计 §2 实证清单的数据源；doctor 与断言输出消费；人机共读）──
//    每条 { touchpoint, package, verified, anchor }；verified = 已人工核对的工作宿主版本
//    （仅列设计文档实证过的版本，未验证不写）。C5/S8 按 D6 显式豁免出契约常量（fail-soft/
//    属性访问面），台账在册以保持 §2 全触点可追溯。
//    MAINT-035（2026-10-16）：全表按 @deepseek-ai/dsh 0.2.0-rc.2 活树复核——FAIL/DRIFT
//    项（S2/S3/S5/S6-settingsUpdated/C4）语义重写，PASS 项 verified 增补 '0.2.0-rc.2'。
export const HOST_PROVENANCE = Object.freeze([
  { touchpoint: 'S1 schemastery 默认导出+使用面（z.object/union/dict/boolean/const/string/array）+ volatile()', package: '@deepseek-ai/schemastery', verified: ['3.18.1', '3.18.2', '3.18.5'], anchor: '公开导出面（3.18.1↔3.18.2 lib 逐字节一致，MAINT-029 核对；3.18.5 L235 Schema.prototype.volatile 新增——0.2.0 自有设置声明依赖；消费点在 lib/index.js——D3 保留直连不入本模块常量）' },
  { touchpoint: 'S2 命名空间导入 @deepseek-ai/dsh-settings', package: '@deepseek-ai/dsh-settings', verified: ['0.1.2-rc.1', '0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2'], anchor: '包公开导出面 0.2.0 = {SettingsConflictError, SettingsForms, default, redactSecrets}（SettingsProvider 移除；命名空间导入跨代安全）' },
  { touchpoint: 'S3 settingsNamespace 跨版本接缝（包内导出优先+本地同源回退）', package: '@deepseek-ai/dsh-settings', verified: ['0.1.1-rc.2', '0.1.2-rc.1', '0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2'], anchor: '内部函数 parseSettingsNamespace——0.2.0-rc.2 起从宿主内部彻底消失（连同 SettingsProvider）：本地回退校验器成为唯一路径（settingsNamespaceOrigin=local-fallback 为 0.2.0 常态，非降级）' },
  { touchpoint: 'S4 服务端 inject 服务名（llm 静态；timer 已移除）+ settings/webServer 运行时可选注入面', package: '@deepseek-ai/cordis（容器）+ dsh-settings/dsh-llm/dsh-host-webserver（服务）', verified: ['0.1.2-rc.1', '0.1.5-rc.2', '0.2.0-rc.2', '0.4.0-rc.1'], anchor: 'cordis 服务注入面（HOST_SERVICES.serverInject/optionalInject/webServer/webServerInject；settings 走 optionalInject ctx.inject 回调式可选注入〔MAINT-036〕，先例 dsh-llm-pi-ai 0.2.0 L2532 + dsh-settings README「runs without Settings」；RCA 2026-10-20：webServer 亦须经 ctx.inject 等待——cordis 4 ReflectService.get/_getImpl（lib/index.js L763-772）strict 读取在提供方 fiber 未 ACTIVE 时返回 undefined，0.2.x 代序服务常晚于 profile 行插件 apply，先例 writing-workflow lib/host-boundary.js L155-165 + dsh-agent-router lib/index.js L66 inject 含 webServer；0.2.1-rc.2 活树四端点 404 实测为该语义所致）。MAINT-051（0.4.0-rc.1）：0.4.0-alpha.2 起 cordis 官方服务迁入 std 命名空间——timer 服务键 = std:timer、ctx.timer 移除，ctx.timeout() helper 仍混入 ctx 但调用插件须注入 std:timer（dsh upgrade-guide v0.4.0-alpha.2/cordis-std-timer；0.4.0-rc.1 @deepseek-ai/cordis-plugin-timer lib/index.js L6 super(ctx, "std:timer") 实证）；注入 timer 的插件在 0.4.0 不再激活。本插件 serverInject 仅 llm（两代宿主同名服务）；不注入 std:timer（≤0.3.x 无此键会阻断加载），boot 重试改用普通 setTimeout + ctx.effect 清理，不再消费任何 timer 服务' },
  { touchpoint: 'S5 settings 服务方法面 configure/describe/update/replace/mutate + mutate ops 形状', package: '@deepseek-ai/dsh-settings', verified: ['0.1.2-rc.1', '0.1.5-rc.2', '0.2.0-rc.2'], anchor: 'SettingsForms 类方法面（0.2.0 L322-497：configure(presentation, owner)/describe(options)/update/replace/mutate 均第三参可选 expectedRevision；mutate ops 元素 {op:"set"|"unset",path,value} 同形存续；HOST_SETTINGS_METHODS 登记，D2 不做逐调用点解引用）' },
  { touchpoint: 'S6 事件名 settings/document-updated', package: '@deepseek-ai/dsh-settings', verified: ['0.2.0-rc.2', '0.2.1-rc.2'], anchor: 'lib/index.js L435 this.ownerContext.emit("settings/document-updated", ns, revision)（HOST_EVENTS.settingsUpdated；candidates 含历史名 settings/updated 仅作跨代容错）' },
  { touchpoint: 'S6 事件名 agent/request', package: '@deepseek-ai/dsh-agent-loop', verified: ['0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2'], anchor: 'lib/index.js（HOST_EVENTS.agentRequest）' },
  { touchpoint: 'S6 事件名 agent/request-error（legacy：<0.3.0-rc.4）', package: '@deepseek-ai/dsh-agent-loop', verified: ['0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2'], anchor: 'lib/index.js（HOST_EVENTS.agentRequestError；0.2.0-rc.2 L1124 实证）。MAINT-051：0.3.0-rc.4 起该事件移除（dsh upgrade-guide v0.3.0-rc.4/agent-request-finish-event；0.4.0-rc.1 dsh-agent-loop 全包无 request-error 派发）——监听器仅为 <0.3.0-rc.4 旧宿主自愈保留；窗口见 HOST_EVENT_CONTRACT.agentRequestError' },
  { touchpoint: 'S6 事件名 agent/request-finish（0.3.0-rc.4+）', package: '@deepseek-ai/dsh-agent-loop', verified: ['0.4.0-rc.1'], anchor: 'lib/index.js L910-921 dispatch.waterfall("agent/request-finish", {turn, step, attemptId, config, reason, usage?, startTime, endTime, retryPolicy?, signal}, ...)（0.4.0-rc.1 实证；payload.agent 由 dsh-agent agentEvents().waterfall 融合注入，dsh-agent lib/index.js L367-396）；失败尝试（reason.kind === "error" 或 "aborted"）读 reason.failure，仅当 failure 命中 rejectionLevelOf 的明确 reasoning-effort 拒绝证据才记黑名单（普通用户取消的 aborted 无该文案不记；stop/max-tokens/tool-calls 等非失败结束原因不读 failure；FinishReason 形状见 dsh-llm lib/index.js L2574-2586）；provider/model 取 config.provider/config.model。HOST_EVENTS.agentRequestFinish / HOST_EVENT_CONTRACT.agentRequestFinish' },
  { touchpoint: 'S6 事件名 llm/stream', package: '@deepseek-ai/dsh-llm', verified: ['0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2'], anchor: 'lib/index.js（HOST_EVENTS.llmStream）' },
  { touchpoint: 'S7 llm.resolveModelInfo(provider, model) + llm.stream(options) + listProviders()/listModels(provider)', package: '@deepseek-ai/dsh-llm', verified: ['0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2', '0.2.2-rc.1'], anchor: 'llm 服务面（HOST_LLM_METHODS 登记，D2 不做逐调用点解引用）。FEAT-007：listProviders lib/index.js L1908-1909 返回 [{id,name}] 拷贝、listModels L2086-2095 经 adapter.listModels 校验后返回 [{provider,id,name,inputModalities?}]、resolveModelInfo L2116-2185 返回 {inputModalities,context.contextWindow,defaultMaxTokens,reasoning:{efforts,defaultEffort}}——模型信息端点唯一数据源；三方法缺席仅端点降级（contractHealth.missing 如实上报）' },
  { touchpoint: 'S8 agent/request effort 通道语义（payload 字段 + 守卫/注入点双代判别）', package: '@deepseek-ai/dsh-agent-loop', verified: ['0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2', '0.2.2-rc.1', '0.4.0-rc.1'], anchor: 'lib/index.js payload schema reasoningEffort: z.string().min(1)（两代共有：0.1.5-rc.2 L1497 / 0.2.2-rc.1 L1315）；代次判别器 = 守卫串 use agent.model.select() before step preparation（0.2.2-rc.1 L1000-1001，在场 = native 代瀑布只校验不改写）vs 注入点 ": { reasoningEffort },"（≤0.2.1 瀑布消费注入，0.1.5-rc.2 L1136-1140）——探针 #6 双代判别（MAINT-042）。MAINT-051（0.4.0-rc.1 复核）：schema 已迁至 dsh-agent lib/index.js L136 selectionSchema（reasoningEffort: z.string().min(1).transform(brandString).exactOptional()）；dsh-agent-loop L1031-1032 仍有守卫串 use agent.model.select() before step preparation；legacy 注入点锚仍只适用 ≤0.2.1 宿主' },
  { touchpoint: 'S9 dsh-llm effort 校验结构（临时声明机制存在前提）', package: '@deepseek-ai/dsh-llm', verified: ['0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2'], anchor: 'resolveCallWithInfo effort 校验段（MAINT-014/017 事故关联触点）' },
  { touchpoint: 'S10 webServer 服务获取（ctx.inject 注入等待就绪；无 inject 表面回退 ctx.get）+ register({kind:"exact",path,handler})', package: '@deepseek-ai/dsh-host-webserver', verified: ['0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2'], anchor: '路由注册面（HOST_SERVICES.webServer/webServerInject；注册失败已有降级）。RCA 2026-10-20：获取面 = ctx.inject 注入等待（cordis ReflectService.get strict L763-772 + writing-workflow host-boundary L155-165 先例），register({kind:"exact",path,handler}) 形状不变' },
  { touchpoint: 'S11 cordis Context 面（on/effect/logger/get/inject；timeout 已不消费）', package: '@deepseek-ai/cordis', verified: ['4.0.1', '4.0.2', '4.0.5', '4.3.0'], anchor: '框架核心 Context 面（4.0.1↔4.0.2 lib 逐字节一致，MAINT-029；4.0.5 loader L1631 Config: plugin.Config 接线自有设置声明；4.3.0 = DSH 0.4.0-rc.1 内嵌版本）。MAINT-051：0.4.0-alpha.2 起 cordis 官方服务迁入 std 命名空间（timer → std:timer，ctx.timer 移除）；ctx.timeout() helper 仍混入 ctx 但调用插件须注入 std:timer（upgrade-guide v0.4.0-alpha.2/cordis-std-timer），故本插件不再消费 ctx.timeout/timer：boot 重试使用普通 setTimeout + ctx.effect 清理。D5 接受为平台基线不入契约表' },
  // MAINT-042（0.2.2 升级适配）：原生 effort 选择的全部宿主出处。0.2.1 没有
  // AgentModel；0.2.2 `agent.model.current()/select()` 同步方法面 + `agents.roots()`
  // + created/status 事件窗口共同构成「步骤准备前对齐」契约。守卫出处：
  // dsh-agent-loop 0.2.2 L1000-1001（prepareRequest 拒绝 step 准备后再改 effort）。
  // MAINT-051（0.4.0-rc.1）：roots() 已移除（0.2.1-rc.3 起），root 判定改由
  // lib/index.js isRootAgent 读 agent.session.header / agent.options.subagentDepth。
  { touchpoint: 'S12 原生 agent effort 选择面（agents 服务 + agent/created + agent/status + AgentModel.current/select）', package: '@deepseek-ai/dsh-agent + @deepseek-ai/dsh-agent-loop', verified: ['0.2.2-rc.1', '0.4.0-rc.1'], anchor: 'dsh-agent 0.2.2 lib/index.js L710 emit("agent/created", {agent: entry.agent, source, ...})（经 ctx.serial）、L181-204 AgentModel（current L190-195 / select L196-199 同步 append model/selection）、L743-754 AgentRegistry list/roots；dsh-agent-loop 0.2.2 L562 emit("agent/status", { status })（agent 字段由 dsh-agent agentEvents dispatcher 融合注入，agentEvents L359-362——监听器边界 payload 含 agent）、L558-563 setPhase 同步、L618-633 wakeDriver→preStep L666-708 在 L671 读 model.current()——status(running) 监听器同步 select 早于捕获；L1000-1001 拒绝 preStep 后 agent/request 改 effort（旧瀑布路径失效）。0.2.1-rc.2 无 AgentModel，仅 legacy agent/request 路径（agent/status 事件两代都在：0.2.1-rc.2 L798）。MAINT-051（0.4.0-rc.1 复核）：dsh-agent lib/index.js L183-206 var AgentModel（current L192-197 / select L198-201，select 写 session.append("model/selection")）；dsh-agent-loop L597 setPhase emit("agent/status")、L714 this.model.current()、L1031-1032 守卫（use agent.model.select() before step preparation）；旧 agent-loop 内 agent.model.select(selection) 调用已不存在，改由 dsh-agent 的 AgentModel.select 承担；AgentRegistry（dsh-agent L462-762）查询面仅 get()/list()（无 roots()；类另有 create/resume/announce/enter/detach 等生命周期方法；0.2.1-rc.3 已移除 roots()）——root 判定改读 agent.session.header（origin === "subagent" / delegationDepth > 0）与 agent.options.subagentDepth（dsh-subagent L145-149 delegationDepthOf / L303-313 childSessionMeta）' },
  // FEAT-008（0.2.2-rc.5 桌面时代加载器接缝档案化）：桌面版宿主包树全量内化
  // app.asar 后，插件 peer 的模块解析完全依赖宿主加载器内部机制（文件系统不再
  // 有 node 可枚举的 profiles 平坦树参与解析）。链路五环（0.2.2-rc.5 提取树实证，
  // 行号=该版）：① Electron 主进程 spawn node 子进程跑 desktop-host 入口（asar
  // 根 lib/main.js L11784-11785：--expose-internals + entry=<asar>/dsh/node_modules/
  // @deepseek-ai/dsh-desktop-host/lib/index.js）；② desktop-host lib/index.js L353
  // installAnchor=join(runtimeDir,"node_modules","@deepseek-ai","dsh","package.json")
  //（runtimeDir=asar 的 dsh 目录）；③ dsh lib/profile-boot-QhDEDXsF.js L242
  // createRuntimeResolution({installAnchor, profile}) → L317 hostCtx.plugin(
  // PluginPackages, {resolution})；④ dsh-app-boot lib/index.js L1550-1583
  // createRuntimeResolution：包表 entries = installation 作用域（installAnchor
  // 即 asar 树收集，scope:"installation" L1574）∪ profile 作用域（profile 目录
  // 已装包 + link: 根，scope:"profile" L1580）；⑤ app-boot L4892-4901
  // mountRootInclude：根 Include 把**裸包名**委托 internal.import(specifier,
  // bareModuleBaseUrl, {})（"installed-host base for bare package names"），相对
  // 名与 cordis: 前缀走常规 Include。语义：本插件 4 peer 从 installation 作用域
  // 解析 = 与宿主服务**同源同代**（无 split-brain）；旧 ~/.dsh/profiles/
  // node_modules 平坦树不在这张解析表里（可陈旧而不影响运行的原因）。失效模式：
  // 宿主改此机制 → 插件 import 装载期 ERR_MODULE_NOT_FOUND（天然 fail-loud，
  // 但需可观测——探针 #13 + contractHealth.peers 即本台账的看护投影）。
  // npm 实证（2026-11-19）：dsh-app-boot 0.2.1-rc.2/0.2.2-rc.5 两代 tarball 四
  // 锚串逐字一致（仅行号漂移，括注对照）；dsh-desktop-host npm 未发布（E404），
  // 桌面归档独有；dsh/app-boot 均未入 devDeps 锁版——探针 #13 按缺席包
  // SKIP-UNRESOLVED 宽容策略（BM-3），不 fail-closed。
  { touchpoint: 'S13 加载器解析接缝（desktop-host installAnchor → createRuntimeResolution 双作用域 → PluginPackages 接线 → 裸包名 internal.import 委托）', package: '@deepseek-ai/dsh-desktop-host + @deepseek-ai/dsh + @deepseek-ai/dsh-app-boot', verified: ['0.2.2-rc.5'], anchor: 'asar 根 lib/main.js L11784-11785 spawn node 子进程；dsh-desktop-host lib/index.js L350-354（installAnchor 构造 L353 + loadProfileDirectory）；dsh lib/profile-boot-QhDEDXsF.js L242-245（createRuntimeResolution 调用）/L313-317（hostCtx.plugin(PluginPackages,{resolution})）；dsh-app-boot lib/index.js L1550-1583（createRuntimeResolution：installation ∪ profile 双作用域 entries）+ L4880-4903（mountRootInclude：HostResolvedRootInclude.import 裸包名 → internal.import(specifier, bareModuleBaseUrl, {}) L4901）。锚串单源 HOST_LOADER_SEAM（探针 #13 消费）+ 运行时投影 observePeerResolution（contractHealth.peers）。app-boot 四锚串 0.2.1-rc.2 亦实证（npm tarball，L766/L790/L796/L4134）' },
  { touchpoint: 'C1 客户端 bundle 形态契约（__ModuleLoader__.load 工厂 CJS，唯一 require=react）', package: '@deepseek-ai/dsh-client-modules', verified: ['0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2'], anchor: 'makeRequire 解析域（仅平台 seed/已物化/已注册包工厂，miss 即 throw 无文件系统解析）+ materialize；单源测试断言 require 集 === ["react"]' },
  { touchpoint: 'C2 客户端 inject 命名空间（slots/locale/remote/remote.settings/remote.session）', package: '@deepseek-ai/dsh-api-remotes + dsh-client-locale + dsh-client-ui（slots）', verified: ['0.1.2-rc.1', '0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2', '0.3.0-rc.2'], anchor: 'runner 激活门控命名空间面（先例 dsh-client-ui-settings-models 静态 inject remote.*；HOST_REMOTE_CONTRACT.clientInject）。MAINT-049（0.3.0-rc.2）：session 命名空间仍在（模型目录方法移除，不是命名空间移除），故 clientInject 保持原名单；remote.models 刻意**不**进 inject——runner 门控等待不可满足会让 ≤0.2.x 宿主整插件不加载，新面改由 hostApiFace 调用时惰性解析 ctx.get("remote.models")' },
  { touchpoint: 'C3 hostApiFace 适配层（remote face 惰性解析+信封收敛+缺失 fail-loud）', package: '@deepseek-ai/dsh-api-remotes', verified: ['0.1.2-rc.1', '0.1.5-rc.2', '0.2.0-rc.2'], anchor: 'typed remote 直面形状（HOST_REMOTE_CONTRACT.responseEnvelope/legacyEnvelope；适配逻辑在 lib/client.js——非本模块职责）' },
  { touchpoint: 'C4 remote.settings/session/models 方法集与元数（describe(0)/update(3)/replace(3)/mutate(3)/session.modelCatalog(0 legacy)/models.catalog(0)）', package: '@deepseek-ai/dsh-api-remotes + dsh-api-settings-controller', verified: ['0.1.2-rc.1', '0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2', '0.3.0-rc.2'], anchor: 'settings 域方法集 0.2.0+ = {describe, update, replace, mutate, openSettingsDocument}（openAgentPresetDirectory/canOpenAgentPresetDirectory 移除）；describe RPC result = {writable, hasDocument, namespaces} 包装；HOST_REMOTE_CONTRACT.methods 元数表，第三参 expectedRevision 显式占位语义。MAINT-037（0.2.1-rc.2）：api-remotes client bundle 起以外部 require 消费 zod（宿主平坦树 zod@4.6.7；探针按名解析真实 zod——devDeps 增锁）。MAINT-049（0.3.0-rc.2）：session.modelCatalog 移除，新增 models/catalog——描述符出处 asar dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js @129152 `"models/catalog":{service:"modelController",invocation:{kind:"direct"},parameters:[]}`；描述符 id = `@deepseek-ai/dsh-api-settings-controller#models/catalog`（0.3.0 把 models/settings/credentials 并入 settings-controller 包，见同包 lib/typert.remote-client.js 的 `createTypertRemoteInfo({package:"@deepseek-ai/dsh-api-settings-controller"})`）；返回值经 dsh-api-gateway invoke 收敛为 {ok,value|error} 信封（src/client/index.ts L446-476）' },
  { touchpoint: 'C5 locale 快照 + slots 注册（settings.section list slot order/label）', package: '@deepseek-ai/dsh-client-locale + dsh-client-ui（slots）', verified: ['0.1.2-rc.1', '0.1.5-rc.2', '0.2.0-rc.2'], anchor: 'locale.getSnapshot().active（回退 zh）+ ctx.slots.inject/register（D6 显式豁免出注册表——fail-soft 单点消费面，client-smoke 桩级守护）' },
  { touchpoint: 'C6 package.json dsh.client.inject 声明名单（三名）', package: '@deepseek-ai/dsh-client-modules', verified: ['0.1.5-rc.2', '0.2.0-rc.2', '0.2.1-rc.2'], anchor: 'boot graph arriveGraphRow（未知名静默跳过）+ resolveMeta/clientExportOf（单 client 工件通道；死声明 dsh-client-runtime 已于 910baed 清理，MAINT-029）' },
  { touchpoint: 'C7 stats 端点直连 fetch + window.setInterval/clearInterval', package: '（自有面——自注册路由，非宿主 API）', verified: [], anchor: 'dsh-host-webserver 挂载面上的自有路由 /reasoning-level-stats*（不依赖宿主 API 形状，低风险）' },
  { touchpoint: 'C8 模型目录能力链（新面 remote.models.catalog 优先 → legacy remote.session.modelCatalog 回退；双绑定皆缺 = 宿主版本不兼容）', package: '@deepseek-ai/dsh-api-remotes + @deepseek-ai/dsh-api-gateway + @deepseek-ai/dsh-api-settings-controller', verified: ['0.2.1-rc.2', '0.3.0-rc.2'], anchor: '新面：asar dsh-api-remotes/lib/client.js @129152 "models/catalog"（service=modelController，0 参，invocation.kind=direct）；返回值 {ok,value:{default?,routableProviders?,groups:[…]}}（gateway src/client/index.ts L446-476）——官方消费先例 dsh-client-ui-settings-models/lib/client.js @91701 `await this.ctx.remote.models.catalog()` 后 `catalog.ok && catalog.value.groups`。legacy：0.2.1-rc.2 dsh-api-remotes 的 @deepseek-ai/dsh-api-session-controller#session/modelCatalog（0 参，同形状 groups；0.3.0-rc.2 全包无 modelCatalog 描述符）。适配层出处 lib/client.js hostApiFace().llm.models()：仅当 models 命名空间/方法不存在才回退（业务抛错不回退），两绑定皆缺返回点名两条绑定 + 「宿主版本不兼容」的结构化错误（P8）' },
])
