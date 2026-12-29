/**
 * FEAT-010 三代契约夹具测试（test/fixtures/host/*.json，设计 docs/host-compat/design-0.12.0.md
 * §4.3/§6；生成器 scripts/host-contract-snapshot.mjs）。
 *
 * 三代夹具 = 宿主 remote 描述符面的离线快照（不含 asar，不执行宿主 bundle）：
 *   0.2.1-rc.2 —— devDeps 锁版基线（@deepseek-ai/dsh-api-remotes 描述符 135 张）；
 *   0.3.0-rc.2 —— 桌面 asar 解包缓存树（描述符 170 张）；
 *   0.4.0-rc.1 —— 0.4.0-rc.1 桌面 asar 解包树（描述符 175 张；MAINT-051 兼容面）。
 *
 * 核心判据（夹具与契约窗口互证）：对夹具宿主版本，把能力注册表每条绑定的
 * `methods.<domain>.<method>` 映射成描述符方法名（点号 → 斜杠），断言
 * **窗口内必须存在、窗口外必须不存在**——若某人改窗口却没换夹具（或反之），
 * 本测试红。0.2.1 断言 session/modelCatalog 在、models/catalog 不在；0.3.0/0.4.0 反之。
 *
 * 零环境依赖：只读仓库内三个夹具 JSON 与 lib 模块；不读 DSH_ASAR/DSH_HOST_TREE、
 * 不跑 asar 提取、无条件 skip（CI 恒跑恒断言）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { capabilityMatrix, listCapabilities, resolveBindings } from '../lib/host-capabilities.js'
import { buildSnapshot, GENERATED_BY, SNAPSHOT_PACKAGES, SNAPSHOT_SCHEMA } from '../scripts/host-contract-snapshot.mjs'

const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'host')
const REMOTES = '@deepseek-ai/dsh-api-remotes'
const SESSION_CONTROLLER = '@deepseek-ai/dsh-api-session-controller'
const SETTINGS_CONTROLLER = '@deepseek-ai/dsh-api-settings-controller'
const DESCRIPTOR_ID_PATTERN = /^@deepseek-ai\/[a-z0-9-]+#[A-Za-z][A-Za-z0-9_-]*\/[A-Za-z][A-Za-z0-9_-]*$/

/** 三代夹具的判别期望（present/absent 为完整描述符 id，出处 HOST_PROVENANCE C4/C8）。 */
const FIXTURES = Object.freeze([
  {
    file: '0.2.1-rc.2.json',
    version: '0.2.1-rc.2',
    present: `${SESSION_CONTROLLER}#session/modelCatalog`,
    absent: `${SETTINGS_CONTROLLER}#models/catalog`,
    expectedBinding: 'methods.session.modelCatalog',
  },
  {
    file: '0.3.0-rc.2.json',
    version: '0.3.0-rc.2',
    present: `${SETTINGS_CONTROLLER}#models/catalog`,
    absent: `${SESSION_CONTROLLER}#session/modelCatalog`,
    expectedBinding: 'methods.models.catalog',
  },
  {
    file: '0.4.0-rc.1.json',
    version: '0.4.0-rc.1',
    present: `${SETTINGS_CONTROLLER}#models/catalog`,
    absent: `${SESSION_CONTROLLER}#session/modelCatalog`,
    expectedBinding: 'methods.models.catalog',
  },
])

const snapshots = FIXTURES.map((fixture) => ({
  fixture,
  snapshot: JSON.parse(readFileSync(join(fixtureDir, fixture.file), 'utf8')),
}))

/** 夹具内全部描述符 id（dsh-api-remotes 包；方法面唯一来源）。 */
const descriptorsOf = (snapshot) => snapshot.packages[REMOTES].descriptors

// ── 夹具自身合法性 ──────────────────────────────────────────────────────────
test('(FEAT-010) 夹具目录恰为三代（0.2.1-rc.2 / 0.3.0-rc.2 / 0.4.0-rc.1）——BM-2：代次覆盖不可缺', () => {
  assert.deepEqual(
    readdirSync(fixtureDir).sort(),
    FIXTURES.map((fixture) => fixture.file).sort(),
    '新增/删除代次必须同步更新本测试的判别期望与能力注册表',
  )
})

test('(FEAT-010) 夹具 schema 合法：schema/generatedBy/host 与文件名一致、包清单固定、描述符格式正确', () => {
  for (const { fixture, snapshot } of snapshots) {
    assert.equal(snapshot.schema, SNAPSHOT_SCHEMA)
    assert.equal(snapshot.generatedBy, GENERATED_BY)
    assert.equal(snapshot.host, fixture.version, 'host 字段必须与夹具文件名一致（代次是夹具的身份）')
    assert.deepEqual(Object.keys(snapshot.packages), [...SNAPSHOT_PACKAGES], '包清单必须与生成器 SNAPSHOT_PACKAGES 一致')

    for (const [name, entry] of Object.entries(snapshot.packages)) {
      if (entry.missing === true) {
        assert.equal(entry.version, null, `${name} 缺包条目 version 必须为 null`)
        assert.deepEqual(entry.descriptors, [], `${name} 缺包条目 descriptors 必须为空`)
        continue
      }
      assert.equal(entry.version, snapshot.host, `${name} 版本必须与宿主代次一致（同一棵树同代）`)
      assert.ok(Array.isArray(entry.descriptors), `${name}.descriptors 必须是数组`)
      for (const descriptor of entry.descriptors) {
        assert.match(descriptor, DESCRIPTOR_ID_PATTERN, `${name} 描述符 id 形态非法：${descriptor}`)
      }
      assert.equal(new Set(entry.descriptors).size, entry.descriptors.length, `${name} 描述符 id 必须唯一`)
    }

    // 描述符面本身的地板：remote 包必须是 100+ 张（0.2.1=135 / 0.3.0=170 /
    // 0.4.0=175 实证；数量塌陷 = 提取器或 bundle 形态漂移，夹具不可信）
    const descriptors = descriptorsOf(snapshot)
    assert.ok(descriptors.length > 100, `${fixture.file} 的 dsh-api-remotes 描述符数 ${descriptors.length} 低于地板 100`)
  }
})

// ── 关键三代判别（lead 验收要求：grep 级断言进测试）──────────────────────────
test('(FEAT-010) 夹具判别：0.2.1 含 session/modelCatalog 不含 models/catalog；0.3.0/0.4.0 反之', () => {
  for (const { fixture, snapshot } of snapshots) {
    const descriptors = descriptorsOf(snapshot)
    const presentHits = descriptors.filter((descriptor) => descriptor === fixture.present)
    const absentHits = descriptors.filter((descriptor) => descriptor === fixture.absent)
    assert.deepEqual(presentHits, [fixture.present], `${fixture.file} 必须恰有 1 张 ${fixture.present}`)
    assert.deepEqual(absentHits, [], `${fixture.file} 不得含 ${fixture.absent}`)
    // 方法名级（grep 语义）复核：两种拼接都不得出现
    const presentMethod = fixture.present.slice(fixture.present.indexOf('#') + 1)
    const absentMethod = fixture.absent.slice(fixture.absent.indexOf('#') + 1)
    assert.equal(descriptors.filter((descriptor) => descriptor.endsWith(`#${presentMethod}`)).length, 1)
    assert.equal(descriptors.filter((descriptor) => descriptor.endsWith(`#${absentMethod}`)).length, 0)
  }
})

// ── 夹具 × 契约窗口互证（核心判据）───────────────────────────────────────────
test('(FEAT-010) 夹具与契约窗口互证：能力绑定的窗口内描述符必须存在、窗口外必须不存在', () => {
  for (const { fixture, snapshot } of snapshots) {
    const descriptors = descriptorsOf(snapshot)
    const methodNames = descriptors.map((descriptor) => descriptor.slice(descriptor.indexOf('#') + 1))
    let checked = 0
    for (const capability of listCapabilities()) {
      for (const binding of resolveBindings(capability, snapshot.host)) {
        if (binding.kind !== 'method') continue
        const methodName = binding.value.replaceAll('.', '/')   // methods.models.catalog → models/catalog
        const hits = methodNames.filter((name) => name === methodName).length
        if (binding.inWindow) {
          assert.ok(hits >= 1, `${fixture.file}（${snapshot.host}）：能力 ${capability.id} 的窗口内绑定 ${binding.ref} → 描述符 ${methodName} 必须存在于夹具（窗口与夹具互证失败）`)
        } else {
          assert.equal(hits, 0, `${fixture.file}（${snapshot.host}）：能力 ${capability.id} 的窗口外绑定 ${binding.ref} → 描述符 ${methodName} 必须不存在（until/ since 窗口与夹具互证失败）`)
        }
        checked += 1
      }
    }
    assert.ok(checked >= 6, `${fixture.file} 参与互证的 method 绑定数 ${checked} 过少（注册表或夹具退化）`)

    // 矩阵行的代表绑定（doctor --json capabilities.rows）与全量绑定同一判据：
    // 若代表绑定是 method，窗口内必须存在、窗口外必须不存在。
    const matrix = capabilityMatrix(snapshot.host)
    for (const row of matrix.rows) {
      if (row.binding === null || row.binding.kind !== 'method') continue
      const methodName = row.binding.ref.slice('methods.'.length).replaceAll('.', '/')
      const hits = methodNames.filter((name) => name === methodName).length
      if (row.binding.inWindow) assert.ok(hits >= 1, `${fixture.file}：矩阵行 ${row.id} 的命中绑定 ${row.binding.ref} 必须存在于夹具`)
      else assert.equal(hits, 0, `${fixture.file}：矩阵行 ${row.id} 的命中绑定 ${row.binding.ref} 在窗口外不得存在`)
    }
  }
})

test('(FEAT-010) 代次绑定选择与夹具一致：0.2.1 → session.modelCatalog（legacy）；0.3.0/0.4.0 → models.catalog', () => {
  for (const { fixture, snapshot } of snapshots) {
    const matrix = capabilityMatrix(snapshot.host)
    const row = matrix.rows.find((candidate) => candidate.id === 'modelCatalog')
    assert.equal(row.status, 'ok', `${fixture.file}：模型目录能力必须命中断言窗口内的绑定`)
    assert.equal(row.binding.ref, fixture.expectedBinding, `${fixture.file}：模型目录首选绑定选择错误`)
    assert.equal(row.legacy, fixture.version.startsWith('0.2.'), `${fixture.file}：legacy 标记必须与代次一致（0.2.x legacy / 0.3.0+ 新面）`)
    assert.deepEqual(matrix.requiredAbsent, [], `${fixture.file}：三代已验证宿主上 required 能力不得窗口外`)
  }
})

// ── 生成器单测（F10：buildSnapshot 的版本回退/失败路径不靠夹具间接覆盖）──────────
test('(FEAT-010) 生成器契约：dsh 元包优先、无元包回退 remotes、缺包 missing、无版本 fail-closed（单前缀）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'host-snapshot-'))
  try {
    const root = join(dir, 'node_modules')
    const remotesDir = join(root, REMOTES)
    mkdirSync(remotesDir, { recursive: true })
    writeFileSync(join(remotesDir, 'package.json'), JSON.stringify({ name: REMOTES, version: '9.9.9-test' }))

    // ① 无 dsh 元包 → host 回退 dsh-api-remotes 版本；缺包不报错，记 missing:true
    const fallback = buildSnapshot(root)
    assert.equal(fallback.payload.host, '9.9.9-test')
    assert.equal(fallback.payload.packages[REMOTES].version, '9.9.9-test')
    assert.deepEqual(fallback.payload.packages[REMOTES].descriptors, [], '无 client.js 时描述符为空（不抛错）')
    for (const name of SNAPSHOT_PACKAGES.slice(1)) {
      assert.equal(fallback.payload.packages[name].missing, true, `${name} 缺包必须如实记 missing:true`)
      assert.equal(fallback.payload.packages[name].version, null)
      assert.deepEqual(fallback.payload.packages[name].descriptors, [])
    }
    assert.ok(fallback.warnings.some((warning) => warning.includes('client.js')), '缺 client 工件必须告警（不静默）')

    // ② dsh 元包存在时优先于 remotes 版本
    const metaDir = join(root, '@deepseek-ai', 'dsh')
    mkdirSync(metaDir, { recursive: true })
    writeFileSync(join(metaDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0-rc.2' }))
    assert.equal(buildSnapshot(root).payload.host, '0.3.0-rc.2', 'dsh 元包版本优先（桌面 asar 树形态）')

    // ③ remotes 版本为空 → 无法确定宿主版本，fail-closed 且消息不带双前缀
    rmSync(metaDir, { recursive: true, force: true })
    writeFileSync(join(remotesDir, 'package.json'), JSON.stringify({ name: REMOTES, version: '' }))
    assert.throws(
      () => buildSnapshot(root),
      (error) => error.code === 'HOST_VERSION_UNRESOLVED' && error.message.startsWith('无法确定宿主版本'),
      '空版本必须 fail-closed（快照必须带代次，拒绝猜测）',
    )

    // ④ dsh 元包与 remotes 都无版本 → 同样 fail-closed
    rmSync(remotesDir, { recursive: true, force: true })
    assert.throws(
      () => buildSnapshot(root),
      (error) => error.code === 'HOST_VERSION_UNRESOLVED' && error.message.startsWith('无法确定宿主版本'),
    )

    // ⑤ 目标树不可用 → TREE_UNUSABLE，消息单前缀（CLI 负责加 host-contract-snapshot:）
    assert.throws(
      () => buildSnapshot(join(dir, 'definitely-absent')),
      (error) => error.code === 'TREE_UNUSABLE' && error.message.startsWith('目标宿主树不存在或不是目录'),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
