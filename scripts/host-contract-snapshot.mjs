/**
 * host-contract-snapshot — 宿主契约快照生成器（FEAT-010，设计
 * docs/host-compat/design-0.12.0.md §4.3/§5；双代夹具 test/fixtures/host/*.json 的唯一
 * 生成器）。
 *
 *   node scripts/host-contract-snapshot.mjs <hostTreeDir> [--out <file>]
 *
 * <hostTreeDir>：含 @deepseek-ai/* 的 node_modules 目录，或 profiles 目录（自动补
 * node_modules——复用 test/host-probes.mjs normalizeTreeRoot 单一实现点，与
 * host-doctor 的 --tree 归一化同源）。
 *
 * 输出（默认 stdout；--out 写文件，stdout 保持空，摘要走 stderr）：
 *   { "schema":"host-contract-snapshot/1", "host":"0.3.0-rc.2",
 *     "generatedBy":"scripts/host-contract-snapshot.mjs",
 *     "packages": { "@deepseek-ai/dsh-api-remotes": {
 *       "version":"0.3.0-rc.2",
 *       "descriptors":["@deepseek-ai/dsh-api-settings-controller#models/catalog", ...] }, ... } }
 *
 * 描述符提取（不执行宿主 bundle——快照生成必须只读、零副作用）：
 * dsh-api-remotes 的客户端 bundle 里每张 remote 描述符表编译为
 * `package:<宿主包>, methods:{ "<domain>/<method>": { service: ... } }` 字面量
 * （0.2.1-rc.2 为 pretty-print 的 `"x/y": {\n service: ... }`；0.3.0-rc.2 为压缩成
 * 三行的同构形态，实证见 HOST_PROVENANCE C4/C8）。运行时描述符 id =
 * `<package>#<domain>/<method>`（test/host-probes.mjs CONTROLLER_OF/descriptorIdOf
 * 同一构造规则）。提取器按 spec 出现顺序切段归属，逐段匹配 `"<domain>/<method>":
 * { service:` —— 段外无归属的键不存在（生成器自检：全量键数 === 归属键数，不等即
 * stderr 告警并提示 bundle 形态漂移）。
 *
 * 包清单固定为插件实际依赖的 6 个（见 SNAPSHOT_PACKAGES）；缺包不报错，条目记
 * `"missing": true`（夹具要能表达「该代次没有这个包」）。宿主版本 = 树内
 * @deepseek-ai/dsh 元包版本，缺席时回退 dsh-api-remotes 版本（0.2.x devDeps 树
 * 无元包；与 host-doctor 能力矩阵的版本回退同规则）。
 *
 * 退出码：0 = 成功；2 = 用法错误 / 目标目录不可解析 / 宿主版本不可解析。
 *
 * @module dsh-reasoning-level/scripts/host-contract-snapshot
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { normalizeTreeRoot } from '../test/host-probes.mjs'

/** 快照 schema 标识（夹具测试断言）。 */
export const SNAPSHOT_SCHEMA = 'host-contract-snapshot/1'

/** 生成器标识（写进快照，夹具测试断言）。 */
export const GENERATED_BY = 'scripts/host-contract-snapshot.mjs'

/** 插件实际依赖的宿主包清单（固定顺序 = 快照键序，便于 diff）。 */
export const SNAPSHOT_PACKAGES = Object.freeze([
  '@deepseek-ai/dsh-api-remotes',
  '@deepseek-ai/dsh-agent-loop',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-settings',
  '@deepseek-ai/dsh-host-webserver',
  '@deepseek-ai/dsh-client-ui-settings',
])

const USAGE = '用法：node scripts/host-contract-snapshot.mjs <hostTreeDir> [--out <file>]（hostTreeDir = 含 @deepseek-ai/* 的 node_modules 目录或 profiles 目录）'

// ── 描述符字面量提取（只读文本；两代 bundle 形态实证见模块注释）──────────────
// 段界 = `package:` + `methods:{` 字面量起点；同段内 `"<domain>/<method>": { service:`
// 即一张描述符。两代 bundle 的空白/引号形态不同，正则用 \s* 与三引号族吸收。
const SPEC_PATTERN = /package\s*:\s*(["'`])([^"'`]+)\1\s*,\s*methods\s*:\s*\{/g
const DESCRIPTOR_PATTERN = /(["'`])([A-Za-z][A-Za-z0-9_-]*\/[A-Za-z][A-Za-z0-9_-]*)\1\s*:\s*\{\s*service\s*:/g

/**
 * 从 bundle 源码提取描述符 id（`<package>#<domain>/<method>`，保持 bundle 顺序）。
 * @param {string} source
 * @returns {string[]}
 */
export function extractDescriptors(source) {
  const specs = []
  let match
  SPEC_PATTERN.lastIndex = 0
  while ((match = SPEC_PATTERN.exec(source)) !== null) {
    specs.push({ packageName: match[2], start: match.index, methodsOpen: match.index + match[0].length - 1 })
  }
  const descriptors = []
  for (let i = 0; i < specs.length; i += 1) {
    const end = i + 1 < specs.length ? specs[i + 1].start : source.length
    const slice = source.slice(specs[i].methodsOpen, end)
    let key
    DESCRIPTOR_PATTERN.lastIndex = 0
    while ((key = DESCRIPTOR_PATTERN.exec(slice)) !== null) descriptors.push(`${specs[i].packageName}#${key[2]}`)
  }
  return descriptors
}

/** bundle 内全量描述符键（生成器自检用：与归属键数不等 = 有键未被段归属）。 */
function countDescriptorKeys(source) {
  DESCRIPTOR_PATTERN.lastIndex = 0
  return [...source.matchAll(DESCRIPTOR_PATTERN)].length
}

// ── 树读取（只读）──────────────────────────────────────────────────────────
function readManifest(dir) {
  const file = join(dir, 'package.json')
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** 包内 client 工件路径（仓库/宿主统一布局 lib/client.js；允许包根 client.js）。 */
function clientFileOf(dir) {
  for (const candidate of [join(dir, 'lib', 'client.js'), join(dir, 'client.js')]) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

/**
 * 生成快照负载（纯读取）。
 * @param {string} hostTreeDir 含 @deepseek-ai/* 的 node_modules 或 profiles 目录
 * @returns {{payload:object, warnings:string[]}}
 */
export function buildSnapshot(hostTreeDir) {
  const root = normalizeTreeRoot(hostTreeDir)
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    const error = new Error(`目标宿主树不存在或不是目录：${root}（原始输入 ${hostTreeDir}）`)
    error.code = 'TREE_UNUSABLE'
    throw error
  }
  const warnings = []
  const packages = {}
  for (const name of SNAPSHOT_PACKAGES) {
    const dir = join(root, name)
    const manifest = readManifest(dir)
    if (manifest === null) {
      packages[name] = { version: null, descriptors: [], missing: true }
      continue
    }
    const clientFile = clientFileOf(dir)
    const descriptors = clientFile === null ? [] : extractDescriptors(readFileSync(clientFile, 'utf8'))
    if (name === '@deepseek-ai/dsh-api-remotes') {
      if (clientFile === null) {
        warnings.push('dsh-api-remotes 包内无 client.js（lib/client.js）——描述符为空，夹具测试将判红；确认树布局')
      } else {
        const source = readFileSync(clientFile, 'utf8')
        const attributed = descriptors.length
        const total = countDescriptorKeys(source)
        if (total !== attributed) {
          warnings.push(`描述符提取自检失配：bundle 内 ${total} 张描述符键，仅 ${attributed} 张归属到包段——bundle 形态可能漂移（查 package:/methods:{ 字面量布局），手工复核`)
        }
        if (attributed === 0) {
          warnings.push('dsh-api-remotes 描述符提取为 0——bundle 形态可能漂移（0.2.1/0.3.0 实证形态见脚本注释），手工复核')
        }
      }
    }
    packages[name] = { version: typeof manifest.version === 'string' ? manifest.version : null, descriptors }
  }
  // 宿主代际：dsh 元包优先（桌面 asar 树）；0.2.x devDeps 树无元包 → dsh-api-remotes
  // 版本（契约关键包，与 host-doctor 能力矩阵同回退规则）。都没有 = fail-closed。
  const metaVersion = readManifest(join(root, '@deepseek-ai', 'dsh'))?.version
  const host = typeof metaVersion === 'string' && metaVersion !== ''
    ? metaVersion
    : packages['@deepseek-ai/dsh-api-remotes'].version
  if (typeof host !== 'string' || host === '') {
    const error = new Error(`无法确定宿主版本——${root} 内既无 @deepseek-ai/dsh 元包版本，也无 @deepseek-ai/dsh-api-remotes 版本（快照必须带代次，拒绝猜测）`)
    error.code = 'HOST_VERSION_UNRESOLVED'
    throw error
  }
  return {
    payload: { schema: SNAPSHOT_SCHEMA, host, generatedBy: GENERATED_BY, packages },
    warnings,
  }
}

// ── CLI ────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { hostTree: undefined, outFile: undefined, help: false, errors: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--out') {
      const value = argv[i + 1]
      if (value === undefined || value === '') out.errors.push('--out 需要一个文件路径')
      else { out.outFile = value; i += 1 }
    } else if (arg.startsWith('--out=')) {
      const value = arg.slice('--out='.length)
      if (value === '') out.errors.push('--out= 需要一个文件路径')
      else out.outFile = value
    } else if (arg === '--help' || arg === '-h') {
      out.help = true
    } else if (arg.startsWith('-')) {
      out.errors.push(`未知参数：${arg}（仅支持 <hostTreeDir> 与 --out <file>）`)
    } else if (out.hostTree === undefined) {
      out.hostTree = arg
    } else {
      out.errors.push(`多余参数：${arg}（只接受一个宿主树目录）`)
    }
  }
  if (!out.help && out.hostTree === undefined && out.errors.length === 0) out.errors.push('缺少 <hostTreeDir> 参数')
  return out
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log(USAGE)
    process.exit(0)
  }
  if (args.errors.length > 0) {
    console.error(`host-contract-snapshot: 参数错误——${args.errors.join('；')}\n${USAGE}`)
    process.exit(2)
  }
  let built
  try {
    built = buildSnapshot(args.hostTree)
  } catch (error) {
    console.error(`host-contract-snapshot: ${error?.message ?? error}`)
    process.exit(2)
  }
  for (const warning of built.warnings) console.error(`host-contract-snapshot: ⚠ ${warning}`)
  const json = `${JSON.stringify(built.payload, null, 2)}\n`
  if (args.outFile === undefined) {
    process.stdout.write(json)
    return
  }
  const outFile = resolve(args.outFile)
  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, json)
  const remotes = built.payload.packages['@deepseek-ai/dsh-api-remotes']
  console.error(`host-contract-snapshot: 已写入 ${outFile}（host=${built.payload.host}；dsh-api-remotes 描述符 ${remotes.descriptors.length} 张）`)
}

const isMainModule = process.argv[1] !== undefined
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMainModule) main()
