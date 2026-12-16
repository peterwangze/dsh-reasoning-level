# 宿主兼容层 2.0 设计（v0.12.0，FEAT-010）

> 状态：设计稿（Coordinator 产出，待独立审查）
> 事故单元：MAINT-049（DSH 0.3.0 模型目录断点）
> 设计单元：FEAT-010（四项要求：减少依赖 / 单点解耦 / 严格看护 / 边界可调测）
> 证据基线：运行中 DSH 0.3.0-rc.2（`D:\app\dsh\resources\app.asar` 内 `dsh/package.json` = `@deepseek-ai/dsh-desktop-runtime@0.3.0-rc.2`），插件 v0.11.1（git `a642c16`）
> 前序设计：`docs/host-compat/design-0.7.6.md`（FEAT-001，单点契约模块）；`analysis-0.2.2-rc.5.md`

## 1. 事故 RCA：0.3.0 模型目录断点

### 1.1 事实链（全部可复验）

1. DSH 0.3.0-rc.2 的客户端 remote 面移除 `session.modelCatalog`，新增 `models.catalog`：
   - 描述符出处：asar 内 `dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js` 约偏移 129152，`"models/catalog": { service: "modelController", ... }`；
   - 官方消费先例：`dsh-client-ui-settings-models/lib/client.js` 的 `await this.ctx.remote.models.catalog()`，其 `inject` 含 `remote.models`；
   - 返回值是 `{ok, value}` 信封（`dsh-api-gateway/src/client/index.ts` L446-476 的 `invoke()`：成功 `{ok:true,value}`、失败 `{ok:false,error}`；官方消费 `dsh-client-ui-settings-models/lib/client.js` @91701 `catalog.ok && catalog.value.groups` 复核），`value` 形状 = `{ default?, routableProviders?, groups: [{ id, name, models: [{ id, name, reasoning?: { efforts: [{id,name}], defaultEffort? }, ... }] }] }`，与旧 `ModelCatalog.groups` 同形（超集）。**初版设计稿误记为裸对象，以本条为准**（dev-fix 实读纠正）。
2. 插件 v0.11.1 客户端 `hostApiFace().llm.models()`（`lib/client.js` L4301 附近）只调用 `remote.session.modelCatalog()`；`requireSession()` 以 `typeof session.modelCatalog !== 'function'` 判不可用并抛错（L4281-4285）。
3. 页面在 `api.llm.models({})` 的 `.catch(() => setCatalog({ list: [], grouped: [], groups: [] }))` 处**吞掉错误**（L3740 附近）——无 toast、无 contractWarn。
4. `probeTargets` 由 `catalog.groups` 派生（L3785-3793）→ 空数组 → 按钮 `disabled: probe.probing || probe.targets.length === 0`（L3194 / L3494 两处卡面）→ 用户截图中的「无法点击」。
5. `host-doctor` 对 0.3.0 asar 的结果：`PASS=10 FAIL=1 DRIFT=2`，其中 #4 FAIL 正是 `dsh-api-remotes 0.3.0-rc.2 session.modelCatalog 描述符缺席`；#6/#12 为锚串漂移（语义仍在：`dsh-agent-loop` 0.3.0 L1011-1012 的守卫仍提示 `use agent.model.select() before step preparation`；`dsh-agent` 0.3.0 `AgentModel.current()/select()` 与 `agent/status` 均在场）。
6. 测试基线 327/327 全绿——但全部锚定 0.2.x fixture，对 0.3.0 零覆盖。

### 1.2 为什么看护网没拦住（三重失效）

| 层 | 现状机制 | 失效原因 |
|----|----------|----------|
| 加载门控 | `dsh.client.inject` 声明 `remote.session` | 0.3.0 仍挂载 `remote.session` 命名空间（doctor 观测 contributions=35），**只删了其中一个方法**——门控只看命名空间存在性，看不到方法面 |
| 运行期健康 | `contractHealth`（宿主平面：`ctx.llm`/`settings`/事件） | 只覆盖**服务端**消费面；客户端 remote 面（`remote.*` 方法）没有任何健康投影。0.3.0 下宿主平面全 PASS，页面仍坏 |
| 离线判别 | `scripts/host-doctor.mjs` 13 条探针 | 正确捕获了 #4，但**不在任何自动流程里跑**（`npm test` 不调用、CI 不调用）；且探针把「锚串漂移」与「方法缺席」混在 FAIL/DRIFT 两个词里，没有代次语义 |

一句话：**看护只在开发者手动跑的时候存在**，且**同一条能力在三个平面（客户端适配层/宿主自检/doctor）各写一遍，没有共同的事实源**。

### 1.3 为什么用户看到的是灰按钮

失败被 `.catch` 归一为空目录，页面没有"这条数据为什么空"的概念；按钮禁用条件只表达"没有目标"，不表达"宿主契约缺失"。这是**边界可观测性**缺失，不是 UI 缺陷——同样的静默降级在 settings 面缺失时会重复出现。

## 2. 现状盘点：四个依赖平面 × 四项要求

| 平面 | 典型依赖 | 当前防护 | 差距 |
|------|----------|----------|------|
| A 宿主服务/事件 | `ctx.llm.*`、`settings` 服务、`agent/*` 事件、`webServer.register` | `contractHealth`（boot 时逐方法 typeof）+ `host-doctor` 探针 | 无代次概念；无 CI；`contractHealth` 不暴露"哪条绑定命中" |
| B 客户端 remote face | `remote.settings`(3 方法)、`remote.session.modelCatalog`、`remote.models.catalog` | `hostApiFace` 惰性解析 + fail-loud | 无方法面登记（只登记 namespace 名）；无健康投影；无回退链 |
| C 加载门控 | `dsh.client.inject` 三个包名 | 无 | 门控粒度=包，不是能力；加新包会让旧宿主整插件不加载 |
| D 构建/测试夹具 | devDeps 锁 0.2.1-rc.2、13 条锚串、单源镜像测试 | 单源镜像 deep-equal + 探针 | 夹具只锁一代；锚串漂移误报；`host-doctor` 无 JSON 输出、无法进 CI |

## 3. 目标架构：Host Capability Contract（HCC）

### 3.1 能力注册表（唯一事实源）

新增 `lib/host-capabilities.js`（纯数据 + 纯函数，无业务逻辑）：

```js
CAPABILITIES = {
  'settings.face': {
    plane: 'client', level: 'required',           // required = 缺失则该功能不可用（不是插件不可加载）
    bindings: [{ id: 'remote.settings', since: '0.1.2-rc.1', probe: { face: 'settings', methods: ['describe','update','replace','mutate'] } }],
    degrade: 'settings 页写入不可用（只读统计仍可用）',
  },
  'model.catalog': {
    plane: 'client', level: 'optional',
    bindings: [
      { id: 'remote.models.catalog',   since: '0.3.0-rc.2', shape: 'plain',    probe: { face: 'models',  methods: ['catalog'] } },
      { id: 'remote.session.modelCatalog', until: '0.2.x', shape: 'envelope', probe: { face: 'session', methods: ['modelCatalog'] }, legacy: true },
    ],
    preferred: 'own-endpoint:/reasoning-level-models',   // 自有端点优先，远端面只做回退
    degrade: '模型目录走自有端点；探测目标仍可生成',
  },
  // …
}
```

每个条目固定字段：`plane`（host/client/gate/build）、`level`（required/optional）、`bindings[]`（按新→旧排序，含 `since/until/legacy/shape/probe`）、`preferred`（自有替代面，如有）、`degrade`（缺失时用户可见后果）、`provenance`（宿主出处：包名+文件+锚串/偏移+已验证版本）。

`lib/host-compat.js` 保留为**宿主平面视图**：`HOST_EVENTS/HOST_SERVICES/HOST_REMOTE_CONTRACT/HOST_PROVENANCE` 改为从注册表投影生成（导出面不变，避免破坏既有消费者与测试），新增 `HOST_CAPABILITIES` 导出。

### 3.2 解析器（能力优先，而非命名空间优先）

客户端新增 `resolveCapability(ctx, id)`：
1. 按 `bindings` 顺序尝试，命中条件 = `face 存在 && 每个 method 是 function`；
2. 命中即返回 `{ ok: true, binding, face }`；归一化由每个 binding 的 `shape` 决定（`plain` / `envelope`）；
3. 全失败返回结构化对象 `{ ok: false, capability, tried: [{id, reason}], remedy }`——**不抛裸 TypeError**，由调用点决定 fail-loud 还是降级；
4. 结果**每次调用重新解析**（不跨 HMR/重挂载缓存），解析记录写入页面诊断状态。

`hostApiFace` 改为消费解析器；`settings` 面、`model.catalog` 面共用同一实现，消除"每个 face 各写一份 require"的重复。

### 3.3 三处消费，一套事实

| 消费方 | 用法 |
|--------|------|
| `lib/client.js` 适配层 | `resolveCapability` → 调 `binding`；失败时把 `tried/remedy` 透传给 UI |
| `lib/index.js` `contractHealth` | 增加 `hostCapabilities: { rows, summary }` 在场投影（已实现），随 `GET /reasoning-level-stats` 出网 |
| `scripts/host-doctor.mjs` | 对给定宿主树逐条执行 `probe`，输出 `{capability, plane, level, binding, detected, generation, remedy}` |

### 3.4 单源镜像

客户端不能 import 宿主模块（`makeRequire` 只允许 react），镜像段不可避免。约束升级为：
- 镜像只允许包含**注册表的数据子集**（不含函数）；
- `test/host-compat-single-source.test.mjs` 从 `host-capabilities.js` 真值 deep-equal 客户端镜像段（现状已做，扩展到新注册表）；
- `scripts/host-doctor.mjs` 直接 import 注册表（同平面，无需镜像）。

## 4. 四项要求 → 机制映射（DEC 级）

### 4.1 尽可能减少对 DSH 宿主的依赖
- 客户端数据面**自有端点优先**：`/reasoning-level-models`、`/reasoning-level-stats` 已由插件自注册；模型目录/探测目标/统计一律先走自有端点，remote 面只做回退。0.3.0 事故中这条路径本来就能救场（端点返回 `reasoning.efforts`，与 catalog 同形）。
- 宿主服务面只保留**不可替代**的：`settings.update/mutate/replace`（写配置的唯一合法面）、`llm.listProviders/listModels/resolveModelInfo`（模型能力枚举）、`agent.model.select`（原生选择面）。其余（如 `session.modelCatalog`）降级为 optional 回退。
- `package.json` 增 `engines.dsh`（已核实语义：存在即**唯一裁决**，忽略 peer 范围），下限取已验证最老代次、上限 `<0.4.0`——真正不兼容时由宿主在加载期拒绝并给出 `incompatible-version`，而不是运行期静默降级。

### 4.2 必须的接口/字段依赖单点维护
- 注册表即清单：方法面（不是仅命名空间）、返回形状（plain/envelope）、代次（since/until/legacy）、出处（provenance）四要素同处一条记录。
- 客户端镜像、doctor 探针、判别测试全部由清单驱动；新增/删除宿主方法只改一处 + 同步镜像段（测试强制）。
- `docs/host-compat/compat-matrix.md` 由注册表生成（`host:doctor --matrix`），版本 × 能力一张表，替代散落在注释里的"已验证版本"。

### 4.3 对依赖代码做严格校验与看护
- `host-doctor` 支持 `--json`、`--strict`（required 缺失即 exit 1；optional 缺失 exit 0 但报告）、`--root <dir|asar>`；默认自动发现运行中安装。
- `npm test` 增加 `test/host-contract-live.test.mjs`：存在宿主安装时对真实 asar 跑注册表探针（无安装则 SKIP，不阻断第三方 CI）。
- CI 增加 `host-contract` job：用两代 fixture（0.2.2-rc.5 / 0.3.0-rc.2 的契约快照 JSON，不含 asar）验证注册表与镜像一致、探针能区分代次。
- 运行期：`contractHealth.hostCapabilities` 随 stats 出网 → 页面「功能降级」胶囊可覆盖客户端面（现状只覆盖宿主面）。

### 4.4 依赖边界可调测
- 每条能力输出可读三元组：`detected/binding/remedy`；`--explain` 打印绑定尝试顺序与判定依据（哪个 face 缺、哪个方法不是 function）。
- 诊断 tab 增加「宿主契约」表（能力、状态、命中绑定、代次、修复建议），并提供"复制诊断 JSON"。
- 失败注入测试：构造缺 face / 缺方法 / 改名 / 返回形状不符 四类假 ctx，断言 (a) 页面不白屏、(b) 告警文案点名绑定、(c) 写入路径给出可操作错误。

## 5. 实施清单（文件级，含实际交付状态）

| # | 文件 | 变更 | 状态 |
|---|------|------|------|
| 1 | `lib/host-capabilities.js` | 新建：11 条能力 × 4 平面注册表、`resolveBindings/resolveCapabilities/requiredAbsent/capabilityMatrix`、`parseHostVersion/compareHostVersions`（单源）、`projectHostCapabilities`（切片 B） | 已交付 |
| 2 | `lib/host-compat.js` | 契约单一事实源：`faces.models`、`methods` 代次窗口 `since/until/legacy`、C2/C4/C8 台账（MAINT-049） | 已交付 |
| 3 | `lib/client.js` | 模型目录新面优先 + legacy 回退、探测目标自有端点优先、可见降级（MAINT-049）；诊断页能力矩阵（切片 B） | 已交付 |
| 4 | `lib/index.js` | `contractHealth.hostCapabilities` 在场投影（切片 B）；`engines.dsh` 未加（待发布决策） | 部分 |
| 5 | `scripts/host-doctor.mjs` | `--json`（`host-doctor/2`）、`--strict`（DRIFT→1、不可诊断→2）、能力矩阵（窗口层 status + 在场层 probeStatus + remedy）；`--explain/--matrix` 未实现（矩阵随文本输出） | 已交付（子集） |
| 6 | `test/host-capabilities.test.mjs` | 注册表完整性、反向覆盖、窗口解析、版本比较、深冻结、fail-closed | 已交付 |
| 7 | `test/host-contract-fixtures.test.mjs` | 双代夹具 ↔ 契约窗口互证、生成器 5 分支单测 | 已交付 |
| 8 | `test/host-contract-live.test.mjs` | 真 asar 活树测试（SKIP 语义） | 未交付（现有 `host-face-contract.test.mjs` 在 `DSH_HOST_TREE` 存在时已做活树断言，CI 无宿主故跳过） |
| 9 | `test/fixtures/host/*.json` | 0.2.1-rc.2（135 张）/ 0.3.0-rc.2（170 张）描述符快照 | 已交付 |
| 10 | `.github/workflows/ci.yml` | 现有 `node --test` 已覆盖夹具与能力测试（无需宿主树），不新增 job | 无需改动 |
| 11 | `package.json` | `files` 补 `lib/host-capabilities.js`；`engines.dsh` 未加（待发布决策） | 部分 |
| 12 | `README.md` / `VERIFICATION.md` | 兼容矩阵、doctor 用法、诊断页能力矩阵读法（切片 B） | 已交付 |

> MAINT-049 先行落地了代次窗口元数据与两处看护网代次化；FEAT-010 把它提升为能力注册表，doctor/夹具/诊断页复用同一判定。
> 未交付项（`--explain`、活树 CI job、`engines.dsh`）的理由与取舍见 §7。

## 6. 验收矩阵

| 场景 | 期望 |
|------|------|
| 0.3.0 真机：settings 页点「一键探测」 | 按钮可点；目标来自自有端点（即使 remote.models 全缺） |
| 0.3.0：remote.models 可用 | 目录走新面，形状归一正确；诊断显示 binding=`remote.models.catalog` |
| 0.2.x：只有 session.modelCatalog | 行为与 v0.11.1 一致；诊断显示 binding=`remote.session.modelCatalog`（legacy） |
| 两者都缺 | 页面仍渲染；告警点名两条绑定；按钮可用（自有端点）或明确禁用原因 |
| `host:doctor` 对 0.3.0 asar | 默认 exit 0（PASS=11 FAIL=0 DRIFT=2）；`--strict` exit 1（DRIFT 提升）；`--json` 输出 `schema=host-doctor/2`、能力矩阵命中 `models.catalog`（`#4=PASS`） |
| `host:doctor` 对 0.2.1 baseline | `--tree node_modules` → PASS=12 FAIL=0 DRIFT=0 SKIP=1，能力矩阵命中 legacy `session.modelCatalog` |
| `host:doctor --strict` 遇不可诊断（坏版本/坏树） | exit 2（fail-closed），`--json` 的 `exitCode=2`、`strictBlock.kind='undiagnosable'` |
| 双代夹具 ↔ 契约窗口互证 | 0.2.1 树含 `session/modelCatalog`、不含 `models/catalog`；0.3.0 树反之；窗口改错即红（变异 M1–M4 已验证） |
| 全量测试 | 373 全绿（基线 343 + 切片 A 30）；新增用例覆盖窗口、夹具、doctor CLI 三类失败注入 |

## 7. 风险

| 风险 | 缓解 |
|------|------|
| `engines.dsh` 下限设窄导致老用户插件被拒 | 下限取已验证最老代次（0.1.5-rc.2），上限 `<0.4.0`；发布前用 0.2.x/0.3.0 两代真机验证 |
| 自有端点优先后，端点实现差异导致数据不一致 | 端点与 catalog 归一为同一投影（`reasoning.efforts`/`defaultEffort`），并用同一组测试断言 |
| 注册表变成上帝模块 | 纯数据 + 3 个纯函数；业务判定留调用点；准入标准同 host-compat（答不出出处不许登记） |
| 镜像段手工双写 | deep-equal 测试 + 发布前 `host:doctor --matrix` 生成核对 |
| doctor 进 CI 后对旧代误报 | 代次由宿主版本号判定，锚串只作佐证；`legacy` 绑定缺失才 FAIL |

## 8. 替代方案与取舍

- **A. 只加方法回退，不做注册表**（最小补丁）：能修本次事故，但下一个方法改名仍静默；不满足"系统性优化"要求。
- **B. 客户端直接 import 宿主包读取方法表**：`makeRequire` 域限制（只有 react），不可行。
- **C. 每次启动扫描 asar 做自检**：成本高、插件不该依赖安装布局；改为"离线 doctor + 运行时 typeof 探针"两段式。
- **选定**：能力注册表 + 三平面投影 + 自有端点优先。

## 9. 与既有架构的关系

- `host-compat.js`（FEAT-001）不退场：它是**宿主平面视图**与跨版本接缝（settingsNamespace、resolveDshHomeSafe、observePeerResolution）。
- 新增的 `host-capabilities.js` 是**数据源**，两者是"清单 vs 视图"关系，避免把 32KB 的模块继续膨胀成上帝模块。
- 0.7.6 设计中的 C1-C7 客户端台账条目并入注册表 `plane: 'client'`，保留 touchpoint 名称作为 `id` 别名，保证历史证据可追溯。

## 10. 蓝军自检

- BM-1「注册表本身漂移」：测试断言每条 binding 的 `probe` 可执行且 `provenance` 非空；无出处的条目直接测试失败。
- BM-2「只有新代被覆盖」：双代 fixture 是 CI 的必跑项，任一缺失即失败。
- BM-3「告警又变成没人看的灰字」：降级信息同时进入 stats 出网字段与诊断表，用户可复制上报。
- BM-4「回退链掩盖真实缺失」：解析结果记录 `tried`，诊断表显示未命中原因；doctor `--strict` 对 required 面零容忍。
- BM-5「上帝模块」：注册表只允许数据与纯函数，禁止 import 业务模块。
