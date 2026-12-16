/**
 * host-capabilities — 宿主能力契约注册表（FEAT-010，设计 docs/host-compat/design-0.12.0.md §3.1/§3.2）。
 *
 * 职责边界（BM-5：防上帝模块）：登记「用户可感知能力 → 宿主绑定面」的映射，
 * 并提供代次窗口解析的纯函数。**不执行探针**（宿主缺席判定交给
 * test/host-probes.mjs 与夹具）、**不读文件**、**不引第三方依赖**——唯一
 * import 是单源契约模块 lib/host-compat.js（本模块只引用其条目，不复制窗口数据）。
 *
 * 单一事实源纪律（设计 §3.4，先例 test/host-compat-single-source.test.mjs）：
 * - 每条 binding 的 ref 形如 `methods.<name>` / `faces.<name>` / `provenance.<Cx|Sx>`，
 *   分别在 HOST_REMOTE_CONTRACT.methods / .faces / HOST_PROVENANCE 解析；
 * - 注册表**不写 since/until/legacy**——窗口与 legacy 语义只在 HOST_REMOTE_CONTRACT
 *   维护一次（test/host-capabilities.test.mjs 断言注册表 JSON 不含窗口字段）；
 * - HOST_PROVENANCE 条目是「宿主出处」台账，provenance 字段必须能在台账中按
 *   `Cx`/`Sx` 前缀找到行（无出处不许登记：同 host-compat 准入标准）。
 *
 * 解析语义（fail-closed）：
 * - 宿主版本缺失/不可解析 → 抛 HostCapabilityError（code=INVALID_HOST_VERSION，
 *   消息点名能力 id 与实得版本）——**不猜测代次**（MAINT-049 R2 复审 F6 同型）；
 * - resolveCapabilities 只表达「代次窗口」层：status='ok' 表示至少一条方法绑定
 *   处于当前宿主版本窗口内（或绑定的 faces/provenance 条目窗口不适用），
 *   'unsupported' 表示全部方法绑定都在窗口外。status **不是**在场判定：函数
 *   看不到宿主是否真的挂了该命名空间/方法，'absent' 是保留给探针/夹具回填的
 *   状态（resolveCapabilities 本身不产出该值）；
 * - 在场层由 capabilityMatrix 的 probeStatus 表达（doctor 从探针结果注入；
 *   纯函数无探针数据时为 '—'）——窗口层与在场层分离，任何一层都不冒充另一层；
 * - 选择顺序：窗口内（含窗口不适用）preferred → 窗口内非 preferred（注册表按
 *   新→旧排列，非 preferred 即历史回退绑定）→ 全部窗口外 = unsupported。
 *
 * 代次窗口定义沿用 HOST_REMOTE_CONTRACT.methods 的半开区间 [since, until)
 * （since 缺省 = 基线代次即存在；until 缺省 = 至今存在；until 命中 = 已移除）；
 * faces/provenance 没有代次窗口，inWindow 记为 null（窗口语义不适用，不伪造成
 * true/false）。版本解析/比较器为本模块**单源实现**（parseHostVersion /
 * compareHostVersions），test/host-probes.mjs 从此 import，doctor 探针与能力
 * 矩阵对同一宿主版本必须给出同一窗口结论。
 *
 * 消费方：scripts/host-doctor.mjs（--json/文本能力矩阵）、
 * test/host-capabilities.test.mjs、test/host-contract-fixtures.test.mjs。
 * 客户端（lib/client.js）不消费本模块——客户端面受 makeRequire 解析域限制，
 * 镜像段在 client.js 工厂内（同 host-compat 注释所述）。
 *
 * @module dsh-reasoning-level/lib/host-capabilities
 */
import { HOST_PROVENANCE, HOST_REMOTE_CONTRACT } from './host-compat.js'

// ── 能力注册表（顺序即展示顺序；模型目录排首）────────────────────────────────
// 每条 = 一个插件能力 + 其全部宿主绑定面。plane 四类与 FEAT-010 事实核对一致：
//   client-remote = 客户端 remote 命名空间/方法（C2/C4/C8）
//   host-service  = 宿主服务（S4/S5/S7/S10）
//   host-event    = 宿主事件与 payload 字段（S6/S8/S12）
//   loader-seam   = 加载器接缝（C1/C2/S13）
// probe = scripts/host-doctor.mjs 探针编号（test/host-probes.mjs PROBES；null =
// 无对应探针，宿主缺席由专属端到端测试看护）；degrade = 缺失时用户可见后果
// （必须具体：说清哪个功能坏、什么仍然可用）；remedy = 一句可操作处置建议
// （doctor 能力矩阵随行输出，读者不必翻设计稿）。

/** 深冻结一条能力：条目 + bindings 数组 + 每条绑定对象（注册表运行期只读）。 */
function freezeCapability(capability) {
  return Object.freeze({
    ...capability,
    bindings: Object.freeze(capability.bindings.map((binding) => Object.freeze({ ...binding }))),
  })
}

export const HOST_CAPABILITIES = Object.freeze([
  {
    id: 'modelCatalog',
    title: '模型目录',
    plane: 'client-remote',
    // MAINT-049 后探测目标优先自有端点（/reasoning-level-models），远端目录只是
    // 增强源——缺它不再等于致命，故 optional（F4 口径修正）。
    level: 'optional',
    bindings: Object.freeze([
      // 0.3.0+ 新面（C8）：remote.models.catalog，0 参，返回 {ok,value} 信封。
      { ref: 'methods.models.catalog', preferred: true },
      // ≤0.2.x legacy 面（C8）：remote.session.modelCatalog，0 参，同形状 groups。
      { ref: 'methods.session.modelCatalog' },
    ]),
    probe: '#4',
    degrade: '远端目录缺失时模型列表可能为空；探测目标/按钮由自有端点 /reasoning-level-models 或远端目录任一方提供，两者都没有可探测目标时才禁用（0.3.0 事故根因：远端目录缺失被误判为致命）',
    ownEndpoint: '/reasoning-level-models（自有端点；与远端目录互为回退，任一提供探测目标即可——MAINT-049）',
    remedy: '先查宿主 dsh-api-remotes 的 models/catalog（0.3.0+）或 session/modelCatalog（≤0.2.x）描述符；缺失时确认自有端点 /reasoning-level-models 可用，再按 HOST_PROVENANCE C8 复核后更新注册表',
    provenance: 'C8',
  },
  {
    id: 'settingsRead',
    title: '设置读取',
    plane: 'client-remote',
    level: 'required',
    bindings: Object.freeze([
      // settings 域 RPC（C3/C4）：describe(0)，结果 {writable,hasDocument,namespaces}。
      { ref: 'methods.settings.describe', preferred: true },
    ]),
    probe: '#4',
    degrade: '设置卡片读不到宿主当前值，只能显示默认值（改写路径仍在，但用户看不到实际生效等级）',
    remedy: '宿主 diagnostics 的 remote.settings.describe 缺席时，先按 HOST_PROVENANCE C4 复核 settings 域方法名与元数，再同步 host-compat.js 与 client.js 镜像段（同一变更单元）',
    provenance: 'C4',
  },
  {
    id: 'settingsWrite',
    title: '设置写入',
    plane: 'client-remote',
    level: 'required',
    bindings: Object.freeze([
      // update/replace/mutate 三个写入方法都是本插件保存路径的必需面（C4）；
      // preferred 只用于「命中绑定」展示的代表（update 是主路径），不代表另两个可省。
      { ref: 'methods.settings.update', preferred: true },
      { ref: 'methods.settings.replace' },
      { ref: 'methods.settings.mutate' },
    ]),
    probe: '#4',
    degrade: '「保存」确定失败：设置项只读，改动的默认推理等级重启后丢失',
    remedy: '在宿主 diagnostics 确认 update/replace/mutate 三者仍在；任一改名即按 C4 更新契约与客户端镜像段（同一变更单元），不要只改单点',
    provenance: 'C4',
  },
  {
    id: 'clientRemoteNamespace',
    title: '客户端 remote 命名空间',
    plane: 'client-remote',
    level: 'required',
    bindings: Object.freeze([
      // runner 激活门控面（C2）：命名空间缺失 = 客户端插件整块不加载。
      // models 命名空间刻意不在 clientInject（0.3.0 新面，惰性解析），列此仅作绑定记录。
      { ref: 'faces.settings', preferred: true },
      { ref: 'faces.session' },
      { ref: 'faces.models' },
    ]),
    probe: '#10',
    degrade: '客户端插件被宿主门控跳过（inject 命名空间不满足）：页面没有本插件入口，无任何 UI 可降级',
    remedy: '查宿主 clientInject 白名单与 remote 命名空间挂载（HOST_PROVENANCE C2）；命名空间缺失时插件整块不加载，必须先修 inject 声明再谈运行期降级',
    provenance: 'C2',
  },
  {
    id: 'settingsStorage',
    title: '设置存储服务',
    plane: 'host-service',
    level: 'required',
    bindings: Object.freeze([
      // 宿主 SettingsForms 方法面（S5）：configure/describe/update/replace/mutate。
      { ref: 'provenance.S5', preferred: true },
    ]),
    probe: '#1',
    degrade: '设置项无法持久化（宿主无 settings 服务）：默认推理等级不生效，统计端点仍可用',
    remedy: '宿主无 settings 服务时按 S5 台账复核 SettingsForms 方法面；插件侧降级为只读默认值，并在设置卡片提示「宿主不支持持久化」',
    provenance: 'S5',
  },
  {
    id: 'reasoningEffortChannel',
    title: '默认等级注入通道',
    plane: 'host-event',
    level: 'required',
    bindings: Object.freeze([
      // agent/request payload reasoningEffort 字段 + 守卫/注入点语义（S8）。
      { ref: 'provenance.S8', preferred: true },
    ]),
    probe: '#6',
    degrade: '默认推理等级不注入：保存成功但新会话仍用宿主默认等级（legacy 瀑布只认 payload.reasoningEffort）',
    remedy: 'agent/request payload 的 reasoningEffort 字段或守卫移位即按 S8 台账重锚；改契约时同步 legacy 瀑布与注入点，跑探针 #6 验证双代判别',
    provenance: 'S8',
  },
  {
    id: 'llmModelInfo',
    title: '模型能力枚举',
    plane: 'host-service',
    level: 'optional',
    bindings: Object.freeze([
      // llm.listProviders/listModels/resolveModelInfo（S7）：模型信息端点唯一数据源。
      { ref: 'provenance.S7', preferred: true },
    ]),
    probe: null,
    degrade: '宿主枚举面缺席 = 模型信息端点返回空目录：推理能力/上下文窗口不可见，探测目标无法生成',
    remedy: 'llm.listProviders/listModels/resolveModelInfo 缺席时按 S7 台账复核；模型信息端点返回空目录属预期降级，页面应显示「宿主未暴露模型信息」',
    provenance: 'S7',
  },
  {
    id: 'webEndpoint',
    title: '统计/模型 HTTP 端点',
    plane: 'host-service',
    level: 'optional',
    bindings: Object.freeze([
      // webServer 服务 + register({kind:"exact",path,handler})（S10）。
      { ref: 'provenance.S10', preferred: true },
    ]),
    probe: '#3',
    degrade: '无 HTTP 面（webServer 缺席）：统计/模型信息/探测计划端点 404，页面内联流程不受影响',
    remedy: 'webServer.register 形态漂移即按 S10 台账重锚 exact 路由；端点 404 时页面内联流程仍可用，不要把它当致命错误',
    provenance: 'S10',
  },
  {
    id: 'agentNativeSelection',
    title: '原生等级选择面',
    plane: 'host-event',
    level: 'optional',
    bindings: Object.freeze([
      // agents 服务 + agent/created/status + AgentModel.current/select（S12）。
      { ref: 'provenance.S12', preferred: true },
    ]),
    probe: '#12',
    degrade: '退回 legacy agent/request 注入路径（≤0.2.1 常态）：等级仍生效，但步骤准备后不可改选',
    remedy: 'agent/status 时机与 model.select/current 缺席时按 S12 台账复核；自动退回 legacy 注入路径（≤0.2.1 常态），不要强行等待原生选择面',
    provenance: 'S12',
  },
  {
    id: 'peerResolution',
    title: '加载器解析接缝',
    plane: 'loader-seam',
    level: 'required',
    bindings: Object.freeze([
      // desktop-host installAnchor → 双作用域 → 裸包名 internal.import（S13）。
      { ref: 'provenance.S13', preferred: true },
    ]),
    probe: '#13',
    degrade: '插件装载期 ERR_MODULE_NOT_FOUND（peer 解析接缝断裂）：整插件不加载，无运行期降级面',
    remedy: '加载器接缝漂移会致整插件 ERR_MODULE_NOT_FOUND：按 S13 台账复核 installAnchor/双作用域/PluginPackages 接线，先修装载再看运行期',
    provenance: 'S13',
  },
  {
    id: 'clientBundleForm',
    title: '客户端 bundle 形态',
    plane: 'loader-seam',
    level: 'required',
    bindings: Object.freeze([
      // __ModuleLoader__.load 工厂 CJS、唯一 require=react（C1）。
      { ref: 'provenance.C1', preferred: true },
    ]),
    probe: '#8',
    degrade: '页面无法加载客户端工件（ModuleLoader 工厂契约断裂）：设置卡片与探测入口整块消失',
    remedy: '客户端 bundle 必须保持 __ModuleLoader__.load 工厂 CJS 且唯一 require=react（C1）；形态漂移时先改构建产物与镜像段，再跑探针 #8',
    provenance: 'C1',
  },
].map(freezeCapability))

// ── 版本解析与比较（宿主 x.y.z[-pre]；本模块单源，探针模块从此 import）────────
const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

/**
 * 解析宿主版本；不可解析返回 null（fail-closed 由调用方抛错，绝不默认成某代）。
 * test/host-probes.mjs 的 checkArityTable 版本校验亦消费本函数（单源，防双写）。
 * @param {unknown} value
 * @returns {{core:[number,number,number], pre:string[]}|null}
 */
export function parseHostVersion(value) {
  const match = VERSION_PATTERN.exec(String(value))
  if (match === null) return null
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] !== undefined ? match[4].split('.') : [],
  }
}

/**
 * 宿主版本比较：a<b → -1，a===b → 0，a>b → 1。
 * 语义三元组逐位数值；预发布按点分段——纯数字段数值比较，其余字典序；段耗尽较短者小
 * （0.3.0-rc.2 < 0.3.0-rc.10 < 0.3.0）。不可解析的版本退化为字符串比较（仅用于
 * 诊断展示；窗口判定在 resolveBindings 入口已 fail-closed）。test/host-probes.mjs
 * 从此 import（re-export 为 compareVersions）：doctor 探针与能力矩阵对同一宿主
 * 版本必须给出同一窗口结论。
 */
export function compareHostVersions(a, b) {
  const pa = parseHostVersion(a)
  const pb = parseHostVersion(b)
  if (pa === null || pb === null) return String(a) === String(b) ? 0 : (String(a) < String(b) ? -1 : 1)
  for (let i = 0; i < 3; i += 1) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] < pb.core[i] ? -1 : 1
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0
  if (pa.pre.length === 0) return 1   // 正式版 > 预发布
  if (pb.pre.length === 0) return -1
  const len = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < len; i += 1) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1
    } else if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

// ── 结构化错误（fail-closed；测试断言 code + 消息点名能力与版本）─────────────
export class HostCapabilityError extends Error {
  /**
   * @param {'UNKNOWN_CAPABILITY'|'INVALID_HOST_VERSION'|'UNRESOLVED_REF'} code
   * @param {string} message 人类可读（含能力 id 与实得版本/ref）
   * @param {{capability?: string, hostVersion?: unknown, ref?: string}} [details]
   */
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'HostCapabilityError'
    this.code = code
    this.details = Object.freeze({ ...details })
  }
}

const REGISTRY_BY_ID = new Map(HOST_CAPABILITIES.map((capability) => [capability.id, capability]))

/** 按 id 取注册表条目（未知 id 抛结构化错误——避免调用方静默得到 undefined）。 */
function capabilityOf(capability) {
  if (typeof capability === 'string') {
    const found = REGISTRY_BY_ID.get(capability)
    if (found === undefined) {
      throw new HostCapabilityError('UNKNOWN_CAPABILITY', `host-capabilities: 未登记的宿主能力 id "${capability}"（可用：${[...REGISTRY_BY_ID.keys()].join(', ')}）`, { capability })
    }
    return found
  }
  if (capability !== null && typeof capability === 'object' && typeof capability.id === 'string') return capability
  throw new HostCapabilityError('UNKNOWN_CAPABILITY', `host-capabilities: 能力参数须为已登记 id 或注册表条目（实得 ${JSON.stringify(capability)}）`, { capability })
}

/** 台账按 Cx/Sx 前缀找行（边界只认空格/结尾，避免 S1 误匹配 S10/S11/S12/S13）。 */
function provenanceRow(id) {
  return HOST_PROVENANCE.find((row) => row.touchpoint === id || row.touchpoint.startsWith(`${id} `))
}

/** 窗口文案（证据/原因用）：[since, until) 或「自基线至今」。 */
function windowText(since, until) {
  if (since === undefined && until === undefined) return '自基线至今'
  if (since === undefined) return `基线至 ${until}（不含）`
  if (until === undefined) return `自 ${since} 起`
  return `[${since}, ${until})`
}

/**
 * 解析一条能力在指定宿主版本下的全部绑定窗口（纯函数，注册表顺序）。
 *
 * @param {string|object} capability 能力 id 或注册表条目
 * @param {string} hostVersion 宿主版本（形如 x.y.z[-pre]）；缺失/不可解析即抛错
 * @returns {ReadonlyArray<{ref:string,kind:'method'|'face'|'provenance',value:string,since?:string,until?:string,legacy:boolean,inWindow:boolean|null,preferred:boolean}>}
 *   inWindow：method 绑定为 true/false（半开区间判定）；faces/provenance 为
 *   null（窗口语义不适用——绝不伪造成 true，避免被当成健康结论）。
 */
export function resolveBindings(capability, hostVersion) {
  const cap = capabilityOf(capability)
  if (typeof hostVersion !== 'string' || hostVersion === '' || parseHostVersion(hostVersion) === null) {
    throw new HostCapabilityError(
      'INVALID_HOST_VERSION',
      `host-capabilities: 宿主版本不可解析（实得 ${JSON.stringify(hostVersion)}）——能力 ${cap.id} 的代次窗口判定 fail-closed（不猜测代次）`,
      { capability: cap.id, hostVersion },
    )
  }
  const out = []
  for (const binding of cap.bindings) {
    const ref = binding.ref
    const dot = ref.indexOf('.')
    const kind = dot === -1 ? ref : ref.slice(0, dot)
    const name = dot === -1 ? '' : ref.slice(dot + 1)
    if (kind === 'methods') {
      const spec = HOST_REMOTE_CONTRACT.methods[name]
      if (spec === undefined) {
        throw new HostCapabilityError('UNRESOLVED_REF', `host-capabilities: 能力 ${cap.id} 的绑定 ${ref} 在 HOST_REMOTE_CONTRACT.methods 中不存在（孤儿 ref）`, { capability: cap.id, ref })
      }
      const since = spec.since
      const until = spec.until
      const inWindow = (since === undefined || compareHostVersions(hostVersion, since) >= 0)
        && (until === undefined || compareHostVersions(hostVersion, until) < 0)
      out.push(Object.freeze({
        ref, kind: 'method', value: name, since, until,
        legacy: spec.legacy === true, inWindow, preferred: binding.preferred === true,
      }))
    } else if (kind === 'faces') {
      const face = HOST_REMOTE_CONTRACT.faces[name]
      if (face === undefined) {
        throw new HostCapabilityError('UNRESOLVED_REF', `host-capabilities: 能力 ${cap.id} 的绑定 ${ref} 在 HOST_REMOTE_CONTRACT.faces 中不存在（孤儿 ref）`, { capability: cap.id, ref })
      }
      // faces 条目是命名空间字符串，没有代次窗口——inWindow=null 表示「窗口语义
      // 不适用」（在场判定由运行时探针负责；本函数不臆造 since/until，也不把
      // 「不适用」伪装成 true）。
      out.push(Object.freeze({
        ref, kind: 'face', value: face,
        legacy: false, inWindow: null, preferred: binding.preferred === true,
      }))
    } else if (kind === 'provenance') {
      const row = provenanceRow(name)
      if (row === undefined) {
        throw new HostCapabilityError('UNRESOLVED_REF', `host-capabilities: 能力 ${cap.id} 的绑定 ${ref} 在 HOST_PROVENANCE 台账中不存在（孤儿 ref）`, { capability: cap.id, ref })
      }
      // 台账条目是人工实证的出处记录，没有代次窗口（verified 是「已验证」而非
      // 「在此之后才有」）——inWindow=null 表示窗口语义不适用，不是健康结论。
      out.push(Object.freeze({
        ref, kind: 'provenance', value: row.touchpoint,
        legacy: false, inWindow: null, preferred: binding.preferred === true,
      }))
    } else {
      throw new HostCapabilityError('UNRESOLVED_REF', `host-capabilities: 能力 ${cap.id} 的绑定 ${ref} 前缀须为 methods./faces./provenance.`, { capability: cap.id, ref })
    }
  }
  return Object.freeze(out)
}

/**
 * 按代次窗口解析全部能力：窗口内 preferred 优先，其次窗口内非 preferred，
 * 全部窗口外 = unsupported（reason 列出每条绑定的窗口与当前版本）。
 *
 * status='absent' 不在此函数产出：宿主是否真的提供该命名空间/方法由探针与夹具
 * 判定（设计 §3.2 第 4 步的运行时投影），本函数只回答「该代次应不应当有」。
 *
 * @param {string} hostVersion
 * @returns {ReadonlyArray<{id:string,title:string,plane:string,level:string,binding:object|null,status:'ok'|'unsupported',legacy:boolean,reason:string}>}
 */
export function resolveCapabilities(hostVersion) {
  const rows = []
  for (const cap of HOST_CAPABILITIES) {
    const bindings = resolveBindings(cap, hostVersion)
    // inWindow=null = 窗口语义不适用（faces/provenance）→ 视为可用；只有明确
    // false（方法绑定窗口外）才排除。
    const eligible = bindings.filter((binding) => binding.inWindow !== false)
    const hit = eligible.find((binding) => binding.preferred) ?? eligible[0] ?? null
    const status = hit === null ? 'unsupported' : 'ok'
    let reason
    if (status === 'ok' && hit.preferred) {
      reason = hit.kind === 'method'
        ? `命中首选绑定 ${hit.ref}（窗口 ${windowText(hit.since, hit.until)}）`
        : `命中首选绑定 ${hit.ref}（窗口不适用：${hit.kind === 'face' ? '命名空间条目' : '台账出处条目'}无代次窗口）`
    } else if (status === 'ok') {
      reason = `首选绑定不在 ${hostVersion} 窗口内，退回 ${hit.ref}（窗口 ${windowText(hit.since, hit.until)}）`
    } else {
      reason = `宿主 ${hostVersion} 不在任何绑定窗口内：${bindings.map((binding) => `${binding.ref} 窗口 ${windowText(binding.since, binding.until)}`).join('；')}`
    }
    rows.push(Object.freeze({
      id: cap.id,
      title: cap.title,
      plane: cap.plane,
      level: cap.level,
      binding: hit,
      status,
      legacy: hit !== null && hit.legacy === true,
      reason,
    }))
  }
  return Object.freeze(rows)
}

/**
 * required 能力中「全部绑定窗口外」者（--strict 的阻断条件之一）。
 * 只回答窗口层缺失；宿主在场性由探针判定（doctor 的 FAIL/DRIFT 承担）。
 * F4 后 modelCatalog 为 optional，当前注册表 required 能力的绑定均无代次窗口
 * （faces/provenance 或 since 缺省），故有效宿主版本下本清单为空——这是如实
 * 结果而非退化；未来新增带窗口的 required 能力时本函数自动生效。
 *
 * @param {string} hostVersion
 * @returns {ReadonlyArray<{id:string,reason:string}>}
 */
export function requiredAbsent(hostVersion) {
  return requiredRows(resolveCapabilities(hostVersion))
}

/** required 窗口外行的唯一投影（requiredAbsent / capabilityMatrix 共用，零分叉）。 */
function requiredRows(rows) {
  return Object.freeze(
    rows.filter((row) => row.level === 'required' && row.status === 'unsupported')
      .map((row) => Object.freeze({ id: row.id, reason: row.reason })),
  )
}

/** 探针状态枚举（doctor 注入的在场层状态；纯函数无探针数据时为 PLACEHOLDER）。 */
const PROBE_STATUSES = new Set(['PASS', 'FAIL', 'DRIFT', 'SKIP'])
const PROBE_STATUS_PLACEHOLDER = '—'

/** 从探针结果表（{id: status} 对象或 Map）取一条能力的在场状态（窗口层无关）。 */
function probeStatusOf(capability, probeStatusById) {
  if (capability.probe === null || capability.probe === undefined) return PROBE_STATUS_PLACEHOLDER
  if (probeStatusById === null || probeStatusById === undefined) return PROBE_STATUS_PLACEHOLDER
  const probeId = Number(capability.probe.slice(1))
  const status = probeStatusById instanceof Map ? probeStatusById.get(probeId) : probeStatusById[probeId]
  return PROBE_STATUSES.has(status) ? status : PROBE_STATUS_PLACEHOLDER
}

/**
 * 能力矩阵（doctor 与测试共用的唯一投影）：版本 + 逐能力行 + required 窗口外清单。
 *
 * 两层语义严格分离（F3）：
 * - `status` = **窗口层**判定（ok/unsupported），由代次窗口解析得到，不表示宿主
 *   真的挂了该方法（'absent' 保留给探针/夹具回填，本函数不产出）；
 * - `probeStatus` = **在场层**判定（PASS/FAIL/DRIFT/SKIP/—），doctor 把探针结果
 *   表通过 options.probeStatusById 注入；测试/纯解析场景无探针数据时为 '—'
 *   （未知不等于通过）。
 * - `remedy` = 注册表随行的可操作处置建议（窗口命中/未命中都可读）。
 *
 * @param {string} hostVersion
 * @param {{probeStatusById?: Record<number,string>|Map<number,string>}} [options]
 * @returns {{version:string,rows:ReadonlyArray<{probe:string|null,probeStatus:string,remedy:string}>,requiredAbsent:ReadonlyArray<object>}}
 */
export function capabilityMatrix(hostVersion, options = {}) {
  const resolveRows = resolveCapabilities(hostVersion)
  const rows = resolveRows.map((row) => {
    const capability = REGISTRY_BY_ID.get(row.id)
    return Object.freeze({
      ...row,
      probe: capability.probe ?? null,
      probeStatus: probeStatusOf(capability, options.probeStatusById),
      remedy: capability.remedy,
    })
  })
  return Object.freeze({
    version: hostVersion,
    rows: Object.freeze(rows),
    requiredAbsent: requiredRows(rows),
  })
}

/** 注册表只读快照（测试/doctor 遍历；条目本身已冻结）。 */
export function listCapabilities() {
  return Object.freeze([...HOST_CAPABILITIES])
}

// ── 运行时在场投影（FEAT-010 切片 B）──────────────────────────────────────────
// 切片 A 的 resolveCapabilities 只回答「该代次应不应当有」（窗口层）；本段回答
// 「此刻宿主到底挂没挂」（在场层）。宿主侧拿不到自身版本（桌面版在 asar 内），
// 因此本投影**不消费版本**，只消费 lib/index.js 在 boot 期观测到的 presence：
//   { services:{llm,settings,webServer,agents}, events:{agentRequest,agentStatus},
//     loader:{peerResolution}, selection:{nativeSelection} }
//
// 语义（fail-soft / 不臆造）：
// - 字段缺席或非布尔值 = unknown（未观测），**不等于** absent；
// - 只有显式 false 才是 absent（宿主已确定没有该绑定面）；
// - 一个能力依赖多个源时按 AND 合成：任一 false → absent；否则任一 unknown →
//   unknown；全部 true → present（S12 原生选择面同时依赖 agents 服务、
//   agent/status 监听器与 AgentModel.current/select 实测观测，缺一都不可宣称可用）；
// - client-remote 能力不进宿主投影（客户端在页面内自报，见 lib/client.js）；
// - 映射表驱动：每条能力的在场依据只登记一次；新增能力漏登记时投影给 unknown
//   并明示原因（测试用「全在场输入下逐能力 present」反向看护，漏登记即红）。
const CAPABILITY_PRESENCE = Object.freeze({
  // host-service：服务是否在场（S5/S7/S10）
  settingsStorage: Object.freeze({ sources: Object.freeze(['services.settings']) }),
  llmModelInfo: Object.freeze({ sources: Object.freeze(['services.llm']) }),
  webEndpoint: Object.freeze({ sources: Object.freeze(['services.webServer']) }),
  // host-event：事件监听器是否成功注册（S6/S8/S12）
  reasoningEffortChannel: Object.freeze({ sources: Object.freeze(['events.agentRequest']) }),
  // S12 原生选择面：agents 服务 + agent/status 监听器 + AgentModel.current/select
  // 的**实测观测**（nativeSelectionSeen）三源 AND——只有三者都确定在场才 present，
  // 任一缺席 absent、任一未观测 unknown（不把「服务在但方法没见到」说成可用）。
  agentNativeSelection: Object.freeze({
    sources: Object.freeze(['services.agents', 'events.agentStatus', 'selection.nativeSelection']),
  }),
  // loader-seam：加载器接缝（peer 解析是宿主侧唯一可观测事实，S13/C1）
  peerResolution: Object.freeze({ sources: Object.freeze(['loader.peerResolution']) }),
  // C1 客户端工件形态与 peer 解析共用加载器接缝：宿主侧只看得到接缝是否可用，
  // 工件形态本身由 host-doctor 探针 #8 判别——caveat 如实标注，不把接缝在场
  // 冒充成工件合格（两层语义分离，同 capabilityMatrix 的窗口层/在场层纪律）。
  clientBundleForm: Object.freeze({
    sources: Object.freeze(['loader.peerResolution']),
    caveat: '客户端工件形态由 host-doctor 探针 #8 判别（宿主侧只看加载器接缝）',
  }),
})

/** presence 路径 → 三态文案（present/absent/unknown 各一句，detail 用）。 */
const PRESENCE_PHRASES = Object.freeze({
  'services.llm': Object.freeze({
    present: 'llm 服务在场',
    absent: 'llm 服务不在场（模型枚举面不可用）',
    unknown: 'llm 服务未观测到（不判定缺席）',
  }),
  'services.settings': Object.freeze({
    present: 'settings 服务在场',
    absent: 'settings 服务未注入（可选注入回调未触发）',
    unknown: 'settings 服务未观测到（不判定缺席）',
  }),
  'services.webServer': Object.freeze({
    present: 'webServer 服务在场',
    absent: 'webServer 服务不在场（可选 HTTP 面不可用）',
    unknown: 'webServer 服务未观测到（不判定缺席）',
  }),
  'services.agents': Object.freeze({
    present: 'agents 服务在场',
    absent: 'agents 服务不在场',
    unknown: 'agents 服务未观测到（不判定缺席）',
  }),
  'events.agentRequest': Object.freeze({
    present: 'agent/request 事件监听器已注册',
    absent: 'agent/request 事件监听器未注册',
    unknown: 'agent/request 事件监听器未观测到（不判定缺席）',
  }),
  'events.agentStatus': Object.freeze({
    present: 'agent/status 事件监听器已注册',
    absent: 'agent/status 事件监听器未注册',
    unknown: 'agent/status 事件监听器未观测到（不判定缺席）',
  }),
  'selection.nativeSelection': Object.freeze({
    present: 'AgentModel.current/select 原生选择面已观测',
    absent: 'AgentModel.current/select 原生选择面明确缺席',
    unknown: 'AgentModel.current/select 原生选择面未观测到（不判定缺席）',
  }),
  'loader.peerResolution': Object.freeze({
    present: '加载器 peer 解析全部成功',
    absent: '加载器 peer 解析存在失败',
    unknown: '加载器 peer 解析未观测到（不判定缺席）',
  }),
})

/** 按 'services.settings' 这类点路径读取 presence；任何形状异常都回 undefined。 */
function presenceValueOf(presence, path) {
  let cursor = presence
  for (const segment of path.split('.')) {
    if (cursor === null || typeof cursor !== 'object') return undefined
    try {
      cursor = cursor[segment]
    } catch (error) {
      return undefined
    }
  }
  return cursor
}

/**
 * 合成一条能力的在场三态 + 依据文案（AND 语义：任一 false → absent；
 * 否则任一非布尔/缺席 → unknown；全部 true → present）。
 */
function presenceOfCapability(presence, sources) {
  if (!Array.isArray(sources) || sources.length === 0) {
    return Object.freeze({ detected: 'unknown', detail: '未登记在场判据（能力映射缺 sources）' })
  }
  const details = []
  let sawAbsent = false
  let sawUnknown = false
  for (const path of sources) {
    const phrases = PRESENCE_PHRASES[path]
    if (phrases === undefined) {
      sawUnknown = true
      details.push(`${path} 未登记在场判据`)
      continue
    }
    const value = presenceValueOf(presence, path)
    if (value === true) {
      details.push(phrases.present)
    } else if (value === false) {
      sawAbsent = true
      details.push(phrases.absent)
    } else {
      sawUnknown = true
      details.push(phrases.unknown)
    }
  }
  return Object.freeze({
    detected: sawAbsent ? 'absent' : (sawUnknown ? 'unknown' : 'present'),
    detail: details.join('；'),
  })
}

/**
 * 运行时在场投影（FEAT-010 切片 B，诊断面板「宿主能力矩阵」的宿主侧事实源）。
 *
 * 只投影 plane !== 'client-remote' 的能力——客户端 remote 面由诊断页在浏览器内
 * 用本地常量表自报（不能 import 本模块，bundle 隔离）。缺失字段一律 unknown；
 * 任何异常输入都不抛出（诊断面 fail-soft，绝不反向影响启动/数据面）。
 *
 * @param {{services?:object,events?:object,loader?:object,selection?:object}} [presence] boot 期观测事实
 * @returns {{rows:ReadonlyArray<{id:string,title:string,plane:string,level:string,detected:'present'|'absent'|'unknown',detail:string,degrade:string}>,summary:{present:number,absent:number,unknown:number,total:number}}}
 */
export function projectHostCapabilities(presence) {
  const rows = []
  const summary = { present: 0, absent: 0, unknown: 0, total: 0 }
  for (const capability of HOST_CAPABILITIES) {
    if (capability.plane === 'client-remote') continue
    const mapping = CAPABILITY_PRESENCE[capability.id]
    let detected
    let detail
    if (mapping === undefined) {
      // 注册表新增能力但未登记在场映射：如实 unknown + 明示原因（绝不猜测在场）。
      detected = 'unknown'
      detail = '未登记在场映射（新增能力须同步 CAPABILITY_PRESENCE）'
    } else {
      const presenceRow = presenceOfCapability(presence, mapping.sources)
      detected = presenceRow.detected
      detail = mapping.caveat === undefined ? presenceRow.detail : `${presenceRow.detail}；${mapping.caveat}`
    }
    if (detected === 'absent' && capability.level === 'required') detail = '缺失：' + detail
    rows.push(Object.freeze({
      id: capability.id,
      title: capability.title,
      plane: capability.plane,
      level: capability.level,
      detected,
      detail,
      degrade: capability.degrade,
    }))
    summary[detected] += 1
    summary.total += 1
  }
  return Object.freeze({ rows: Object.freeze(rows), summary: Object.freeze(summary) })
}
