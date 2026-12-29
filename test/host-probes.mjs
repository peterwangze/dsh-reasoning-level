/**
 * host-probes — FEAT-002 判别探针模块（设计 docs/host-compat/design-0.7.6.md §4.1-4.3，
 * DEC-018 ④：doctor 与测试共用本模块，判据零分叉）。
 *
 * 消费方（同一条判据的两个外壳）：
 *  · test/host-face-contract.test.mjs —— node:test + assert/strict 外壳（CI 判别测试）；
 *  · scripts/host-doctor.mjs —— 控制台报告器外壳（npm run host:doctor）。
 * 本模块自身 **禁止** import node:test / 写任何文件——全部探针只读（读文件 /
 * vm 加载 / dynamic import），零写入零网络（doctor 安全约束）。
 *
 * 断言数据源（单一清单，不维护第二份）：lib/host-compat.js 契约常量
 * HOST_EVENTS / HOST_EVENT_CONTRACT / HOST_SERVICES / HOST_REMOTE_CONTRACT / HOST_PROVENANCE。探针仅携带三类自有
 * 知识（均有出处注释）：① T 级锚串的**形态**（引号/尾随逗号等判别性包装——
 * 值本身来自契约常量）；② 描述符 id 的 controller 前缀映射（真实 bundle 观测，
 * HOST_PROVENANCE C4）；③ 条目 4 超集方法面与条目 10 白名单基线（§4.2 实证清单）。
 *
 * 判别原则（继承 MAINT-025）：断言锚定**真实工件**（vm 加载 / dynamic import /
 * 源码文本），桩仅驱动被测物，禁止桩对桩自证。
 *
 * 双工件源（§4.1）：
 *  工件源① baseline = 仓库 node_modules（devDeps 精确锁版，CI 恒断言 fail-closed，
 *            找不到真实工件即 throw——沿用 host-face-contract 既有语义）；
 *  工件源② live = DSH_HOST_TREE 环境变量（旧名 DSH_HOST_PACKAGES 保留为别名），
 *            在场即对活树执行同一套探针；缺席即整组 SKIP（逐条带原因，不静默）。
 *  T 级断言失败分级（BM-2 / §4.1）：baseline 源 = FAIL（锁版不该漂）；live 源 =
 *  DRIFT（防误报，等待人工语义复核）。B 级失败不分源恒 FAIL（行为断裂是真断裂）。
 *  包不可解析 ≠ 契约 FAIL（BM-3）：该触点 SKIP-UNRESOLVED 归因树布局，不做契约判断。
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, relative, resolve } from 'node:path'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  HOST_EVENTS, HOST_EVENT_CONTRACT, HOST_LOADER_SEAM, HOST_REMOTE_CONTRACT, HOST_PROVENANCE, HOST_SERVICES,
} from '../lib/host-compat.js'
// F7 单源：版本解析/比较只在 lib/host-capabilities.js 维护一处，本模块 re-export
// compareVersions（既有消费方名字不变），禁止再写本地副本（双写会漂移）。
import {
  compareHostVersions as compareVersions,
  parseHostVersion as parseVersion,
} from '../lib/host-capabilities.js'

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

// ── 工件源模型 ─────────────────────────────────────────────────────────────
/** 工件源①：devDeps 锁版基线（CI fail-closed，任何包缺席即 throw）。 */
export function baselineSource() {
  return { kind: 'baseline', label: 'devDeps 锁版基线', root: join(repoRoot, 'node_modules') }
}

/**
 * 工件源②：活宿主树。DSH_HOST_TREE > DSH_HOST_PACKAGES（旧名别名，FEAT-002 并入）。
 * 接受 profiles 目录或其 node_modules（两者皆可，§4.1）；缺席返回 null（整组 SKIP）。
 */
export function liveSourceFromEnv(env = process.env) {
  const raw = env.DSH_HOST_TREE ?? env.DSH_HOST_PACKAGES
  if (raw === undefined || raw === '') return null
  return {
    kind: 'live', label: `活树 ${raw}`, root: normalizeTreeRoot(raw),
    via: env.DSH_HOST_TREE !== undefined ? 'DSH_HOST_TREE' : 'DSH_HOST_PACKAGES(别名)',
  }
}

/**
 * profiles 目录或 node_modules 目录 → 统一归一到含 @deepseek-ai/ 的
 * node_modules 根。**一律 resolve 为绝对路径**（MAINT-043）：探针 #4 的
 * createRequire 需要绝对路径——相对 --tree/DSH_HOST_TREE 曾致
 * "The argument 'filename' must be a file URL object…" 崩溃（绝对路径正常）。
 */
export function normalizeTreeRoot(path) {
  const raw = String(path).replace(/[\\/]+$/, '')
  const segments = raw.split(/[\\/]+/)
  return segments[segments.length - 1] === 'node_modules' ? resolve(raw) : resolve(join(raw, 'node_modules'))
}

/** 仓库 package.json 的 dsh.client.inject 声明（条目 10 判读对象，读文件非硬编码）。 */
export function declaredClientInject(pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))) {
  return [...(pkg.dsh?.client?.inject ?? [])]
}

/** baseline 源的锁版版本（package.json devDependencies；与已安装版本失配即 fail-closed）。 */
export function baselinePinnedVersion(name, pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))) {
  return pkg.devDependencies?.[`@deepseek-ai/${name}`]
}

/**
 * 解析目标树下的 @deepseek-ai/<name>（或顶层 schemastery——条目 7 特例）。
 * 返回 {dir, version} 或 null（不可解析）。neverThrows：BM-3 要求包不可解析走
 * SKIP-UNRESOLVED 而非异常；诊断信息由 collectTreeScanDiagnostics 提供给
 * doctor / fail-closed 报错。
 */
export function resolvePackage(source, name) {
  const dir = name.startsWith('@') ? join(source.root, name) : join(source.root, '@deepseek-ai', name)
  const manifest = join(dir, 'package.json')
  if (!existsSync(manifest)) return null
  try {
    return { dir, version: JSON.parse(readFileSync(manifest, 'utf8')).version }
  } catch {
    return null
  }
}

/** fail-closed 报错用：目标树已扫描的 @deepseek-ai/* 清单（只读诊断）。 */
export function collectTreeScanDiagnostics(source, name) {
  const scoped = join(source.root, '@deepseek-ai')
  const seen = []
  if (existsSync(scoped)) {
    for (const entry of readdirSync(scoped)) {
      const manifest = join(scoped, entry, 'package.json')
      if (existsSync(manifest)) {
        try { seen.push(`${entry}@${JSON.parse(readFileSync(manifest, 'utf8')).version}`) } catch { seen.push(`${entry}@(manifest 不可解析)`) }
      }
    }
  }
  return { wanted: name, scanned: source.root, present: seen.length, sample: seen.slice(0, 12) }
}

/**
 * baseline 源 fail-closed 解析：包缺席 / 版本与 devDeps 锁版失配即 throw（沿用
 * host-face-contract 既有语义：找不到真实工件绝不降级为桩）。live 源永不 throw
 * ——返回 null 交由调用方标 SKIP-UNRESOLVED。
 */
export function requirePackage(source, name) {
  const resolved = resolvePackage(source, name)
  if (resolved === null) {
    if (source.kind !== 'baseline') return null
    const diag = collectTreeScanDiagnostics(source, name)
    throw new Error(
      `host-probes: 工件源①（${source.label}）未找到 @deepseek-ai/${name} 真实工件（fail-closed，禁止降级为桩）。` +
      `已扫描 ${diag.scanned}（@deepseek-ai/* 共 ${diag.present} 个：${diag.sample.join(', ')}）。` +
      `处置：npm ci --legacy-peer-deps 重装 devDeps（.github/workflows/ci.yml 同款命令）。`,
    )
  }
  if (source.kind === 'baseline') {
    const pinned = baselinePinnedVersion(name)
    if (pinned !== undefined && resolved.version !== pinned) {
      throw new Error(
        `host-probes: 工件源①版本失配——@deepseek-ai/${name} 已安装 ${resolved.version}，devDeps 锁版 ${pinned}。` +
        `锁版基线必须与 package.json 一致（fail-closed）；处置：npm ci --legacy-peer-deps。`,
      )
    }
  }
  return resolved
}

// ── 结果构造 ───────────────────────────────────────────────────────────────
const RESULT_PASS = (evidence) => ({ status: 'PASS', evidence })
const rawFail = (evidence, hint) => ({ status: 'FAIL', evidence, hint })

function makeResult(probe, raw, source) {
  if (raw.status === 'SKIP') {
    return { id: probe.id, touchpoint: probe.touchpoint, level: probe.level, status: 'SKIP', skip: raw.skip, skipReason: raw.skipReason, evidence: raw.evidence ?? '', hint: raw.hint ?? '' }
  }
  let status = raw.status
  // T 级失败分级（BM-2 / §4.1）：baseline=FAIL（锁版不该漂）；live=DRIFT（人工复核）。
  if (raw.status === 'FAIL' && probe.level === 'T' && probe.requiresHostTree && source?.kind === 'live') status = 'DRIFT'
  return { id: probe.id, touchpoint: probe.touchpoint, level: probe.level, status, evidence: raw.evidence, hint: raw.hint ?? '' }
}

// ── 通用只读工具 ───────────────────────────────────────────────────────────
/**
 * 递归收集包 lib/ 下全部 *.js 源码（T 级锚串搜索域；A-4：产物保持可提取文本）。
 * 返回 [{relFile（包内相对路径，/ 分隔）, text}]。
 */
function libSources(pkgDir) {
  const out = []
  const walk = (dir) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.js')) out.push({ relFile: relative(pkgDir, full).replace(/\\/g, '/'), text: readFileSync(full, 'utf8') })
    }
  }
  walk(join(pkgDir, 'lib'))
  return out
}

/**
 * 运行时入口源码（仅 lib/index.js）：dsh-agent 的锚必须与运行时实现同文件共现——
 * lib/types/*.js 里的类型/声明副本不计数（复审 F1：只删 index.js 锚而保留
 * lib/types/model-selection.js 副本时，扫全 lib 会假绿）。
 */
function runtimeEntrySources(pkgDir) {
  const entry = join(pkgDir, 'lib', 'index.js')
  if (!existsSync(entry)) return []
  return [{ relFile: 'lib/index.js', text: readFileSync(entry, 'utf8') }]
}

/** 在包 lib 源码中查找锚串，返回首个命中 {relFile, line} 或 null。 */
function findAnchor(sources, anchor) {
  for (const { relFile, text } of sources) {
    const idx = text.indexOf(anchor)
    if (idx !== -1) return { relFile, line: text.slice(0, idx).split('\n').length }
  }
  return null
}

/** 字符串感知括号扫描：自 openIndex（指向 "{"）起匹配闭合位置，未闭合返回 -1。 */
export function matchBrace(source, openIndex) {
  let depth = 0
  let quote = null
  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i]
    if (quote !== null) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

// ── 条目 1（S2/S3）：dsh-settings 导出面 + settingsNamespace 跨版本接缝 ────
// MAINT-035（0.2.0-rc.2 判据重写）：导出面 0.2.0 = {SettingsConflictError,
// SettingsForms, default, redactSecrets}（B 级 import；SettingsProvider 移除，
// 宿主内部 parseSettingsNamespace 亦不复存在）。判据 = 包可动态 import + 必需
// 导出面齐全 + default 为可调用——settingsNamespace 导出缺席即本地回退路径
//（0.2.0 常态，MAINT-035 后是唯一路径）；导出在场（古树）仍按路线 A 容忍。
// 实际导出面清单 INFO 化进证据（人机共读），不参与 FAIL 判定。
const SETTINGS_EXPORT_FACE = ['SettingsConflictError', 'SettingsForms', 'default', 'redactSecrets']

async function probeSettingsFace(source) {
  const pkg = requirePackage(source, 'dsh-settings')
  if (pkg === null) return { status: 'SKIP', skip: 'UNRESOLVED', skipReason: 'dsh-settings 在目标树不可解析（BM-3：包不可解析 ≠ 契约 FAIL，先确认树布局）' }
  const evidence = [`dsh-settings@${pkg.version}`]
  // B 级：真实 import（peer 链 cordis 等随工件树自身解析）
  let mod
  try {
    mod = await import(pathToFileURL(join(pkg.dir, 'lib', 'index.js')).href)
  } catch (error) {
    return rawFail(`dsh-settings@${pkg.version} 动态 import 失败：${error?.message ?? error}`, 'S2 宿主包加载即断（MAINT-021 同型致命类）——查 peer 链在目标树是否可解析')
  }
  const missing = SETTINGS_EXPORT_FACE.filter((name) => mod[name] === undefined)
  if (missing.length > 0) {
    const looksPre02 = typeof mod.SettingsProvider === 'function'
    return rawFail(
      `导出面缺 ${missing.join(', ')}（实得：${Object.keys(mod).sort().join(', ')}）`,
      looksPre02
        ? '导出面仍是 0.1.x 形状（SettingsProvider 面）——本插件 v0.8.0 起仅适配 dsh ≥0.2.0-rc.2（DEC-019）：升级宿主，或在旧宿主上停留 v0.7.x'
        : 'S2 导出面断裂——命名空间导入虽跨代安全，但导出面收窄预示内部重构；查 HOST_PROVENANCE S2 后人工复核',
    )
  }
  evidence.push(`导出面 ⊇ {${SETTINGS_EXPORT_FACE.join(', ')}}（实际全量：${Object.keys(mod).sort().join(', ')}）`)
  if (typeof mod.default !== 'function' && typeof mod.default !== 'object') {
    return rawFail([...evidence, 'default 导出非可调用/对象'].join(' | '), 'S2 default 面（SettingsForms 类）断裂——MAINT-021 同型致命')
  }
  // settingsNamespace 接缝：0.2.0 导出缺席 → 本地回退为唯一路径（settingsNamespaceOrigin
  // = 'local-fallback'，非降级态）；古树导出在场 → 路线 A 容忍。
  if (typeof mod.settingsNamespace === 'function') {
    return RESULT_PASS([...evidence, '接缝走路线 A（包导出 settingsNamespace——古树形状，typeof function）'].join(' | '))
  }
  return RESULT_PASS([...evidence, '接缝走本地回退（settingsNamespace 导出缺席——0.2.0 常态唯一路径，宿主内部 parseSettingsNamespace 已移除）'].join(' | '))
}

// ── 条目 2（S6）：事件名 ×5（基础 4 + 代次事件；T 级锚串，值取 HOST_EVENTS）──
// 基础 4 事件恒断言：settingsUpdated / agentRequest / agentStatus / llmStream。
// 第 5 个事件按 HOST_EVENT_CONTRACT 的半开窗口 [since, until) 代次化（MAINT-051）：
//   · < 0.3.0-rc.4：agentRequestError（"agent/request-error"，legacy，until 0.3.0-rc.4）
//   · >= 0.3.0-rc.4：agentRequestFinish（"agent/request-finish"，since 0.3.0-rc.4）
// 窗口外事件不要求存在（旧代不要求 finish、新代不要求 request-error）。
// 宿主版本取自目标树（dsh 元包优先，回退 dsh-agent-loop）——未知/不可解析版本
// fail-closed（rawFail），不默认放过。
// 锚串形态自带判别性包装：agent/request 用「尾引号+逗号」与 agent/request-error 区分
// （后者是前者的超串——裸 includes 会在错误事件行假命中）。锚点出处 HOST_PROVENANCE S6 各行。
// MAINT-042：+agent/status（dsh-agent-loop 两代都在：0.2.1-rc.2 L798 / 0.2.2-rc.1 L562）
// ——status(running) 是原生 select 的合法窗口，事件改名 = 双路径同时失效，必须 T 级看护。
// 扫描域 = 各包运行时入口 lib/index.js（runtimeEntrySources）：事件派发必须与运行时
// 实现同文件；lib/typert.host.js 等元数据里的同名字符串不计数（复审 F6：0.2.1 与
// 0.4.0 的 dsh-llm/lib/typert.host.js 也含 "llm/stream" 元数据，只删运行时 emit
// 若仍扫全 lib 会假绿）。已核对两代各事件锚均在自己的 lib/index.js。
const EVENT_ANCHORS = [
  { key: 'settingsUpdated', pkg: 'dsh-settings', wrap: (v) => `"${v}"` },
  { key: 'agentRequest', pkg: 'dsh-agent-loop', wrap: (v) => `"${v}",` },
  { key: 'agentStatus', pkg: 'dsh-agent-loop', wrap: (v) => `"${v}"` },
  { key: 'llmStream', pkg: 'dsh-llm', wrap: (v) => `"${v}"` },
]
// 锚点包的**去重**集合（基础锚 → 3 包）：全不可解析判定必须以包数为基。MAINT-031 项①
// 修前比的是 EVENT_ANCHORS.length（4 锚）vs unresolvedPkgs（Set 去重 ≤3 包）——恒不可达，
// 整树不可解析时落入 partial 分支文案「可解析包的锚点全部命中」误导排查方向。本集合
// 由 EVENT_ANCHORS 派生（单一事实源）：改锚表即同步，不会二次漂移。代次事件
// （agentRequestError/agentRequestFinish）同属 dsh-agent-loop，不新增包。
const EVENT_ANCHOR_PKGS = [...new Set(EVENT_ANCHORS.map((anchor) => anchor.pkg))]

/** 目标树的宿主版本：@deepseek-ai/dsh 元包优先，回退 dsh-agent-loop；不可解析返回 null。 */
function hostVersionOf(source) {
  for (const name of ['dsh', 'dsh-agent-loop']) {
    const pkg = resolvePackage(source, name)
    if (pkg !== null && typeof pkg.version === 'string' && parseVersion(pkg.version) !== null) return pkg.version
  }
  return null
}

function probeEventNames(source) {
  const cache = new Map()
  const rows = []
  const unresolvedPkgs = new Set()
  let failed = false
  const ensurePkg = (pkg) => {
    if (!cache.has(pkg)) {
      const resolved = requirePackage(source, pkg)
      cache.set(pkg, resolved === null ? null : { resolved, sources: runtimeEntrySources(resolved.dir) })
      if (resolved === null) unresolvedPkgs.add(pkg)
    }
    return cache.get(pkg)
  }
  // 全不可解析 = 可解析包集合为空（unresolvedPkgs ⊆ EVENT_ANCHOR_PKGS，两者等势即无包可解析）。
  // MAINT-031 项①：判定基必须是去重包数（EVENT_ANCHOR_PKGS），不得用锚数——否则本分支恒不可达，
  // 整树不可解析时错报「可解析包的锚点全部命中」。先于版本判定执行（BM-3 树布局归因）。
  for (const pkg of EVENT_ANCHOR_PKGS) ensurePkg(pkg)
  if (unresolvedPkgs.size === EVENT_ANCHOR_PKGS.length) {
    return { status: 'SKIP', skip: 'UNRESOLVED', skipReason: `${EVENT_ANCHOR_PKGS.join('/')} 均在目标树不可解析（BM-3：先确认树布局，不做契约判断）`, evidence: '' }
  }
  const version = hostVersionOf(source)
  if (version === null) {
    return rawFail(
      `宿主版本不可解析（@deepseek-ai/dsh 与 dsh-agent-loop 均无有效 version；目标树 ${source.root}）——事件代次窗口判据 fail-closed，不默认放过`,
      'S6 事件代次判据需要宿主版本（未知版本 fail-closed，不默认放过）：先确认树布局/包清单（dsh 元包或 dsh-agent-loop 的 package.json）；查 HOST_PROVENANCE S6 与 HOST_EVENT_CONTRACT 窗口',
    )
  }
  const errorInWindow = methodInWindow(HOST_EVENT_CONTRACT.agentRequestError, version)
  const finishInWindow = methodInWindow(HOST_EVENT_CONTRACT.agentRequestFinish, version)
  let extra
  if (errorInWindow === true) {
    extra = { key: 'agentRequestError', pkg: 'dsh-agent-loop', wrap: (v) => `"${v}"` }
  } else if (finishInWindow === true) {
    extra = { key: 'agentRequestFinish', pkg: 'dsh-agent-loop', wrap: (v) => `"${v}"` }
  } else {
    return rawFail(
      `宿主版本 ${version} 不在任何事件代次窗口内（agentRequestError since=${HOST_EVENT_CONTRACT.agentRequestError.since} until=${HOST_EVENT_CONTRACT.agentRequestError.until}；agentRequestFinish since=${HOST_EVENT_CONTRACT.agentRequestFinish.since}）——fail-closed`,
      'S6 事件代次窗口未覆盖目标版本：查 HOST_EVENT_CONTRACT 与宿主 changelog（事件可能再次改名/新增代次）',
    )
  }
  rows.push(`宿主 ${version}；代次事件 ${extra.key}("${HOST_EVENTS[extra.key]}") 在窗口内`)
  for (const { key, pkg, wrap } of [...EVENT_ANCHORS, extra]) {
    const value = HOST_EVENTS[key]
    const anchor = wrap(value)
    const entry = ensurePkg(pkg)
    if (entry === null) {
      rows.push(`${key}("${value}") SKIP-UNRESOLVED(${pkg} 不可解析)`)
      continue
    }
    const hit = findAnchor(entry.sources, anchor)
    if (hit === null) {
      failed = true
      rows.push(`${key}("${value}") ✗未命中（${entry.resolved.version}）`)
    } else {
      rows.push(`${key}("${value}") → ${entry.resolved.version} ${hit.relFile}:L${hit.line}`)
    }
  }
  if (failed) {
    return rawFail(rows.join(' ; '), '事件名漂移 = 钩子永不触发的静默失效（三次事故同型）——查 HOST_PROVENANCE S6 各行 anchor 与 HOST_EVENT_CONTRACT 窗口，在目标树全文搜索旧事件名变体，必要时查宿主 changelog')
  }
  if (unresolvedPkgs.size > 0) {
    return { status: 'SKIP', skip: 'UNRESOLVED', skipReason: `${[...unresolvedPkgs].join('/')} 在目标树不可解析——可解析包的锚点全部命中，但整体判定不完整（BM-3 树布局归因）`, evidence: rows.join(' ; ') }
  }
  return RESULT_PASS(rows.join(' ; '))
}

// ── 条目 3（S10）：webServer.register 路由形状（T 级锚串）───────────────────
// 锚串出处：dsh-host-webserver lib/index.js L177-180（0.1.2-rc.1/0.1.5-rc.2 双源逐字节一致）：
//   register(route) { const table = route.kind === "exact" ? this.exact : this.prefixes;
//   if (table.has(route.path)) throw …; table.set(route.path, route); … }
const WEBSERVER_ANCHORS = ['route.kind === "exact"', 'table.set(route.path, route)', 'table.has(route.path)']

function probeWebServerRegister(source) {
  const pkg = requirePackage(source, 'dsh-host-webserver')
  if (pkg === null) return { status: 'SKIP', skip: 'UNRESOLVED', skipReason: 'dsh-host-webserver 在目标树不可解析（BM-3 树布局归因）' }
  const sources = libSources(pkg.dir)
  const rows = []
  let failed = false
  for (const anchor of WEBSERVER_ANCHORS) {
    const hit = findAnchor(sources, anchor)
    if (hit === null) { failed = true; rows.push(`✗"${anchor}"`) } else rows.push(`"${anchor}" → ${hit.relFile}:L${hit.line}`)
  }
  if (failed) {
    return rawFail(`dsh-host-webserver@${pkg.version} ${rows.join(' ; ')}`, '路由注册面漂移——查 HOST_PROVENANCE S10（register({kind:"exact",path,handler})）；注册失败虽降级（lib/index.js L1065-1069），形状断裂 = 统计/探测端点静默消失')
  }
  return RESULT_PASS(`dsh-host-webserver@${pkg.version} ${rows.join(' ; ')}`)
}

// ── 条目 4（C4）：api-remotes RPC 集 + 元数表（B 级 vm 真实工件判别）─────────
// 描述符 id 的 controller 前缀（真实 bundle 观测，HOST_PROVENANCE C4）。
// MAINT-049（0.3.0-rc.2 实证）：models 域并入 settings-controller 包——asar
// `dsh/node_modules/@deepseek-ai/dsh-api-settings-controller/lib/typert.remote-client.js`
// 以 `package:"@deepseek-ai/dsh-api-settings-controller"` 注册全部 service，
// api-remotes 描述符 `"models/catalog":{service:"modelController",invocation:{kind:"direct"},parameters:[]}`
// → 描述符 id = `@deepseek-ai/dsh-api-settings-controller#models/catalog`。
const CONTROLLER_OF = {
  settings: '@deepseek-ai/dsh-api-settings-controller',
  session: '@deepseek-ai/dsh-api-session-controller',
  models: '@deepseek-ai/dsh-api-settings-controller',
}

// ── 代次窗口判据（MAINT-049）──────────────────────────────────────────────
// HOST_REMOTE_CONTRACT.methods 的 since/until 是半开区间 [since, until)：
// since 缺省 = 基线代次即存在；until 缺省 = 至今存在；until 命中 = 该代次已移除。
// 比较器只服务宿主实际版本形态 `x.y.z(-rc.n)`（语义三元组 + 可选预发布逐段比较）；
// 实现单源在 lib/host-capabilities.js（parseHostVersion / compareHostVersions），
// 本模块仅 re-export compareVersions 供既有测试/doctor 消费。
export { compareVersions }

/**
 * 方法在给定宿主版本是否应在场：true/false；版本未知（undefined/空）= null。
 * 只描述代次窗口语义：checkArityTable 对未知版本 fail-closed throw（F6），
 * catalogBindingFor 对未知版本返回 null。
 */
export function methodInWindow(spec, version) {
  if (typeof version !== 'string' || version === '') return null
  if (typeof spec.since === 'string' && compareVersions(spec.since, version) > 0) return false
  if (typeof spec.until === 'string' && compareVersions(version, spec.until) >= 0) return false
  return true
}

/** 该代次应使用的模型目录绑定（0.3.0+ → models.catalog；≤0.2.x → session.modelCatalog）。 */
export function catalogBindingFor(version) {
  if (methodInWindow(HOST_REMOTE_CONTRACT.methods['models.catalog'], version) === true) return 'models.catalog'
  if (methodInWindow(HOST_REMOTE_CONTRACT.methods['session.modelCatalog'], version) === true) return 'session.modelCatalog'
  return null
}
// MAINT-035（判据反转——与解耦哲学一致）：**我们消费的方法集 ⊆ 宿主方法集**
//（逐方法元数断言，HOST_REMOTE_CONTRACT.methods 为消费清单）；宿主额外方法
//（openSettingsDocument/open 等）INFO 报告进证据，不算 FAIL——消除「宿主侧
// 新增/收敛方法即误报」的脆弱性（0.2.0 移除 openAgentPresetDirectory 双方法，
// 旧超集断言必误报）。

export function descriptorIdOf(methodKey) {
  const [domain, method] = methodKey.split('.')
  return `${CONTROLLER_OF[domain]}#${domain}/${method}`
}

/** vm 加载真实 dsh-api-remotes bundle → 真实 apply() → 捕获全部 contribution（MAINT-025 Half A 泛化）。 */
export async function loadApiRemotesContributions(pkgDir) {
  const clientFile = join(pkgDir, 'lib', 'client.js')
  let loaded = null
  const sandbox = { window: { __ModuleLoader__: { load(def) { loaded = def } } } }
  vm.runInNewContext(readFileSync(clientFile, 'utf8'), sandbox, { filename: clientFile })
  if (!loaded || loaded.id !== '@deepseek-ai/dsh-api-remotes') throw new Error(`api-remotes bundle 未能经 __ModuleLoader__ 契约捕获（C1 形态断裂）：${clientFile}`)
  // MAINT-037（dsh 0.2.1-rc.2）：宿主 api-remotes client bundle 起以外部 require
  // 消费 zod（0.2.0 及更早为零外部 require；宿主平坦树 zod@4.6.7 实证在位，
  // devDeps 基线同步增锁）。按名解析**真实** zod（createRequire(pkgDir)——
  // 活树走宿主平坦树 / 基线走本仓 node_modules，工件源同 doctor 双源语义），
  // 保持对未知模块的严格拒绝（真出现下一个新外部依赖时探针仍会 fail-loud）。
  const pkgRequire = createRequire(join(pkgDir, 'package.json'))
  const exports = loaded.factory((name) => {
    if (name === 'zod') return pkgRequire('zod')
    throw new Error('host api-remotes bundle required unexpected module: ' + name)
  })
  const contributions = []
  const disposer = await exports.apply({
    remote: { $mount: async (contribution) => { contributions.push(contribution); return async () => {} } },
  })
  return { contributions, disposer }
}

export function descriptorOf(contributions, id) {
  for (const contribution of contributions) {
    for (const descriptor of contribution.descriptors ?? []) {
      if (descriptor.id === id) return descriptor
    }
  }
  return null
}

/**
 * 元数表判据（判据唯一实现点——测试与 doctor 共用）：真实描述符参数表 ===
 * HOST_REMOTE_CONTRACT.methods（参数名逐位 + arity + 第三参 acceptsUndefined +
 * cancellation===undefined——四要素双源实证 0.1.2-rc.1/0.1.5-rc.2 一致）。
 * MAINT-049 代次化：options.version **必填**（形如 x.y.z(-rc.n)；缺省或不可
 * 解析即 throw）——版本未知时「缺席不 FAIL」是 fail-open，复审变异测试证明
 * 该默认分支无判别性，故取消降级语义。窗口内缺席 = FAIL；代次外缺席 = 跳过行。
 * 返回 {ok, rows}；rows 人机共读。
 */
export function checkArityTable(contributions, options = {}) {
  const version = options.version
  if (typeof version !== 'string' || version === '' || parseVersion(version) === null) {
    throw new Error(`checkArityTable: options.version 必填且须形如 x.y.z(-rc.n)（实得 ${JSON.stringify(version)}）——代次窗口判据 [since, until) 不接受未知版本；未知版本的「缺席不 FAIL」会让看护 fail-open（MAINT-049 R2 复审 F6）`)
  }
  const rows = []
  for (const [key, spec] of Object.entries(HOST_REMOTE_CONTRACT.methods)) {
    const id = descriptorIdOf(key)
    const descriptor = descriptorOf(contributions, id)
    if (descriptor === null) {
      const required = methodInWindow(spec, version)
      if (required === false) {
        rows.push(`${key} ~代次外跳过（since=${spec.since ?? '基线'} until=${spec.until ?? '—'}；目标 ${version}）`)
        continue
      }
      rows.push(`${key} ✗描述符缺席（${id}）`)
      return { ok: false, rows }
    }
    // 跨 realm：descriptor 产自 vm realm——参数名经 Array.from 拷回本地再比（先例注释）。
    const names = Array.from(descriptor.parameters.map((p) => p.name))
    const matchName = names.length === spec.params.length && names.every((n, i) => n === spec.params[i])
    const third = spec.thirdParamAcceptsUndefined === true
      ? descriptor.parameters[spec.params.length - 1]?.acceptsUndefined === true
      : true
    if (!matchName || descriptor.parameters.length !== spec.arity || !third || descriptor.cancellation !== undefined) {
      rows.push(`${key} ✗实得 arity=${descriptor.parameters.length} params=[${names.join(',')}] 第三参 acceptsUndefined=${String(descriptor.parameters[spec.params.length - 1]?.acceptsUndefined)} cancellation=${String(descriptor.cancellation)}（期望 ${spec.arity} 参 [${spec.params.join(',')}]）`)
      return { ok: false, rows }
    }
    rows.push(`${key}(${spec.params.join(',')}) ✓`)
  }
  return { ok: true, rows }
}

async function probeApiRemotesRpc(source) {
  const pkg = requirePackage(source, 'dsh-api-remotes')
  if (pkg === null) return { status: 'SKIP', skip: 'UNRESOLVED', skipReason: 'dsh-api-remotes 在目标树不可解析（BM-3 树布局归因）' }
  let loaded
  try {
    loaded = await loadApiRemotesContributions(pkg.dir)
  } catch (error) {
    return rawFail(`dsh-api-remotes@${pkg.version} bundle 加载/apply 失败：${error?.message ?? error}`, 'C1/C4 形态断裂——查 HOST_PROVENANCE C1（makeRequire/loader 契约）与 C4（描述符面）')
  }
  const { contributions, disposer } = loaded
  try {
    const settingsIds = new Set()
    for (const c of contributions) {
      for (const d of c.descriptors ?? []) {
        if (d.id?.startsWith(`${CONTROLLER_OF.settings}#settings/`)) settingsIds.add(d.id.slice(`${CONTROLLER_OF.settings}#settings/`.length))
      }
    }
    // 子集判据（MAINT-035 反转）：我们消费的 settings 域方法必须在场——缺任一
    // 即 FAIL（适配层/服务端尚存消费的静默断裂）；宿主额外方法仅 INFO 报告。
    const consumed = Object.keys(HOST_REMOTE_CONTRACT.methods)
      .filter((key) => key.startsWith('settings.'))
      .map((key) => key.slice('settings.'.length))
    const missingConsumed = consumed.filter((m) => !settingsIds.has(m))
    if (missingConsumed.length > 0) {
      return rawFail(`dsh-api-remotes@${pkg.version} settings 域缺本插件消费的方法 {${missingConsumed.join(', ')}}（实得 {${[...settingsIds].sort().join(', ')}}；contributions=${contributions.length}）`, 'C4 消费面断裂——查 HOST_REMOTE_CONTRACT.methods 与 client.js 镜像段（同一变更单元），复核适配层消费面')
    }
    const presentBindings = ['models.catalog', 'session.modelCatalog']
      .filter((key) => descriptorOf(contributions, descriptorIdOf(key)) !== null)
    if (presentBindings.length === 0) {
      return rawFail(`dsh-api-remotes@${pkg.version} 模型目录双绑定缺席：models.catalog 与 session.modelCatalog 描述符均不在场（contributions=${contributions.length}）`, 'C4/C8 模型目录断点——0.3.0+ 必须提供 models/catalog（dsh-api-settings-controller），≤0.2.x 必须提供 session/modelCatalog；查 HOST_PROVENANCE C8 与客户端 hostApiFace 回退链')
    }
    const expectedBinding = catalogBindingFor(pkg.version)
    // 判据分工（MAINT-049 裁决 #3/#4）：双绑定任一在场即通过本行（过渡期宿主可
    // 并存）；「该代次期望的绑定缺席」由 checkArityTable 的代次窗口判 FAIL
    //（0.3.0 缺 models.catalog / 0.2.x 缺 session.modelCatalog），不在此重复。
    const hitBinding = expectedBinding !== null && presentBindings.includes(expectedBinding) ? expectedBinding : presentBindings[0]
    const arity = checkArityTable(contributions, { version: pkg.version })
    if (!arity.ok) {
      return rawFail(`dsh-api-remotes@${pkg.version} 元数表失配：${arity.rows.join(' ; ')}（contributions=${contributions.length}）`, 'MAINT-025 同型：宿主网关在 RPC 前严格元数守卫——元数断裂 = 「保存失败」确定性 throw。复核 HOST_REMOTE_CONTRACT.methods 与 client.js 镜像段（同一变更单元）')
    }
    // contributions 计数为证据非断言（0.1.2-rc.1=12 / 0.1.5-rc.2=15 / 0.2.0-rc.2=25
    // ——宿主演进正常增量；判别锚是消费方法集+元数表。地板 12 = RCA §3 Half A
    // 实测基线，防 contribution 大面积丢失）。
    if (contributions.length < 12) {
      return rawFail(`contributions=${contributions.length} < 12（RCA §3 Half A 实测基线地板）`, 'apply() 挂载面大面积丢失——查 bundle 形态（HOST_PROVENANCE C1）')
    }
    const hostExtra = [...settingsIds].filter((m) => !consumed.includes(m)).sort()
    const skipped = arity.rows.filter((row) => row.includes('~代次外')).length
    return RESULT_PASS(`dsh-api-remotes@${pkg.version} contributions=${contributions.length}；消费方法集 ⊆ settings 域 {${consumed.join(',')}}（逐方法元数 ✓）；宿主额外方法（INFO 不判 FAIL）：{${hostExtra.join(', ') || '（无）'}}；模型目录绑定命中 ${hitBinding}（代次 ${expectedBinding ?? '未知'}${presentBindings.length > 1 ? '；双绑定并存=过渡期' : ''}${expectedBinding !== null && hitBinding !== expectedBinding ? `；⚠ 代次期望 ${expectedBinding} 缺席，元数表将判 FAIL` : ''}）✓；代次外方法 ${skipped} 条跳过`)
  } finally {
    await disposer()
  }
}

// ── 条目 5（S9）：dsh-llm effort 校验结构（T 级锚串）────────────────────────
// 锚串出处：dsh-llm lib/index.js resolveCallWithInfo 校验段（0.1.2-rc.1 L1561-1590 /
// 0.1.5-rc.2 L2111-2127——临时声明机制的存在前提，MAINT-014/017 事故关联触点）。
const LLM_EFFORT_ANCHORS = ['resolveCallWithInfo(config, info) {', 'UNSUPPORTED_REASONING_EFFORT', 'reasoning.efforts.some(']

function probeLlmEffortValidation(source) {
  const pkg = requirePackage(source, 'dsh-llm')
  if (pkg === null) return { status: 'SKIP', skip: 'UNRESOLVED', skipReason: 'dsh-llm 在目标树不可解析（BM-3 树布局归因）' }
  const sources = libSources(pkg.dir)
  const rows = []
  let failed = false
  for (const anchor of LLM_EFFORT_ANCHORS) {
    const hit = findAnchor(sources, anchor)
    if (hit === null) { failed = true; rows.push(`✗"${anchor}"`) } else rows.push(`"${anchor}" → ${hit.relFile}:L${hit.line}`)
  }
  if (failed) return rawFail(`dsh-llm@${pkg.version} ${rows.join(' ; ')}`, 'S9 校验结构漂移 = 临时声明探测机制失效（表现为探测全 blocked，半显式）——查 HOST_PROVENANCE S9（resolveCallWithInfo effort 校验段）')
  return RESULT_PASS(`dsh-llm@${pkg.version} ${rows.join(' ; ')}`)
}

// ── 条目 6（S8）：agent/request effort 通道语义（T 级；MAINT-042 双代判别）────
// 锚串出处：dsh-agent-loop lib/index.js（0.4.0-rc.1 起 payload schema 迁至
// dsh-agent lib/index.js selectionSchema L136）。语义判别器 = 守卫锚串在场与否：
//  · legacy 代（≤0.2.1-rc.2）：瀑布消费 payload.reasoningEffort（注入点锚
//    `: { reasoningEffort },`，0.1.5-rc.2 L1136-1140）——本插件 legacy 注入路径前提；
//  · native 代（0.2.2-rc.1+）：preStep 固化选择后瀑布只做等值守卫（0.2.2-rc.1
//    L1000-1001 / 0.4.0-rc.1 L1031-1032 `use agent.model.select() before step
//    preparation`），注入即 throw——本插件必须走 agent.model.select() 原生面
//    （lib/agent-selection.js，MAINT-042）。
// payload schema 锚（两代都在，位置代次化）：
//  · 旧代：dsh-agent-loop `reasoningEffort: z.string().min(1)`（0.1.5-rc.2 L1497 /
//    0.2.2-rc.1 L1315）；
//  · 0.4.0-rc.1+：dsh-agent `reasoningEffort: z.string().min(1).transform(brandString).exactOptional()`
//    （dsh-agent 运行时入口 lib/index.js L136；loop 不再持有 schema）。dsh-agent 的
//    锚只认 lib/index.js——lib/types/*.js 的类型声明副本不算（复审 F1）。
// schema 两处都没有 = payload 字段漂移；守卫与注入点双缺席 = 未知代次（双路径
// 适用性都无法证明）→ FAIL/DRIFT。
const AGENT_EFFORT_ANCHORS = {
  payloadField: 'reasoningEffort: z.string().min(1)',
  agentPayloadField: 'reasoningEffort: z.string().min(1).transform(brandString).exactOptional()',
  legacyInjection: ': { reasoningEffort },',
  nativeGuard: 'use agent.model.select() before step preparation',
}

function probeAgentRequestEffortField(source) {
  const pkg = requirePackage(source, 'dsh-agent-loop')
  if (pkg === null) return { status: 'SKIP', skip: 'UNRESOLVED', skipReason: 'dsh-agent-loop 在目标树不可解析（BM-3 树布局归因）' }
  const sources = libSources(pkg.dir)
  // schema 锚：旧锚在 loop 命中 OR 新锚在 dsh-agent 命中（dsh-agent 是可选包——
  // baseline 树没有它，必须用 resolvePackage 而非 requirePackage，否则锁版基线 throw）。
  const rows = []
  let schema = null
  const loopField = findAnchor(sources, AGENT_EFFORT_ANCHORS.payloadField)
  if (loopField !== null) {
    schema = { anchor: AGENT_EFFORT_ANCHORS.payloadField, where: `dsh-agent-loop@${pkg.version}`, ...loopField }
  } else {
    const agentPkg = resolvePackage(source, 'dsh-agent')
    if (agentPkg !== null) {
      const agentField = findAnchor(runtimeEntrySources(agentPkg.dir), AGENT_EFFORT_ANCHORS.agentPayloadField)
      if (agentField !== null) {
        schema = { anchor: AGENT_EFFORT_ANCHORS.agentPayloadField, where: `dsh-agent@${agentPkg.version}`, ...agentField }
      }
    }
  }
  if (schema === null) {
    const agentPkg = resolvePackage(source, 'dsh-agent')
    return rawFail(
      `dsh-agent-loop@${pkg.version} ✗"${AGENT_EFFORT_ANCHORS.payloadField}"；dsh-agent${agentPkg === null ? ' 在目标树不可解析（新锚无从校验）' : `@${agentPkg.version} ✗"${AGENT_EFFORT_ANCHORS.agentPayloadField}"`}`,
      'S8 payload 字段漂移 = 任何代次下 effort 通道都不可用（致命类）——查 HOST_PROVENANCE S8（旧锚 loop / 新锚 dsh-agent 两处）',
    )
  }
  rows.push(`payload schema "${schema.anchor}" → ${schema.where} ${schema.relFile}:L${schema.line}`)
  const guard = findAnchor(sources, AGENT_EFFORT_ANCHORS.nativeGuard)
  if (guard !== null) {
    rows.push(`native 代（守卫 → dsh-agent-loop@${pkg.version} ${guard.relFile}:L${guard.line}）`)
    return RESULT_PASS(`dsh-agent-loop@${pkg.version} ${rows.join(' ; ')}——瀑布只校验不改写，插件必须走 agent.model.select() 原生面（MAINT-042）`)
  }
  const legacy = findAnchor(sources, AGENT_EFFORT_ANCHORS.legacyInjection)
  if (legacy !== null) {
    rows.push(`legacy 代（注入点 ": { reasoningEffort }," → dsh-agent-loop@${pkg.version} ${legacy.relFile}:L${legacy.line}）`)
    return RESULT_PASS(`dsh-agent-loop@${pkg.version} ${rows.join(' ; ')}——瀑布仍消费注入，legacy agent/request 路径有效`)
  }
  return rawFail(`dsh-agent-loop@${pkg.version} ${rows.join(' ; ')} ; ✗守卫锚与注入点锚均缺席`, 'S8 通道语义未知代次 = legacy 注入与 native select 双路径的适用性都无法证明——查 HOST_PROVENANCE S8/S12，人工复核目标版本变更')
}

// ── 条目 12（S12）：原生 effort 选择面（T 级；MAINT-042 / MAINT-051）────────
// 守护对象 = lib/agent-selection.js 依赖的形状（代次化）：
//  ① agent/status 事件存在（两代都在：0.2.1-rc.2 L798 / 0.4.0-rc.1 L597）——
//     status(running) 是 select 的合法窗口；
//  ② native 代选择面：
//     · 旧形状（0.2.2-rc.1 ~ 0.3.x）：dsh-agent-loop 内 agent.model.select(selection)；
//     · 0.4.0-rc.1+：AgentModel 本体在 dsh-agent 运行时入口 lib/index.js
//       （var AgentModel = class，select(selection) 同步 session.append("model/selection")）
//       ——loop 不再有 agent.model.select(selection) 调用；三锚必须在 lib/index.js
//       同文件共同命中才算成立（lib/types/*.js 副本不算，复审 F1）；
//  ③ native 代时序：agent/status 发射行号早于 this.model.current() 捕获行号
//     （同步 status 监听器合法 select 的前提；倒置 = status 路径失效 → drift）。
// legacy 代（0.2.1-rc.2）：loop 无 select、无 AgentModel，且注入点锚命中 →
// PASS legacy（仅依赖 ①）。dsh-agent 是可选包（baseline 没有），用 resolvePackage。
const NATIVE_SELECTION_ANCHORS = {
  statusEvent: '"agent/status"',
  capture: 'this.model.current()',
  select: 'agent.model.select(selection)',
  agentModelClass: 'var AgentModel = class',
  agentSelect: 'select(selection)',
  agentSelectionAppend: 'session.append("model/selection"',
}

function probeAgentNativeSelection(source) {
  const pkg = requirePackage(source, 'dsh-agent-loop')
  if (pkg === null) return { status: 'SKIP', skip: 'UNRESOLVED', skipReason: 'dsh-agent-loop 在目标树不可解析（BM-3 树布局归因）' }
  const sources = libSources(pkg.dir)
  const status = findAnchor(sources, NATIVE_SELECTION_ANCHORS.statusEvent)
  if (status === null) {
    return rawFail(`dsh-agent-loop@${pkg.version} ✗${NATIVE_SELECTION_ANCHORS.statusEvent}`, 'S12 agent/status 事件缺席 = status(running) select 窗口不存在（两代都该在）——MAINT-042 原生与 legacy 双路径同时失去触发时机')
  }
  const rows = [`${NATIVE_SELECTION_ANCHORS.statusEvent} → dsh-agent-loop@${pkg.version} ${status.relFile}:L${status.line}`]
  // ② 选择面形状：旧 loop select 优先（0.2.2/0.3 旧形状）；否则 legacy 注入点
  //（0.2.1 仅此路径，dsh-agent 是否存在都不影响）；否则新代 dsh-agent AgentModel。
  let selectShape = null
  const nativeInLoop = findAnchor(sources, NATIVE_SELECTION_ANCHORS.select)
  if (nativeInLoop !== null) {
    selectShape = 'loop'
    rows.push(`"${NATIVE_SELECTION_ANCHORS.select}" → dsh-agent-loop@${pkg.version} ${nativeInLoop.relFile}:L${nativeInLoop.line}`)
  } else {
    const legacy = findAnchor(sources, AGENT_EFFORT_ANCHORS.legacyInjection)
    if (legacy !== null) {
      rows.push(`legacy 代（注入点 ": { reasoningEffort }," → dsh-agent-loop@${pkg.version} ${legacy.relFile}:L${legacy.line}）`)
      return RESULT_PASS(`dsh-agent-loop@${pkg.version} ${rows.join(' ; ')}——legacy 代（无 AgentModel 面），仅依赖 ①（事件锚）`)
    }
    const agentPkg = resolvePackage(source, 'dsh-agent')
    if (agentPkg === null) {
      rows.push(`dsh-agent 在目标树不可解析；dsh-agent-loop 无 "${NATIVE_SELECTION_ANCHORS.select}"——选择面不可判别`)
    } else {
      const agentSources = runtimeEntrySources(agentPkg.dir)
      const classHit = findAnchor(agentSources, NATIVE_SELECTION_ANCHORS.agentModelClass)
      const selectHit = findAnchor(agentSources, NATIVE_SELECTION_ANCHORS.agentSelect)
      const appendHit = findAnchor(agentSources, NATIVE_SELECTION_ANCHORS.agentSelectionAppend)
      if (classHit !== null && selectHit !== null && appendHit !== null) {
        selectShape = 'agent'
        rows.push(`"${NATIVE_SELECTION_ANCHORS.agentModelClass}" → dsh-agent@${agentPkg.version} ${classHit.relFile}:L${classHit.line}`)
        rows.push(`"${NATIVE_SELECTION_ANCHORS.agentSelect}" → dsh-agent@${agentPkg.version} ${selectHit.relFile}:L${selectHit.line}`)
        rows.push(`"${NATIVE_SELECTION_ANCHORS.agentSelectionAppend}" → dsh-agent@${agentPkg.version} ${appendHit.relFile}:L${appendHit.line}`)
      } else {
        const missing = [
          classHit === null ? NATIVE_SELECTION_ANCHORS.agentModelClass : null,
          selectHit === null ? NATIVE_SELECTION_ANCHORS.agentSelect : null,
          appendHit === null ? NATIVE_SELECTION_ANCHORS.agentSelectionAppend : null,
        ].filter((anchor) => anchor !== null)
        rows.push(`dsh-agent@${agentPkg.version} AgentModel 锚缺失：${missing.map((anchor) => `✗"${anchor}"`).join(' / ')}`)
      }
    }
  }
  if (selectShape === null) {
    return rawFail(`dsh-agent-loop@${pkg.version} ${rows.join(' ; ')} ; ✗"${NATIVE_SELECTION_ANCHORS.select}"、dsh-agent AgentModel 锚均不成立，且 legacy 注入点锚亦缺席`, 'S12 选择面缺席且 legacy 注入点也不在——两代形状都不匹配，人工复核 HOST_PROVENANCE S12（旧代 loop select / 新代 dsh-agent AgentModel）')
  }
  const capture = findAnchor(sources, NATIVE_SELECTION_ANCHORS.capture)
  if (capture === null) {
    return rawFail(`dsh-agent-loop@${pkg.version} ${rows.join(' ; ')} ; ✗"${NATIVE_SELECTION_ANCHORS.capture}"`, 'S12 preStep 选择捕获锚缺席——native 面形状与实证不符，人工复核 HOST_PROVENANCE S12')
  }
  rows.push(`"${NATIVE_SELECTION_ANCHORS.capture}" → dsh-agent-loop@${pkg.version} ${capture.relFile}:L${capture.line}`)
  // 时序校验是启发式绊线（DRIFT 级人工复核入口），非严格执行证明：仅当两锚
  // 同文件时行号才可比——跨文件重构时显式说明校验失效（不静默放过），同文件
  // 方法定义顺序重排可能假 FAIL，均交由 doctor 的 DRIFT 复核 SOP 处置。
  if (capture.relFile !== status.relFile) {
    rows.push(`时序校验失效（两锚跨文件：${status.relFile} vs ${capture.relFile}）——需人工确认 status 发射仍早于捕获`)
    return RESULT_PASS(`dsh-agent-loop@${pkg.version} ${rows.join(' ; ')}——native 代锚点齐全（时序待人工复核）`)
  }
  if (capture.line < status.line) {
    return rawFail(`dsh-agent-loop@${pkg.version} ${rows.join(' ; ')} ; 时序倒置（status L${status.line} 晚于捕获 L${capture.line}）`, 'S12 status(running) 晚于 model.current() 捕获 = 同步 select 窗口关闭——lib/agent-selection.js 的 status 路径失效，需改挂更早事件（agent/created 或 setup）')
  }
  const shapeLabel = selectShape === 'loop' ? 'native 代（loop select）' : 'native 代（dsh-agent AgentModel）'
  return RESULT_PASS(`dsh-agent-loop@${pkg.version} ${rows.join(' ; ')}——${shapeLabel}：status 发射早于选择捕获，select 窗口成立`)
}

// ── 条目 7（S1）：schemastery 使用面（B 级 import 探测）─────────────────────
const SCHEMASMASTERY_FACE = ['object', 'union', 'dict', 'boolean', 'const', 'string', 'array']

async function probeSchemastery(source) {
  const pkg = requirePackage(source, 'schemastery')
  if (pkg === null) return { status: 'SKIP', skip: 'UNRESOLVED', skipReason: 'schemastery 在目标树不可解析（BM-3 树布局归因）' }
  let mod
  try {
    mod = await import(pathToFileURL(join(pkg.dir, 'lib', 'index.mjs')).href)
  } catch (error) {
    return rawFail(`schemastery@${pkg.version} 动态 import 失败：${error?.message ?? error}`, 'S1 致命类：默认导出缺席 = 模块加载期 SyntaxError = 整机启动失败（MAINT-021 同型）')
  }
  const z = mod.default
  if (typeof z !== 'function') return rawFail(`schemastery@${pkg.version} default export typeof=${typeof z}（须为 function）`, 'S1 默认导出面断裂——MAINT-021 同型致命')
  const missing = SCHEMASMASTERY_FACE.filter((k) => typeof z[k] !== 'function')
  if (missing.length > 0) return rawFail(`schemastery@${pkg.version} 使用面缺 {${missing.join(', ')}}`, 'S1 使用面（z.object/union/…）收窄——D3：schemastery 直连不入契约表，本探针为其唯一守护；查 lib/index.js 30+ 消费点受影响面')
  return RESULT_PASS(`schemastery@${pkg.version} default=function；{${SCHEMASMASTERY_FACE.join(',')}} 全为 function`)
}

// ── 条目 8（C1）：客户端 bundle 形态自检（自有工件，T 级）──────────────────
export function clientRequireSet(sourceText) {
  return [...new Set([...sourceText.matchAll(/\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/g)].map((m) => m[2]))].sort()
}

function probeClientBundleForm() {
  const source = readFileSync(join(repoRoot, 'lib', 'client.js'), 'utf8')
  const required = clientRequireSet(source)
  if (required.length !== 1 || required[0] !== 'react') {
    return rawFail(`require 调用集合 = [${required.join(', ')}]（期望恰 ['react']）`, 'C1 形态破裂：makeRequire 解析域仅平台 seed 词（dsh-client-modules L300-310）——require 未知名 = materialize 期 throw = 页面死')
  }
  if (!source.includes('SINGLE-SOURCE-MIRROR')) {
    return rawFail('client.js 缺 SINGLE-SOURCE-MIRROR 标记段', 'BM-4 机器可检标记锚被删——镜像段纪律（与 host-compat.js 同 commit）失去锚定点')
  }
  return RESULT_PASS('require 集 === ["react"]；SINGLE-SOURCE-MIRROR 标记在位')
}

// ── 条目 9（C2/C4）：镜像单源一致性（自有工件 ×2，B 级）────────────────────
/**
 * 经 __ModuleLoader__ 契约加载真实 client.js 并捕获工厂（C1 隐式守护——形态破裂即抛）。
 */
export function loadClientFactory() {
  let loaded = null
  const sandbox = { window: { __ModuleLoader__: { load(def) { loaded = def } } } }
  vm.runInNewContext(readFileSync(join(repoRoot, 'lib', 'client.js'), 'utf8'), sandbox, { filename: 'lib/client.js' })
  if (loaded === null || loaded.id !== 'dsh-reasoning-level') throw new Error('client.js 未能经 __ModuleLoader__ 契约捕获（C1 形态断裂）')
  return loaded
}

/**
 * 从 client.js 工厂源码提取镜像段对象字面量并在 vm 求值（提取器唯一实现点——
 * host-compat-single-source 测试与本探针共用，判据零分叉）。提取源是
 * loaded.factory.toString()——镜像段若被挪出工厂体即找不到声明而红。
 */
export function extractMirrorLiteral(factorySource) {
  const markerIndex = factorySource.indexOf('SINGLE-SOURCE-MIRROR')
  if (markerIndex === -1) throw new Error('工厂内必须存在 SINGLE-SOURCE-MIRROR 标记段（BM-4 机器可检标记锚）')
  const declIndex = factorySource.indexOf('const HOST_REMOTE_CONTRACT', markerIndex)
  if (declIndex === -1) throw new Error('标记段之后必须存在 const HOST_REMOTE_CONTRACT 声明（镜像段形态：标记 + 数据字面量）')
  const openIndex = factorySource.indexOf('{', declIndex)
  const closeIndex = matchBrace(factorySource, openIndex)
  if (closeIndex === -1) throw new Error('HOST_REMOTE_CONTRACT 对象字面量未闭合（字符串感知括号扫描到工厂源码尾）')
  const literal = factorySource.slice(openIndex, closeIndex + 1)
  return vm.runInNewContext('(' + literal + ')', {}, { filename: 'client-mirror.extract' })
}

/**
 * 镜像判等（判据唯一实现点）：两侧 JSON 归一化（跨 realm 原型域规避——先例：
 * client-host-face-compat mutate ops 断言注释）后 **deepStrictEqual**（R-2 收紧：
 * 防跨型巧合如 arity 1 vs '1'）。HOST_REMOTE_CONTRACT 纯数据，归一化无损。
 * 失配时逐字段定位首个分歧（人机共读 WHY）。
 */
export function mirrorMatches(mirror, contract) {
  const left = JSON.parse(JSON.stringify(mirror))
  const right = JSON.parse(JSON.stringify(contract))
  try {
    assert.deepStrictEqual(left, right)
    return { ok: true, why: `逐字段一致（域：{${Object.keys(right).sort().join(', ')}}）` }
  } catch {
    const keys = new Set([...Object.keys(left), ...Object.keys(right)])
    for (const key of keys) {
      const l = JSON.stringify(left[key])
      const r = JSON.stringify(right[key])
      if (l !== r || !(key in left) || !(key in right)) {
        return { ok: false, why: `字段 "${key}" 失配：client 镜像 ${l ?? '(缺席)'} vs host-compat ${r ?? '(缺席)'}` }
      }
    }
    return { ok: false, why: 'deepStrictEqual 失败但逐字段 stringify 未定位到分歧（嵌套差异）' }
  }
}

function probeMirrorSingleSource() {
  try {
    const loaded = loadClientFactory()
    const mirror = extractMirrorLiteral(loaded.factory.toString())
    const verdict = mirrorMatches(mirror, HOST_REMOTE_CONTRACT)
    if (!verdict.ok) {
      return rawFail(verdict.why, 'BM-4 单源锚定断裂：dsh 升级适配必须 host-compat.js + client.js 镜像段同一变更单元同步修改（设计 §3.3 / 编程要求 4）')
    }
    return RESULT_PASS(verdict.why)
  } catch (error) {
    return rawFail(`镜像段提取失败：${error?.message ?? error}`, 'client.js 工厂内镜像段形态破裂（标记/声明/闭合三锚之一）——BM-4')
  }
}

// ── 条目 10（C6）：dsh.client.inject 声明存在性（T 级）─────────────────────
// 白名单基线（清理后三名，MAINT-029 commit 910baed）。FEAT-006（2026-11-07）：
// ui-settings / locale 已入 devDeps 锁（0.2.1-rc.2，与基线锁版策略一致）——
// 基线分支从「白名单比对降级」升级为白名单 + 逐名真实解析（锁版树内死声明即 FAIL）。
const INJECT_WHITELIST_BASELINE = ['@deepseek-ai/dsh-client-ui-settings', '@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-api-remotes']
// T-F2 归因分叉依据：电池其余宿主树探针依赖的 co-tree 包清单——普遍不可解析
// （全部缺席）⇒ 目标树是残树/布局漂移，而非死声明（BM-3 同款宽容归因）。
const CO_TREE_HOST_PACKAGES = ['dsh-settings', 'dsh-agent-loop', 'dsh-llm', 'dsh-host-webserver', 'dsh-api-remotes']

function probeClientInjectDeclaration(source) {
  const declared = declaredClientInject()
  if (declared.length === 0) return rawFail('package.json dsh.client.inject 声明缺席', 'C6：runner 激活门控失去等待面——查 package.json dsh.client.inject')
  if (source.kind === 'baseline') {
    const actual = [...declared].sort()
    const expected = [...INJECT_WHITELIST_BASELINE].sort()
    if (actual.join('|') !== expected.join('|')) {
      return rawFail(`白名单比对失配：声明 [${actual.join(', ')}] vs 清理后三名基线 [${expected.join(', ')}]`, 'C6 死声明再引入（MAINT-029 同型）或名单漂移——arriveGraphRow 对未知名静默跳过（L265-268），宿主未来收紧严格校验即激活失败；同步更新白名单与 HOST_PROVENANCE C6')
    }
    const missing = []
    for (const declaredName of declared) {
      if (resolvePackage(source, declaredName) === null) missing.push(declaredName)
    }
    if (missing.length > 0) {
      return rawFail(`基线树内声明包不可解析：${missing.join(', ')}`, 'C6 声明未锁 devDeps（锁版基线树内必须可解析——FEAT-006 起判 FAIL）——处置：npm install --save-dev --legacy-peer-deps 补锁')
    }
    return RESULT_PASS(`白名单比对 === 清理后三名基线 [${expected.join(', ')}]；三名在锁版基线树全部可解析`)
  }
  const rows = []
  let failed = false
  for (const declaredName of declared) {
    const resolved = resolvePackage(source, declaredName)
    if (resolved === null) { failed = true; rows.push(`${declaredName} ✗目标树不可解析`) } else rows.push(`${declaredName}@${resolved.version} ✓`)
  }
  if (failed) {
    // T-F2：同树其他宿主包普遍不可解析（co-tree 全缺席）时，「声明的包不可解析」
    // 是树布局问题——按 UNRESOLVED 归因，不恒归 DRIFT「死声明」误导排查方向。
    const coTreeResolved = CO_TREE_HOST_PACKAGES.filter((name) => resolvePackage(source, name) !== null).length
    if (coTreeResolved === 0) {
      return {
        status: 'SKIP', skip: 'UNRESOLVED',
        skipReason: `声明的包在目标树不可解析，且同树其他宿主包（${CO_TREE_HOST_PACKAGES.join('/')}）亦全部不可解析——树布局问题（BM-3/T-F2），不做死声明判断`,
        evidence: rows.join(' ; '),
        hint: '先确认树布局（--tree 指向含 @deepseek-ai/ 的 node_modules）——布局修复后死声明判定才有意义',
      }
    }
    return rawFail(rows.join(' ; '), 'C6：声明的包在活树不存在 = 死声明（今日静默跳过，宿主收紧即致命）——查 HOST_PROVENANCE C6 与 package.json dsh.client.inject')
  }
  return RESULT_PASS(`逐声明名在活树可解析：${rows.join(' ; ')}`)
}

// ── 条目 11（C3）：适配层 fail-loud 语义回归（自有工件，B 级驱动）───────────
// 判据唯一实现点：命名空间剥离 → Promise 拒绝携带结构化原因（可归属本插件 +
// 指明宿主命名空间缺失），禁止裸 "Cannot read properties of undefined"。
// client-host-face-compat 的页面级 fail-loud 用例消费同一判据（FACE_ERROR_PATTERNS）。
export const FACE_ERROR_PATTERNS = [/dsh-reasoning-level/, /remote\.settings|宿主|命名空间|不兼容/]

export function isStructuredFaceError(error) {
  const message = error instanceof Error ? error.message : String(error)
  return FACE_ERROR_PATTERNS.every((pattern) => pattern.test(message))
}

async function probeFailLoud() {
  try {
    const loaded = loadClientFactory()
    const react = { createElement: (tag, props) => ({ tag, props: props ?? {} }) }
    const client = loaded.factory((name) => {
      if (name === 'react') return react
      throw new Error('client required unexpected module: ' + name)
    })
    const registered = []
    client.apply({
      // remote.* 全剥离（模拟宿主版本不兼容：命名空间未挂载）——桩仅驱动被测物，
      // 被测物（适配层 fail-loud）是真实 client.js 工件。
      get: (name) => (name === 'locale' ? { getSnapshot: () => ({ active: 'zh' }) } : undefined),
      slots: {
        inject: (_slot, provider) => provider(),
        register: (meta, render) => { registered.push({ meta, render }); return () => {} },
      },
    })
    if (registered.length !== 1) return rawFail(`apply 注册 settings.section 数=${registered.length}（期望 1）`, 'C3：注册面断裂——适配层惰性解析前提失守')
    const api = registered[0].render({}).props.api
    if (!api?.settings) return rawFail('渲染 props 未携带适配层 api', 'C3：适配层出口断裂')
    const error = await api.settings.describe({}).then(() => null, (e) => e)
    if (error === null) return rawFail('命名空间缺失时 describe 未拒绝（假绿不可能——本探针驱动真实 client.js 工件）', 'C3：fail-loud 语义回归——剥离 remote.* 后必须结构化拒绝（MAINT-022 P8）')
    if (!isStructuredFaceError(error)) {
      return rawFail(`拒绝错误非结构化：${String(error?.message ?? error).slice(0, 160)}`, 'C3：须可归属本插件并指明宿主命名空间缺失（禁止裸 TypeError 击穿面板）')
    }
    return RESULT_PASS(`remote.* 剥离 → describe 结构化拒绝：${String(error.message).slice(0, 80)}…`)
  } catch (error) {
    return rawFail(`fail-loud 探针驱动失败：${error?.message ?? error}`, 'C3 驱动面自身断裂——查 client.js 加载契约')
  }
}

// ── 条目 13（S13）：加载器解析接缝（T 级；FEAT-008）─────────────────────────
// 守护对象 = 插件 peer 解析所依赖的宿主加载器内部机制链（桌面 asar 时代 peer
// 全部经 installation 作用域解析——与宿主服务同源同代；语义/出处见
// HOST_PROVENANCE S13）。三包锚串值单源取 HOST_LOADER_SEAM（host-compat）：
//  · dsh-desktop-host —— installAnchor 构造（桌面归档独有包：npm 未发布 E404
//    实证）；· dsh —— profile-boot 把 resolution 接线到 PluginPackages（消费端）；
//  · dsh-app-boot —— createRuntimeResolution + installation/profile 作用域字面
//    + mountRootInclude 裸包名委托（0.2.1-rc.2/0.2.2-rc.5 锚串逐字一致——npm
//    tarball 双代实证，无需双代判别）。
// 与其他宿主树探针的关键差异：三包**均不在 devDeps 锁版**——用 resolvePackage
//（BM-3 宽容归因）而非 requirePackage（baseline 缺席即 fail-closed throw，会让
// 主树基线恒红）：全缺席 = SKIP-UNRESOLVED（INFO：接缝包只在桌面 asar 树/完整
// dsh 安装树在场）；部分在场（如镜像树仅 app-boot 传递在场）→ 在场包锚串照常
// 断言，缺席包记 INFO 行；在场而锚串缺失 = 真 FAIL/DRIFT（宿主改解析机制）。
function probeLoaderSeam(source) {
  const rows = []
  let failed = false
  let present = 0
  for (const [name, anchors] of Object.entries(HOST_LOADER_SEAM.packages)) {
    const pkg = resolvePackage(source, name)
    if (pkg === null) {
      rows.push(`${name} 目标树不可解析（INFO——加载器接缝包不在 devDeps 锁版，仅桌面 asar 树/完整 dsh 安装树在场，锚点未断言）`)
      continue
    }
    present += 1
    const sources = libSources(pkg.dir)
    for (const anchor of anchors) {
      const hit = findAnchor(sources, anchor)
      if (hit === null) { failed = true; rows.push(`${name}@${pkg.version} ✗"${anchor}"`) }
      else rows.push(`${name}@${pkg.version} "${anchor}" → ${hit.relFile}:L${hit.line}`)
    }
  }
  if (present === 0) {
    return {
      status: 'SKIP', skip: 'UNRESOLVED',
      skipReason: 'dsh-desktop-host/dsh/dsh-app-boot（加载器接缝三包）均在目标树不可解析——它们不在 devDeps 锁版，仅桌面 asar 树（或完整 dsh 安装树）在场（BM-3：先确认树布局，不做契约判断）',
      evidence: rows.join(' ; '),
      hint: '对桌面安装跑 doctor 会自动定位 app.asar 提取真树（接缝三包在场）；或 --tree 指向含 @deepseek-ai/dsh 的完整树',
    }
  }
  if (failed) {
    return rawFail(rows.join(' ; '), 'S13 加载器解析接缝漂移——peer 解析机制变更 = 插件装载期 ERR_MODULE_NOT_FOUND（天然 fail-loud 但此前不可见）；查 HOST_PROVENANCE S13 锚点，在目标树对应包全文搜索锚串旧变体，复核宿主 changelog（installAnchor/createRuntimeResolution/PluginPackages 接线/mountRootInclude 委托）')
  }
  return RESULT_PASS(rows.join(' ; '))
}

// ── 条目 14（S4）：静态注入服务键可满足性（T 级；MAINT-051）─────────────────
// 背景：0.4.0-alpha.2 起 cordis 官方服务迁入 std 命名空间（timer → std:timer，
// ctx.timer 移除）；旧 `timer` 静态注入会让插件在 0.4.0 上完全不激活，而原有
// 13 条探针无一覆盖静态 inject 键。判据 = HOST_SERVICES.serverInject 的每个键
// 都能在目标宿主找到真实 Service 提供者锚（表驱动）；未知键（含未来误加回的
// timer/std:timer）没有已知提供者锚 → FAIL（静态注入不可满足 = 插件不激活）。
// 已知服务表是探针自有知识（锚串形态），键清单单源取 HOST_SERVICES.serverInject。
const SERVER_INJECT_ANCHORS = Object.freeze({
  llm: Object.freeze({ pkg: 'dsh-llm', anchor: 'super(ctx, "llm")' }),
})

/**
 * 静态注入键可满足性判据（导出供判别测试直接驱动——keys 参数化使「源码误加
 * timer」的变异可在不篡改冻结常量 HOST_SERVICES 的前提下验证）。生产调用方 =
 * 探针 #14（keys = HOST_SERVICES.serverInject）。
 * 返回 raw 结果形状（makeResult 包装前）：PASS / FAIL / SKIP-UNRESOLVED。
 */
export function checkServerInjectKeys(keys, source) {
  const rows = []
  let failed = false
  const unresolvedKeys = []
  const seen = new Set()
  for (const key of keys) {
    if (seen.has(key)) continue
    seen.add(key)
    const spec = SERVER_INJECT_ANCHORS[key]
    if (spec === undefined) {
      failed = true
      rows.push(`${key} ✗无已知服务提供者锚，静态注入会阻止插件激活`)
      continue
    }
    const pkg = resolvePackage(source, spec.pkg)
    if (pkg === null) {
      unresolvedKeys.push(`${key}（${spec.pkg}）`)
      rows.push(`${key}（${spec.pkg}）SKIP-UNRESOLVED（包在目标树不可解析）`)
      continue
    }
    const hit = findAnchor(libSources(pkg.dir), spec.anchor)
    if (hit === null) {
      failed = true
      rows.push(`${key} ✗"${spec.anchor}" 未命中（${spec.pkg}@${pkg.version}）`)
    } else {
      rows.push(`${key} ✓ "${spec.anchor}" → ${spec.pkg}@${pkg.version} ${hit.relFile}:L${hit.line}`)
    }
  }
  if (failed) {
    return rawFail(
      rows.join(' ; '),
      'S4 静态注入键不可满足 = 插件在目标宿主不激活（0.4.0 timer/std:timer 事故同型）——HOST_SERVICES.serverInject 只允许目标宿主真实提供的服务键；查 HOST_PROVENANCE S4 与宿主服务注册面',
    )
  }
  if (unresolvedKeys.length > 0) {
    return {
      status: 'SKIP', skip: 'UNRESOLVED',
      skipReason: `${unresolvedKeys.join('/')} 在目标树不可解析——无法验证静态注入服务键（BM-3 树布局归因）`,
      evidence: rows.join(' ; '),
    }
  }
  return RESULT_PASS(`HOST_SERVICES.serverInject = [${[...seen].join(', ')}]：${rows.join(' ; ') || '（空——无静态注入依赖）'}`)
}

function probeStaticInjectServices(source) {
  return checkServerInjectKeys(HOST_SERVICES.serverInject, source)
}

// ── 探针注册表（§4.2 十四条——顺序即条目号）────────────────────────────────
// requiresHostTree：条目 8/9/11 为自有工件探针（无源依赖，测试与 doctor 恒跑）。
export const PROBES = [
  { id: 1, touchpoint: 'S2/S3 dsh-settings 导出面（0.2.0 SettingsForms）+ settingsNamespace 接缝（本地回退=常态）', level: 'B+T', requiresHostTree: true, run: probeSettingsFace },
  { id: 2, touchpoint: 'S6 事件名 ×5（基础 4：settings/document-updated · agent/request · agent/status · llm/stream + 代次事件 agent/request-finish | agent/request-error(legacy)）', level: 'T', requiresHostTree: true, run: probeEventNames },
  { id: 3, touchpoint: 'S10 webServer.register({kind:"exact",path,handler})', level: 'T', requiresHostTree: true, run: probeWebServerRegister },
  { id: 4, touchpoint: 'C4/C8 api-remotes 消费方法集 ⊆ 宿主方法集 + 元数表 === HOST_REMOTE_CONTRACT.methods（含代次窗口 since/until 与模型目录双绑定）', level: 'B', requiresHostTree: true, run: probeApiRemotesRpc },
  { id: 5, touchpoint: 'S9 dsh-llm resolveCallWithInfo effort 校验结构', level: 'T', requiresHostTree: true, run: probeLlmEffortValidation },
  { id: 6, touchpoint: 'S8 agent/request effort 通道语义（payload 字段 loop|dsh-agent + 守卫/注入点双代判别）', level: 'T', requiresHostTree: true, run: probeAgentRequestEffortField },
  { id: 7, touchpoint: 'S1 schemastery 默认导出 + 使用面', level: 'B', requiresHostTree: true, run: probeSchemastery },
  { id: 8, touchpoint: 'C1 客户端 bundle 形态（require 集 === [react] + 镜像标记段）', level: 'T', requiresHostTree: false, run: probeClientBundleForm },
  { id: 9, touchpoint: 'C2/C4 镜像单源一致性（client 镜像段 === HOST_REMOTE_CONTRACT）', level: 'B', requiresHostTree: false, run: probeMirrorSingleSource },
  { id: 10, touchpoint: 'C6 dsh.client.inject 声明存在性（白名单基线/活树解析）', level: 'T', requiresHostTree: true, run: probeClientInjectDeclaration },
  { id: 11, touchpoint: 'C3 适配层 fail-loud（命名空间剥离 → 结构化错误）', level: 'B', requiresHostTree: false, run: probeFailLoud },
  { id: 12, touchpoint: 'S12 原生 effort 选择面（agent/status 时机 + loop select | dsh-agent AgentModel.select/current）', level: 'T', requiresHostTree: true, run: probeAgentNativeSelection },
  { id: 13, touchpoint: 'S13 加载器解析接缝（installAnchor → createRuntimeResolution 双作用域 → PluginPackages 接线 → 裸包名 internal.import 委托）', level: 'T', requiresHostTree: true, run: probeLoaderSeam },
  { id: 14, touchpoint: 'S4 静态注入服务键可满足（HOST_SERVICES.serverInject）', level: 'T', requiresHostTree: true, run: probeStaticInjectServices },
]

/**
 * 执行单条探针（含分级包装）。live 源缺席时 requiresHostTree 条目返回显式 SKIP
 * （带原因——不静默不假绿）；baseline 源缺席/失配由 requirePackage fail-closed throw。
 */
export async function runEntry(probe, source) {
  if (probe.requiresHostTree && source === null) {
    return {
      id: probe.id, touchpoint: probe.touchpoint, level: probe.level, status: 'SKIP', skip: 'LIVE-TREE-ABSENT',
      skipReason: 'DSH_HOST_TREE 未设置——活树源缺席，本条目按设计显式 skip（工件源① devDeps 基线在 CI 恒断言）',
      evidence: '', hint: '设 DSH_HOST_TREE=<profiles 目录或其 node_modules> 即对活树执行本探针',
    }
  }
  try {
    const raw = await probe.run(source)
    return makeResult(probe, raw, source)
  } catch (error) {
    // baseline fail-closed（解析层 throw）直接透传——CI 必须红且带扫描路径；
    // live 源的意外异常按 FAIL 归因（探针自身缺陷也是可发现面）。
    if (source?.kind === 'baseline') throw error
    return { id: probe.id, touchpoint: probe.touchpoint, level: probe.level, status: 'FAIL', evidence: `探针异常：${error?.message ?? error}`, hint: '探针执行期异常——先复核探针模块与目标树布局' }
  }
}

/** 执行整组探针（doctor / 测试侧聚合入口）。 */
export async function runBattery(source) {
  const results = []
  for (const probe of PROBES) results.push(await runEntry(probe, source))
  return results
}

/**
 * doctor 退出码判定（§4.3，MAINT-030 F-1/T-F1 收口——判据唯一实现点，doctor
 * 与判别测试共用，零分叉）：executed 统计域 = requiresHostTree 条目。自有工件
 * 探针（条目 8/9/11）零环境依赖恒可执行，不计入该守卫——否则「宿主树断言
 * 零执行」分支永远不可达（死守卫，FEAT-002-R0 impl F-1 / test T-F1）。宿主
 * 契约面零断言执行（如空作用域树全部 SKIP-UNRESOLVED）本身就是 exit 2 级
 * 异常（BM-3：doctor 永不输出「全绿但宿主契约面零判定」）；FAIL 恒优先。
 */
export function doctorExit(results) {
  const hostTreeIds = new Set(PROBES.filter((p) => p.requiresHostTree).map((p) => p.id))
  const hasFail = results.some((r) => r.status === 'FAIL')
  const hostExecuted = results.filter((r) => hostTreeIds.has(r.id)
    && (r.status === 'PASS' || r.status === 'FAIL' || r.status === 'DRIFT')).length
  const exitCode = hasFail ? 1 : hostExecuted === 0 ? 2 : 0
  return { exitCode, hasFail, hostExecuted }
}

// ── doctor 辅助：宿主版本清单 + 漂移定位建议（§4.3）────────────────────────
/** 目标树内全部 @deepseek-ai/* 的 name@version（只读；部分可解析也照常输出）。 */
export function hostVersionManifest(source) {
  const scoped = join(source.root, '@deepseek-ai')
  const manifest = []
  if (existsSync(scoped)) {
    for (const entry of readdirSync(scoped)) {
      const pkgJson = join(scoped, entry, 'package.json')
      if (existsSync(pkgJson)) {
        try { manifest.push({ name: `@deepseek-ai/${entry}`, version: JSON.parse(readFileSync(pkgJson, 'utf8')).version }) } catch { manifest.push({ name: `@deepseek-ai/${entry}`, version: '(manifest 不可解析)' }) }
      }
    }
  }
  return manifest.sort((a, b) => a.name.localeCompare(b.name))
}

/** 从触点描述提取 S/C 编号（如 "S2/S3 dsh-settings…" → ['S2','S3']）并查 HOST_PROVENANCE 行。 */
export function provenanceFor(touchpoint) {
  const ids = [...touchpoint.matchAll(/\b([SC]\d+)\b/g)].map((m) => m[1])
  const unique = [...new Set(ids)]
  if (unique.length === 0) return []
  return HOST_PROVENANCE.filter((row) => unique.some((id) => row.touchpoint.startsWith(id)))
}
