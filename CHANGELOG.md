# Changelog

## 0.12.1 (2026-12-29)

### Fixed
- **DSH 0.4.0-rc.1：`timer` 服务迁移导致插件整块不激活（MAINT-051）**：0.4.0-alpha.2 起 timer 服务键改为 `std:timer`，静态注入旧 `timer` 会等待永不满足的依赖。插件静态 `inject` 现在只声明 `llm`；boot 重试改用自有 `setTimeout` + `ctx.effect` 清理，并加 `bootRetryDisposed` 守卫，确保 dispose 后在途 `applyLevel()` 晚到也不会再排重试。
- **DSH 0.4.0-rc.1：`agent/request-error` 被 `agent/request-finish` 取代，自愈黑名单失效（MAINT-051）**：同时监听新旧事件并解析两代 payload（旧 `provider`/`failure` → 新 `config.provider/model`、`reason.failure`）。只有 `error`/`aborted` 且 `failure` 带明确 reasoning-effort 拒绝证据才写入会话黑名单；finish 与 `llm/stream` 两条路径共用同一判定，普通取消不记；所有 handler 保持 `next()` 调用链。
- **DSH 0.4.0-rc.1：子 agent 被误当根会话，显式推理档位被覆盖**：`AgentRegistry.roots()` 自 0.2.1-rc.3 起已移除，旧回退 `list.includes(agent)` 恒为真。现在无 `roots()` 时按 `session.header.origin === 'subagent'`、`delegationDepth > 0` 或 `options.subagentDepth > 0` 判子会话：有显式 effort 不覆盖，缺省才补全；旧宿主有 `roots()` 时保持原行为。
- **host-doctor 对 0.4.0 的契约探针适配（FEAT-012）**：#2 事件名按 `HOST_EVENT_CONTRACT` 半开窗口选择（旧 `agent/request-error` / 新 `agent/request-finish`）；#6 同时识别 `@deepseek-ai/dsh-agent/lib/index.js` 的 effort schema 新位置；#12 识别 `dsh-agent` 的 `AgentModel`（`current/select`）并保留 0.2.1 legacy 分支；探针锚只认运行时入口 `lib/index.js`，不被 `lib/types` 或 `typert.host.js` 元数据副本假绿。

### Added
- **host-doctor 第 14 条探针**：校验 `HOST_SERVICES.serverInject` 每个静态注入键在目标宿主有真实服务提供者锚（`llm → dsh-llm 'super(ctx, "llm")'`；`timer`/`std:timer` 等未知键 fail-closed，防止静态注入静默阻断插件激活）。
- **0.4.0-rc.1 契约夹具（第三代）**：`test/fixtures/host/0.4.0-rc.1.json`（175 张描述符，含 `models/catalog`、不含 `session/modelCatalog`）；三代夹具 ↔ 能力窗口互证，旧两代夹具保持通过；新增合成宿主树探针测试 33 条（总测试 448）。
- README / VERIFICATION 更新到 0.4.0-rc.1 兼容矩阵、14 条探针、doctor 两代用法与未做真机加载验证的边界。

### Notes
- 版本 0.12.0 → 0.12.1（PATCH）。配置 schema 无变更；无数据迁移；`engines.dsh` 仍未声明。
- **若 DSH 升级到 0.4.0 时已自动移除或停用旧版插件，发布后请重新安装/启用并完全退出重开 DSH。**
- 质量依据：`node --test test/*.test.mjs` **448/448**；`client-smoke` OK；`host:doctor` 0.4.0-rc.1 活树 **P14/F0/D0/S0 exit 0**（`--strict` exit 0，`--json` 单行 schema host-doctor/2）、0.2.1-rc.2 基线 **P13/F0/D0/S1**（#13 预期 SKIP）exit 0；真实 Cordis 4.3.0 引擎探针证明仅注入 `llm` 时插件可激活、dispose 清理/race 安全、aborted 双路径一致；`npm pack` 14 文件。
- 审查：MAINT-051 首轮 NEEDS_CHANGE（dispose 后重试排程）→ 返工 → **APPROVED_WITH_NOTES/0**；FEAT-012 首轮 APPROVED_WITH_NOTES（F1/F6 假绿风险）→ 返工 → **APPROVED_WITH_NOTES/0**；REL-018 发布审查 **APPROVED_WITH_NOTES/0**。
- 验证边界：doctor 证据来自 0.4.0-rc.1 `app.asar` 提取树的静态契约验证；尚未在真实 0.4.0-rc.1 桌面进程内重新加载本插件做端到端金丝雀。

## 0.12.0 (2026-12-16)

### Fixed
- **DSH 0.3.0 模型目录方法迁移让「一键探测」永久变灰（MAINT-049）**：0.3.0-rc.2 移除了 `remote.session.modelCatalog`，改为 `remote.models.catalog`（0 参、经 gateway 返回 `{ok,value}` / `{ok,error}` 信封）。插件此前只调旧面并吞掉异常，导致探测目标为空、按钮 disabled 且页面不说明原因。现在按「新面优先（信封/裸值双兼容）→ 仅命名空间或方法缺席才回退 legacy」解析；两条绑定都缺时页面顶部以 `role="alert"` 点名两条绑定，按钮 title 同源。探测目标优先自有端点 `/reasoning-level-models`，catalog 仅作回退。

### Added
- **宿主能力注册表（FEAT-010）**：`lib/host-capabilities.js` 登记 11 条能力 × 4 个依赖平面（client-remote / host-service / host-event / loader-seam），绑定只引用契约与台账、不复制代次窗口；导出 `resolveBindings/resolveCapabilities/requiredAbsent/capabilityMatrix` 与单源版本比较器（`test/host-probes.mjs` 改为复用，不再双写）。
- **host-doctor 能力矩阵与退出码语义（FEAT-010）**：`--json`（schema `host-doctor/2`，单行、无 ANSI）、`--strict`（DRIFT → 1；能力矩阵不可诊断 → 2，fail-closed）；文本输出在摘要后追加能力矩阵（窗口层 status + 在场层探针状态 + remedy），旧输出逐行保留、退出码仍在末行。
- **双代契约夹具与生成器（FEAT-010）**：`scripts/host-contract-snapshot.mjs` 从宿主树提取描述符快照；0.2.1-rc.2（135 张）与 0.3.0-rc.2（170 张）入库，测试强制夹具 ↔ 契约窗口互证（半开区间，改窗口即红）。
- **运行时能力投影与诊断页矩阵（FEAT-011）**：`contractHealth.hostCapabilities` 随 stats 出网（服务 / 事件 / loader 接缝 / 原生选择实测四类观测；畸形输入不抛、异常降级不影响启动）；设置 → 诊断新增「宿主能力矩阵」卡（宿主 7 行 + 客户端自报 3 行、5 列、`present/absent/unknown` 三态、加载中/失败/空矩阵/旧宿主四形态文案）。
- 兼容矩阵、doctor 用法与退出码、诊断页读法写入 README 与 VERIFICATION；`package.json files` 补 `lib/host-capabilities.js`（打包 14 文件）。

### Notes
- 版本 0.11.1 → 0.12.0（MINOR）。配置 schema 无变更；无数据迁移；`engines.dsh` 未声明（保持对 0.1.x/0.2.x 用户的安装兼容）。
- 安装或更新后请**完全退出并重开 DSH**。
- 质量依据：`node --test test/*.test.mjs` **400/400**；`client-smoke` OK；`host:doctor` 0.3.0-rc.2 活树 P11/F0/D2、0.2.1-rc.2 锁版基线 P12/F0/D0/S1（两代 exit 0）；`npm pack` 14 文件；独立审查：MAINT-049 R1、FEAT-010 R1、FEAT-011 R2 均 **APPROVED_WITH_NOTES/0**（报告见 `.governance/review-*-report.md`）。

## 0.11.1 (2026-11-24)

### Fixed
- **`/probe` 路由不再把失败结果写进 `lastProbe`（MAINT-046）**：「无候选档位」等带 `error` 的探测结果此前仍会落盘为 `pending-apply`，把已 `converged` 的模型降级为「待固化」——现在与 `/probe/apply` 同口径，带非空 `error` 的结果不写 `lastProbe`，原定论保持不变。
- **`/probe` 客户端成功判定补 `response.ok`（MAINT-047）**：非 2xx 响应即使 body 无 `error` 字段也不进入固化（对称防御；当前服务端非 2xx JSON 恒带 `error`，此前不可达）。
- **`probeTargets` 过滤空 `group.id`（MAINT-047）**：避免目录出现空 provider 时让计划覆盖率校验静默永久回退全量探测。
- **计划覆盖率补反向校验（MAINT-047）**：服务端计划若含目标之外的 key，整份作废回退全量（此前只校验 targets ⊆ covered）。
- **`error` 判定口径四处统一（MAINT-046/047）**：`planProbe`、`/probe` 路由、`/probe/apply` 与客户端一致，只认「字符串且非空」——非字符串 `error` 不再触发 `probe-error`。
- `contractHealth.peers` 投影改浅拷贝，与 `agentSelection` 一致（MAINT-045）。

### Changed
- 探测摘要追加失败计数：「（N 个探测失败，未写回——下次仍会重测）」，让「实测 X/Y」与「写回 N 处」口径可对账（MAINT-047）。

### Notes
- 版本 0.11.0 → 0.11.1（PATCH）。配置 schema 无变更；无数据迁移。
- 安装或更新后请**完全退出并重开 DSH**。
- 质量依据：主树 `node --test` **327/327**；`client-smoke` OK；`host:doctor` 13/13 PASS DRIFT=0；`npm pack` 13 files；独立审查：Code Reviewer R0 三任务（MAINT-046/047/045）**APPROVED_WITH_NOTES/0**；Release Reviewer R0 **APPROVED_WITH_NOTES/0**。

## 0.11.0 (2026-11-23)

### Added
- **增量探测（FEAT-009）**：「一键探测思考档位」不再每次重测全部模型——先向新增的 `POST /reasoning-level-stats/probe/plan` 取计划，只实测「从未探测 / 上次有阻塞档位 / 写回失败 / 声明待固化」的模型，其余沿用上次持久化结果（`llm-reasoning.lastProbe`），结果表标注「沿用上次结果」。本机活体实测（v0.11.0 真机 `/probe/plan`，14 个模型目录）：5 个需重测 / 9 个沿用，请求数 98 → 35、参与固化的模型数 14 → 5。判定逻辑抽为纯模块 `lib/probe-plan.js`（零宿主依赖）。
- **新配置的模型自动重测**：从未探测的模型，以及「上次因不在 llm-pi-ai 配置而仅展示、之后已加入配置」的模型，都会被重测并固化（计划原因 `config-changed`）。
- **全量重探（FEAT-009）**：观测视图工具栏新增「全量重探（忽略已有结果）」按钮——供应商升级模型能力、或手工改动过能力声明时使用。
- **host-doctor 活树源 v2（MAINT-043）**：桌面版宿主包内化 `app.asar` 后自动定位/提取活树（`tmp/doctor-asar-cache` 脏检查）+ 代际守卫 + Zip-Slip 段校验；旧缺省幻影树改为醒目 STALE 警示；相对 `--tree` 归一化为绝对路径；`scripts/extract-asar.mjs` 零依赖 asar 读取器。
- **加载器接缝档案化（FEAT-008）**：桌面加载器解析契约入 `HOST_LOADER_SEAM`（S13 台账）+ doctor 探针 #13 + `contractHealth.peers` 观测（fail-soft）。

### Changed
- **探测失败不污染结果**：探测请求失败（超时/断网/服务端返回 `error`）只显示在本次结果表，不写回能力声明、不改写 `lastProbe`——该模型下次仍会被重测。客户端与服务端双侧守卫（`/probe/apply` 跳过带 `error` 的结果行）。
- **计划不可用自动回退**：`/probe/plan` 网络错误 / 非 2xx / 响应形状不符 / 计划未覆盖全部目标 → 回退为全量探测，行为与旧版一致。
- **探测健壮性**：重复点击守卫（同步连点只跑一轮）；任何异常 `finally` 复位「测试中」状态；计划请求独立 15s 超时。
- **看护基线轮换（MAINT-044）**：compat 镜像树升级到 DSH 0.2.2-rc.5（dsh-* 0.2.2-rc.5 + cordis 4.1.0 + schemastery 3.19.0 + zod 4.6.6）。

### Fixed
- `host-doctor` 相对 `--tree` 在 Linux 上的夹具平台性问题（CI run 44457978424 红→绿，MAINT-043 返工）。

### Notes
- 版本 0.10.0 → 0.11.0（MINOR）。配置 schema 无变更（`lastProbe` 形状不变），旧配置零迁移；新增端点 `/probe/plan` 与既有 `/probe` 同回环门控。
- 安装或更新后请**完全退出并重开 DSH**，以加载新的 server 代码。
- 操作边界：手工清空/修改某模型的 `llm-pi-ai` 能力声明后，增量不会自动恢复——请用「全量重探」（MAINT-046 后续评估当前态对账）。
- 质量依据：主树 **321/321**；`client-smoke` OK；`host:doctor` 13/13 PASS DRIFT=0；`npm pack` 13 files；独立 Code Reviewer R0 **NEEDS_CHANGE/1**（失败探测行被固化）→ R1 **APPROVED_WITH_NOTES/0**；Release Reviewer R0 **APPROVED_WITH_NOTES/0**。

## 0.10.0 (2026-11-11)

### Added
- **统一模型管理工作台（UX-004）**：设置页重构为「模型 / 默认与预设 / 观测 / 诊断」四视图。模型按**模型提供商**分组，支持搜索、提供商筛选、仅显示自定义；每行一个「配置来源」开关（跟随全局 ↔ 自定义），点击行展开详情按维度编辑。旧 7 条写入口（enabled / level / syncDefaultAgent / models 增改删 / purposes×2）全部保留。
- **思考强度（主功能）**：行级「跟随全局」= 思考强度 + 多模态 + 采样参数全部继承；详情里逐维度设置「跟随全局思考强度（最大）」或指定档位，并回显来源与生效值。
- **多模态能力（主功能，FEAT-007）**：图像能力开关写 pi-ai `models[].input` / `modelOverrides[].input` 与 DeepSeek `models[].inputModalities` 三个写点；写入前登记 previous，撤销只恢复插件写入值，用户手改不被覆盖；关闭插件可还原。
- **采样参数（通用配置，FEAT-007）**：temperature / maxTokens 运行时注入（只填调用方未给出的值，显式值优先，探测请求跳过）；topP / topK 可保存与展示，但 DSH 0.2.2 的 `GenerateOptions` / `LlmCallControls` 无对应字段，界面标注「预留」，绝不注入。`lib/param-registry.js` 提供 min/max/step/hostSupport 扩展点。
- **预设**：精确 / 均衡 / 创意 / 自定义，作用于全局默认参数；模型级覆盖优先。
- **模型信息端点**：`/reasoning-level-models` 投影路由、模型能力、参数注册表与契约健康（60s 缓存、并发合并、回环门控、永不 500）。

### Changed
- **数字参数输入改为失焦/回车提交**：输入过程中（`0.`、`0.65`）不再触发保存，Escape 取消，非法值只显示内联错误不写入。
- **隐藏第三方路由版**：`xxx-router` 是其他插件的产物，界面完全不显示（不占行、分组、筛选与计数）；写入时内部与主版本同步。
- **探测文案纠偏**：按钮改为「一键探测思考档位（写回模型能力声明）」——探测只测思考档位，不修改采样参数、多模态与全局默认。
- 界面术语统一「模型提供商」，跟随类控件一律标注来源与当前生效值。

### Fixed
- **改设置不生效（需重启）**：设置变更在 dsh-hmr 事务内派发，旧的同步 apply 触发 `HMR transactions cannot be nested`。改为事务外调度 + first-wins 合并 + 自写抑制 + 有限重试；隔离 0.2.1 实测等级切换 0.6–1.7s、宿主 1.1–3.0s 收敛。
- **所有权台账陈旧**：宿主已等于目标值时旧实现跳过写台账，导致关闭插件无法还原原值。现按 deepseek / 多模态 / 路由三处自愈，保留原始 previous，未持有所有权时不凭空 claim。
- **模型信息端点**：缓存失效、回环门控、单点降级补齐；空目录 + 端点 404 不再永久 loading，15s 超时后降级目录。

### Notes
- 版本 0.9.2 → 0.10.0（MINOR）。schema 只追加可选字段（`defaults` / `modelParams` / `modelInput` / `appliedInputs`），旧配置零迁移；包名、命名空间 `llm-reasoning`、section id `reasoning-level` 均未变。
- 安装或更新后请**完全退出并重开 DSH**，以加载新的 server 代码。
- topP / topK 目前仅保存与展示；宿主提供字段后经 `lib/param-registry.js` 的 `hostSupport` / `apply` 扩展点启用。
- 质量依据：主树 **246/246**、compat 0.2.2 **246/246**、root **509/509**；`client-smoke` OK；`host:doctor` 12/12；`npm pack` 12 files；真实 0.2.2 桌面 15 模型 / 7 模型提供商 / 控制台零错误；独立审查 FEAT-007 R2 与 UX-004 R2b 均 APPROVED_WITH_NOTES（P0/P1=0，unresolved_blockers=0）。

## 0.9.2 (2026-11-07)

### Fixed
- **DSH 0.2.2 升级后推理等级失效且可能中断会话（MAINT-042）**：0.2.2 的 `dsh-agent-loop` 在步骤准备后对 `agent/request` 加了等值守卫——插件旧的「瀑布注入」路径改 `reasoningEffort` 会让**整步直接失败**；同时 0.2.2 会话的模型选择（`AgentModel.select()`）会覆盖适配器配置默认值，导致「全局默认等级已写进配置，但输入区仍显示 High」。修复：新增**原生选择执行面**——在 `agent/status(running)` 的合法窗口内（步骤准备前）同步调用 `agent.model.select()` 把全局默认（或模型级覆盖）落到会话选择上；root 会话首次出现/切换模型/目标档变化时对齐，同一路由后续**尊重你在模型选择器里的手动选择**，子 agent 只补缺省、绝不覆盖显式预设；经验黑名单（曾被网关拒绝的档位）同样不会被写入。旧宿主（0.2.1-rc.x，无 AgentModel）的注入路径逐字保留——能力探测只看真实方法是否存在，不猜宿主版本。
- **启动竞态：`agent-default-model` 条目晚激活时全局同步被静默跳过（MAINT-042 附带）**：boot 重试原先只盯 `llm-pi-ai`；现在 `syncDefaultAgent` 开启时 `agent-default-model` 条目缺席也会重试（上限不变），且 settings 就绪后对已存在的会话补一次对齐（sweep）。

### Changed
- 宿主契约面（`lib/host-compat.js` 单源）新增 0.2.2 触点登记：事件 `agent/created` / `agent/status`、服务 `agents`、方法面 `HOST_AGENT_METHODS`，出处台账 S8 重写为双代判别、新增 S12 行。
- 兼容性看护升级（FEAT-006）：`host:doctor` 扩为**十二触点**——探针 #6 改为「守卫锚/注入点锚」双代判别（未知代次直接 FAIL 而非假绿），新增探针 #12（`agent/status` 发射时机 + `model.select/current` 锚点 + 时序校验）；事件探针覆盖 `agent/status`。`dsh-client-ui-settings` / `dsh-client-locale` 增锁 devDeps，C6 探针从降级路径升级为真实解析。
- 统计端点新增 `contractHealth.agentSelection`（`mode: native | legacy | unknown` + 最近目标档/错误）——宿主升级断接时在统计面第一时间可见。

### Notes
- **用户可见行为变化（REVIEW R0 F11）**：在 0.2.2 宿主上，首见对齐/切换模型对齐会向会话写入一条持久 `model/selection` 记录（宿主自有机制、幂等去重，与宿主模型选择器同通道）——会话历史里可见，属预期行为。
- **兼容矩阵**：同时支持 0.2.1-rc.x 与 0.2.2-rc.x 宿主（双树测试互证；混装环境按逐宿主能力探测覆盖——机制上适用，未做混装直测）。
- **升级**：`dsh plugin update`（或重装）+ 重启 DSH，无需卸载、无数据迁移。
- 质量依据：双树全量回归 **338/338**（0.2.1-rc.2 锁版基线 + 0.2.2-rc.1 镜像树同套件）、`host:doctor` 双树 **12/12 PASS DRIFT=0**、`client-smoke` exit 0、`npm pack` 10 files、CI success（run 42339112134）、独立 Code Reviewer R0 APPROVED_WITH_NOTES（P1/P2 全闭环）、用户 0.2.2 真机验收通过（official/account 路由显示全局 Max）。

## 0.9.1 (2026-10-22)

### Fixed
- **账号版 DeepSeek 适配器的默认等级完全不生效（MAINT-041）**：用户报障「全局默认设 max，`DeepSeek-V4.1-Flash` 仍显示 High」。根因：`deepseek-account` 路由由 `@deepseek-ai/dsh-llm-deepseek-account` 注册（设置 ns = entry id `llm-deepseek-account`，出厂 `reasoningEffort: high`），**不在 `llm-pi-ai.providers` 里**；插件此前只同步 `llm-deepseek`（API Key 版），账号版一次都没写过，等级永远停在适配器默认值。现在两条 DeepSeek 适配器路由表化，各自独立同步与持有所有权台账；适配器未安装（设置节不存在）时不写、不落台账。
- **模型级默认对这两条路由静默失效（MAINT-041）**：`agent/request` 注入要求「已知该模型支持的档位」，而该信息只来自 `resolveModelInfo`，拿不到就放弃注入。现按**文档化契约**兜底为 `off/low/high/max`（official 版为代码常量 `OFF/LOW/HIGH/MAX_REASONING_EFFORT`，account 版 README 明写「每个模型都提供 off、low、high、max」），且仅在该适配器确实安装时兜底；真实上报更宽的档位时以真实上报为准。
- **所有权台账的 `original` 从未落盘（REVIEW-REL-012-R0 P1）**：schemastery 会把**缺席的嵌套 object 字段物化成 `{}`**，旧判据只看「是不是对象」→ 永远判成「台账已存在」→ `original` 恒为 `undefined` → 被 `dsh-settings` 的 `cloneJsonShaped` 剥掉。真机 profile 实证：`applied.deepseek` 与 `applied.deepseekAccount` 都只有 `level`、没有 `original`——于是「关闭插件还原用户原值」实际一直没生效（只能 unset 回落适配器默认）。现以「有 `level` 才算持有所有权」为判据（空对象视同缺席），且原值在写之前捕获、绝不写 `undefined`；升级用户台账缺 `original` 时走 `unset`（不把插件自己写的值当成用户原值再写一遍）。
- **所有权台账写入竞态（MAINT-041）**：`applied` 台账是非串行 read-modify-write，两条路由紧邻写入时都读到同一份旧缓存、后写覆盖先写，导致 API Key 版的「原始值」丢失、关闭插件无法还原。改为 promise 链串行，并在写落定后再失效 describe 缓存。
- **探测归因误报（MAINT-041）**：`deepseek-account` 的模型在探测结果里被显示成「由其他适配器提供」，让人误以为是第三方插件；现在归 `官方适配器`（provider → 设置命名空间映射表）。

### Changed
- `HOST_NAMESPACES` 新增 `deepseekAccount: 'llm-deepseek-account'`（含宿主出处台账），客户端镜像段同步更新（单源一致性测试锚定）。
- `applied` 配置新增可选槽 `deepseekAccount`（形状同 `deepseek`）。**缺席 = 未持有所有权**，旧配置零迁移。
- 测试桩补齐 `deepseekSection` / `deepseekAccountSection` 两个设置节与写回显，并修正 describe 读闭包常量导致外部改动不可见的问题（该缺陷本身会掩盖回归）。

### Notes
- **PATCH 口径**：仅修复缺陷，不改变行为契约——7 条写路径调用形状、宿主导出契约（`hostApiFace` / `HOST_REMOTE_CONTRACT`）、配置字段语义均未变更；新增字段与兜底都可被旧客户端忽略。
- **升级**：`dsh plugin update`（或重装）+ 重启 DSH，无需卸载、无数据迁移。
- **提示**：改完等级后若输入区控件仍显示旧值，重新选一次模型（宿主会把路由默认物化为会话显式等级），或直接重启（适配器 config 在加载时读取）。
- 质量依据：全量回归 **146/146**（新增 `test/deepseek-account-sync.test.mjs` **14 条**判别用例：路由级 6 + 模型级 5 + 台账物化形状 3）、`client-smoke` exit 0、`host:doctor` 双树 **11/11 PASS**；其中 4 组做过变异验证（去掉 supportedEfforts 兜底 → model-1/2 红；台账改回非串行 → account-2 红；删 level 判据 → account-7 红；original 回退会话快照 → account-8 红），其余用例为形状/门控断言、未逐条做变异；用户重启真机验收「已经生效」。
## 0.9.0 (2026-10-21)

### Added
- **等级代价洞察（FEAT-005）——回答「max 到底值不值」**：统计聚合新增 **per-level 桶**（每个「模型 × 等级」的调用数 / 思考 tokens / 输出 tokens / 思考字符 / 耗时 / 错误数），设置页新增「**等级对比**」视图——同一模型在两个等级上的平均耗时与输出量直接并排。这是本版最重要的一件事：本机 2026-10-20 实测 81,926 次调用里，`zai-coding-cn/glm-5.3` 的 20,148 次调用有 20,084 次是 `max`、63 次走默认、1 次 `off`——**一次 `high` 都没有**；整个环境里 `high` 只出现过个位数（`glm-local/glm-5.3` 5 次）。插件此前**没有任何信息**能回答「降一档能省多少、慢多少」。
  - 统计快照新增 `models[*].byLevel`（受控键：7 档 + `(默认)`）；在**本版之后产生的调用**上 `Σ byLevel.calls === Σ efforts === calls` 有判别测试锁定（升级前已有快照没有 per-level 拆分，历史计数不参与该等式——这条边界由测试显式锁定，不做假设）。
  - **诚实边界**：历史调用没有 per-level 拆分（旧快照无该字段），视图会明示「数据自 v0.9.0 起累积」，**不会**用 `efforts` 计数反推 token/耗时。
- **探测归因（FEAT-004 ⑦）——把「全 blocked」黑盒变成可读结论**：`/probe` 内部早已采到每个档位的 `code/message/kind`，客户端此前直接丢弃。现在：
  - `lastProbe` 新增可选 `blockedReasons`，结果表「其他错误」列按归因渲染（鉴权失败 / 模型不存在 / 限流 / 超时 / 未知原样显示），同因去重、原始 `code` 进 `title`。
  - 新增结局 `skipped:official-adapter`：由宿主官方 DeepSeek 适配器管辖的模型不再被误报成「不在 llm-pi-ai 配置——未写入」，而是明确说明「等级经官方通道下发，无需写能力声明」。判据三条全部可判定（provider id + 不在 pi-ai 配置 + `llm-deepseek` 设置节已注册），带负相测试。
  - `skipped:not-in-pi-ai-config` 拆成两种可行动文案：「provider 已配置但没列这个模型 → 添加后即可固化」/「provider 归其他适配器 → 等级由提供方控制，无需在此固化」。
- **模型级默认可搜索添加**：不再在 30+ 模型的分组长下拉里翻找——输入即过滤（最多 8 条候选），支持直接输入 `provider/model` 精确键。**空输入不铺候选列表**：进页面先看到「已配置了什么」，想加某个模型时再去搜（真机反馈调整，此前空态就压出 20 条把已配置行推走）。
- **支持矩阵**：可展开查看全部模型 × 7 档的实测支持情况（✓ 实测支持 / ✗ 实测拒绝 / ? 未知），标题带「覆盖率 p/N 已探测」。✗ 只在有实测拒绝证据时才标——「没列出」一律记 ?，不编造结论。
- **统计面板工具栏**：暂停/继续 2 秒轮询、只看异常、列头排序（calls / 思考 / 输出 / 平均耗时 / 错误率，带 `aria-sort`）。
- **写操作撤销**：保存成功后 3 秒内可一键撤销（含「删除模型默认」的对称恢复）；撤销失败会明确报错。

### Changed
- **设置页信息架构与视觉整体重构（UX-003）**：从「5 张内联样式表格卡片」改为「页头摘要 → 概览指标 → 全局/辅助 → 模型级 → 观测 → 说明」。
  - 等级选择从裸 `<select>` 升级为**分段控件**：每档带含义副标（不思考 / 一笔带过 / 轻量推理 / 常规推理 / 深度推理 / 更深推理 / 最深推理），悬停给出适用场景；键盘方向键可切换。
  - **影响预览**：选中某档时实时显示「多少模型支持 / 多少会跳过 / 多少能力未知」——回答「把全局改成这一档会波及谁」。
  - 样式从内联迁移到**注入式样式表**（全部 `.rl-` 前缀）：从此支持 hover、`:focus-visible` 焦点环、窄屏栅格、过渡动效、`prefers-reduced-motion`；颜色全部走设计令牌（零硬编码色值），继续明暗自适应。
  - 补齐 `role`/`aria-checked`/`aria-pressed`/`aria-sort`/`aria-live` 与键盘操作；表格 hover 不再为每行创建一个 React 状态。
  - 等级名 i18n 全量双语（**UX-002 随之闭环**）：en 语境不再中英混排。
- 统计「思考」列在网关不回报 `reasoningTokens` 时不再只是一根横线：明确标注「该网关未回报 reasoning tokens」，并在概览里显示「N/M 个模型回报」——本机 27/30 个模型属于这种情况。

### Fixed
- **本地 `node --test` 基线红（MAINT-039）**：`contract-guard` 的 guard-1 用例直接断言 `$DSH_HOME/storages/reasoning-level-migrated.json` 不存在，而任何真正用过本插件的机器上该文件真实存在 → 门禁恒红，真回归会被淹没。改为「mount 前后快照对比」（原本不存在则仍不存在；原本存在则 mtime/size 不变），语义（自禁用路径零落盘）不变。
- **真机首轮观感反馈的四类可判定缺陷（2026-10-21）**：
  - 探测结果/统计表在宿主设置面板（内容区约 860px）里**放不下**：「实测可用等级」的 7 个 chip 被挤成 7 行、统计表右端「平均耗时」被裁掉。改为所有表格包 `overflow-x` 滚动容器 + 列 `min-width` 策略；探测表 **5 列合并为 4 列**（「实测拒绝」与「其他错误」→「不可用」：红=拒绝 / 黄=失败），统计表**去掉独立「建议」列**（改为模型名下的警示小字），8 列 → 7 列。
  - 聚合网关用**枚举式**错误拒绝档位（`Invalid option: expected one of "off"|"low"|…`），旧判据只认 `reasoning effort "X"` 字样 → 整段 JSON 被铺进「其他错误」列。新增枚举证据判定（枚举语义 + ≥3 个 effort 词 + 被请求档不在枚举 → 归 `rejected`），并收窄客户端归因规则（原来任何含 `model` 的消息都会被说成「模型不存在」）。
  - 大数字直接铺在单元格里（~30926344 字 / 9263006 tok / 18943ms）→ 紧凑格式（~30.9M 字 / 9.26M tok / 18.9s），原始值放 	itle。
  - **统计表列结构二次瘦身（2026-10-21 第二次真机反馈：右端「错误率」仍被裁切）**：去掉独立「错误率」列（真实数据里恒 0/1%，为它留 70px 不值），改为调用数旁的红色小标记 ⚠1%（悬停看完整意思）；同时把表格改为 **	able-layout: fixed + 百分比列宽**——自动布局下 chips 列的 min-content 只有「最宽的那个 chip」，浏览器会把它压到 70-90px，于是「等级分布」的 3 个 chip 又竖成 3 行。固定列宽后 chips 才真正并排。
  - **探测结果默认折叠**，摘要行常驻（探测结果 · （N 个模型 · 实测用 1-token 请求）），统计表回到首屏；「持久化」列由整句改为**短标签**（已一致 / 已固化 / 官方适配器 / 其他适配器 / 模型未列 / 无可固化），完整解释挂 	itle——单行高度从约 250px 降到约 50px。

### 开发工具
- 新增 `npm run ui:preview`（`scripts/ui-preview.mjs`）：从 `lib/client.js` 抽取**真实 STYLESHEET** 生成静态复刻页并用 Playwright 截图。`client-smoke` 只能证明「渲染不抛错」，证明不了「表格没被挤成一列」——本工具让观感问题可以被复现、被对比、被回归。不参与 CI。

### Notes
- **零破坏**：`llm-reasoning` 字段语义、7 条写路径调用形状、`cordis.patch.yml` 的 entry id（`llm-reasoning`）、宿主导出契约（`hostApiFace` / `HOST_REMOTE_CONTRACT`）**均未变更**；配置 schema **只追加可选字段**（`lastProbe.models.*.blockedReasons`），既有字段形状不动，旧配置无需迁移。新增的 `byLevel` / `blockedReasons` / `suggestionKind` 对旧客户端与旧服务端都是可忽略的追加项。
- **升级**：`dsh plugin update`（或重装）+ 重启 DSH，**无需卸载、无数据迁移**。等级对比数据从本版开始累积。
- **已知边界**：CSV 已追加 per-level calls 列（7 档 + `(默认)`；既有 8 列语义不变），探测归因 `blockedReasons` 仍只在结果表/title 展示、未进 CSV；3 秒撤销/自动消失的真实浏览器行为需真机复验（测试沙箱以桩替代 `window.setTimeout`）。
- 质量依据：全量回归 **132/132**、`client-smoke` 11 组件 + 7 写入口实驱断言 + R0 返工断言、`host:doctor` 双树 **11/11 PASS**、独立 Code Reviewer 结论见 `.governance/review-FEAT-003+UX-003+FEAT-004+FEAT-005-R0-report.md`（R0 的 P2/P3 已按报告返工：probeDone 三态汇总、撤销单键写回、i18n 建议结构化、off 计费提示、schema 注释校正、等级对比空态分流、CSV per-level 列与最近调用 100 行对齐）。
## 0.8.1 (2026-10-20)

### Fixed
- **v0.8.0 在 DSH 0.2.x 宿主上四个 HTTP 端点全部未挂载（MAINT-038）**：`apply()` 期一次性 `ctx.get('webServer')`，而 cordis 4 的 `ctx.get(name, strict)` 对「提供方 fiber 尚未 ACTIVE」的服务返回 `undefined`，DSH 0.2.x 代序中 webServer 又常在本插件 apply 之后才挂载——统计 / 测试 / 探测 / 固化四个端点整块被静默跳过：设置页显示「统计端点不可用」、**一键探测与固化不可用**、无任何日志。现改为 `ctx.inject(['webServer'])` 等待服务就绪再挂载——服务重启（新实例）自动重挂、同一实例重复投递幂等；宿主无 `ctx.inject` 表面时回退一次性探测；挂载异常只降级端点，绝不影响插件行加载与宿主。
- **契约漂移不再静默**：webServer 可见但 `register` 非函数时直接 `logger.error` 给出明确指引与宿主要求（此前该形态下端点全未挂载、没有任何可读通道）；四条路由注册失败的日志去掉「duplicate」的确定归因，改为中性「duplicate route 或宿主注册面变化」。

### Changed
- `lib/host-compat.js` 新增 `HOST_SERVICES.webServerInject` 与 S4/S10 出处台账（cordis `ReflectService.get/_getImpl` strict 语义 + 兄弟项目 writing-workflow / dsh-agent-router 先例）。
- 测试夹具（`test/harness.mjs` / `test/store-harness.mjs`）的 `ctx.inject` 改为按依赖名分派，新增 `deferWebServer` / `provideWebServer()` / `restartWebServer()` / `withoutInject` 观察面；新增 `test/http-endpoints-late-service.test.mjs`（late-1~5，旧代码 RED 4/5 的判别用例）。

### Notes
- **升级**：无需卸载，`dsh plugin update`（或重装）+ 重启 DSH 即可；无配置/数据变更，无迁移动作。
- **回退安全**：回退到 0.8.0 会重新失去统计与探测端点（设置面/等级注入不受影响）。
- 质量依据：Code Reviewer R0 **APPROVED_WITH_NOTES unresolved_blockers=0**（REVIEW-MAINT-038-R0：729 行语义零漂移机械比对、真实 cordis 4.0.5 生命周期实证、RED 独立复现）+ 全量回归 **113/113** + client-smoke + host-doctor 双树 **11/11** + 隔离实例 A/B（四端点 404 → 200/400/400）+ 用户重启真机验收（「已经生效」，统计端点 200、真实调用数据回显）。

## 0.8.0 (2026-10-17)

### Breaking Changes
- **宿主要求升级：DSH ≥ 0.2.0-rc.2（MAINT-035，DEC-019）**。DSH 0.2.0 对设置系统做了架构反转——插件设置声明从 `settings.register(ns, schema)` + settings.yaml 模型改为**插件入口 Config 导出（全字段 volatile 投影）+ profile cordis.patch.yml config 覆盖层**模型，设置命名空间 = profile entry id，两代模型互斥。本版仅适配 0.2.0（单一代码路径，质量可控）；**旧宿主（0.1.x）上插件安全自禁用**——启动时契约自检发现代际不符即 log 明确指引并禁用数据面，绝不阻塞 DSH 启动（整机爆炸半径零）。
- **升级路径变更**：从 v0.7.x 升级需**先卸载旧版再安装**（`dsh plugin remove dsh-reasoning-level` → 重新 add）——entry id 由 `reasoning-level` 改为 `llm-reasoning`（设置 ns 连续性），设置存储模型变更，先卸载避免新旧 entry 并存。

### Added
- **旧配置一次性自动迁移（DEC-019）**：宿主升级 0.2.0 时会把旧 `settings.yaml` 一次性导入各同 id entry——升级窗口内本插件未安装的用户，其旧配置（全局等级 / 模型级默认 / **一键探测固化产物 probeEfforts** / 所有权台账 applied / 最近探测回显 lastProbe）滞留在 `settings.yaml.imported`。本版安装后首次启动自动检测（新配置为空 + 滞留段存在）→ 字段白名单过滤（键集单源自 Config schema，防意外形状）→ 导入新配置模型 → `$DSH_HOME/storages/reasoning-level-migrated.json` 标记防重复（用户重置配置后不会被旧数据复活）。对 `.imported` 文件只读；迁移失败仅记日志跳过，不影响其余功能。
- **宿主契约自检 fail-loud + 页内可见降级（MAINT-036，「升级即失效」结构性对策）**：①启动时校验全部消费面（settings describe/update/replace/mutate、llm resolveModelInfo/stream、webServer.register）——缺失即 log error + 数据面自禁用 + 统计端点下发 `contractHealth` 健康字段，**设置页页顶显示中英双语告警条**（宿主本身不受影响）——历史三次升级事故的「静默失效」形态自此变为「页内可见降级 + 指引」；②设置事件新旧名双注册（`settings/document-updated` 主名 + `settings/updated` 历史名容错）——宿主改名类漂移降级为「旧代名仍活」而非钩子静默死；③settings 服务改**运行时可选注入**（静态依赖仅 llm/timer）——无设置服务的极简 profile 插件行仍可加载；④旧宿主（0.1.x）形态识别（描述符永不出现 → 重试耗尽 fail-loud 自禁用）。
- **describe 结果缓存（REVIEW-MAINT-035+036-R0 P1-1）**：宿主 `settings.describe()` 无缓存（每次全量 profile 目录读 + YAML 解析 + schema 序列化，实测 ~8.5ms/次），热路径（每次 agent/request 注入判定与 llm/stream 统计）逐调用触发会给每个请求加 10-40ms。现缓存 + 三重失效（设置变更事件〔宿主对所有写者 emit，含本插件自身写〕/ 自有写落定主动失效 / 5s TTL 兜底）——请求路径零影响承诺恢复。

### Changed
- 设置读写全面迁移到 0.2.0 模型（对用户透明）：自有设置 = 插件 Config volatile 声明（ns = entry id `llm-reasoning`）；跨命名空间读写（llm-pi-ai 能力声明固化 / llm-deepseek 官方路由同步 / agent-default-model 默认模型同步）统一走 `describe()` 描述符（value 有效值 / user 覆盖层），写路径 mutate/replace 形状不变；`settings.configure({auto:false})` 对齐宿主「自带设置页」原生模式。
- devDeps 判别基线锁版 0.2.0-rc.2 全量（cordis 4.0.5 / schemastery 3.18.5），并增锁 `@deepseek-ai/dsh-llm-pi-ai` / `dsh-llm-deepseek` / `dsh-agent-default-model`——三个跨命名空间写入目标的配置 schema 全部落入 CI 判别断言域。
- host-doctor 探针判据反转为**消费集视角**：C4 由「契约表 == 宿主方法集」改为「本插件消费的方法 ⊆ 宿主方法集（逐方法元数断言）」，宿主侧新增方法（如 `openSettingsDocument`）不再误报 FAIL——每次宿主升级的适配噪声进一步收窄；S2 导出面清单转 INFO 记录。
- 运行时依赖策略不变（dependencies 恒空、peers `*`）；零数据破坏（旧 `probeBlacklist` 兼容字段保留，`.imported` 只读）。

### Fixed
- settings 服务重启场景事件处理器不再累积重复（挂注入子 fiber，随服务生命周期销毁重建——REVIEW R0-P2-1）；boot 的 entry 接线等待与 pi-ai 就绪等待计数拆分（REVIEW R0-P3-3）。

### Notes
- **升级注记**：0.7.x → 0.8.0 **先卸载再安装**；安装后重启 DSH，旧配置自动迁移（日志可见「旧版设置已一次性迁移」；一键探测结果在设置页回显即为迁移成功佐证）。升级前如需保险，可备份 `$DSH_HOME/settings.yaml.imported`（本插件对它只读）。
- **回退安全**：卸载本版 → 安装 v0.7.7（要求宿主同时降回 0.1.x——两代设置模型互斥，宿主 0.2.0 上 v0.7.7 无法工作，会安全自禁用）。
- 质量依据：Code Reviewer 终态 **APPROVED_WITH_NOTES unresolved_blockers=0**（REVIEW-MAINT-035+036-R0：宿主事实源逐项对账吻合、迁移安全性/契约自检/单源一致性/回归面/测试保真度六项全过；P1-1/P2-1/P3-3 三项发现已修复并带判别测试）+ 全量回归 **108/108** + client-smoke 5 组件 + host-doctor 双树 11/11 PASS（宿主活树 0.2.0-rc.2 + devDeps 基线）+ 隔离环境安装冒烟。
- 发布范围 = MAINT-035（185692f）+ MAINT-036（fbf0f2c）+ 复审修复（f36c6df）+ 版本收口；用户真机重装验收（M7.7，含旧数据迁移指名验证）于发布后执行。

---

## 0.7.7 (2026-09-12)

### Fixed
- **手写全量声明的自定义 wire 不再被固化覆盖（MAINT-019 P2-1，保 wire 红线）**：用户恰好**手写 7 键全量能力声明**、且其中任一档 wire 与标准值不同（典型：openai 系路由手写 `off: 'disabled'`）时，形状判定仅按 key 集识别，把这份**手写**声明误判为「本插件生成」——一键探测的固化/收敛随即以标准 wire 整体替换，用户自写的 wire 被悄悄覆盖（违背「用户手改的配置永不被覆盖」承诺）。现 7 键判定叠加**逐键 wire 标准性校验**（基准 = 本插件生成表），任一键 wire 非标准即判为手写、走并入语义（保留原 wire + 实测可用档位追加）——**手写全量声明自此与其它手写声明同等待遇**；6 键 / 5 键生成形状判定不变（wire 过期正是旧生成声明待升级的信号）。
- **levels 筛选探测不再缩档替换原声明（MAINT-019 P2-3）**：带 `levels` 筛选调 `/probe` 时，探测以筛选子集为 working 集触发固化收敛，把模型声明的全量档位**缩水**成筛选子集（一次带筛选的探测即可削掉声明里的等级）。现筛选探测只测量不固化——探测照常执行并如实返回结果，探测窗口内写过的全量声明回滚为探测前原声明，结局如实标注「待应用（pending-apply）」而非误报已固化，也不落成持久化错误。

### Added
- **探测/诊断看护加固（MAINT-031 + MAINT-034，面向开发者与排查者）**：①host-doctor 事件锚探针的「全不可解析」判定基由锚点数改为**派生去重包集**——修前该分支恒不可达，整树不可解析时误报部分命中（「可解析包的锚点全部命中」）把排查方向带偏；②新增「回滚写失败」分支看护（注入第 2 次写入抛错 → 断言结局为持久化错误、声明停在探测临时全量形状；不注入的同夹具对照走「待应用」，非空转）；③该「全不可解析」文案入 host-face-contract 断言（旧判定基下可判红，防回退）。

### Changed
- **文档口径与事实修正（MAINT-031 ②⑤ + MAINT-033，纯文档、行为零变更）**：analysis-0.1.5.md §1 元包发布时间戳改配元包自身实测时刻并标注归属（修前误用工作区包的发布时刻）；`docs/host-compat/` 两文件内日期口径统一为权威日期 2026-09-12（共 11 处）；本 CHANGELOG 0.7.6 段标题行日期更正为 **2026-09-12**（修前误作次日；权威依据 = git 提交链 + 系统时钟；该行同时是 GitHub Release v0.7.6 body 的事实源，随后刷新）。lib/index.js 两处推断性注释改为事实表述、测试注释引用的源码行号刷新至当前实际（判定逻辑零改动）。
- 无 breaking changes；无用户数据迁移、无设置 schema 变更；运行时依赖策略不变（dependencies 恒空、peers `*`）；无 Feature Flag 变更。
- 版本号 0.7.6 → 0.7.7（PATCH：两项探测/固化缺陷修复 + 看护与文档修正，无新用户功能面、无 breaking、无运行时依赖变更）。

### Notes
- **升级注记**：0.7.6 → 0.7.7 **无用户数据迁移、无设置 schema 变更**；两项修复只作用于「手写 7 键全量声明 + 自定义 wire」与「带 levels 筛选的探测」这两个具体形状，未命中者行为完全等价（其余路径零改动）——升级即得，无需任何用户操作，已按 0.7.6 产生持久化数据的用户亦无需处理。
- **向后兼容（回退安全）**：本版零新增持久字段、零设置 schema 变更，回退 0.7.6 无冲突。
- 已知遗留：①MAINT-032（P3）——`/probe/apply` 无 filter 语义：外部 API 客户端若把带筛选的探测结果回传该端点，仍会按「实测即真值」写入该子集（内置客户端不发送筛选参数，故当前无用户面暴露；**若未来 UI 增加筛选入口，此 P3 应升级**）；②所有权台账 `llm-reasoning.applied` 在同帧多路径写入下的理论竞态（0.7.5 起登记，有自愈路径，加固待排期）；③审查记录级 P3 备忘若干（含 host-probes 部分命中分支文案暂无持久看护）。
- 发布范围 = MAINT-019 + MAINT-031 + MAINT-034 + MAINT-033（9b1f9bf / 152309a / dc47d42 / 版本收口与 CHANGELOG 日期口径）；质量依据：各任务审查全闭环（Code Reviewer 终态 APPROVED_WITH_NOTES unresolved_blockers=0）+ 全量回归 87/87 + client-smoke 5 组件 + host-doctor 活树（0.1.5-rc.2）11/11 PASS + `npm pack` 资产核验（total 9）+ **用户真机验收通过**（源码路径安装态 = v0.7.6 + MAINT-019/031 补丁，四项验收〔页面渲染 / 按钮写路径 / 探测固化 / 注入链无 `UNSUPPORTED_REASONING_EFFORT`〕全正常；v0.7.7 严格 tag 内容的真机验收于发布后执行）。

---

## 0.7.6 (2026-09-12)

### Added
- **宿主兼容看护体系（FEAT-002，面向源码仓库开发者）**：①判别测试升级为**双工件源**——工件源① devDeps 锁版基线（CI 恒断言、fail-closed），工件源② `DSH_HOST_TREE` 环境变量指向活宿主树（在场即断言、缺席逐条显式 SKIP）——逐触点以真实宿主工件断言（导出面 / 函数逐字节 / 事件名存续 / RPC 方法集与元数 / effort 校验结构），杜绝「测试桩抄适配层假设自证」的 mock 假绿；②新增 `npm run host:doctor` 一条命令诊断——11 条触点 PASS / FAIL / DRIFT / SKIP 逐项表 + 宿主版本清单 + 漂移定位建议（分钟级、全程只读），与 CI 判别测试共用同一探针模块（判据零分叉）；③devDeps 基线增锁 `@deepseek-ai/dsh-agent-loop` / `dsh-llm` / `dsh-host-webserver`（@0.1.2-rc.1，非运行时依赖）——事件名 / 校验结构 / webServer 面全部落入 CI 基线断言域。**dsh 升级的兼容问题发现路径从「用户报障」提前到「doctor 一跑 + CI 判别测试当日红」**。
- **doctor 零执行守卫收口（MAINT-030）**：host-doctor 指向的宿主树零断言执行（如空作用域树）时退出码 2 fail-closed——修复空树误报健康（exit 0）的溜号窗口；随修坏树扫描输出透传、异常结构化报错、残树归因分级（SKIP-UNRESOLVED ≠ 契约 FAIL）。

### Changed
- **宿主依赖边界架构演进（FEAT-001，内部架构演进、行为等价）**：对 DSH 宿主的全部契约性依赖（事件名 / 服务名 / 命名空间接缝 / RPC 方法面 / 元数 / 信封形状）收敛到单一模块 `lib/host-compat.js`（客户端面为 `lib/client.js` 内嵌镜像段，机器锚定两平面一致），每条触点携带宿主出处台账（包名 + 版本 + 源码行）——**dsh 升级适配的改动面收敛到「单模块 + 镜像段 + devDeps 锁版行」单点**。运行时行为零变更。
- **dsh 0.1.5-rc 兼容性实证与声明面清理（MAINT-029）**：v0.7.5 全部宿主触点经 0.1.5-rc.2 宿主树逐项静态核对**全兼容**（dsh-settings 导出面一致、`parseSettingsNamespace` 函数体逐字节一致、4 事件名存续、api-remotes settings RPC 7 方法集一致、effort 校验结构未变、传递依赖字节级一致——报告 `docs/host-compat/analysis-0.1.5.md`）；并移除自首版遗留的 `@deepseek-ai/dsh-client-runtime` **死 inject 声明**（0.1.5 宿主树不存在该包、原生 client 插件均不声明——清理后 inject 对齐原生最小集）。
- 无 breaking changes；无用户数据迁移、无设置 schema 变更；运行时依赖策略不变（dependencies 恒空、peers `*`）；无 Feature Flag 变更。
- 版本号 0.7.5 → 0.7.6（PATCH：兼容性实证 + 内部架构演进 + 看护工具，无新用户功能面、无 breaking、无运行时依赖变更）。

### Notes
- **升级注记**：0.7.5 → 0.7.6 **无用户数据迁移、无设置 schema 变更、行为等价**（内部架构演进）——升级即得，无需任何用户操作。已知边界：`npm run host:doctor` 为**源码仓库开发态工具**（npm 安装包不含 scripts/，需在源码仓库内运行；README 已明示）。
- **向后兼容（回退安全）**：本版零新增持久字段、零设置 schema 变更，回退 0.7.5 无冲突。
- 已知遗留：MAINT-031（P3：probeEventNames 不可达分支文案 + 分析报告时间戳标注小修，后续版本处理）。
- 发布范围 = MAINT-029 + FEAT-001 + FEAT-002 + MAINT-030 + DOC-002（910baed / 798b874 + 582d358 / b473976 + f369e7f / f393921 / a0ef3d6 + 版本收口）；质量依据：各任务审查全闭环（Code / Design / Test Reviewer 终态 APPROVED_WITH_NOTES unresolved_blockers=0）+ 全量回归 80/80 + client-smoke 5 组件 + host-doctor 活树（0.1.5-rc.2）11/11 PASS + `npm pack` 资产核验（total 9）。

---

## 0.7.5 (2026-09-06)

### Fixed
- **探测结果不保留修复（MAINT-027）**：v0.7.4 及此前「一键探测全部模型并固化配置」的产物不留存——「固化 N 处」计数恒 0（服务端自动收敛后客户端再 apply 恒 already-verified，一并解决历史登记项 MAINT-019 P2-2）、no-change 收敛的定级不落盘（缺 pin）、探测结果刷新/重启后不回显、不在 llm-pi-ai 配置的模型被静默跳过。现①/probe 响应携带每模型持久化结局分类（not-in-config / converged / no-change / persist-error），固化计数如实；②no-change 收敛补写 pin，探测定级完整落盘；③**探测结果持久回显**——lastProbe 落盘，重启 DSH 后设置页仍显示上次探测结果与结局列；④越界目标透明化——不在 llm-pi-ai 配置的模型明确标注「仅展示，未写入」，不再静默。**升级到 0.7.5 即修复**——受影响者为所有使用一键探测的用户，无需配置迁移或任何用户操作。
- **全局等级未随模型切换生效修复（MAINT-028）**：v0.7.4 及此前插件无路由默认所有权台账——重启 DSH 后无法认领自己写入的路由默认，切换模型时宿主将其物化为会话显式选择，全局等级变更被卡死不跟随（原报障根因）；状态行按存在性计数掩盖真实值差异。现①**所有权台账持久化**（`llm-reasoning.applied` 落盘、boot 恢复）——重启后插件正确认领并跟随全局等级变更；禁用插件后可正确还原；②状态行值核对——路由当前值≠全局目标时如实警示；③统计页「(默认)」条目新增复合标签（如「(默认→高)」）标注实际物化等级，hint 文案与实现对齐；④README 新增物化语义说明（切换模型时宿主把路由默认物化为会话显式选择；显式选择优先是设计承诺）。**升级到 0.7.5 即修复**——0.7.5 前的历史陈旧路由值见下方升级注记，需一次性手动清理后插件即接管。

### Changed
- 无 breaking changes
- 无依赖更新（dependencies 保持空、peers `*` 不变）；无 Feature Flag 变更
- 版本号 0.7.4 → 0.7.5（PATCH：两项缺陷修复 + 防护测试，无新用户功能面、无 breaking、无依赖变更）

### Notes
- **升级注记（0.7.5 前的历史陈旧路由值）**：所有权台账为本版新增，无法追溯认领 0.7.5 之前宿主已物化的陈旧路由值（如曾手工/历史写入的 `providers.<route>.reasoning: high`）——需一次性手动删除 llm-pi-ai 配置中 `providers.<route>.reasoning` 后重启 DSH，插件即接管（此后全局等级变更永久跟随）；也可经宿主配置文件编辑完成。
- **向后兼容（回退安全）**：`applied`（台账）与 `lastProbe`（探测回显）为本版新增持久字段，回退 0.7.4 时旧版忽略、不冲突。
- 已知遗留：台账持久化在同帧多路径写入下存在理论竞态（审查 P2-1；有自愈路径，计划 0.7.6+ 加固）；审查 P3 备忘 ×8 已入 backlog。
- 根因分析详见 `docs/retro/rca-MAINT-027-028.md`（RCA 报告，随本版入库）。
- 发布范围 = MAINT-027 + MAINT-028（8382ffb / ff67d25 探测留存两批 + e700f8a / 88558de 等级跟随两批 + 298ac9e RCA 报告 + 版本收口）；质量依据：合并代码审查通过（无未解决阻塞项）+ 全量回归 14/14 文件 65 用例 + client-smoke + 用户真实验收通过（2026-09-06）。

---

## 0.7.4 (2026-09-05)

### Fixed
- **设置页写入全灭修复（v0.7.3 P0 回归）**（MAINT-025）：v0.7.3 在 DSH 0.1.2-rc.1 上设置页几乎所有按钮与设置逻辑失效——全局开关、全局等级、同步 agent 开关、模型级默认增改删、辅助调用等级的每一次写入均报「保存失败」且设置值不落盘；页面渲染、模型下拉、实时统计与一键探测不受影响（读路径零参恰好匹配，仅写路径全灭）。根因：客户端 hostApiFace 适配层以 2 个位置参数转发 `remote.settings.update/mutate`，而宿主 0.1.2-rc.1 网关对 typed remote 执行严格元数守卫（要求 3 参 `ns, patch/ops, expectedRevision`），RPC 发起前即确定性拒绝。现适配层补齐第三参（显式 `undefined` = 宿主文档化语义「无条件写入」，为后续乐观并发预留透传，不构成行为变更）。**升级到 0.7.4 即修复**——无需配置迁移或任何用户操作。

### Added
- **真实工件判别测试 + 契约校验桩**（MAINT-025 防护，面向开发者/维护者）：新增判别测试以真实宿主工件（dsh-api-remotes 描述符 + 网关元数守卫语义）驱动真实 `lib/client.js`——适配层与宿主契约断裂在 CI 即红，杜绝「测试桩抄适配层假设自证」的假绿（本次 P0 的逃逸通道）；client-smoke 冒烟桩升级为契约校验桩（元数/形状违约即 fail）并实驱设置写路径。

### Changed
- 无 breaking changes
- 无运行时依赖更新（dependencies 保持空、peers `*` 不变）；devDeps 精确锁版 `@deepseek-ai/dsh-api-remotes@0.1.2-rc.1`（判别测试真实工件来源，CI 环境可解析——非运行时依赖）
- 无 Feature Flag 变更

### Notes
- 已知问题：无（全量 50 用例中 3 例沙箱 spawn EPERM 为本机测试环境限制，非产品缺陷）。
- 根因分析与防护方案详见 `docs/retro/rca-MAINT-025.md`（RCA 报告，随本版入库）。
- 客户端面对宿主的版本要求不变（DSH ≥ 0.1.2-rc.1——v0.7.3 既有要求，非本版新增 breaking）。
- 发布范围 = 仅 MAINT-025（ed3c784 修复与防护 + cdbfee7 RCA 报告 + devDeps 锁版修复）。

---

## 0.7.3 (2026-09-05)

### Added
- **设置页 UI/UX 重构**（UX-001）：现代卡片式 + 明暗自适应——设计令牌集中（色板/间距/圆角/字号阶梯）、5 卡片分区（全局设置/模型级默认/辅助调用等级/实时统计/说明折叠）、等级 chips 徽章、斑马纹表格、统一按钮体系；全部颜色半透明灰阶 + currentColor + 语义色半透明变体（零宿主 CSS 变量依赖）；零新依赖，功能与 wire 面不变。

### Fixed
- **DSH 0.1.2-rc.1 升级兼容（客户端面）**（MAINT-022）：dsh-client-connection 0.1.2-rc.1 移除 connection handle 的 `api` 字段（宿主源码 lib/client.js:4754-4825），客户端 `apply()` 旧实现 `connection.api` 恒 undefined → 设置页「统一推理等级」内容区整页空白（首次数据调用同步抛 TypeError，被宿主 SlotErrorBoundary 捕获渲染空 div；用户 2026-09-05 截图实证，link:/file: 重装无改善）。现改为 `hostApiFace` 适配层——统一消费宿主 typed remote 命名空间（`remote.settings` describe/update/mutate + `remote.session.modelCatalog`），收敛为页面既有旧信封 `{result:{ok,value|error}}`（页面消费点零改动）；模块 `inject` 声明 `['slots','locale','remote','remote.settings','remote.session']`（runner 激活门控等待宿主面就绪，官方先例 dsh-client-ui-settings-models）；旧 connection 路径删除；命名空间缺失 fail-loud（结构化错误进页面，禁裸 TypeError）。同源先例：dsh-agent-router FIX-028（用户复验通过）。
- **DSH 0.1.2-rc.1 升级兼容（宿主面）**（MAINT-021）：dsh-settings 0.1.2-rc.1 从公共导出面移除 `settingsNamespace`（连同 `installSettingsSection` / `deepEqualJson`），宿主行的静态具名 import 在模块加载期即抛 `SyntaxError`——插件行加载失败升级为 profile 挂载失败，**整机 DSH 拉不起**（用户 2026-09-05 实测）。现改为命名空间导入 + 运行时探测的跨版本接缝：优先取包内 `settingsNamespace`（≤0.1.1-rc.2 旧宿主），缺席时回退到语义同源（正则/报错/返回值一致）的本地校验器（≥0.1.2-rc.1 新宿主）——peers `*` 全版本范围可加载。
- 新增回归守护：`test/settings-namespace-compat.test.mjs` 子进程以「无 `settingsNamespace` 导出」的 dsh-settings 存根加载宿主行，断言加载成功（守护不依赖 devDependencies 装的是哪一代，devDep 回退旧版时契约仍被测试）。
- 新增回归守护：`test/client-host-face-compat.test.mjs` 以「新宿主形状」fixture（connection 无 api、remote.settings/remote.session 直面，describe 值按宿主 schema 全量保真——含 applies/secrets/revision）驱动真实 `lib/client.js`——注册/inject 声明/描述全链/模型目录/等级变更（update）/删除模型默认（mutate unset ops）/fail-loud/失败文本可见性八用例（旧代码在此形状下 5 用例红：复现用户空白页根因）。`scripts/client-smoke.mjs` ctx 同步迁移新形状并断言 section 元素携带适配层 api。
- **审查返工（R0-F1/F2/F4/F5）**：数据面失败（describe 信封 ok:false / 适配层 fail-loud）时错误文本进入页面——loading 态渲染 notice + 适配层结构化错误文本透出（原实现 notice 仅在 loaded 视图渲染、`.catch` 丢弃错误文本，失败时页面永远停留在「加载中…」——审查实测证伪后修正，使「错误直入页面」的申报行为成真）；补删除模型默认的 mutate 臂断言（ns + `{op:'unset',path:['models',key]}` 位置参数形状）；更正判别组 RED 计数（4→5，用例 2 注册在旧代码下仍绿）。

### Changed
- devDependencies `@deepseek-ai/dsh-settings` 0.1.1-rc.2 → **0.1.2-rc.1**（精确锁版）：测试套件自此针对新一代宿主包执行（47/47 全绿）；运行时依赖策略不变（dependencies 恒空、peers `*`）。
- 客户端模块 `inject` 声明 `['slots','connection','locale']` → `['slots','locale','remote','remote.settings','remote.session']`：设置页自此要求宿主 ≥ 0.1.2-rc.1（旧宿主上插件客户端保持等待、设置页不出现，其余功能不受影响；宿主行仍跨版本可加载——MAINT-021 接缝）。

### Notes
- 其余 0.1.2-rc.1 宿主接缝核验无漂移：`settings.register/get/update/replace/mutate/describe`、`settings/updated` 事件、`llm.resolveModelInfo`/`llm.stream`/`llm/stream`、`agent/request(-error)`、`webServer.register` 及浏览器侧 `settings.section` 槽位均未变更；cordis 4.0.1→4.0.2、schemastery 3.18.1→3.18.2 lib 字节一致。
- `session.modelCatalog` 的 `groups` 形状与旧 `api.llm.models` 的 `groups` 一致（锚定 dsh-api-remotes result schema），模型级默认下拉数据面无漂移。
- 金丝雀验证（layer 1，2026-09-05）：dsh-base + dsh-web-app + 本插件（file: 快照）组合启动日志零插件告警，`/reasoning-level-stats` 端点 HTTP 200，boot 组合脚本含本插件 client bundle。

---

## 0.7.2 (2026-08-26)

### Added
- **通用思考等级词汇表**（MAINT-017）：探测候选改为 7 档通用词汇表全量——`off / minimal / low / medium / high / xhigh / max`。候选不再受模型目录声明与预设枚举限制，qwen 等模型的非标准档位（如 **xhigh**、max）不再被过滤，可进入实测与固化。

### Fixed
- **探测等级发现修复**（MAINT-017）：v0.7.1 的 discovery 机制在真实环境未生效（dsh-llm 本地校验拦截声明外等级，网关收不到发现请求——用户实测 qwen 仍丢 xhigh）。现改为**临时声明全量词表 → llm.stream 实测 → 固化收敛**：实测可用的等级自动写回该模型能力声明（用户手写声明保留其等级与 wire 值、实测新档位自动并入；本插件生成或未声明的声明按实测集替换）；每次探测全量重测全部候选等级，实测拒绝的等级仅作为该次探测结果展示。
- **黑名单提示文案更新**（MAINT-015）：设置页「一键探测」相关提示不再声称"实测拒绝的等级已入黑名单并持久化（重启后仍生效）"——与黑名单仅该次探测结果、运行时自愈内存态（重启即清零）的实际行为一致。

### Changed
- 无 breaking changes
- 无依赖更新（dependencies 保持空、peers `*` 不变）
- 无 Feature Flag 变更

### Removed
- 无（v0.7.1 的 discovery 内部机制由"词表全量候选 + 实测收敛"替换，属实现替换，非用户可见功能移除）

### Notes
- 上述修复均为默认行为修正，无需配置迁移或用户操作。
- 既有 `probeBlacklist` 设置字段兼容保留，不再生效，可安全清理（`settings.yaml` 中删除该键）。
- 发布范围 = MAINT-017 + MAINT-015（不含 MAINT-018 主动探测演进 / MAINT-019 审查 P2 建议 / MAINT-020 审查 P3 记录项——已入账 0.7.3+）。

---

## 0.7.1 (2026-08-25)

### Added
- **探测等级发现增强**（MAINT-014）：新增必然失败探测（discovery）机制——发送 `__dsh_discovery__` 非法 effort，从网关返回的错误消息中解析模型真实支持的等级列表；发现结果与目录声明、配置声明取并集作为探测候选，不再被预设枚举（`LEVELS.includes`）硬过滤。**qwen 等非标准档模型不再遗漏**（如 xhigh、自定义档位），非标准档以其等级名自身为线值固化。

### Fixed
- **黑名单机制修正**（MAINT-013）：黑名单改为**仅当前会话内存态**——每次探测开始时重置全部黑名单，历史误判不再跨次生效。`probeBlacklist` 字段兼容保留（零数据破坏）但不再写入、不再作为注入跳过依据。运行时自愈降级（真实调用被网关拒绝）保留内存态，不持久化，重启清零。侧面影响：设置页「一键探测」不再被旧黑名单污染，每次全量重测全部候选等级。
- **discovery 独立短超时**（MAINT-016）：`discoverLevelsFromRejection` 使用独立 5s 超时（`DISCOVERY_TIMEOUT_MS=5000`），避免网关对非法 effort 挂起时阻塞整个探测流程 30s。常规探测超时仍为 30s 不变，`probeLevelOnce` 新增可选第 4 参数 `timeoutMs`（向后兼容）。

### Changed
- 无 breaking changes
- 无依赖更新（dependencies 保持空、peers `*` 不变）
- 无 Feature Flag 变更

### Removed
- 无

### Notes
- 上述修复均为默认行为修正，无需配置迁移或用户操作。
- 既有 `probeBlacklist` 设置字段兼容保留，不再生效，可安全清理（`settings.yaml` 中删除该键）。
- 发布范围 = MAINT-013 + MAINT-014 + MAINT-016（不含 MAINT-015 client.js 文案——留后续版本）。

---

## 0.7.0 (2026-08-23)

### Added
- 统计面板「一键探测全部模型并固化配置」——逐模型 1-token 实测全部候选等级（单次 30s、单模型并发 3）
- 可用等级写回模型能力声明并持久化 `probeEfforts`（重启后不被生成表覆盖/升级）
- 能力声明持久化——`llm-reasoning.probeEfforts` 落盘 settings.yaml，实测结果即真值
- `purpose` 级默认——`purposes.compaction` / `purposes.session-title` 独立等级
- 实测按钮——统计面板发 1-token 请求验证某模型某等级实际可用

### Fixed
- 修复 v0.4 以来探测「全部显示失败」根因——探测请求消息体改 ContentBlock 数组（旧字符串 content 触发 `content.some is not a function`）
- 探测带 `probe` 标记旁路统计与注入，观测零污染
- 统计面板回环边界加固——Host 头字符集预检，阻断多种绕过形态
- 修复 IPv6 回环（`::1` 含括号/裸）识别
- 设置页统计面板 `t is not defined` 渲染崩溃（client-smoke 冒烟门禁拦截）

### Security
- 统计端点回环边界加固（Host 头解析前字符集预检）
- statsPublic 安全警示补充（连带开放探测端点）

### Changed
- 无 breaking changes
- `dependencies` 清零，宿主包全 `peer`（`*`）对齐 DSH out-of-tree 官方契约
- 安装全面改走 `dsh plugin` 通道（不再 junction 共享树/手改 patch/写 settings）

### Quality
- 29 用例回归防护网接入 CI（`node --test`）
- 依赖策略 CI 门禁（dependencies 空、peers 非空、`@deepseek-ai/*` 不得出现在 dependencies）
- 渲染冒烟测试（`client-smoke.mjs`）
