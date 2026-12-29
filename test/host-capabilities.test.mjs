/**
 * FEAT-010 能力注册表测试（lib/host-capabilities.js，设计 docs/host-compat/design-0.12.0.md §3）。
 *
 * 守护对象：
 *  · 注册表完整性——id 唯一、必填字段齐全（含 remedy + probe 集合成员）、required
 *    能力必须有 preferred 绑定、provenance 字段必须能在 HOST_PROVENANCE 台账找到
 *    出处（无出处不许登记）；条目/绑定数组/每条绑定深冻结；
 *  · 单一事实源——注册表不得复制 since/until/legacy 窗口数据（只在
 *    HOST_REMOTE_CONTRACT.methods 维护一处，Object.keys 级检查防 undefined 占位）；
 *    所有 ref 可解析、无孤儿，provenance 绑定 ref 必须与该能力 provenance 一致；
 *  · 反向覆盖——契约 methods 的每个方法至少被一条能力绑定（F5）；
 *  · 四平面覆盖——client-remote/host-service/host-event/loader-seam 各至少 1 条；
 *  · 代次解析——0.2.1-rc.2 走 legacy session.modelCatalog、0.3.0-rc.2 与
 *    0.4.0-rc.1 走 models.catalog；0.1.0（早于两条绑定窗口）→ unsupported；modelCatalog 自
 *    F4 起为 optional（探测目标优先自有端点），0.1.0 的 requiredAbsent 为空是
 *    如实结果而非退化（required 能力的绑定均无代次窗口）；非法版本 fail-closed
 *    （结构化错误点名能力 id 与实得版本）；
 *  · 两层语义——矩阵 status=窗口层、probeStatus=在场层（doctor 注入；纯函数
 *    默认 '—'，未知不等于通过）；remedy 随行；
 *  · 版本比较器单源（parseHostVersion/compareHostVersions），test/host-probes.mjs
 *    的 compareVersions 必须是同一函数（F7：删本地副本）。
 *
 * 零环境依赖：只读仓库内模块，不读宿主树、不读环境变量、无条件 skip。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HOST_PROVENANCE, HOST_REMOTE_CONTRACT } from '../lib/host-compat.js'
import {
  HOST_CAPABILITIES, HostCapabilityError, capabilityMatrix, compareHostVersions,
  listCapabilities, parseHostVersion, requiredAbsent, resolveBindings, resolveCapabilities,
} from '../lib/host-capabilities.js'
import { PROBES, compareVersions as probeCompareVersions } from './host-probes.mjs'

const PLANES = ['client-remote', 'host-service', 'host-event', 'loader-seam']
const PROBE_IDS = new Set(PROBES.map((probe) => `#${probe.id}`))
const capById = (id) => HOST_CAPABILITIES.find((cap) => cap.id === id)

/** 台账按 Cx/Sx 前缀找行（边界只认空格/结尾，避免 S1 误匹配 S10/S11/S12/S13）。 */
function hasProvenanceRow(id) {
  return HOST_PROVENANCE.some((row) => row.touchpoint === id || row.touchpoint.startsWith(`${id} `))
}

/** 递归收集对象全部键名（注册表窗口字段检查用——防 undefined 占位躲过 JSON 检查）。 */
function collectKeys(value, out = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out)
  } else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      out.add(key)
      collectKeys(child, out)
    }
  }
  return out
}

// ── 注册表完整性 ────────────────────────────────────────────────────────────
test('(FEAT-010) 注册表完整性：id 唯一、字段齐全、required 有 preferred 绑定、provenance 在册、probe 是 PROBES 成员', () => {
  const ids = new Set()
  for (const cap of HOST_CAPABILITIES) {
    assert.equal(typeof cap.id, 'string', '能力必须携带字符串 id')
    assert.ok(cap.id.length > 0)
    assert.ok(!ids.has(cap.id), `能力 id 重复：${cap.id}`)
    ids.add(cap.id)

    for (const field of ['title', 'plane', 'level', 'degrade', 'remedy', 'provenance']) {
      assert.equal(typeof cap[field], 'string', `${cap.id}.${field} 必须是字符串`)
      assert.ok(cap[field].length > 0, `${cap.id}.${field} 不得为空`)
    }
    assert.ok(PLANES.includes(cap.plane), `${cap.id}.plane 必须是四平面之一（实得 ${cap.plane}）`)
    assert.ok(['required', 'optional'].includes(cap.level), `${cap.id}.level 必须是 required/optional（实得 ${cap.level}）`)
    assert.ok(cap.degrade.length >= 10, `${cap.id}.degrade 必须具体描述用户可见后果（占位式空话不算）`)
    assert.ok(cap.remedy.length >= 10, `${cap.id}.remedy 必须是一句可操作处置建议（doctor 矩阵随行输出）`)
    assert.ok(cap.probe === null || /^#\d+$/.test(cap.probe), `${cap.id}.probe 必须是 '#N' 或 null（实得 ${JSON.stringify(cap.probe)}）`)
    if (cap.probe !== null) {
      assert.ok(PROBE_IDS.has(cap.probe), `${cap.id}.probe ${cap.probe} 不是 test/host-probes.mjs PROBES 的成员（探针编号漂移）`)
    }
    if (cap.ownEndpoint !== undefined) {
      assert.equal(typeof cap.ownEndpoint, 'string', `${cap.id}.ownEndpoint 必须是字符串`)
      assert.ok(cap.ownEndpoint.length > 0)
    }
    assert.ok(hasProvenanceRow(cap.provenance), `${cap.id}.provenance ${cap.provenance} 在 HOST_PROVENANCE 台账中无出处行（无出处不许登记）`)

    assert.ok(Array.isArray(cap.bindings) && cap.bindings.length >= 1, `${cap.id} 至少要有 1 条绑定`)
    if (cap.level === 'required') {
      assert.ok(
        cap.bindings.some((binding) => binding.preferred === true),
        `required 能力 ${cap.id} 必须有 preferred 绑定（缺失时无法表达「首选面」）`,
      )
    }
  }
  assert.equal(HOST_CAPABILITIES.length, ids.size)
  assert.deepEqual(listCapabilities().map((cap) => cap.id), HOST_CAPABILITIES.map((cap) => cap.id))
})

test('(FEAT-010) 注册表深冻结：条目、bindings 数组、每条绑定对象均不可变（F8）', () => {
  assert.ok(Object.isFrozen(HOST_CAPABILITIES))
  for (const cap of HOST_CAPABILITIES) {
    assert.ok(Object.isFrozen(cap), `${cap.id} 条目必须冻结（运行期只读）`)
    assert.ok(Object.isFrozen(cap.bindings), `${cap.id}.bindings 数组必须冻结`)
    for (const binding of cap.bindings) {
      assert.ok(Object.isFrozen(binding), `${cap.id} 的绑定 ${binding.ref} 必须冻结`)
      for (const key of Object.keys(binding)) {
        assert.ok(key === 'ref' || key === 'preferred', `绑定只允许 ref/preferred 键（实得 ${key}——窗口数据不得复制进注册表）`)
      }
    }
  }
})

test('(FEAT-010) 注册表不复制窗口数据（单一事实源）：深扫 Object.keys 不得出现 since/until/legacy（F8）', () => {
  const keys = collectKeys(HOST_CAPABILITIES)
  for (const field of ['since', 'until', 'legacy']) {
    assert.equal(keys.has(field), false, `注册表不得复制 ${field}——窗口/legacy 语义只在 HOST_REMOTE_CONTRACT.methods 维护一处`)
  }
})

test('(FEAT-010) F4 口径：modelCatalog 为 optional、degrade 说明自有端点优先、ownEndpoint 字段在位', () => {
  const cap = capById('modelCatalog')
  assert.equal(cap.level, 'optional', '模型目录是增强源（MAINT-049 后探测目标优先自有端点），不得标 required')
  assert.match(cap.degrade, /\/reasoning-level-models/, 'degrade 必须点名自有端点（缺失后果不能停留在「按钮置灰」旧口径）')
  assert.match(cap.degrade, /远端目录/, 'degrade 必须说明远端目录也是回退源（不是「端点唯一」）')
  assert.match(cap.degrade, /两者都没有可探测目标时才禁用/, 'degrade 必须说明两源皆无时才禁用（自有端点 或 远端目录任一即可）')
  assert.equal(typeof cap.ownEndpoint, 'string')
  assert.match(cap.ownEndpoint, /\/reasoning-level-models/)
  assert.match(cap.ownEndpoint, /互为回退/, 'ownEndpoint 说明必须与客户端的「自有端点 或 远端目录」回退语义一致')
})

// ── ref 解析 ────────────────────────────────────────────────────────────────
test('(FEAT-010) 所有 ref 可解析（methods/faces/provenance 三类）、无孤儿 ref；faces/provenance 窗口为 null', () => {
  const kinds = new Set()
  for (const cap of HOST_CAPABILITIES) {
    const resolved = resolveBindings(cap, '0.3.0-rc.2')
    assert.equal(resolved.length, cap.bindings.length, `${cap.id} 解析结果须与绑定数一致`)
    for (let i = 0; i < cap.bindings.length; i += 1) {
      const binding = cap.bindings[i]
      const row = resolved[i]
      const dot = binding.ref.indexOf('.')
      const kind = binding.ref.slice(0, dot)
      const name = binding.ref.slice(dot + 1)
      kinds.add(kind)
      assert.equal(row.ref, binding.ref)
      assert.equal(row.preferred, binding.preferred === true)
      if (kind === 'methods') {
        assert.equal(row.kind, 'method')
        assert.equal(typeof row.inWindow, 'boolean', 'method 绑定的窗口判定必须是布尔（窗口语义适用）')
        assert.ok(Object.hasOwn(HOST_REMOTE_CONTRACT.methods, name), `孤儿 methods ref：${binding.ref}（${cap.id}）`)
        assert.equal(row.value, name)
        assert.equal(row.since, HOST_REMOTE_CONTRACT.methods[name].since, `${binding.ref} 的 since 必须取自 HOST_REMOTE_CONTRACT（不得复制）`)
        assert.equal(row.until, HOST_REMOTE_CONTRACT.methods[name].until, `${binding.ref} 的 until 必须取自 HOST_REMOTE_CONTRACT（不得复制）`)
        assert.equal(row.legacy, HOST_REMOTE_CONTRACT.methods[name].legacy === true)
      } else if (kind === 'faces') {
        assert.equal(row.kind, 'face')
        assert.ok(Object.hasOwn(HOST_REMOTE_CONTRACT.faces, name), `孤儿 faces ref：${binding.ref}（${cap.id}）`)
        assert.equal(row.value, HOST_REMOTE_CONTRACT.faces[name])
        assert.equal(row.inWindow, null, 'faces 是命名空间字符串（无代次窗口）——窗口语义不适用必须记为 null，不得伪造成 true')
        assert.equal(Object.hasOwn(row, 'since'), false, 'faces 绑定不得臆造 since')
        assert.equal(Object.hasOwn(row, 'until'), false, 'faces 绑定不得臆造 until')
      } else if (kind === 'provenance') {
        assert.equal(row.kind, 'provenance')
        assert.ok(hasProvenanceRow(name), `孤儿 provenance ref：${binding.ref}（${cap.id}）`)
        assert.equal(row.inWindow, null, '台账条目窗口语义不适用——记为 null（不是健康结论）')
        // F11：provenance 绑定的出处行必须与能力声明的 provenance 一致（防张冠李戴）
        assert.equal(name, cap.provenance, `${cap.id} 的 provenance 绑定 ${binding.ref} 与注册表 provenance=${cap.provenance} 不一致`)
      } else {
        assert.fail(`未知 ref 前缀：${binding.ref}（${cap.id}）`)
      }
    }
  }
  assert.deepEqual([...kinds].sort(), ['faces', 'methods', 'provenance'], '三类 ref 必须都被注册表真实使用（覆盖解析分支）')
})

test('(FEAT-010) 反向覆盖：HOST_REMOTE_CONTRACT.methods 的每个方法至少被一条能力绑定（F5，当前 6/6）', () => {
  const bound = new Set()
  for (const cap of HOST_CAPABILITIES) {
    for (const binding of cap.bindings) {
      if (binding.ref.startsWith('methods.')) bound.add(binding.ref.slice('methods.'.length))
    }
  }
  const contractMethods = Object.keys(HOST_REMOTE_CONTRACT.methods)
  for (const method of contractMethods) {
    assert.ok(bound.has(method), `契约方法 ${method} 未被任何能力绑定（反向覆盖缺口：窗口变化将无人消费）`)
  }
  assert.equal(bound.size, contractMethods.length, '绑定方法集必须与契约方法集一一对应（不多不少）')
  assert.ok(contractMethods.length >= 6, `契约方法数坍缩到 ${contractMethods.length}（期望 ≥6）`)
})

test('(FEAT-010) 能力表覆盖 4 个平面各至少 1 条', () => {
  for (const plane of PLANES) {
    const caps = HOST_CAPABILITIES.filter((cap) => cap.plane === plane)
    assert.ok(caps.length >= 1, `平面 ${plane} 未覆盖`)
  }
})

// ── 代次解析 ────────────────────────────────────────────────────────────────
test('(FEAT-010) resolveCapabilities 0.2.1-rc.2：modelCatalog 命中 session.modelCatalog（legacy=true）', () => {
  const row = resolveCapabilities('0.2.1-rc.2').find((candidate) => candidate.id === 'modelCatalog')
  assert.equal(row.status, 'ok')
  assert.equal(row.binding.ref, 'methods.session.modelCatalog')
  assert.equal(row.binding.kind, 'method')
  assert.equal(row.binding.inWindow, true)
  assert.equal(row.binding.legacy, true)
  assert.equal(row.legacy, true, 'legacy 绑定命中时行级 legacy 必须为 true（诊断表据此显示旧代面）')
  // 非命中的新面必须如实标记窗口外（不是「缺席」——本函数不做在场判断）
  const bindings = resolveBindings('modelCatalog', '0.2.1-rc.2')
  assert.equal(bindings.find((binding) => binding.ref === 'methods.models.catalog').inWindow, false)
  assert.equal(bindings.find((binding) => binding.ref === 'methods.session.modelCatalog').inWindow, true)
})

test('(FEAT-010) resolveCapabilities 0.3.0-rc.2：modelCatalog 命中 models.catalog（legacy=false）', () => {
  const row = resolveCapabilities('0.3.0-rc.2').find((candidate) => candidate.id === 'modelCatalog')
  assert.equal(row.status, 'ok')
  assert.equal(row.binding.ref, 'methods.models.catalog')
  assert.equal(row.binding.inWindow, true)
  assert.equal(row.binding.legacy, false)
  assert.equal(row.legacy, false)
  // 半开区间 [since, until)：until 命中 = 该代次已移除
  const bindings = resolveBindings('modelCatalog', '0.3.0-rc.2')
  assert.equal(bindings.find((binding) => binding.ref === 'methods.session.modelCatalog').inWindow, false, 'until=0.3.0-rc.2 是开区间端点：0.3.0-rc.2 必须已在窗口外')
  assert.equal(bindings.find((binding) => binding.ref === 'methods.models.catalog').inWindow, true)
})

test('(FEAT-010) resolveCapabilities 0.4.0-rc.1：modelCatalog 命中 models.catalog（legacy=false）', () => {
  const row = resolveCapabilities('0.4.0-rc.1').find((candidate) => candidate.id === 'modelCatalog')
  assert.equal(row.status, 'ok')
  assert.equal(row.binding.ref, 'methods.models.catalog')
  assert.equal(row.binding.inWindow, true)
  assert.equal(row.binding.legacy, false)
  assert.equal(row.legacy, false)
  // 0.4.0-rc.1 仍使用 models.catalog 新面；legacy session.modelCatalog 保持窗口外
  const bindings = resolveBindings('modelCatalog', '0.4.0-rc.1')
  assert.equal(bindings.find((binding) => binding.ref === 'methods.session.modelCatalog').inWindow, false)
  assert.equal(bindings.find((binding) => binding.ref === 'methods.models.catalog').inWindow, true)
})

test('(FEAT-010) resolveCapabilities 0.1.0：modelCatalog unsupported（早于 since）；F4 后不再进 requiredAbsent', () => {
  const rows = resolveCapabilities('0.1.0')
  const row = rows.find((candidate) => candidate.id === 'modelCatalog')
  assert.equal(row.status, 'unsupported')
  assert.equal(row.binding, null, 'unsupported 不得携带绑定')
  assert.equal(row.legacy, false)
  assert.match(row.reason, /0\.1\.0/, 'reason 必须点名当前宿主版本')
  assert.match(row.reason, /0\.1\.2-rc\.1/, 'reason 必须给出绑定窗口（since）')
  assert.match(row.reason, /0\.3\.0-rc\.2/, 'reason 必须给出绑定窗口（until）')

  // F4：模型目录自 MAINT-049 起为 optional（自有端点兜底），窗口外不再是 required 阻断。
  assert.equal(capById('modelCatalog').level, 'optional')
  assert.deepEqual(requiredAbsent('0.1.0'), [], '0.1.0 的 required 能力绑定均无代次窗口（或窗口自基线开放）→ requiredAbsent 如实为空')
  // required 能力在 0.1.0 仍应命中窗口（绑定不因代次变化而整体缺席）。
  for (const candidate of rows.filter((entry) => entry.level === 'required')) {
    assert.equal(candidate.status, 'ok', `required 能力 ${candidate.id} 在 0.1.0 不应窗口外（其绑定无代次窗口上限）`)
  }
})

test('(FEAT-010) 非法/缺失宿主版本 fail-closed：结构化错误点名能力 id 与实得版本', () => {
  for (const bad of [undefined, null, '', 'banana', '0.1', '1.2.3.4', 'v0.3.0', '0.3.0-rc.2+build']) {
    assert.throws(
      () => resolveBindings('modelCatalog', bad),
      (error) => {
        assert.ok(error instanceof HostCapabilityError, `实得错误类型：${error?.constructor?.name}`)
        assert.equal(error.code, 'INVALID_HOST_VERSION')
        assert.equal(error.details.capability, 'modelCatalog')
        assert.ok(error.message.includes('modelCatalog'), '错误消息必须点名能力 id')
        assert.ok(error.message.includes(JSON.stringify(bad)), '错误消息必须点名实得版本')
        return true
      },
      `版本 ${JSON.stringify(bad)} 必须 fail-closed（未知代次不得猜测窗口）`,
    )
  }
  // 全量解析同样 fail-closed（错误从第一条能力冒出——不静默返回空矩阵）
  assert.throws(() => resolveCapabilities('not-a-version'), (error) => error instanceof HostCapabilityError && error.message.includes('modelCatalog'))
  assert.throws(() => capabilityMatrix('not-a-version'), (error) => error.code === 'INVALID_HOST_VERSION')

  // 未登记能力 id 也是结构化错误（避免调用方拿到 undefined 静默降级）
  assert.throws(
    () => resolveBindings('no-such-capability', '0.3.0-rc.2'),
    (error) => error instanceof HostCapabilityError && error.code === 'UNKNOWN_CAPABILITY' && error.message.includes('no-such-capability'),
  )
})

test('(FEAT-010) capabilityMatrix：行数/回显/requiredAbsent 一致，行含 probe/probeStatus/remedy（F3）', () => {
  for (const version of ['0.1.0', '0.2.1-rc.2', '0.3.0-rc.2', '0.4.0-rc.1']) {
    const matrix = capabilityMatrix(version)
    assert.equal(matrix.version, version)
    assert.equal(matrix.rows.length, HOST_CAPABILITIES.length)
    assert.deepEqual(matrix.rows.map((row) => row.id), HOST_CAPABILITIES.map((cap) => cap.id))
    assert.deepEqual(matrix.requiredAbsent, requiredAbsent(version))
    for (const row of matrix.rows) {
      assert.ok(['ok', 'absent', 'unsupported'].includes(row.status), `未知状态：${row.status}`)
      // 'absent' 是探针/夹具回填的保留状态——纯窗口解析函数不产出（设计 §3.2 第 4 步）
      assert.notEqual(row.status, 'absent')
      assert.equal(row.probe, capById(row.id).probe, '矩阵行必须携带注册表 probe（矩阵与探针可 join）')
      assert.equal(row.probeStatus, '—', '无探针数据时 probeStatus 必须是 —（未知不等于通过）')
      assert.equal(row.remedy, capById(row.id).remedy, '矩阵行必须携带注册表 remedy')
      assert.equal(typeof row.remedy, 'string')
      assert.ok(row.remedy.length > 0)
    }
  }
})

test('(FEAT-010) capabilityMatrix 在场层注入：probeStatus 按探针结果 join（F3）', () => {
  const matrix = capabilityMatrix('0.3.0-rc.2', { probeStatusById: { 4: 'DRIFT', 6: 'FAIL', 8: 'SKIP' } })
  const row = (id) => matrix.rows.find((candidate) => candidate.id === id)
  assert.equal(row('modelCatalog').probeStatus, 'DRIFT')
  assert.equal(row('settingsRead').probeStatus, 'DRIFT')
  assert.equal(row('settingsWrite').probeStatus, 'DRIFT')
  assert.equal(row('reasoningEffortChannel').probeStatus, 'FAIL')
  assert.equal(row('clientBundleForm').probeStatus, 'SKIP')
  assert.equal(row('llmModelInfo').probeStatus, '—', '无探针的能力在场状态未知，必须是 —')
  // Map 形态同样支持；未知状态值不冒充通过
  const mapMatrix = capabilityMatrix('0.2.1-rc.2', { probeStatusById: new Map([[4, 'PASS'], [6, 'BROKEN']]) })
  assert.equal(mapMatrix.rows.find((candidate) => candidate.id === 'modelCatalog').probeStatus, 'PASS')
  assert.equal(mapMatrix.rows.find((candidate) => candidate.id === 'reasoningEffortChannel').probeStatus, '—')
})

// ── 版本语义（单源，F7）──────────────────────────────────────────────────────
test('(FEAT-010) 版本比较：预发布按点分数值/字典比较；比较器单源（probeCompareVersions === compareHostVersions）', () => {
  assert.equal(probeCompareVersions, compareHostVersions, 'F7：test/host-probes.mjs 必须 re-export lib 的同一比较器（删本地副本）')

  const pairs = [
    ['0.1.0', '0.1.2-rc.1'],
    ['0.2.1-rc.2', '0.3.0-rc.2'],
    ['0.3.0-rc.2', '0.3.0-rc.10'],
    ['0.3.0-rc.2', '0.3.0'],
    ['0.3.0', '0.3.0'],
    ['0.2.0-rc.2', '0.2.0-rc.10'],
    ['0.2.0-alpha', '0.2.0-beta'],
    ['0.2.1-rc.2', '0.2.1-rc.2'],
  ]
  assert.equal(compareHostVersions('0.3.0-rc.2', '0.3.0-rc.10'), -1)
  assert.equal(compareHostVersions('0.3.0', '0.3.0-rc.2'), 1)
  assert.equal(compareHostVersions('0.3.0', '0.3.0'), 0)
  for (const [a, b] of pairs) {
    assert.equal(
      Math.sign(compareHostVersions(a, b)),
      Math.sign(probeCompareVersions(a, b)),
      `能力矩阵比较器与探针比较器对 ${a} vs ${b} 必须同语义（doctor 与探针零分叉）`,
    )
  }

  assert.deepEqual(parseHostVersion('0.3.0-rc.2'), { core: [0, 3, 0], pre: ['rc', '2'] })
  assert.deepEqual(parseHostVersion('0.2.1'), { core: [0, 2, 1], pre: [] })
  for (const bad of ['banana', '0.3.0+build.1', '0.1', 'v0.3.0', '', undefined]) {
    assert.equal(parseHostVersion(bad), null, `parseHostVersion(${JSON.stringify(bad)}) 必须为 null（fail-closed 入口）`)
  }
})
