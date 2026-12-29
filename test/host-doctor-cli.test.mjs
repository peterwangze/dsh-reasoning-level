/**
 * FEAT-010 doctor CLI 测试（scripts/host-doctor.mjs，F2：181 行新行为的自动化看护）。
 *
 * 两个层次：
 *  · buildReport 纯函数单测——报告组装与退出码判定：正常 / DRIFT+strict / FAIL /
 *    坏树 / capabilities.error+strict / requiredAbsent+strict / requestedSource；
 *  · spawn 端到端——真跑 `node scripts/host-doctor.mjs --tree node_modules --json`，
 *    断言单行、无 ANSI、schema=host-doctor/2、exit 0（--json 契约不靠导出函数自证）。
 *
 * 零宿主依赖之外的环境依赖：spawn 用仓库 devDeps 基线树（与既有测试同一前提，
 * 不读 DSH_ASAR/DSH_HOST_TREE——env 显式剥离，防止本机桌面安装干扰判定）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { buildReport } from '../scripts/host-doctor.mjs'
import { PROBES } from './host-probes.mjs'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const HOST = Object.freeze({ version: '0.3.0-rc.2', tree: 'C:/tmp/host-tree/node_modules', source: 'tree', requestedSource: 'tree' })
const CAPS = Object.freeze({ version: '0.3.0-rc.2', rows: [], requiredAbsent: [] })

/** PROBES.length 条探针（当前 14）的假结果（真实 PROBES 的 id/touchpoint/level；状态可逐条覆盖）。 */
function probesWith(defaultStatus = 'PASS', overrides = {}) {
  return PROBES.map((probe) => ({
    id: probe.id,
    touchpoint: probe.touchpoint,
    level: probe.level,
    status: overrides[probe.id] ?? defaultStatus,
    evidence: '单测证据',
    hint: '单测提示',
    skipReason: '',
  }))
}

const capabilitiesWith = (overrides = {}) => ({ ...CAPS, ...overrides })

/** spawn 环境：剥离本机 asar/宿主树变量，避免干扰 --tree 判定。 */
function cleanEnv() {
  const env = { ...process.env }
  delete env.DSH_ASAR
  delete env.DSH_HOST_TREE
  delete env.DSH_HOST_PACKAGES
  return env
}

test('(FEAT-010) buildReport 正常：全 PASS → exit 0、schema/host/summary/probes 完整', () => {
  const { report, exitCode } = buildReport({ probes: probesWith(), capabilities: capabilitiesWith(), host: HOST, strict: false })
  assert.equal(exitCode, 0)
  assert.equal(report.schema, 'host-doctor/2')
  assert.equal(report.host.version, '0.3.0-rc.2')
  assert.equal(report.host.tree, HOST.tree)
  assert.equal(report.host.source, 'tree')
  assert.equal(report.host.requestedSource, 'tree')
  assert.deepEqual(report.summary, { pass: PROBES.length, fail: 0, drift: 0, skip: 0, total: PROBES.length })
  assert.equal(report.probes.length, PROBES.length)
  assert.deepEqual(report.probes.map((probe) => probe.id), PROBES.map((probe) => probe.id))
  assert.equal(report.exitCode, 0)
  assert.equal(report.strictBlock, undefined)
})

test('(FEAT-010) buildReport DRIFT：默认 exit 0；--strict 升 1 并给出 strictBlock', () => {
  const probes = probesWith('PASS', { 6: 'DRIFT' })
  const relaxed = buildReport({ probes, capabilities: capabilitiesWith(), host: HOST, strict: false })
  assert.equal(relaxed.exitCode, 0, 'DRIFT 默认放行（CI 现有行为）')
  const strict = buildReport({ probes, capabilities: capabilitiesWith(), host: HOST, strict: true })
  assert.equal(strict.exitCode, 1)
  assert.equal(strict.report.exitCode, 1, 'JSON exitCode 必须与进程退出码同步')
  assert.equal(strict.report.strictBlock.kind, 'strict-hit')
  assert.equal(strict.report.strictBlock.drift, 1)
  assert.deepEqual(strict.report.strictBlock.requiredAbsent, [])
})

test('(FEAT-010) buildReport FAIL：exit 1（strict 不改变 FAIL 层级）', () => {
  const probes = probesWith('PASS', { 4: 'FAIL' })
  for (const strict of [false, true]) {
    const built = buildReport({ probes, capabilities: capabilitiesWith(), host: HOST, strict })
    assert.equal(built.exitCode, 1, `FAIL 必须 exit 1（strict=${strict}）`)
    assert.equal(built.report.summary.fail, 1)
    assert.equal(built.report.strictBlock, undefined, 'FAIL 已由 verdict 判定，不应再叠加 strictBlock')
  }
})

test('(FEAT-010) buildReport 坏树：空探针 + capabilities.error → exit 2（不制造「全绿」）', () => {
  const capabilities = capabilitiesWith({ version: null, error: '目标树不可解析：C:/tmp/nope（根目录不存在）' })
  const { report, exitCode } = buildReport({ probes: [], capabilities, host: { version: null, tree: null, source: 'tree', requestedSource: 'tree' }, strict: false, error: capabilities.error })
  assert.equal(exitCode, 2)
  assert.equal(report.exitCode, 2)
  assert.equal(report.summary.total, 0)
  assert.equal(report.error, capabilities.error)
})

test('(FEAT-010) F1：capabilities.error + --strict → exit 2；默认模式 exit 0 但矩阵带 error', () => {
  const capabilities = capabilitiesWith({ error: '能力矩阵不可用：宿主版本不可解析（实得 "0.3.0-rc.2+build.1"）' })
  const relaxed = buildReport({ probes: probesWith(), capabilities, host: HOST, strict: false })
  assert.equal(relaxed.exitCode, 0, '非 strict 下探针全 PASS 仍按 verdict 放行（矩阵 error 如实展示）')
  assert.equal(relaxed.report.capabilities.error, capabilities.error)

  const strict = buildReport({ probes: probesWith(), capabilities, host: HOST, strict: true })
  assert.equal(strict.exitCode, 2, 'F1：不可诊断在 --strict 下必须 exit 2（fail-closed，绝不能当通过）')
  assert.equal(strict.report.exitCode, 2)
  assert.equal(strict.report.strictBlock.kind, 'undiagnosable')
  assert.equal(strict.report.strictBlock.reason, capabilities.error)
})

test('(FEAT-010) buildReport 防御性 fail-closed：capabilities 整体缺席 + strict → exit 2（不因探针全 PASS 放行）', () => {
  const strict = buildReport({ probes: probesWith(), capabilities: undefined, host: HOST, strict: true })
  assert.equal(strict.exitCode, 2, '未提供能力矩阵 = 不可诊断，strict 下必须 exit 2（纯函数防御，main 当前不可达）')
  assert.equal(strict.report.exitCode, 2)
  assert.equal(strict.report.strictBlock.kind, 'undiagnosable')
  assert.match(strict.report.strictBlock.reason, /未提供能力矩阵/)
  const relaxed = buildReport({ probes: probesWith(), capabilities: undefined, host: HOST, strict: false })
  assert.equal(relaxed.exitCode, 0, '非 strict 下仍按探针 verdict（矩阵缺席如实记为 error）')
  assert.match(relaxed.report.capabilities.error, /未提供能力矩阵/)
})

test('(FEAT-010) requiredAbsent + --strict：窗口外 required 能力 → exit 1', () => {
  const capabilities = capabilitiesWith({ requiredAbsent: [{ id: 'someRequired', reason: '宿主版本不在绑定窗口内' }] })
  const strict = buildReport({ probes: probesWith(), capabilities, host: HOST, strict: true })
  assert.equal(strict.exitCode, 1)
  assert.equal(strict.report.strictBlock.kind, 'strict-hit')
  assert.equal(strict.report.strictBlock.requiredAbsent.length, 1)
  const relaxed = buildReport({ probes: probesWith(), capabilities, host: HOST, strict: false })
  assert.equal(relaxed.exitCode, 0)
})

test('(FEAT-010) F9：asar 请求失败时 host.requestedSource 如实为 asar（source 仍是解析面结果）', () => {
  const { report } = buildReport({
    probes: [],
    capabilities: capabilitiesWith({ version: null, error: 'DSH_ASAR 指向的归档不存在' }),
    host: { version: null, tree: null, source: 'tree', requestedSource: 'asar' },
    strict: false,
    error: 'DSH_ASAR 指向的归档不存在',
  })
  assert.equal(report.host.requestedSource, 'asar')
  assert.equal(report.host.source, 'tree', '解析面没有 asar 树时 source 保持 tree（请求面由 requestedSource 表达）')
  assert.equal(report.exitCode, 2)
})

test('(FEAT-010) spawn：--tree node_modules --json 单行、无 ANSI、schema=host-doctor/2、exit 0', () => {
  const result = spawnSync(process.execPath, ['scripts/host-doctor.mjs', '--tree', 'node_modules', '--json'], {
    cwd: repoRoot,
    env: cleanEnv(),
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, `doctor --json 必须 exit 0（stderr：${result.stderr}）`)
  const stdout = result.stdout.trim()
  assert.equal(stdout.split('\n').length, 1, '--json 必须是单行 JSON（便于机器消费）')
  assert.equal(stdout.includes('\u001b['), false, '--json 不得含 ANSI 转义序列')
  const payload = JSON.parse(stdout)
  assert.equal(payload.schema, 'host-doctor/2')
  assert.equal(payload.host.source, 'tree')
  assert.equal(payload.host.version, '0.2.1-rc.2', 'devDeps 基线树无 dsh 元包 → 回退 dsh-api-remotes 版本')
  assert.equal(payload.exitCode, 0)
  assert.equal(payload.summary.total, PROBES.length)
  assert.equal(payload.capabilities.version, '0.2.1-rc.2')
  assert.equal(payload.capabilities.rows.length, 11)
  const modelCatalog = payload.capabilities.rows.find((row) => row.id === 'modelCatalog')
  assert.equal(modelCatalog.binding.ref, 'methods.session.modelCatalog')
  assert.equal(modelCatalog.probe, '#4')
  assert.equal(modelCatalog.probeStatus, 'PASS', '能力矩阵必须 join 到探针 #4 的在场状态')
  assert.equal(typeof modelCatalog.remedy, 'string')
  assert.ok(modelCatalog.remedy.length > 0)
})

test('(FEAT-010) spawn 坏树：--tree <不存在> --json → 进程 2、单行合法 JSON、error 字段', () => {
  const absent = join(repoRoot, 'tmp', `host-doctor-absent-${process.pid}-${Date.now()}`)
  const result = spawnSync(process.execPath, ['scripts/host-doctor.mjs', '--tree', absent, '--json'], {
    cwd: repoRoot,
    env: cleanEnv(),
    encoding: 'utf8',
  })
  assert.equal(result.status, 2, `坏树必须 exit 2（stderr：${result.stderr}）`)
  const stdout = result.stdout.trim()
  assert.equal(stdout.split('\n').length, 1, '坏树 --json 也必须是单行 JSON')
  const payload = JSON.parse(stdout)
  assert.equal(payload.schema, 'host-doctor/2')
  assert.equal(payload.exitCode, 2)
  assert.equal(typeof payload.error, 'string')
  assert.match(payload.error, /目标树不可解析/)
  assert.deepEqual(payload.probes, [])
  assert.equal(payload.capabilities.rows.length, 0)
})
