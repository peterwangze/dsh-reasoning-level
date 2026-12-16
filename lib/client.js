/**
 * dsh-reasoning-level 浏览器侧包（`./client`，dual-face 下发）。
 *
 * 「设置 → 统一推理等级」单页签（settings.section list slot）：
 * - 全局：总开关（enabled）+ 默认推理等级（level）；
 * - 模型级默认：按 "provider/model" 覆盖全局默认（下拉：跟随全局 + 各等级），
 *   列表来自 llm 域的 providers/models（含休眠路由），写入 llm-reasoning.models；
 * - 实时调用统计：轮询宿主 /reasoning-level-stats——最近调用的实际推理等级、
 *   思考/输出 tokens、结束原因，以及按模型的聚合（等级分布 / 思考 tokens 合计）。
 *
 * wire 面（MAINT-022/049）：宿主客户端 typed remote 命名空间（remote.settings
 * describe/update/mutate + 模型目录新面 remote.models.catalog（0.3.0+，优先）/
 * legacy remote.session.modelCatalog（≤0.2.x，仅新面缺席时回退）——hostApiFace
 * 单点收敛为旧信封 {result:{ok,value|error}}）+ 直连 stats 端点。
 *
 * 渲染层（UX-003 §2）：内联样式迁到注入式 STYLESHEET（.rl-* + `.rl-root` 令牌）。
 * 全部颜色为半透明灰阶 + currentColor + 语义色半透明变体——不读取宿主主题 API
 * （无文档保证，见执行包 assumption_record）；ensureStyles 在无 document 环境静默
 * 跳过，组件仍渲染完整节点树（冒烟 vm 沙箱的硬约束）。
 *
 * 页面骨架（UX-003 §3.1-3.3）：PageHeader + Overview + 全局卡（含影响预览），
 * 模型级/辅助调用/观测卡沿用既有实现（模型目录上提到页面共享）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-reasoning-level',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    let react = require('react')

    const el = react.createElement
    const { useState, useEffect, useRef } = react

    const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    // ── 等级语义（规范 §4.1）───────────────────────────────────────────────
    // 档名 / 含义（≤8 字，作分段控件副标）/ 适用场景（hover title）三件套双语。
    // `follow` 只是“不设置”的下拉哨兵，不属于 7 个真实档位，故不进 LEVEL_HINTS。
    const LEVEL_LABELS = {
      zh: { off: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大', follow: '跟随全局' },
      en: { off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-High', max: 'Max', follow: 'Follow global' },
    }
    const LEVEL_HINTS = {
      off: {
        zh: { name: '关闭', meaning: '不思考', scenario: '机械改写/格式化/JSON 修补，追求最快最省（注意：部分网关即使收到 disabled 仍可能计费思考）' },
        en: { name: 'Off', meaning: 'No thinking', scenario: 'Mechanical rewrites, formatting, JSON fixes — fastest and cheapest (note: some gateways may still bill thinking even when disabled is sent)' },
      },
      minimal: {
        zh: { name: '极低', meaning: '一笔带过', scenario: '简单问答、单轮事实查询' },
        en: { name: 'Minimal', meaning: 'Brief', scenario: 'Simple Q&A, single-turn factual lookups' },
      },
      low: {
        zh: { name: '低', meaning: '轻量推理', scenario: '摘要、抽取、简单代码补全' },
        en: { name: 'Low', meaning: 'Light', scenario: 'Summaries, extraction, simple code completion' },
      },
      medium: {
        zh: { name: '中', meaning: '常规推理', scenario: '日常编码、多步指令' },
        en: { name: 'Medium', meaning: 'Standard', scenario: 'Everyday coding, multi-step instructions' },
      },
      high: {
        zh: { name: '高', meaning: '深度推理（默认）', scenario: '复杂重构、方案设计' },
        en: { name: 'High', meaning: 'Deep', scenario: 'Complex refactors, solution design' },
      },
      xhigh: {
        zh: { name: '极高', meaning: '更深推理', scenario: '长链路调试、疑难定位（非所有模型支持）' },
        en: { name: 'X-High', meaning: 'Deeper', scenario: 'Long debugging chains, hard diagnosis (not all models support it)' },
      },
      max: {
        zh: { name: '最大', meaning: '最深推理', scenario: '难题攻坚；最慢最贵（实测支持才可选）' },
        en: { name: 'Max', meaning: 'Deepest', scenario: 'Hardest problems; slowest and priciest (only selectable when measured as supported)' },
      },
    }
    // 语言一律由 t 携带（makeT 注入 lang），组件不再额外依赖宿主 locale——
    // 页面可通过 props.t 被宿主重挂，字典必须与传入的 t 同源。
    const langOf = (t) => (t !== undefined && t !== null && t.lang === 'en' ? 'en' : 'zh')
    /** 等级展示的唯一入口（规范 §4.1：分段控件/下拉/chips/表格/建议/CSV 全走这里）。 */
    const levelLabel = (level, lang) => {
      const dict = LEVEL_LABELS[lang === 'en' ? 'en' : 'zh']
      return dict[level] || level
    }
    const levelHint = (level, lang) => {
      const entry = LEVEL_HINTS[level]
      return entry !== undefined ? entry[lang === 'en' ? 'en' : 'zh'] : undefined
    }
    /**
     * efforts / byLevel / CSV 的「桶键」展示（R0-P2-4）：wire 键 `(默认)` 保持不变，
     * 只在渲染层按当前语言映射为 t('defaultTag')（zh `(默认)` / en `(default)`）；
     * 其余键仍走 levelLabel（含未知自定义档原样显示）。
     */
    const DEFAULT_EFFORT_KEY = '(默认)'
    const effortLabel = (key, lang, t) => (key === DEFAULT_EFFORT_KEY ? t('defaultTag') : levelLabel(key, lang))

    // ── 轻量 i18n：zh/en 双字典，缺省 zh ──────────────────────────────
    const LANG = {
      zh: {
        enable: '启用统一默认推理等级',
        level: '默认推理等级（全局）',
        syncAgent: '同步默认 agent 模型等级',
        globalSettings: '全局设置',
        modelDefaults: '模型级默认',
        purposeLevels: '辅助调用等级',
        stats: '实时调用统计',
        recentCalls: '最近调用',
        title: '统一模型管理',
        addModel: '添加模型默认',
        selectModel: '选择模型提供商/模型',
        loadModels: '加载模型列表（探测能力）…',
        add: '添加',
        delete: '删除',
        test: '测试',
        testing: '测试中…',
        export: '导出 CSV',
        follow: '跟随全局',
        noModels: '未配置模型级默认；所有未显式选择等级的调用使用全局默认。',
        priority: '优先级：会话/模型选择器显式选择 > 模型级默认 > 全局默认。标注 ⚠ 的配置在运行时会被自动跳过（保持全局默认）。',
        purposeHint: '辅助模型调用（会话压缩、标题生成）可独立设置等级，如用 off 省 token。',
        statsHint: '统计中的“推理等级”按插件入口记录：有值 = 会话/模型默认注入的显式等级；(默认) = 该次调用入口未显式指定——实际请求会由宿主适配器物化所在模型提供商的默认等级（(默认→高) 即模型提供商默认为“高”；无默认或不被模型支持时不标注）。',
        testingNote: '一键探测只针对每个模型的思考档位：发 1-token 实测请求验证候选等级，结束后把可用等级写回模型能力声明；不修改采样参数、多模态与全局默认。导出可下载 CSV。',
        model: '模型', calls: '调用', effortDist: '等级分布', think: '思考', output: '输出', avgDur: '平均耗时', suggestion: '建议',
        thinkTokens: '思考tokens', thinkChars: '思考字符', outputTokens: '输出tokens', avgDurMs: '平均耗时ms', errRateCol: '错误率%',
        time: '时间', effort: '推理等级', duration: '耗时', result: '结果',
        blacklist: '⚠ 实测黑名单：', since: '自', totalCalls: '共', callsSuffix: '次调用（每 2s 刷新）',
        hostContractWarn: (m) => `⚠ 宿主契约不兼容：插件功能已降级（缺失：${m}）。请确认宿主 dsh ≥0.2.0-rc.2 且插件版本匹配——宿主本身不受影响。`,
        rejectEntry: (k, v) => `${k} 拒绝 ${v}`,
        semiSep: '；',
        errHigh: (n) => `错误率 ${n}% 偏高，建议降低等级`,
        rejectSug: (rej, hi) => `实测拒绝 ${rej.join('/')}，建议用最高档 ${hi ?? '（默认）'}`,
        supports: '支持：', unknown: '能力未知', noLevel: '（无推理等级）',
        defaultTag: '(默认)', defaultedTag: (l) => `(默认→${l})`, charsUnit: ' 字',
        testOk: (t, l, d) => `✓ ${t} · ${l} 可用（${d}ms）`,
        testFail: (t, l, e) => `✗ ${t} · ${l} 不可用${e ? '：' + e : ''}`,
        blacklisted: '（已入黑名单）',
        probeAll: '一键探测思考档位（写回模型能力声明）',
        probeAllHint: '探测仅针对思考档位：只写回模型能力声明，不修改采样参数、多模态与全局默认。',
        probeAllForce: '全量重探（忽略已有结果）',
        probeAllForceHint: '忽略已有探测结果，重新实测全部模型——仅在模型能力可能变化（供应商升级模型）时使用。',
        probing: (i, n, k) => `探测中 ${i}/${n}：${k}`,
        probeDone: (n, w, a, official, other, nw) => {
          const parts = [`探测完成：${n} 个模型，写回 ${w} 处模型能力声明（仅思考档位）`]
          if (a !== '0') parts.push(`${a} 个已与实测一致（无需改动）`)
          // R0-P2-1（设计 §10.1）：三种「未写入」结局分别计数、各给一句准确文案，
          // 不再复用一个「不在 llm-pi-ai 配置」断言（官方适配器模型此前被错算进该桶）。
          if (official !== '0') parts.push(`${official} 个由官方适配器管理（无需写入）`)
          if (other !== '0') parts.push(`${other} 个由其他适配器提供（无需写入）`)
          if (nw !== '0') parts.push(`${nw} 个暂无可写回档位`)
          parts.push('采样参数、多模态与全局默认不受影响')
          parts.push('实测拒绝的等级仅作为该次探测结果（不入黑名单），运行时自愈（真实调用失败会临时跳过该档，重启即清零）')
          return parts.join('；')
        },
        probeRestored: (time) => `已载入上次探测结果（${time} · 持久化回显）`,
        probeIncrementalNote: (probed, total, skipped) => `本次增量实测 ${probed}/${total} 个模型（${skipped} 个已有结果，沿用上次探测）`,
        probeIncrementalNone: (total) => `全部 ${total} 个模型均已有上次探测结果，本次未发起实测（如需重新测量请用「全量重探」）`,
        probeKeptTag: '沿用上次结果',
        probeFailedCount: (n) => `（${n} 个探测失败，未写回——下次仍会重测）`,
        neverProbed: '尚未探测过——探测结果会持久保存，刷新或重启后仍在此显示。',
        probeColPersisted: '持久化',
        persistedConverged: '能力声明已固化（探测收敛）',
        persistedWritten: '能力声明已固化',
        persistedNoChange: '已与实测一致（无需改动）',
        persistedPending: '能力声明待固化（声明与实测不一致）',
        persistedNotInConfig: '不在 llm-pi-ai 配置——仅展示，未写入',
        // FEAT-004（设计 §10.1 第三态）：同一个 skipped:not-in-pi-ai-config 结局要按
        // provider 是否已配置分流——「provider 在、模型没列」与「provider 归其他适配器管」
        // 对应完全不同的下一步，不能共用一句「不在配置」。
        persistedNotInConfigModel: (provider) => `在 llm-pi-ai 的 ${provider} 下没有这个模型——添加该模型后即可固化`,
        persistedOtherAdapter: '该模型由其他适配器提供（不在 llm-pi-ai 配置中）——等级由提供方控制，无需在此固化',
        persistedOfficialAdapter: '由 DeepSeek 官方适配器管理——等级经官方通道下发，无需写入模型能力声明',
        persistedNoWorking: '暂无可写回档位',
        persistedError: '能力声明写回失败',
        // 表格单元格只放短标签，完整解释挂 title（真机反馈：长句把每行撑成 8 行）
        persistedShort: {
          converged: '能力声明已固化',
          written: '能力声明已固化',
          'no-change-already-correct': '已一致',
          'pending-apply': '能力声明待固化',
          'skipped:official-adapter': '官方适配器',
          'skipped:not-in-pi-ai-config': '其他适配器',
          'skipped:not-in-pi-ai-config-model': '模型未列',
          'skipped:no-working': '暂无可写回',
          'persist-error': '能力声明写回失败',
        },
        persistedShortUnknown: '未写入',
        probeEmpty: '没有可探测的模型（模型列表加载失败或为空）。',
        // MAINT-049 R3：目录「成功但不可用」的两种事实分支——② 有组但目标被
        // 过滤为 0（-router/空 provider/空模型 id）；③ 目录本身就是空（两源
        // 均无目标时「暂无可探测模型」）。① 远端调用失败直接用 catalogReason。
        catalogAllFiltered: (groups) => `远端模型目录返回 ${groups} 组，但组内模型全部被过滤（-router 组或空 provider/模型 id）`,
        catalogNoProbeTargets: '远端模型目录为空（暂无可探测模型）',
        catalogOwnEndpointEmpty: (path) => `自有端点 ${path} 未提供可探测模型`,
        catalogOwnEndpointFailed: (path, reason) => `自有端点 ${path} 不可用（${reason}）`,
        probeTargetsUnavailable: (bindings, detail, own) => `⚠ 模型目录不可用：已尝试远端绑定 ${bindings}（${detail}）；${own}——没有可探测的模型，「一键探测」已禁用。`,
        probeFail: '探测请求失败',
        probeApplyFail: '写回能力声明失败',
        comma: '，',
        paren: (s) => `（${s}）`,
        probeColModel: '模型', probeColWorking: '实测可用等级', probeColRejected: '实测拒绝', probeColBlocked: '其他错误', probeColUnavailable: '不可用（红=拒绝 / 黄=失败）',
        probeLabel: '思考档位探测',
        probeResultsTitle: '探测结果',
        probeFooter: (n) => `（${n} 个模型 · 实测用 1-token 请求）`,
        probeNote: '探测拒绝不入黑名单、不持久化；运行时自愈——真实调用被网关拒绝后临时跳过该档（仅当前会话生效）。可用的思考档位写回该模型能力声明（手写声明自动并入新档位）；采样参数、多模态与全局默认不受影响。',
        probeNoteSummary: '探测说明',
        prioritySummary: '优先级与模型能力说明',
        hintSummary: '说明',
        colModelCap: '模型（实测支持等级）',
        colDefaultLevel: '默认等级',
        colActions: '操作',
        modelCapNote: '每个模型可选等级来自宿主实时解析的模型能力（pi-ai 目录 + 本插件声明），不同模型不同：只会出现实测支持的档位；',
        unsupportedOpt: ' ⚠ 不支持，将跳过',
        addHint: (e, h) => `该模型支持：${e} → 默认填入最高档「${h}」`,
        purposeCompaction: '压缩 compaction',
        purposeTitle: '标题 session-title',
        purposeActive: (label) => `辅助调用（${label}）用此等级`,
        readFail: (m) => `读取失败：${m}`,
        unknownErr: '未知错误',
        readStatusFail: '读取状态失败',
        saveFail: (m) => `保存失败：${m}`,
        saveFailShort: '保存失败',
        savedNotice: '已保存，立即对后续请求生效',
        loading: '加载中…',
        statsLoading: '统计加载中…',
        statsUnavailable: '统计端点不可用（宿主未挂载 webServer 或插件未运行）。',
        summarizing: '统计中…',
        appliedSummary: (r, m, d) => `已应用：${r} / ${m} 个模型 · DeepSeek 官方：${d}`,
        zeroRoutes: '无模型默认',
        routeItem: (name, level) => `${name}=${level}`,
        routeItemMismatch: (name, level, global) => `${name}=${level}（≠全局${global}）`,
        dsUnset: '未设置（保持原状）',
        dsSet: (l) => `设置为 ${l}`,
        pageHintMain: '说明：全局默认动态生效——修改后下一次模型请求即采用新等级。手写声明的模型自动补齐「推理等级」能力（含最大 Max）；',
        pageHintRoute: '模型默认仅在全部模型都支持该等级时写入。',
        // ── UX-003 §4.2：页面骨架与后续批次共用的新增 key（zh/en 必须成对）─────
        pageSubtitle: '一个设置页管理所有模型的思考强度、多模态能力与采样参数',
        statusEnabled: '启用中',
        statusDisabled: '已停用',
        statusDegraded: '功能降级',
        statusDefault: (level) => `默认：${level}`,
        statusScope: (providers, models) => `生效 ${providers} 个模型提供商 · ${models} 个模型`,
        levelMeaning: '含义',
        levelScenario: '适用场景',
        // R0-P2-5（设计 §10.2）：选中 off 时可见的一句计费边界说明（不只藏在 hover title）。
        offBillingNote: '注意：部分网关即使收到 disabled 仍可能计费思考——off 只是请求不思考，不代表网关一定不计费。',
        impactPreview: (level, n) => `影响预览：${n} 个模型支持「${level}」`,
        impactSkip: (n, names) => `${n} 个将跳过${names ? '（' + names + ' …）' : ''}`,
        impactUnknown: (n) => `${n} 个能力未知`,
        switchOnHint: '新调用将使用默认等级',
        // R0-P2-6：如实描述实际还原面——disabled 分支只还原 llm-pi-ai / llm-deepseek，
        // agent-default-model.reasoningEffort 没有反向写路径（不得声称已全部还原）。
        switchOffHint: '本插件写入的模型能力声明与 DeepSeek 模型提供商配置已还原（默认 agent 模型不自动还原）',
        // R0-P2-6：syncDefaultAgent 只在开启且等级变化时单向写入，从无还原路径。
        syncAgentHint: '开启后全局等级变化会同步写入 agent-default-model.reasoningEffort；关闭后不再同步，已写入的值保持不变',
        searchModel: '搜索模型（模型提供商/模型）',
        searchEmpty: '没有匹配的模型',
        searchExactKey: '输入完整 模型提供商/模型 键可直接添加',
        supportMatrix: '支持矩阵',
        supportMatrixSummary: (n, probed, total) => `${n} 个模型 · 覆盖率 ${probed}/${total} 已探测`,
        supportYes: '支持',
        supportNo: '不支持',
        supportUnknown: '未知',
        // 支持矩阵单元格 title 的来源标注（设计 §3.4.3：实测 / 目录声明）
        supportSourceMeasured: '实测',
        supportSourceCatalog: '目录声明',
        supportSourceRejected: '实测拒绝',
        probeThisModel: '探测此模型',
        pauseRefresh: '暂停刷新',
        resumeRefresh: '继续刷新',
        onlyIssues: '只看异常',
        statsToolbarMeta: '每 2s 刷新 · 最近 100 条',
        noIssuesFound: '没有异常调用',
        sortBy: '排序',
        ariaSortAsc: '升序',
        ariaSortDesc: '降序',
        thinkingApprox: '思考字符近似（网关未回报 reasoning tokens）',
        // R0-P2-5（设计 §10.2）：rt 与 rc 都为 0/缺席时的 title——「网关未回报」而非「无思考」。
        thinkingUnreported: '该网关未回报 reasoning tokens',
        suggestionApply: (level) => `建议用最高档 ${level}`,
        levelCompare: '等级对比（同一模型不同等级的实际代价）',
        levelCompareEmpty: '等级对比数据自 v0.9.0 起累积——历史调用没有按等级拆分记录，跑几轮不同等级的调用后这里会出现对照。',
        // R0-P3-6：byLevel 为空但 efforts 里有非受控档键（被 wire 受控键过滤）——
        // 这是「档位不标准」而非「历史缺失」，不得复用上面的累积空态文案。
        levelCompareNonStandard: '该模型的调用使用了非标准档位（如自定义 effort），未计入等级对比。',
        levelCompareCalls: '调用',
        levelCompareDuration: '平均耗时',
        levelCompareOutput: '平均输出 tok',
        levelCompareThinking: '平均思考 tok',
        probeReasonAuth: '凭据或鉴权失败——请检查该模型提供商的密钥',
        probeReasonUnsupported: '该档位不在网关接受列表内——这个模型不支持这一档',
        probeReasonNetwork: '连接失败（网络/证书/DNS）——检查网络或代理',
        probeReasonNotFound: '模型在该模型提供商不存在或已下线',
        probeReasonRate: '限流或额度不足——稍后重试',
        probeReasonTimeout: '探测超时（30s）——网关无响应',
        probeReasonUnknown: '未知原因',
        undoSucceeded: '已撤销',
        // R0-P2-3：撤销时该键已被他人重新添加——本次写入直接覆盖为新值（只动这一个键）。
        undoRestoredOverride: '已撤销（该模型已被重新添加，等级已恢复为原值）',
        undoAction: '撤销',
        revertedNotice: '已还原为修改前的值',
        saveFailedReverted: (m) => `保存失败，已回滚：${m}`,
        skipRuntime: '运行时跳过',
        notProbed: '能力未知 · 未探测',
        coverage: '覆盖率',
        recentAll: '全部',
        recentErrorsOnly: '仅错误',
        // ── UX-004：模型中心工作台（zh/en 必须成对；LEVEL_LABELS/HINTS 仍是等级唯一入口）──
        tabModels: '模型',
        tabDefaults: '默认与预设',
        tabObservability: '观测',
        tabDiagnostics: '诊断',
        tabsLabel: '视图切换',
        refresh: '刷新',
        refreshed: '已刷新',
        fallbackNotice: '模型信息端点不可用，已降级使用会话模型目录（部分字段不可用）',
        modelsSubtitle: '点击行展开详情，按维度编辑思考强度、多模态与采样参数',
        searchModels: '搜索模型（名称 / 模型提供商 / id）',
        filterProvider: '模型提供商筛选',
        filterAll: '全部模型提供商',
        onlyOverridden: '仅显示自定义',
        modelCountSummary: (n, total) => `显示 ${n} / ${total} 个模型`,
        providerModelCount: (n) => `${n} 个模型`,
        noModelsMatch: '没有匹配的模型',
        textLabel: '文本',
        imageLabel: '图像',
        capabilityUnknown: '能力未知',
        modelSource: '配置来源',
        followGlobal: '跟随全局',
        custom: '自定义',
        customSourceHint: '切到「自定义」不写入；请在展开的配置详情中按维度设置。',
        rowFollowSummary: (level, input, param) => `全局 · ${level} · ${input}${param ? ' · ' + param : ''}`,
        rowCustomSummary: (parts) => '自定义 · ' + parts.join(' · '),
        badgeEffort: (value) => `思考 ${value}`,
        badgeImage: (on) => `图像 ${on ? '开' : '关'}`,
        badgeParam: (name, value) => `${name} ${value}`,
        overrideSummary: (parts) => `该模型有覆盖：${parts.join(' / ')}`,
        openModelDetail: '打开模型详情',
        closeDetail: '关闭详情',
        modelDetail: '模型详情',
        identity: '身份',
        contextWindow: '上下文',
        maxOutput: '最大输出',
        reasoningLevelShort: '思考强度',
        effortFollowGlobal: (level) => `跟随全局思考强度（${level}）`,
        defaultLevel: (level) => `默认档位：${level}`,
        reasoningSourceEndpoint: '模型信息端点',
        reasoningSourceCatalog: '目录声明',
        reasoningSourceMeasured: '实测结果',
        reasoningSourceUnknown: '未知来源',
        unsupportedLevel: '不支持',
        multimodal: '多模态',
        inputSourceConfig: '配置覆盖',
        inputSourceCatalog: '目录声明',
        inputSourceDefault: '默认',
        inputSourceUnknown: '能力未知',
        paramsTitle: '采样参数',
        paramControlLabel: (name) => `采样参数 · ${name}`,
        overridden: '自定义',
        paramOverride: '模型覆盖',
        paramSourceGlobal: '全局默认',
        paramSourceHost: '宿主/调用方',
        unsetValue: '未设置',
        paramEffective: (value, source) => `生效值 ${value}（来源：${source}）`,
        paramFollowGlobalAction: (value) => `改为跟随全局默认（${value}）`,
        paramFollowHostAction: '改为跟随宿主默认',
        inputFollowCatalog: (value) => `跟随宿主目录（${value}）`,
        inputCustomText: '自定义：仅文本',
        inputCustomImage: '自定义：文本 + 图像',
        sourceEffective: (source, value) => `来源：${source} · 生效值：${value}`,
        paramInvalidNumber: '请输入有效数字',
        paramInvalidRange: (min, max) => `需在 ${min}–${max} 之间`,
        hostActive: '生效',
        hostReserved: '预留',
        hostReservedHint: '该参数会保存并随工作台迁移，但当前宿主版本不会发送到网关——这是预留扩展位。',
        resetModel: '恢复此模型默认',
        resetModelHint: '清除该模型的思考等级、多模态与采样参数覆盖（不改动宿主目录）。',
        modelManagement: '模型',
        advancedKeyEditor: '高级：按 模型提供商/模型 键精确管理（可选）',
        presetPrecise: '精确',
        presetBalanced: '均衡',
        presetCreative: '创意',
        presetCustom: '自定义',
        presetHint: '预设作用于全局默认参数；模型覆盖始终优先。',
        presetsTitle: '采样预设',
        defaultsThinkingTitle: '全局默认思考强度',
        defaultsParamsTitle: '全局默认采样参数（模型未覆盖时生效）',
        defaultsPriority: '优先级说明',
        presetCustomHint: '手动调整任一默认参数后自动进入自定义。',
        defaultParams: '默认参数',
        defaultParamsHint: '留空 = 沿用宿主/调用方默认；本插件只填充调用方未显式给出的值。',
        paramClear: '沿用宿主默认',
        overviewThinkingDist: '思考档位分布',
        overviewScope: (models, providers) => `${models} 个模型 · ${providers} 个模型提供商`,
        overviewCovered: (n, total) => `${n} / ${total} 模型自定义`,
        overviewMultimodal: '多模态启用',
        overviewMultimodalSub: (n, total) => `${n} / ${total} 模型启用图像输入`,
        overviewParamOverrides: '参数覆盖',
        overviewParamOverridesSub: (n, d) => `${n} 个模型覆盖 · ${d} 项全局默认`,
        overviewContract: '契约健康',
        overviewContractOk: '正常',
        overviewContractDegraded: '降级',
        overviewContractUnknown: '未知',
        overviewContractMissing: (n) => `${n} 项缺失`,
        contractHealth: '宿主契约健康',
        contractOk: '契约正常',
        contractDegraded: '契约降级',
        contractUnknown: '不可用（统计端点未响应）',
        contractMissing: '缺失项：',
        contractCheckedAt: (time) => `检查于 ${time}`,
        agentSelection: '原生 agent 选择',
        agentSelectionMode: (mode) => `模式：${mode}`,
        agentSelectionUnknown: '未知',
        agentSelectionTarget: (target) => `最近写入：${target}`,
        agentSelectionError: (error) => `最近错误：${error}`,
        agentSelectionHint: '宿主原生选择在场时本插件不改写 reasoningEffort，只补采样默认。',
        registryTitle: '扩展注册表',
        registryParams: '参数注册表',
        registryModalities: '模态注册表',
        registryColId: '标识',
        registryColLabel: '名称',
        registryColStatus: '状态',
        registryColReason: '说明',
        registryColRequired: '必需',
        registrySourceEndpoint: '来源：/reasoning-level-models',
        registrySourceFallback: '端点不可用，使用内置注册表降级',
        capabilityMatrix: '宿主能力矩阵',
        capabilityMatrixMissing: '宿主未上报能力矩阵（旧宿主）',
        capabilityMatrixLoading: '宿主能力矩阵加载中…',
        capabilityMatrixUnavailable: 'stats 不可用（错误）——无法读取宿主能力矩阵',
        capabilityMatrixEmpty: '宿主能力矩阵为空（投影降级）',
        capabilityMatrixSummary: (present, absent, unknown) => `在场 ${present} / 缺失 ${absent} / 未知 ${unknown}`,
        capabilityColCapability: '能力',
        capabilityColPlane: '平面',
        capabilityColLevel: '级别',
        capabilityColPresence: '在场',
        capabilityColDetail: '说明',
        capabilityPresent: '在场',
        capabilityPresentLegacy: '在场（legacy 绑定）',
        capabilityAbsent: '缺失',
        capabilityUnknown: '未知',
        capabilityRequired: '必需',
        capabilityOptional: '可选',
        endpointStatus: '端点状态',
        endpointModels: '模型信息',
        endpointStats: '统计',
        endpointProbe: '探测',
        endpointAvailable: '可用',
        endpointUnavailable: '不可用',
        endpointFallback: '降级到会话模型目录',
        probeState: '探测与能力声明',
        probeStateTargets: (n) => `可探测模型：${n} 个`,
        probeStateLast: (time) => `上次探测：${time}`,
        probeStateNever: '尚未探测',
        probeStatePersisted: (n) => `持久化结果：${n} 个模型`,
        observabilityHint: '统计每 2 秒刷新；探测结果默认折叠，CSV 可导出按模型与按等级聚合。',
        modelsEmpty: '暂无可用模型',
        modelsEmptyHint: '模型目录为空，或宿主尚未提供模型列表。可稍后刷新，或用下方高级入口按 模型提供商/模型 键添加。',
      },
      en: {
        enable: 'Enable unified default reasoning level',
        level: 'Default level (global)',
        syncAgent: 'Sync default agent model level',
        globalSettings: 'Global settings',
        modelDefaults: 'Per-model defaults',
        purposeLevels: 'Auxiliary call levels',
        stats: 'Live call statistics',
        recentCalls: 'Recent calls',
        title: 'Unified Model Management',
        addModel: 'Add model default',
        selectModel: 'Select model provider/model',
        loadModels: 'Loading models (probing)…',
        add: 'Add',
        delete: 'Delete',
        test: 'Test',
        testing: 'Testing…',
        export: 'Export CSV',
        follow: 'Follow global',
        noModels: 'No per-model defaults; calls without an explicit choice use the global default.',
        priority: 'Priority: explicit session/model selection > per-model default > global default. ⚠ entries are skipped at runtime (global default kept).',
        purposeHint: 'Auxiliary calls (compaction, session title) can set their own level, e.g. off to save tokens.',
        statsHint: 'The “level” in stats is captured at the plugin hook entry: a value = explicit level (session selection or injected default); (default) = no explicit level at the entry — the actual request is materialized by the host adapter with the model provider\u2019s default level ((default→High) marks that model provider default; unannotated when it has none or the model does not support it).',
        testingNote: 'Probe-all targets thinking levels only: one 1-token request per candidate level, then writes working levels back to capability declarations. It does not modify sampling parameters, multimodal input, global defaults or presets. CSV export available.',
        model: 'Model', calls: 'Calls', effortDist: 'Effort dist', think: 'Think', output: 'Output', avgDur: 'Avg dur', suggestion: 'Suggestion',
        thinkTokens: 'Think tokens', thinkChars: 'Think chars', outputTokens: 'Output tokens', avgDurMs: 'Avg duration ms', errRateCol: 'Error rate%',
        time: 'Time', effort: 'Effort', duration: 'Duration', result: 'Result',
        blacklist: '⚠ Blacklist: ', since: 'Since', totalCalls: 'total', callsSuffix: 'calls (2s refresh)',
        hostContractWarn: (m) => `⚠ Host contract mismatch: plugin features degraded (missing: ${m}). Ensure dsh ≥0.2.0-rc.2 and a matching plugin version — the host itself is unaffected.`,
        rejectEntry: (k, v) => `${k} rejected ${v}`,
        semiSep: '; ',
        errHigh: (n) => `Error rate ${n}% high, consider lowering level`,
        rejectSug: (rej, hi) => `Rejected ${rej.join('/')} in practice, use highest ${hi ?? '(default)'}`,
        supports: 'Supports: ', unknown: 'capability unknown', noLevel: '(no reasoning level)',
        defaultTag: '(default)', defaultedTag: (l) => `(default→${l})`, charsUnit: ' chars',
        testOk: (t, l, d) => `✓ ${t} · ${l} OK (${d}ms)`,
        testFail: (t, l, e) => `✗ ${t} · ${l} failed${e ? ': ' + e : ''}`,
        blacklisted: ' (blacklisted)',
        probeAll: 'Probe thinking levels (writes capability declarations)',
        probeAllHint: 'Probing targets thinking levels only: it writes capability declarations and does not modify sampling parameters, multimodal input or global defaults.',
        probeAllForce: 'Re-probe all (ignore existing results)',
        probeAllForceHint: 'Ignore existing probe results and re-measure every model — use only when model capabilities may have changed (provider upgraded a model).',
        probing: (i, n, k) => `Probing ${i}/${n}: ${k}`,
        probeDone: (n, w, a, official, other, nw) => {
          const parts = [`Probe complete: ${n} models, ${w} capability declarations updated (thinking levels only)`]
          if (a !== '0') parts.push(`${a} already match measurement (no change needed)`)
          if (official !== '0') parts.push(`${official} managed by the official adapter (no write needed)`)
          if (other !== '0') parts.push(`${other} provided by other adapters (no write needed)`)
          if (nw !== '0') parts.push(`${nw} have no level to write back yet`)
          parts.push('sampling parameters, multimodal input and global defaults are unaffected')
          parts.push('rejected levels are probe-only (not blacklisted), runtime self-healing (real failures skip the level for this session, resets on restart)')
          return parts.join('; ')
        },
        probeRestored: (time) => `Loaded last probe results (${time} · persisted)`,
        probeIncrementalNote: (probed, total, skipped) => `Incremental probe: measured ${probed}/${total} models (${skipped} kept from the last probe)`,
        probeIncrementalNone: (total) => `All ${total} models already have results from the last probe — nothing was measured (use "Re-probe all" to measure again)`,
        probeKeptTag: 'kept from last probe',
        probeFailedCount: (n) => ` (${n} probe(s) failed and were not persisted — they will be re-measured next time)`,
        neverProbed: 'Never probed — probe results are persisted and survive refresh/restart.',
        probeColPersisted: 'Persisted',
        persistedConverged: 'capability declaration persisted (converged at probe)',
        persistedWritten: 'capability declaration persisted',
        persistedNoChange: 'already matches measurement (no change needed)',
        persistedPending: 'capability declaration pending (declaration ≠ measurement)',
        persistedNotInConfig: 'not in llm-pi-ai config — display only, not written',
        persistedNotInConfigModel: (provider) => `This model is not listed under ${provider} in llm-pi-ai — add it there, then probe to persist`,
        persistedOtherAdapter: 'Provided by another adapter (not in llm-pi-ai config) — its level is controlled by that provider, nothing to persist here',
        persistedOfficialAdapter: 'Managed by the official DeepSeek adapter — the level is delivered through the official channel; no model capability declaration needed',
        persistedNoWorking: 'no level to write back yet',
        persistedError: 'capability declaration write failed',
        persistedShort: {
          converged: 'capability persisted',
          written: 'capability persisted',
          'no-change-already-correct': 'in sync',
          'pending-apply': 'capability pending',
          'skipped:official-adapter': 'official adapter',
          'skipped:not-in-pi-ai-config': 'other adapter',
          'skipped:not-in-pi-ai-config-model': 'model not listed',
          'skipped:no-working': 'nothing to write',
          'persist-error': 'capability write failed',
        },
        persistedShortUnknown: 'not written',
        probeEmpty: 'No models to probe (model list missing or empty).',
        catalogAllFiltered: (groups) => `the remote model catalog returned ${groups} group(s), but every model was filtered out (-router group, empty provider or empty model id)`,
        catalogNoProbeTargets: 'the remote model catalog is empty (nothing to probe yet)',
        catalogOwnEndpointEmpty: (path) => `the own endpoint ${path} provided no probe targets`,
        catalogOwnEndpointFailed: (path, reason) => `the own endpoint ${path} is unavailable (${reason})`,
        probeTargetsUnavailable: (bindings, detail, own) => `⚠ Model catalog unavailable: tried remote bindings ${bindings} (${detail}); ${own} — no probe targets, so probe-all is disabled.`,
        probeFail: 'Probe request failed',
        probeApplyFail: 'Capability declaration write failed',
        comma: ', ',
        paren: (s) => ` (${s})`,
        probeColModel: 'Model', probeColWorking: 'Working levels', probeColRejected: 'Rejected', probeColBlocked: 'Other errors', probeColUnavailable: 'Not usable (red = rejected / yellow = failed)',
        probeLabel: 'Thinking-level probe',
        probeResultsTitle: 'Probe results',
        probeFooter: (n) => `(${n} models · 1-token requests)`,
        probeNote: 'Probe rejections are NOT blacklisted or persisted; runtime self-healing — real gateway failures temporarily skip the level (session-only, resets on restart). Working thinking levels are written to capability declarations (hand-written declarations get new levels appended); sampling parameters, multimodal input and global defaults are unaffected.',
        probeNoteSummary: 'About probe results',
        prioritySummary: 'Priority & capability notes',
        hintSummary: 'Notes',
        colModelCap: 'Model (measured levels)',
        colDefaultLevel: 'Default level',
        colActions: 'Actions',
        modelCapNote: 'Available levels come from host-resolved model capabilities (pi-ai catalog + this plugin\'s declarations) and differ per model; only measured-supported levels are listed. ',
        unsupportedOpt: ' ⚠ unsupported, will be skipped',
        addHint: (e, h) => `Supported: ${e} → defaults to highest "${h}"`,
        purposeCompaction: 'Compaction',
        purposeTitle: 'Session title',
        purposeActive: (label) => `Auxiliary calls (${label}) use this level`,
        readFail: (m) => `Read failed: ${m}`,
        unknownErr: 'unknown error',
        readStatusFail: 'Failed to read status',
        saveFail: (m) => `Save failed: ${m}`,
        saveFailShort: 'Save failed',
        savedNotice: 'Saved — effective for subsequent requests',
        loading: 'Loading…',
        statsLoading: 'Loading stats…',
        statsUnavailable: 'Stats endpoint unavailable (host webServer not mounted or plugin not running).',
        summarizing: 'Summarizing…',
        appliedSummary: (r, m, d) => `Applied: ${r} / ${m} models · DeepSeek official: ${d}`,
        zeroRoutes: 'no model default',
        routeItem: (name, level) => `${name}=${level}`,
        routeItemMismatch: (name, level, global) => `${name}=${level} (≠ global ${global})`,
        dsUnset: 'not set (unchanged)',
        dsSet: (l) => `set to ${l}`,
        pageHintMain: 'Notes: the global default applies dynamically — the next model request uses the new level. Hand-written model declarations get reasoning levels auto-filled (including Max). ',
        pageHintRoute: 'A model default is written only when every model supports that level. ',
        // ── UX-003 §4.2：页面骨架与后续批次共用的新增 key（zh/en 必须成对）─────
        pageSubtitle: 'One settings page for thinking depth, multimodal input and sampling parameters across every model',
        statusEnabled: 'Enabled',
        statusDisabled: 'Disabled',
        statusDegraded: 'Degraded',
        statusDefault: (level) => `Default: ${level}`,
        statusScope: (providers, models) => `Active ${providers} model providers · ${models} models`,
        levelMeaning: 'Meaning',
        levelScenario: 'Use when',
        offBillingNote: 'Note: some gateways may still bill thinking even when disabled is sent — off requests no thinking, but billing is up to the gateway.',
        impactPreview: (level, n) => `Impact: ${n} models support “${level}”`,
        impactSkip: (n, names) => `${n} will be skipped${names ? ' (' + names + ' …)' : ''}`,
        impactUnknown: (n) => `${n} capability unknown`,
        switchOnHint: 'New calls use the default level',
        switchOffHint: 'Model capability declarations and the DeepSeek model provider config written by this plugin have been reverted (the default agent model is not reverted automatically)',
        syncAgentHint: 'When on, global level changes are written to agent-default-model.reasoningEffort; when off, syncing stops and values already written stay unchanged',
        searchModel: 'Search models (model provider/model)',
        searchEmpty: 'No matching models',
        searchExactKey: 'Type a full model provider/model key to add it directly',
        supportMatrix: 'Support matrix',
        supportMatrixSummary: (n, probed, total) => `${n} models · coverage ${probed}/${total} probed`,
        supportYes: 'Yes',
        supportNo: 'No',
        supportUnknown: 'Unknown',
        supportSourceMeasured: 'measured',
        supportSourceCatalog: 'declared by catalog',
        supportSourceRejected: 'measured rejection',
        probeThisModel: 'Probe this model',
        pauseRefresh: 'Pause refresh',
        resumeRefresh: 'Resume refresh',
        onlyIssues: 'Issues only',
        statsToolbarMeta: 'Refresh every 2s · last 100',
        noIssuesFound: 'No problematic calls',
        sortBy: 'Sort',
        ariaSortAsc: 'ascending',
        ariaSortDesc: 'descending',
        thinkingApprox: 'Approximate thinking chars (gateway does not report reasoning tokens)',
        thinkingUnreported: 'This gateway did not report reasoning tokens',
        suggestionApply: (level) => `Use highest: ${level}`,
        levelCompare: 'Level comparison (actual cost per level for the same model)',
        levelCompareEmpty: 'Level comparison data accumulates from v0.9.0 on — earlier calls were not split by level. Run a few calls at different levels to see a comparison here.',
        levelCompareNonStandard: 'This model\u2019s calls used non-standard levels (e.g. custom effort) and are not included in the level comparison.',
        levelCompareCalls: 'Calls',
        levelCompareDuration: 'Avg duration',
        levelCompareOutput: 'Avg output tok',
        levelCompareThinking: 'Avg thinking tok',
        probeReasonAuth: 'Credentials or auth failed — check the model provider key',
        probeReasonUnsupported: 'This level is not in the gateway\'s accepted list — the model does not support it',
        probeReasonNetwork: 'Connection failed (network/TLS/DNS) — check network or proxy',
        probeReasonNotFound: 'Model does not exist on this model provider or is retired',
        probeReasonRate: 'Rate limited or quota exhausted — retry later',
        probeReasonTimeout: 'Probe timed out (30s) — gateway did not respond',
        probeReasonUnknown: 'Unknown reason',
        undoSucceeded: 'Undone',
        undoRestoredOverride: 'Undone (the model was re-added meanwhile; its level was overwritten with the old value)',
        undoAction: 'Undo',
        revertedNotice: 'Reverted to the previous value',
        saveFailedReverted: (m) => `Save failed, reverted: ${m}`,
        skipRuntime: 'skipped at runtime',
        notProbed: 'capability unknown · not probed',
        coverage: 'coverage',
        recentAll: 'All',
        recentErrorsOnly: 'Errors only',
        // ── UX-004：模型中心工作台（zh/en 必须成对；LEVEL_LABELS/HINTS 仍是等级唯一入口）──
        tabModels: 'Models',
        tabDefaults: 'Defaults & presets',
        tabObservability: 'Observability',
        tabDiagnostics: 'Diagnostics',
        tabsLabel: 'Views',
        refresh: 'Refresh',
        refreshed: 'Refreshed',
        fallbackNotice: 'Model-info endpoint unavailable — using the session model catalog instead (some fields unavailable)',
        modelsSubtitle: 'Click a row to expand details and edit thinking level, multimodal input and sampling parameters per dimension',
        searchModels: 'Search models (name / model provider / id)',
        filterProvider: 'Model provider filter',
        filterAll: 'All model providers',
        onlyOverridden: 'Custom only',
        modelCountSummary: (n, total) => `Showing ${n} / ${total} models`,
        providerModelCount: (n) => `${n} models`,
        noModelsMatch: 'No matching models',
        textLabel: 'Text',
        imageLabel: 'Image',
        capabilityUnknown: 'capability unknown',
        modelSource: 'Configuration source',
        followGlobal: 'Follow global',
        custom: 'Custom',
        customSourceHint: 'Switching to Custom writes nothing; set each dimension in the expanded details.',
        rowFollowSummary: (level, input, param) => `Global · ${level} · ${input}${param ? ' · ' + param : ''}`,
        rowCustomSummary: (parts) => 'Custom · ' + parts.join(' · '),
        badgeEffort: (value) => `Thinking ${value}`,
        badgeImage: (on) => `Image ${on ? 'on' : 'off'}`,
        badgeParam: (name, value) => `${name} ${value}`,
        overrideSummary: (parts) => `This model has overrides: ${parts.join(' / ')}`,
        openModelDetail: 'Open model details',
        closeDetail: 'Close details',
        modelDetail: 'Model details',
        identity: 'Identity',
        contextWindow: 'Context',
        maxOutput: 'Max output',
        reasoningLevelShort: 'Thinking level',
        effortFollowGlobal: (level) => `Follow global thinking level (${level})`,
        defaultLevel: (level) => `Default level: ${level}`,
        reasoningSourceEndpoint: 'model-info endpoint',
        reasoningSourceCatalog: 'catalog declaration',
        reasoningSourceMeasured: 'measured result',
        reasoningSourceUnknown: 'unknown source',
        unsupportedLevel: 'unsupported',
        multimodal: 'Multimodal',
        inputSourceConfig: 'config override',
        inputSourceCatalog: 'catalog declaration',
        inputSourceDefault: 'default',
        inputSourceUnknown: 'capability unknown',
        paramsTitle: 'Sampling parameters',
        paramControlLabel: (name) => `Sampling parameter · ${name}`,
        overridden: 'Custom',
        paramOverride: 'Model override',
        paramSourceGlobal: 'global default',
        paramSourceHost: 'host/caller',
        unsetValue: 'unset',
        paramEffective: (value, source) => `Effective ${value} (source: ${source})`,
        paramFollowGlobalAction: (value) => `Follow global default (${value})`,
        paramFollowHostAction: 'Follow host default',
        inputFollowCatalog: (value) => `Follow host catalog (${value})`,
        inputCustomText: 'Custom: text only',
        inputCustomImage: 'Custom: text + image',
        sourceEffective: (source, value) => `Source: ${source} · Effective: ${value}`,
        paramInvalidNumber: 'Enter a valid number',
        paramInvalidRange: (min, max) => `Must be between ${min} and ${max}`,
        hostActive: 'Active',
        hostReserved: 'Reserved',
        hostReservedHint: 'The value is saved and travels with the workbench, but this host version does not send it to the gateway — reserved extension slot.',
        resetModel: 'Reset this model',
        resetModelHint: 'Clear this model’s thinking level, multimodal and sampling overrides (does not touch the host catalog).',
        modelManagement: 'Models',
        advancedKeyEditor: 'Advanced: manage by exact model provider/model key (optional)',
        presetPrecise: 'Precise',
        presetBalanced: 'Balanced',
        presetCreative: 'Creative',
        presetCustom: 'Custom',
        presetHint: 'Presets apply to global default parameters; model overrides always win.',
        presetsTitle: 'Sampling presets',
        defaultsThinkingTitle: 'Global default thinking level',
        defaultsParamsTitle: 'Global default sampling parameters (used when the model has no override)',
        defaultsPriority: 'Priority',
        presetCustomHint: 'Editing any default parameter switches to custom.',
        defaultParams: 'Default parameters',
        defaultParamsHint: 'Blank = inherit host/caller defaults; this plugin only fills values the caller left undefined.',
        paramClear: 'Use host default',
        overviewThinkingDist: 'Level distribution',
        overviewScope: (models, providers) => `${models} models · ${providers} model providers`,
        overviewCovered: (n, total) => `${n} / ${total} models custom`,
        overviewMultimodal: 'Multimodal',
        overviewMultimodalSub: (n, total) => `${n} / ${total} models accept image input`,
        overviewParamOverrides: 'Parameter overrides',
        overviewParamOverridesSub: (n, d) => `${n} model override(s) · ${d} global default(s)`,
        overviewContract: 'Contract health',
        overviewContractOk: 'OK',
        overviewContractDegraded: 'Degraded',
        overviewContractUnknown: 'Unknown',
        overviewContractMissing: (n) => `${n} missing`,
        contractHealth: 'Host contract health',
        contractOk: 'Contract OK',
        contractDegraded: 'Contract degraded',
        contractUnknown: 'Unavailable (stats endpoint did not respond)',
        contractMissing: 'Missing: ',
        contractCheckedAt: (time) => `checked at ${time}`,
        agentSelection: 'Native agent selection',
        agentSelectionMode: (mode) => `mode: ${mode}`,
        agentSelectionUnknown: 'unknown',
        agentSelectionTarget: (target) => `last write: ${target}`,
        agentSelectionError: (error) => `last error: ${error}`,
        agentSelectionHint: 'When native selection is present this plugin does not rewrite reasoningEffort; it only fills sampling defaults.',
        registryTitle: 'Extension registry',
        registryParams: 'Parameter registry',
        registryModalities: 'Modality registry',
        registryColId: 'ID',
        registryColLabel: 'Label',
        registryColStatus: 'Status',
        registryColReason: 'Note',
        registryColRequired: 'Required',
        registrySourceEndpoint: 'Source: /reasoning-level-models',
        registrySourceFallback: 'Endpoint unavailable — built-in registry fallback',
        capabilityMatrix: 'Host capability matrix',
        capabilityMatrixMissing: 'Host did not report the capability matrix (older host)',
        capabilityMatrixLoading: 'Loading host capability matrix…',
        capabilityMatrixUnavailable: 'Stats unavailable (error) — host capability matrix cannot be read',
        capabilityMatrixEmpty: 'Host capability matrix is empty (projection degraded)',
        capabilityMatrixSummary: (present, absent, unknown) => `Present ${present} / Absent ${absent} / Unknown ${unknown}`,
        capabilityColCapability: 'Capability',
        capabilityColPlane: 'Plane',
        capabilityColLevel: 'Level',
        capabilityColPresence: 'Presence',
        capabilityColDetail: 'Detail',
        capabilityPresent: 'Present',
        capabilityPresentLegacy: 'Present (legacy binding)',
        capabilityAbsent: 'Absent',
        capabilityUnknown: 'Unknown',
        capabilityRequired: 'Required',
        capabilityOptional: 'Optional',
        endpointStatus: 'Endpoint status',
        endpointModels: 'Model info',
        endpointStats: 'Stats',
        endpointProbe: 'Probe',
        endpointAvailable: 'available',
        endpointUnavailable: 'unavailable',
        endpointFallback: 'fallback to session model catalog',
        probeState: 'Probe & capability declarations',
        probeStateTargets: (n) => `Probe targets: ${n}`,
        probeStateLast: (time) => `Last probe: ${time}`,
        probeStateNever: 'Never probed',
        probeStatePersisted: (n) => `Persisted: ${n} models`,
        observabilityHint: 'Stats refresh every 2s; probe results are collapsed by default and CSV exports both per-model and per-level aggregates.',
        modelsEmpty: 'No models available',
        modelsEmptyHint: 'The model catalog is empty or the host has not provided a model list yet. Refresh later, or add an exact model provider/model key through the advanced entry below.',
      },
    }
    function makeT(locale) {
      const lang = locale === 'en' ? 'en' : 'zh'
      // 缺 key 回退 zh 而不是 undefined：旧服务端/旧宿主的降级路径里，宁可显示
      // 中文也不要把 `undefined` 直接渲染成空节点。
      const dict = LANG[lang]
      const t = (key, ...args) => {
        const v = dict[key] !== undefined ? dict[key] : LANG.zh[key]
        return typeof v === 'function' ? v(...args) : v
      }
      t.lang = lang
      return t
    }
    const zhT = makeT('zh')

    // ── UX-004：模型中心工作台（数据面常量和纯函数）──────────────────────────
    // 四视图顺序即 tab 顺序（设计 §7）；settings.section 仍是单页内 tab，无独立路由。
    const VIEW_TABS = ['models', 'defaults', 'observability', 'diagnostics']
    const MODEL_ENDPOINT_PATH = '/reasoning-level-models'
    const MODEL_ENDPOINT_TIMEOUT_MS = 15000
    // MAINT-049：模型目录两条远端绑定——0.3.0+ 新面在前、≤0.2.x legacy 在后。
    // hostApiFace（能力链错误文案）与页面（无目标时的可见降级原因）共用同一份，
    // 与 HOST_REMOTE_CONTRACT.faces 的 models/session 条目逐字对应；集合与
    // HOST_REMOTE_CONTRACT.methods 中带 since/until 的目录方法一致，由
    // test/client-host-face-compat.test.mjs（F7）机器锚定（防两处清单漂移）。
    const REMOTE_MODEL_CATALOG_BINDINGS = Object.freeze(['remote.models.catalog', 'remote.session.modelCatalog'])
    // FEAT-010 切片 B：诊断页「宿主能力矩阵」的 client-remote 平面（客户端自报）。
    // 客户端 bundle 受 makeRequire 解析域限制，**不能** import lib/host-capabilities.js
    // ——展示层 3 行是注册表 4 条 client-remote 能力的**合成视图**：
    // {settingsRead,settingsWrite}→clientRemoteSettings、clientRemoteNamespace→clientInject、
    // modelCatalog→modelCatalog（id 为合成 id，不与注册表条目逐一相等）。映射双向覆盖与
    // level/title 规则由 test/client-host-face-compat.test.mjs（FEAT-010/B-5 parity）机器
    // 锚定；改动必须与宿主注册表同一变更单元。本表只放不随语言变化的字段；在场状态由
    // facesSnapshot 计算。
    const CLIENT_CAPABILITY_TABLE = Object.freeze([
      Object.freeze({
        id: 'clientRemoteSettings',
        title: 'settings 远端命名空间',
        plane: 'client-remote',
        level: 'required',
        degrade: '设置卡片读不到宿主当前值，只能显示默认值（改写路径仍在，但用户看不到实际生效等级）',
      }),
      Object.freeze({
        id: 'modelCatalog',
        title: '模型目录',
        plane: 'client-remote',
        level: 'optional',
        degrade: '远端目录缺失时模型列表可能为空；探测目标由自有端点 /reasoning-level-models 或远端目录任一方提供',
      }),
      Object.freeze({
        id: 'clientInject',
        title: '客户端 remote 命名空间',
        plane: 'client-remote',
        level: 'required',
        degrade: '客户端插件被宿主门控跳过（inject 命名空间不满足）：页面没有本插件入口，无任何 UI 可降级',
      }),
    ])
    /**
     * 采集客户端 remote 面在场快照（FEAT-010 切片 B）：
     *  · faces   = remote.settings / remote.session / remote.models 命名空间是否挂载；
     *  · methods = 模型目录两条绑定的方法面（新面优先、legacy 回退的判据）；
     *  · inject  = runner 注入门控名单逐项是否解析（clientInject 能力的判据）。
     * 惰性函数（每次渲染重读），与 hostApiFace 的调用时解析语义一致。
     */
    function clientCapabilitySnapshot(ctx, faceOf) {
      const readFace = (name) => {
        try {
          const face = faceOf(name)
          return face !== undefined && face !== null ? face : undefined
        } catch (error) {
          return undefined
        }
      }
      const faces = {}
      for (const name of Object.keys(HOST_REMOTE_CONTRACT.faces)) faces[name] = readFace(name) !== undefined
      const modelsFace = readFace('models')
      const sessionFace = readFace('session')
      const methods = {
        'models.catalog': modelsFace !== undefined && typeof modelsFace.catalog === 'function',
        'session.modelCatalog': sessionFace !== undefined && typeof sessionFace.modelCatalog === 'function',
      }
      const inject = {}
      for (const name of HOST_REMOTE_CONTRACT.clientInject) {
        if (name === 'slots') {
          inject[name] = typeof ctx.slots?.register === 'function'
        } else if (name === 'locale') {
          try { inject[name] = ctx.get('locale') !== undefined } catch (error) { inject[name] = false }
        } else if (name === 'remote') {
          // runner 门控按「命名空间」等待：任一 remote.* 面可用即证明 remote 门控已满足。
          inject[name] = faces.settings === true || faces.session === true || faces.models === true || ctx.remote !== undefined
        } else if (name.startsWith('remote.')) {
          inject[name] = faces[name.slice('remote.'.length)] === true
        } else {
          inject[name] = false
        }
      }
      return { faces, methods, inject }
    }
    /**
     * 客户端能力行（client-remote 平面；宿主 projection 只覆盖其余三平面）。
     * modelCatalog 的 detected 允许 'present(legacy)'：源码里兼容旧宿主的显式事实，
     * 不是未知态（表格与汇总都按「在场」统计）。
     */
    function clientCapabilityRows(snapshot) {
      if (!isObject(snapshot)) return []
      const faces = isObject(snapshot.faces) ? snapshot.faces : {}
      const methods = isObject(snapshot.methods) ? snapshot.methods : {}
      const inject = isObject(snapshot.inject) ? snapshot.inject : {}
      const settingsPresent = faces.settings === true
      const catalogNew = methods['models.catalog'] === true
      const catalogLegacy = methods['session.modelCatalog'] === true
      const injectNames = Object.keys(inject)
      const unresolved = injectNames.filter((name) => inject[name] !== true)
      const catalogDetected = catalogNew ? 'present' : (catalogLegacy ? 'present(legacy)' : 'absent')
      const catalogDetail = catalogNew
        ? '命中新面 remote.models.catalog（0.3.0+）'
        : (catalogLegacy
            ? '命中 legacy 面 remote.session.modelCatalog（≤0.2.x）'
            : `两条绑定均未挂载：${REMOTE_MODEL_CATALOG_BINDINGS.join(' / ')}`)
      return [
        {
          ...CLIENT_CAPABILITY_TABLE[0],
          detected: settingsPresent ? 'present' : 'absent',
          detail: settingsPresent
            ? 'remote.settings 命名空间已挂载'
            : 'remote.settings 命名空间未挂载（宿主版本不兼容或 remote 面缺失）',
        },
        {
          ...CLIENT_CAPABILITY_TABLE[1],
          detected: catalogDetected,
          detail: catalogDetail,
        },
        {
          ...CLIENT_CAPABILITY_TABLE[2],
          detected: injectNames.length === 0 ? 'unknown' : (unresolved.length === 0 ? 'present' : 'absent'),
          detail: injectNames.length === 0
            ? '注入快照不可用（未观测到命名空间解析状态）'
            : (unresolved.length === 0
                ? `${injectNames.length}/${injectNames.length} 注入命名空间已解析`
                : `未解析：${unresolved.join(', ')}`),
        },
      ]
    }
    /** 在场标签（present(legacy) 是显式 legacy 命中，不是未知）。 */
    function capabilityDetectedLabel(t, detected) {
      if (detected === 'present') return t('capabilityPresent')
      if (detected === 'present(legacy)') return t('capabilityPresentLegacy')
      if (detected === 'absent') return t('capabilityAbsent')
      return t('capabilityUnknown')
    }
    /** 三态汇总（present(legacy) 计入在场；未知值计入 unknown，不丢行）。 */
    function capabilitySummaryOf(rows) {
      const summary = { present: 0, absent: 0, unknown: 0, total: 0 }
      for (const row of rows) {
        const detected = isObject(row) && typeof row.detected === 'string' ? row.detected : 'unknown'
        if (detected.startsWith('present')) summary.present += 1
        else if (detected === 'absent') summary.absent += 1
        else summary.unknown += 1
        summary.total += 1
      }
      return summary
    }
    /** 工作台容器宽度阈值：低于此值用「窄屏展开行」，不预留右侧详情列（modal 559px 场景）。 */
    const WORKBENCH_COMPACT_WIDTH = 1000
    const HOST_ACTIVE = 'active'
    const HOST_RESERVED = 'reserved'
    // 端点不可用时的内置注册表（设计 §5 投影形状；hostSupport 是「生效/预留」唯一事实源）。
    const FALLBACK_MODALITIES = Object.freeze([
      { id: 'text', label: { zh: '文本', en: 'Text' }, required: true },
      { id: 'image', label: { zh: '图像', en: 'Image' }, required: false },
    ])
    const FALLBACK_PARAMS = Object.freeze([
      {
        id: 'temperature', type: 'number', min: 0, max: 2, step: 0.05, decimals: 2,
        label: { zh: '温度', en: 'Temperature' },
        hint: { zh: '越低越稳定，越高越发散', en: 'Lower = steadier, higher = more varied' },
        hostSupport: HOST_ACTIVE, apply: 'call-config',
      },
      {
        id: 'topP', type: 'number', min: 0, max: 1, step: 0.05, decimals: 2,
        label: { zh: 'Top P', en: 'Top P' },
        hint: { zh: '核采样累积概率阈值', en: 'Nucleus sampling cumulative probability' },
        hostSupport: HOST_RESERVED, apply: 'none',
        reason: { zh: '宿主 0.2.2 的 GenerateOptions 无 topP 字段', en: 'DSH 0.2.2 GenerateOptions has no topP field' },
      },
      {
        id: 'topK', type: 'integer', min: 0, max: 1000000, step: 1,
        label: { zh: 'Top K', en: 'Top K' },
        hint: { zh: '每步只保留概率最高的 K 个 token（0 = 关闭）', en: 'Keep the K most likely tokens per step (0 = off)' },
        hostSupport: HOST_RESERVED, apply: 'none',
        reason: { zh: '宿主 0.2.2 的 GenerateOptions 无 topK 字段', en: 'DSH 0.2.2 GenerateOptions has no topK field' },
      },
      {
        id: 'maxTokens', type: 'integer', min: 1, max: 2000000, step: 1,
        label: { zh: '最大输出', en: 'Max output' },
        hint: { zh: '单次响应的输出上限（tokens）', en: 'Per-response output limit (tokens)' },
        hostSupport: HOST_ACTIVE, apply: 'call-config',
      },
    ])
    const PARAM_PRESETS = Object.freeze({
      precise: { labelKey: 'presetPrecise', params: { temperature: 0.2, topP: 0.9, topK: 20 } },
      balanced: { labelKey: 'presetBalanced', params: { temperature: 0.7, topP: 0.95, topK: 40 } },
      creative: { labelKey: 'presetCreative', params: { temperature: 1.0, topP: 1.0, topK: 0 } },
    })
    const PRESET_ORDER = ['precise', 'balanced', 'creative']
    const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
    const bilingual = (value, lang) => {
      if (typeof value === 'string') return value
      if (!isObject(value)) return undefined
      return typeof value[lang] === 'string' ? value[lang] : (typeof value.zh === 'string' ? value.zh : undefined)
    }
    /** endpoint 的 params 投影 → UI 注册表；字段缺失时用内置条目补齐，绝不编造状态。 */
    function normalizeParamRegistry(raw) {
      const source = Array.isArray(raw) && raw.length > 0 ? raw : FALLBACK_PARAMS
      const out = []
      for (const item of source) {
        if (!isObject(item) || typeof item.id !== 'string' || item.id === '') continue
        const fallback = FALLBACK_PARAMS.find((entry) => entry.id === item.id)
        const hostSupport = item.hostSupport === HOST_ACTIVE || item.hostSupport === HOST_RESERVED
          ? item.hostSupport
          : (item.status === HOST_ACTIVE || item.status === HOST_RESERVED
              ? item.status
              : (fallback !== undefined ? fallback.hostSupport : null))
        const reason = isObject(item.reason)
          ? item.reason
          : (typeof item.reason === 'string' ? { zh: item.reason, en: item.reason } : (fallback !== undefined ? fallback.reason : undefined))
        out.push({
          id: item.id,
          type: typeof item.type === 'string' ? item.type : (fallback !== undefined ? fallback.type : 'number'),
          min: typeof item.min === 'number' ? item.min : (fallback !== undefined ? fallback.min : undefined),
          max: typeof item.max === 'number' ? item.max : (fallback !== undefined ? fallback.max : undefined),
          step: typeof item.step === 'number' ? item.step : (fallback !== undefined ? fallback.step : undefined),
          decimals: typeof item.decimals === 'number' ? item.decimals : (fallback !== undefined ? fallback.decimals : 2),
          label: isObject(item.label) ? item.label : (fallback !== undefined ? fallback.label : { zh: item.id, en: item.id }),
          hint: isObject(item.hint) ? item.hint : (fallback !== undefined ? fallback.hint : undefined),
          hostSupport,
          reason,
        })
      }
      return out.length > 0 ? out : FALLBACK_PARAMS.map((entry) => ({ ...entry }))
    }
    function normalizeModalityRegistry(raw) {
      const source = Array.isArray(raw) && raw.length > 0 ? raw : FALLBACK_MODALITIES
      const out = []
      for (const item of source) {
        if (!isObject(item) || typeof item.id !== 'string' || item.id === '') continue
        const fallback = FALLBACK_MODALITIES.find((entry) => entry.id === item.id)
        out.push({
          id: item.id,
          label: isObject(item.label) ? item.label : (fallback !== undefined ? fallback.label : { zh: item.id, en: item.id }),
          required: item.required === true || (fallback !== undefined && fallback.required === true),
        })
      }
      return out.length > 0 ? out : FALLBACK_MODALITIES.map((entry) => ({ ...entry }))
    }
    function normalizeModelsPayload(payload) {
      if (!isObject(payload) || !Array.isArray(payload.models)) return null
      return {
        version: typeof payload.version === 'number' ? payload.version : 1,
        generatedAt: typeof payload.generatedAt === 'number' ? payload.generatedAt : undefined,
        routes: Array.isArray(payload.routes) ? payload.routes.filter((entry) => isObject(entry)) : [],
        models: payload.models.filter((entry) => isObject(entry) && typeof entry.provider === 'string' && typeof entry.model === 'string'),
        params: Array.isArray(payload.params) ? payload.params : [],
        modalities: Array.isArray(payload.modalities) ? payload.modalities : [],
        contractHealth: isObject(payload.contractHealth) ? payload.contractHealth : undefined,
      }
    }
    /** 显式模型级配置（view 为主，endpoint.configured 仅作端点投影回显的补充）。 */
    function modelConfigView(value, key) {
      const models = isObject(value.models) ? value.models : {}
      const inputs = isObject(value.modelInput) ? value.modelInput : {}
      const params = isObject(value.modelParams) ? value.modelParams : {}
      return {
        effort: typeof models[key] === 'string' ? models[key] : undefined,
        input: Array.isArray(inputs[key]) ? inputs[key].filter((item) => item === 'text' || item === 'image') : null,
        params: isObject(params[key]) ? params[key] : null,
      }
    }
    function measuredEffortsFor(key, value, stats) {
      const fixed = measuredLevels(value !== undefined && value !== null ? value.probeEfforts : undefined)
      if (fixed !== null && fixed.length > 0) return { levels: fixed, source: 'measured' }
      const lastProbe = stats !== null && typeof stats === 'object' ? stats.lastProbe : undefined
      const probed = lastProbe !== null && lastProbe !== undefined && isObject(lastProbe.models) ? lastProbe.models[key] : undefined
      if (isObject(probed)) {
        const working = asArray(probed.working).filter((item) => LEVELS.includes(item))
        const rejected = asArray(probed.rejected).filter((item) => LEVELS.includes(item))
        if (working.length > 0 || rejected.length > 0) return { levels: working, source: 'measured' }
      }
      return null
    }
    /**
     * 模型行数据面（设计 §6/§7）：端点为主；端点 404/形状不符时退回
     * remote.session.modelCatalog（旧宿主降级，不白屏）。configured 三态
     * （思考/多模态/参数）优先取 llm-reasoning 配置投影，endpoint.configured 只做回显补充。
     * R2b：`-router` 是另一插件的内部产物，界面完全不展示；仅把同 provider/model 的隐藏
     * router key 并入 base 行的 writeKeys，写入时保持同步。router-only 模型不可见、不写。
     */
    function buildModelRows(options) {
      const { feed, catalog, value, stats } = options
      const config = isObject(value) ? value : {}
      const catalogList = asArray(catalog !== null && catalog !== undefined ? catalog.list : null)
      const catalogByKey = new Map(catalogList.map((entry) => [entry.key, entry]))
      const feedModels = feed !== null && feed !== undefined && Array.isArray(feed.models) ? feed.models : []
      const entries = []
      if (feedModels.length > 0) {
        for (const entry of feedModels) {
          entries.push({
            key: entry.provider + '/' + entry.model,
            provider: entry.provider,
            model: entry.model,
            name: entry.name,
            kind: entry.kind,
            input: isObject(entry.input) ? entry.input : undefined,
            reasoning: isObject(entry.reasoning) ? entry.reasoning : undefined,
            contextWindow: entry.contextWindow,
            maxTokens: entry.maxTokens,
            configured: entry.configured,
          })
        }
      } else {
        for (const entry of catalogList) {
          const provider = typeof entry.provider === 'string' ? entry.provider : String(entry.key).split('/')[0]
          entries.push({
            key: entry.key,
            provider,
            model: entry.key.indexOf('/') >= 0 ? entry.key.slice(entry.key.indexOf('/') + 1) : entry.key,
            name: entry.label,
            kind: undefined,
            input: undefined,
            reasoning: { efforts: entry.efforts, defaultEffort: entry.defaultEffort },
            contextWindow: undefined,
            maxTokens: undefined,
            configured: undefined,
          })
        }
      }
      const rowFor = (entry) => {
        const configured = modelConfigView(config, entry.key)
        const endpointConfigured = isObject(entry.configured) ? entry.configured : {}
        if (configured.effort === undefined && typeof endpointConfigured.reasoningEffort === 'string') configured.effort = endpointConfigured.reasoningEffort
        if (configured.input === null && Array.isArray(endpointConfigured.input)) configured.input = endpointConfigured.input.filter((item) => item === 'text' || item === 'image')
        // endpoint.configured.params 是 effective（defaults ∪ modelParams）投影，不是显式覆盖；
        // 覆盖判定必须读 llm-reasoning.modelParams（否则全局默认会把所有模型标成「已覆盖」）。
        const declared = asArray(entry.input !== undefined ? entry.input.declared : null).filter((item) => item === 'text' || item === 'image')
        const endpointEffective = asArray(entry.input !== undefined ? entry.input.effective : null).filter((item) => item === 'text' || item === 'image')
        let effectiveInput = configured.input
        let inputSource = configured.input !== null ? 'config' : undefined
        if (effectiveInput === null) {
          if (endpointEffective.length > 0) { effectiveInput = endpointEffective; inputSource = entry.input.source }
          else if (declared.length > 0) { effectiveInput = declared; inputSource = 'catalog' }
          else { effectiveInput = null; inputSource = 'unknown' }
        }
        const endpointEfforts = asArray(entry.reasoning !== undefined ? entry.reasoning.efforts : null).filter((item) => LEVELS.includes(item))
        const catalogEntry = catalogByKey.get(entry.key)
        const catalogEfforts = catalogEntry !== undefined ? asArray(catalogEntry.efforts).filter((item) => LEVELS.includes(item)) : []
        const measured = measuredEffortsFor(entry.key, config, stats)
        let efforts = endpointEfforts
        let effortSource = 'endpoint'
        if (efforts.length === 0) { efforts = catalogEfforts; effortSource = 'catalog' }
        if (efforts.length === 0 && measured !== null) { efforts = measured.levels; effortSource = 'measured' }
        if (efforts.length === 0) { efforts = []; effortSource = 'unknown' }
        const params = isObject(configured.params) ? configured.params : {}
        return {
          key: entry.key,
          provider: entry.provider,
          model: entry.model,
          name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : entry.model,
          kind: typeof entry.kind === 'string' ? entry.kind : undefined,
          declared,
          effectiveInput,
          directoryInput: endpointEffective.length > 0 ? endpointEffective : (declared.length > 0 ? declared : ['text']),
          inputSource,
          efforts,
          effortSource,
          defaultEffort: typeof entry.reasoning?.defaultEffort === 'string' ? entry.reasoning.defaultEffort : undefined,
          contextWindow: typeof entry.contextWindow === 'number' ? entry.contextWindow : undefined,
          maxTokens: typeof entry.maxTokens === 'number' ? entry.maxTokens : undefined,
          configuredEffort: configured.effort,
          configuredInput: configured.input,
          configuredParams: params,
          overridden: configured.effort !== undefined || configured.input !== null || Object.keys(params).length > 0,
        }
      }
      const visible = new Map()
      const hiddenRouterKeys = new Map()
      for (const entry of entries) {
        if (typeof entry.provider !== 'string') continue
        if (entry.provider.endsWith('-router')) {
          const base = entry.provider.slice(0, -7)
          const groupKey = base + '\u0000' + entry.model
          if (!hiddenRouterKeys.has(groupKey)) hiddenRouterKeys.set(groupKey, [])
          hiddenRouterKeys.get(groupKey).push(entry.key)
          continue
        }
        const groupKey = entry.provider + '\u0000' + entry.model
        if (!visible.has(groupKey)) visible.set(groupKey, { provider: entry.provider, model: entry.model, rows: [] })
        visible.get(groupKey).rows.push(rowFor(entry))
      }
      const rows = []
      for (const group of visible.values()) {
        const primary = group.rows[0]
        const routerKeys = hiddenRouterKeys.get(group.provider + '\u0000' + group.model) ?? []
        rows.push({ ...primary, writeKeys: [primary.key].concat(routerKeys) })
      }
      return rows
    }
    function effectiveParamValue(param, rowParams, defaultParams) {
      if (rowParams !== null && rowParams !== undefined && Object.prototype.hasOwnProperty.call(rowParams, param.id)) {
        return { value: rowParams[param.id], source: 'model' }
      }
      if (defaultParams !== null && defaultParams !== undefined && Object.prototype.hasOwnProperty.call(defaultParams, param.id)) {
        return { value: defaultParams[param.id], source: 'global' }
      }
      return { value: undefined, source: 'host' }
    }
    function formatParamValue(param, value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      if (param !== undefined && param.id === 'maxTokens') return fmtNum(value)
      return String(value)
    }
    function parseParamInput(param, raw) {
      const text = typeof raw === 'string' ? raw.trim() : ''
      if (text === '') return { remove: true }
      const num = Number(text)
      if (!Number.isFinite(num)) return null
      const min = typeof param.min === 'number' ? param.min : -Infinity
      const max = typeof param.max === 'number' ? param.max : Infinity
      if (num < min || num > max) return null
      const value = param.type === 'integer' ? Math.round(num) : num
      const decimals = typeof param.decimals === 'number' ? param.decimals : 2
      return { remove: false, value: param.type === 'integer' ? value : Number(value.toFixed(decimals)) }
    }
    function withParam(previous, paramId, parsed) {
      const next = {}
      for (const [key, value] of Object.entries(isObject(previous) ? previous : {})) {
        if (key !== paramId && typeof value === 'number' && Number.isFinite(value)) next[key] = value
      }
      if (parsed !== null && parsed !== undefined && parsed.remove !== true && typeof parsed.value === 'number') next[paramId] = parsed.value
      return next
    }


    // ── 样式体系（规范 §2）：注入式样式表取代内联样式 ─────────────────────
    // 内联样式无法表达 :hover/:focus-visible/media query，导致 UX-001 只能用受控
    // state 模拟 hover（抖动）且键盘不可见。这里把全部规则收进一个 <style>，
    // 组件只挂 className；唯一的 inline style 留给运行期才确定的数值（进度条宽
    // 度等），静态视觉一律走 CSS。
    const STYLE_ID = 'dsh-reasoning-level-styles'
    const STYLESHEET = `
.rl-root {
  --rl-fg: currentColor;
  --rl-muted: 0.62;
  --rl-line: rgba(128,128,128,.28);
  --rl-line-strong: rgba(128,128,128,.45);
  --rl-surface: rgba(128,128,128,.07);
  --rl-surface-2: rgba(128,128,128,.11);
  --rl-hover: rgba(128,128,128,.14);
  --rl-accent: rgba(25,118,210,.72);
  --rl-accent-soft: rgba(25,118,210,.14);
  --rl-ok: rgba(46,125,50,.95);
  --rl-ok-soft: rgba(76,175,80,.18);
  --rl-warn: rgba(178,106,0,.95);
  --rl-warn-soft: rgba(255,167,38,.2);
  --rl-bad: rgba(198,40,40,.95);
  --rl-bad-soft: rgba(229,57,53,.16);
  --rl-r-card: 12px; --rl-r-ctl: 8px; --rl-r-chip: 999px;
  --rl-s1: 4px; --rl-s2: 8px; --rl-s3: 12px; --rl-s4: 16px; --rl-s5: 24px; --rl-s6: 32px;
  --rl-f-xs: 11px; --rl-f-sm: 12px; --rl-f-md: 13px; --rl-f-lg: 15px; --rl-f-xl: 20px;
  --rl-t: 140ms cubic-bezier(.2,.7,.3,1);
  color: var(--rl-fg);
  font-size: var(--rl-f-md);
  line-height: 1.5;
}
.rl-root *, .rl-root *::before, .rl-root *::after { box-sizing: border-box }
.rl-root :focus-visible { outline: 2px solid var(--rl-accent); outline-offset: 2px; border-radius: inherit }
.rl-page { display: flex; flex-direction: column; gap: var(--rl-s4); padding: var(--rl-s2) 0 var(--rl-s6) }
.rl-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: var(--rl-s4) }
.rl-split { display: grid; grid-template-columns: 1.6fr 1fr; gap: var(--rl-s4); align-items: start }
.rl-header { display: flex; flex-direction: column; gap: var(--rl-s3); padding: var(--rl-s2) 0 var(--rl-s1) }
.rl-header-main { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--rl-s4); flex-wrap: wrap }
.rl-header-title { margin: 0; font-size: var(--rl-f-xl); font-weight: 600; letter-spacing: .2px }
.rl-header-sub { margin: var(--rl-s1) 0 0; font-size: var(--rl-f-sm); opacity: var(--rl-muted) }
.rl-header-actions { display: flex; flex-direction: column; align-items: flex-end; gap: var(--rl-s1) }
.rl-progress-text { font-size: var(--rl-f-xs); opacity: var(--rl-muted); max-width: 320px; text-align: right }
.rl-pills { display: flex; flex-wrap: wrap; gap: var(--rl-s2); align-items: center }
.rl-card { background: var(--rl-surface); border: 1px solid var(--rl-line); border-radius: var(--rl-r-card); padding: var(--rl-s4) }
.rl-card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--rl-s3); margin-bottom: var(--rl-s3) }
.rl-card-head-main { display: flex; gap: var(--rl-s2); align-items: flex-start; min-width: 0 }
.rl-card-accent { width: 3px; height: 16px; border-radius: 2px; background: var(--rl-accent); margin-top: 2px; flex: 0 0 auto }
.rl-card-title { margin: 0; font-size: var(--rl-f-lg); font-weight: 600 }
.rl-card-sub { margin: 2px 0 0; font-size: var(--rl-f-sm); opacity: var(--rl-muted) }
.rl-card-actions { display: flex; gap: var(--rl-s2); align-items: center; flex-wrap: wrap }
.rl-stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: var(--rl-s3) }
.rl-stat { background: var(--rl-surface); border: 1px solid var(--rl-line); border-radius: var(--rl-r-card); padding: var(--rl-s3) var(--rl-s4); min-height: 84px; transition: background-color var(--rl-t), border-color var(--rl-t), opacity var(--rl-t) }
.rl-stat:hover { background: var(--rl-surface-2) }
.rl-stat-label { font-size: var(--rl-f-xs); opacity: var(--rl-muted); letter-spacing: .04em }
.rl-stat-value { font-size: var(--rl-f-xl); font-weight: 600; margin-top: var(--rl-s1); line-height: 1.25; overflow-wrap: anywhere }
.rl-stat-sub { font-size: var(--rl-f-xs); opacity: var(--rl-muted); margin-top: var(--rl-s1); line-height: 1.5 }
.rl-stat-sub-warn { color: var(--rl-warn); opacity: 1 }
.rl-scale { display: flex; gap: 3px; margin-top: var(--rl-s2); align-items: center }
.rl-scale-seg { height: 4px; flex: 1; border-radius: 2px; background: var(--rl-surface-2) }
.rl-scale-seg-on { background: var(--rl-accent) }
.rl-pill { display: inline-flex; align-items: center; gap: 6px; padding: 2px 10px; border-radius: var(--rl-r-chip); border: 1px solid var(--rl-line); background: var(--rl-surface); font-size: var(--rl-f-xs); white-space: nowrap }
.rl-pill-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; opacity: .85 }
.rl-pill-ok { color: var(--rl-ok); background: var(--rl-ok-soft); border-color: var(--rl-ok-soft) }
.rl-pill-bad { color: var(--rl-bad); background: var(--rl-bad-soft); border-color: var(--rl-bad-soft) }
.rl-pill-warn { color: var(--rl-warn); background: var(--rl-warn-soft); border-color: var(--rl-warn-soft) }
.rl-pill-primary { color: var(--rl-accent); background: var(--rl-accent-soft); border-color: var(--rl-accent-soft) }
.rl-pill-muted { opacity: .8 }
.rl-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 6px 14px; border-radius: var(--rl-r-ctl); border: 1px solid var(--rl-line-strong); background: transparent; color: inherit; font: inherit; font-size: var(--rl-f-sm); line-height: 1.4; cursor: pointer; transition: background-color var(--rl-t), border-color var(--rl-t), opacity var(--rl-t) }
.rl-btn:hover:not(:disabled) { background: var(--rl-hover) }
.rl-btn:disabled { opacity: .45; cursor: not-allowed }
.rl-btn-sm { padding: 3px 10px; font-size: var(--rl-f-xs) }
.rl-btn-primary { background: var(--rl-accent-soft); border-color: var(--rl-accent); font-weight: 600 }
.rl-btn-danger { color: var(--rl-bad); border-color: var(--rl-bad) }
.rl-btn-ghost { border-color: transparent; background: transparent; opacity: .8 }
.rl-chip { display: inline-flex; align-items: center; padding: 1px 7px; margin-right: var(--rl-s1); border-radius: var(--rl-r-chip); background: var(--rl-surface-2); font-size: var(--rl-f-xs); line-height: 1.7; white-space: nowrap }
.rl-chip-primary { background: var(--rl-accent-soft); color: var(--rl-accent); font-weight: 600 }
.rl-chip-success { background: var(--rl-ok-soft); color: var(--rl-ok) }
.rl-chip-danger { background: var(--rl-bad-soft); color: var(--rl-bad) }
.rl-chip-warning { background: var(--rl-warn-soft); color: var(--rl-warn) }
.rl-chip-md { font-size: var(--rl-f-sm); padding: 2px 9px }
.rl-field { display: flex; flex-direction: column; gap: var(--rl-s2); margin-top: var(--rl-s3) }
.rl-field-label { font-size: var(--rl-f-sm); font-weight: 600 }
.rl-field-hint { font-size: var(--rl-f-xs); opacity: var(--rl-muted); line-height: 1.6 }
.rl-field-row { display: flex; align-items: center; gap: var(--rl-s3); flex-wrap: wrap; margin: var(--rl-s3) 0 }
.rl-field-row-label { min-width: 150px; font-size: var(--rl-f-md) }
.rl-switch-field { display: flex; flex-direction: column; gap: var(--rl-s1); margin-top: var(--rl-s3) }
.rl-switch-line { display: flex; align-items: center; justify-content: space-between; gap: var(--rl-s3) }
.rl-switch-text { font-size: var(--rl-f-md) }
.rl-switch-hint { font-size: var(--rl-f-xs); opacity: var(--rl-muted); line-height: 1.6 }
.rl-switch { position: relative; width: 38px; height: 22px; padding: 0; border-radius: var(--rl-r-chip); border: 1px solid var(--rl-line-strong); background: var(--rl-surface-2); cursor: pointer; transition: background-color var(--rl-t), border-color var(--rl-t), opacity var(--rl-t); flex: 0 0 auto }
.rl-switch-thumb { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--rl-fg); opacity: .6 }
.rl-switch-on { background: var(--rl-accent-soft); border-color: var(--rl-accent) }
.rl-switch-on .rl-switch-thumb { left: 18px; opacity: 1; background: var(--rl-accent) }
.rl-switch:disabled { opacity: .45; cursor: not-allowed }
.rl-seg { display: flex; flex-wrap: wrap; gap: var(--rl-s1); padding: var(--rl-s1); border: 1px solid var(--rl-line); border-radius: var(--rl-r-ctl); background: var(--rl-surface) }
.rl-seg-item { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; min-width: 76px; padding: 6px 10px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; transition: background-color var(--rl-t), border-color var(--rl-t), opacity var(--rl-t) }
.rl-seg-item:hover:not(:disabled) { background: var(--rl-hover) }
.rl-seg-item:disabled { opacity: .45; cursor: not-allowed }
.rl-seg-checked { background: var(--rl-accent-soft); border-color: var(--rl-accent) }
.rl-seg-name { font-size: var(--rl-f-sm); line-height: 1.35 }
.rl-seg-checked .rl-seg-name { font-weight: 600 }
.rl-seg-sub { font-size: 10px; opacity: .6; line-height: 1.3 }
.rl-seg-warn-mark { color: var(--rl-warn) }
.rl-impact { display: flex; flex-wrap: wrap; gap: var(--rl-s2); align-items: baseline; margin-top: var(--rl-s3); font-size: var(--rl-f-sm); line-height: 1.6 }
.rl-impact-text { flex: 1 1 auto; min-width: 200px }
.rl-impact-warn { color: var(--rl-warn) }
.rl-applied { font-size: var(--rl-f-xs); opacity: var(--rl-muted); margin-top: var(--rl-s2); line-height: 1.6 }
.rl-applied-warn { color: var(--rl-warn); opacity: 1 }
.rl-table { width: 100%; border-collapse: collapse; font-size: var(--rl-f-sm); margin-top: var(--rl-s2) }
/* 表格过宽时横向滚动而不是把 chips 列挤成一列（真实反馈：5 列表在 820px 面板里
   把「实测可用等级」压到 90px → 7 个 chip 竖排成 7 行）。min-width 与列宽策略
   是配套的：table 撑开 + 外层滚动，列内才有多 chip 并排的空间。 */
.rl-table-wrap { width: 100%; overflow-x: auto; margin-top: var(--rl-s2) }
.rl-table-wrap > .rl-table { margin-top: 0 }
/* 关键：**固定布局 + 显式列宽**。自动布局下，flex 换行的 chips 列 min-content
   只有「最宽的那个 chip」，浏览器会把它压到 70-90px，于是 3 个 chip 又竖成 3 行
   （2026-10-21 第二次真机反馈实证）。固定布局下百分比列宽优先，chip 才并排。 */
.rl-probe-table, .rl-stats-table, .rl-defaults-table, .rl-compare-table { table-layout: fixed }
.rl-probe-table { min-width: 760px }
.rl-probe-table > thead > tr > th:nth-child(1) { width: 24% }
.rl-probe-table > thead > tr > th:nth-child(2) { width: 32% }
.rl-probe-table > thead > tr > th:nth-child(3) { width: 30% }
.rl-probe-table > thead > tr > th:nth-child(4) { width: 14% }
.rl-stats-table:not(.rl-recent-table) { min-width: 660px }
.rl-stats-table:not(.rl-recent-table) > thead > tr > th:nth-child(1) { width: 26% }
.rl-stats-table:not(.rl-recent-table) > thead > tr > th:nth-child(2) { width: 11% }
.rl-stats-table:not(.rl-recent-table) > thead > tr > th:nth-child(3) { width: 27% }
.rl-stats-table:not(.rl-recent-table) > thead > tr > th:nth-child(4) { width: 12% }
.rl-stats-table:not(.rl-recent-table) > thead > tr > th:nth-child(5) { width: 12% }
.rl-stats-table:not(.rl-recent-table) > thead > tr > th:nth-child(6) { width: 12% }
.rl-recent-table { min-width: 700px }
.rl-recent-table > thead > tr > th:nth-child(1) { width: 11% }
.rl-recent-table > thead > tr > th:nth-child(2) { width: 27% }
.rl-recent-table > thead > tr > th:nth-child(3) { width: 12% }
.rl-recent-table > thead > tr > th:nth-child(4) { width: 13% }
.rl-recent-table > thead > tr > th:nth-child(5) { width: 12% }
.rl-recent-table > thead > tr > th:nth-child(6) { width: 11% }
.rl-recent-table > thead > tr > th:nth-child(7) { width: 14% }
.rl-defaults-table { min-width: 620px }
.rl-compare-table { min-width: 420px }
/* FEAT-010 切片 B：诊断页宿主能力矩阵（能力/平面/级别/在场/说明） */
.rl-capability-table { min-width: 720px; table-layout: fixed }
.rl-capability-table > thead > tr > th:nth-child(1) { width: 18% }
.rl-capability-table > thead > tr > th:nth-child(2) { width: 13% }
.rl-capability-table > thead > tr > th:nth-child(3) { width: 9% }
.rl-capability-table > thead > tr > th:nth-child(4) { width: 14% }
.rl-capability-table > thead > tr > th:nth-child(5) { width: 46% }
/* unknown 行用中性样式（不抢缺失的红色，也不假装通过） */
.rl-capability-unknown > .rl-td { opacity: var(--rl-muted) }
.rl-col-levels { min-width: 200px }
.rl-col-levels-sm { min-width: 160px }
.rl-col-unavailable { min-width: 220px; max-width: 420px }
.rl-col-error { min-width: 220px; max-width: 400px }
.rl-col-key { min-width: 180px }
.rl-col-persisted { min-width: 120px }
/* 错误率不再是独立列（几乎恒为 0，为它留 70px 不值）——改为调用数旁的红色小标记 */
.rl-err-badge { color: var(--rl-warn); font-size: var(--rl-f-xs); white-space: nowrap }
.rl-col-num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums }
/* chips 容器：统一 gap，替代逐 chip 的 margin-right（后者在窄列里换行节奏不一致） */
.rl-chips { display: flex; flex-wrap: wrap; gap: 3px; align-items: center }
.rl-chips > .rl-chip { margin-right: 0 }
.rl-cell-error { font-size: var(--rl-f-xs); line-height: 1.55; overflow-wrap: anywhere }
.rl-cell-key { overflow-wrap: anywhere }
.rl-th { padding: 6px 10px; text-align: left; font-weight: 600; border-bottom: 1px solid var(--rl-line-strong); white-space: nowrap; font-size: var(--rl-f-xs); opacity: .85 }
.rl-td { padding: 6px 10px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--rl-line) }
.rl-table tbody tr:nth-child(even) { background: var(--rl-surface) }
.rl-table tbody tr:hover { background: var(--rl-hover) }
.rl-cell-sub { margin-top: 2px; line-height: 1.7 }
.rl-td-warn { color: var(--rl-warn) }
.rl-td-nowrap { white-space: nowrap }
.rl-select { padding: 4px 8px; border-radius: var(--rl-r-ctl); border: 1px solid var(--rl-line-strong); background: var(--rl-surface-2); color: inherit; font: inherit; font-size: var(--rl-f-sm); max-width: 100% }
.rl-select-warn { color: var(--rl-warn); border-color: var(--rl-warn) }
.rl-search { width: 100%; padding: 6px 10px; border-radius: var(--rl-r-ctl); border: 1px solid var(--rl-line-strong); background: var(--rl-surface); color: inherit; font: inherit; font-size: var(--rl-f-sm) }
.rl-search::placeholder { color: inherit; opacity: .45 }
.rl-muted { opacity: var(--rl-muted); font-size: var(--rl-f-sm) }
.rl-muted-block { opacity: var(--rl-muted); font-size: var(--rl-f-sm); margin-top: var(--rl-s2); line-height: 1.6 }
.rl-status { font-size: var(--rl-f-sm); opacity: .82; margin-top: var(--rl-s2); line-height: 1.6 }
.rl-status-ok { color: var(--rl-ok); opacity: 1 }
.rl-status-bad { color: var(--rl-bad); opacity: 1 }
.rl-status-warn { color: var(--rl-warn); opacity: 1 }
.rl-text-ok { color: var(--rl-ok) }
.rl-text-bad { color: var(--rl-bad) }
.rl-text-warn { color: var(--rl-warn) }
.rl-hint { font-size: var(--rl-f-sm); opacity: var(--rl-muted); margin-top: var(--rl-s3); line-height: 1.65 }
.rl-loading { padding: var(--rl-s5); font-size: var(--rl-f-md); opacity: .7 }
.rl-disclosure { margin-top: var(--rl-s3) }
.rl-disclosure-summary { cursor: pointer; user-select: none; font-size: var(--rl-f-sm); opacity: .78; padding: 2px 0 }
.rl-disclosure-body { margin-top: var(--rl-s2) }
.rl-toolbar { display: flex; align-items: center; justify-content: space-between; gap: var(--rl-s3); flex-wrap: wrap; margin-top: var(--rl-s2) }
.rl-toolbar-main { display: flex; align-items: center; gap: var(--rl-s2); flex-wrap: wrap }
.rl-toolbar-meta { font-size: var(--rl-f-xs); opacity: var(--rl-muted); white-space: nowrap }
.rl-empty { padding: var(--rl-s5) var(--rl-s4); border: 1px dashed var(--rl-line); border-radius: var(--rl-r-ctl); text-align: center; margin-top: var(--rl-s3) }
.rl-empty-title { font-size: var(--rl-f-md); font-weight: 600 }
.rl-empty-hint { font-size: var(--rl-f-sm); opacity: var(--rl-muted); margin-top: var(--rl-s2); line-height: 1.6 }
.rl-empty-action { margin-top: var(--rl-s3) }
.rl-toast { position: fixed; right: var(--rl-s4); bottom: var(--rl-s4); z-index: 50; display: flex; align-items: center; gap: var(--rl-s2); max-width: min(420px, calc(100vw - 32px)); padding: var(--rl-s3) var(--rl-s4); border-radius: var(--rl-r-ctl); border: 1px solid var(--rl-line-strong); background: var(--rl-surface-2); font-size: var(--rl-f-sm) }
.rl-toast-ok { border-color: var(--rl-ok); background: var(--rl-ok-soft) }
.rl-toast-bad { border-color: var(--rl-bad); background: var(--rl-bad-soft); color: var(--rl-bad) }
.rl-subtitle { font-size: var(--rl-f-md); font-weight: 600; margin: var(--rl-s4) 0 var(--rl-s1) }
/* 模型搜索添加（FEAT-004 §3.4.1）：输入 + 结果列表（≤8 条）+ 精确键直加 */
.rl-search-wrap { display: flex; flex-direction: column; gap: var(--rl-s1); margin-top: var(--rl-s2) }
.rl-search-grow { flex: 1 1 200px; min-width: 0 }
.rl-search-list { display: flex; flex-direction: column; gap: var(--rl-s1); margin-top: var(--rl-s2); padding: var(--rl-s1); max-height: 260px; overflow-y: auto; border: 1px solid var(--rl-line); border-radius: var(--rl-r-ctl); background: var(--rl-surface) }
.rl-search-item { display: flex; align-items: center; justify-content: space-between; gap: var(--rl-s2); width: 100%; padding: var(--rl-s1) var(--rl-s2); border: 1px solid transparent; border-radius: var(--rl-r-ctl); background: transparent; color: inherit; font: inherit; font-size: var(--rl-f-sm); line-height: 1.5; text-align: left; cursor: pointer; transition: background-color var(--rl-t), border-color var(--rl-t) }
.rl-search-item:hover { background: var(--rl-hover); border-color: var(--rl-line) }
.rl-search-item-main { min-width: 0; overflow-wrap: anywhere }
.rl-search-item-chips { display: flex; flex-wrap: wrap; gap: var(--rl-s1); justify-content: flex-end }
.rl-search-exact { display: flex; align-items: center; gap: var(--rl-s2); flex-wrap: wrap; margin-top: var(--rl-s2) }
/* 支持矩阵（FEAT-004 §3.4.3）：7 档单元格 ✓/✗/? */
.rl-matrix-wrap { margin-top: var(--rl-s2); overflow-x: auto }
.rl-matrix-table .rl-th, .rl-matrix-table .rl-td { text-align: center }
.rl-matrix-table .rl-th:first-child, .rl-matrix-table .rl-td:first-child { text-align: left }
.rl-matrix-cell { font-weight: 600 }
.rl-matrix-table .rl-matrix-cell { min-width: 20px }
.rl-matrix-yes { color: var(--rl-ok) }
.rl-matrix-no { color: var(--rl-bad) }
.rl-matrix-unknown { opacity: .5 }
/* 可排序表头（FEAT-004 §3.6.3）：button 承载点击与键盘焦点，th 承载 aria-sort */
.rl-sort-btn { display: inline-flex; align-items: center; gap: 2px; padding: 0; border: 0; background: none; color: inherit; font: inherit; font-size: var(--rl-f-xs); font-weight: 600; opacity: .85; cursor: pointer; transition: opacity var(--rl-t) }
.rl-sort-btn:hover { opacity: 1; text-decoration: underline }
/* ── UX-004：四视图 tabs / 模型工作台 / 详情 / 参数控件（全部 .rl-* 令牌）──── */
.rl-tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--rl-line-strong); overflow-x: auto; scrollbar-width: thin; margin-top: var(--rl-s1) }
.rl-tab { flex: 0 0 auto; padding: 8px 14px; border: 0; border-bottom: 2px solid transparent; border-radius: 6px 6px 0 0; background: transparent; color: inherit; font: inherit; font-size: var(--rl-f-sm); opacity: .72; cursor: pointer; white-space: nowrap; transition: background-color var(--rl-t), opacity var(--rl-t), border-color var(--rl-t) }
.rl-tab:hover { background: var(--rl-hover); opacity: 1 }
.rl-tab-active { border-bottom-color: var(--rl-accent); color: var(--rl-accent); opacity: 1; font-weight: 600 }
.rl-panel { display: flex; flex-direction: column; gap: var(--rl-s4); min-width: 0 }
.rl-panel[hidden] { display: none }
.rl-workbench { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(300px, 1fr); gap: var(--rl-s4); align-items: start; min-width: 0 }
.rl-workbench-narrow, .rl-workbench-single { grid-template-columns: minmax(0, 1fr) }
.rl-workbench-list { display: flex; flex-direction: column; gap: var(--rl-s3); min-width: 0 }
.rl-workbench-detail { min-width: 0 }
.rl-provider { border: 1px solid var(--rl-line); border-radius: var(--rl-r-card); background: var(--rl-surface); overflow: hidden }
.rl-provider-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--rl-s2); padding: 7px 12px; background: var(--rl-surface-2); border-bottom: 1px solid var(--rl-line); font-size: var(--rl-f-sm); font-weight: 600 }
.rl-provider-count { font-weight: 400; opacity: var(--rl-muted); font-size: var(--rl-f-xs) }
.rl-model-row { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(150px, .8fr); grid-template-areas: "ident source" "summary summary"; gap: var(--rl-s2); align-items: center; padding: 8px 12px; border-bottom: 1px solid var(--rl-line); cursor: pointer; transition: background-color var(--rl-t) }
.rl-model-row:last-child { border-bottom: 0 }
.rl-model-row:hover { background: var(--rl-hover) }
.rl-model-row-active { background: var(--rl-accent-soft) }
.rl-model-ident { grid-area: ident; display: flex; flex-direction: column; gap: 1px; min-width: 0 }
.rl-model-source { grid-area: source; justify-content: flex-end }
.rl-model-source .rl-select { max-width: 180px }
.rl-model-summary { grid-area: summary; font-size: var(--rl-f-xs); line-height: 1.55; opacity: .82; overflow-wrap: anywhere }
.rl-model-effort { grid-area: effort }
.rl-model-inputs { grid-area: inputs }
.rl-model-open { display: block; width: 100%; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer }
.rl-model-name { display: block; font-size: var(--rl-f-sm); font-weight: 600; overflow-wrap: anywhere }
.rl-model-id { display: block; font-size: var(--rl-f-xs); opacity: var(--rl-muted); overflow-wrap: anywhere }
.rl-model-cell { min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: var(--rl-s1) }
.rl-model-params { grid-area: params; display: block; font-size: var(--rl-f-xs); line-height: 1.55; opacity: .82; overflow-wrap: anywhere }
.rl-workbench-narrow .rl-model-row { grid-template-columns: minmax(0, 1fr) minmax(130px, auto); grid-template-areas: "ident source" "summary summary" }
.rl-chip-btn { border: 1px solid var(--rl-line-strong); cursor: pointer; font: inherit; font-size: var(--rl-f-xs); color: inherit; transition: background-color var(--rl-t), border-color var(--rl-t) }
.rl-chip-btn:hover { background: var(--rl-hover) }
.rl-chip-btn[aria-pressed="true"] { background: var(--rl-ok-soft); color: var(--rl-ok); border-color: var(--rl-ok-soft) }
.rl-detail { border: 1px solid var(--rl-line-strong); border-radius: var(--rl-r-card); background: var(--rl-surface); padding: var(--rl-s4); display: flex; flex-direction: column; gap: var(--rl-s3); min-width: 0 }
.rl-detail-inline { margin: 0 0 var(--rl-s2); border-left: 3px solid var(--rl-accent) }
.rl-detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--rl-s2) }
.rl-detail-title { margin: 0; font-size: var(--rl-f-lg); font-weight: 600; overflow-wrap: anywhere }
.rl-detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: var(--rl-s2) var(--rl-s3) }
.rl-kv { min-width: 0 }
.rl-kv-label { font-size: var(--rl-f-xs); opacity: var(--rl-muted); letter-spacing: .03em }
.rl-kv-value { font-size: var(--rl-f-sm); overflow-wrap: anywhere }
.rl-param-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--rl-s2); align-items: center; padding: 7px 0; border-top: 1px solid var(--rl-line) }
.rl-param-main { min-width: 0; display: flex; flex-direction: column; gap: 1px }
.rl-param-label { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: var(--rl-f-sm); font-weight: 600 }
.rl-param-controls { display: flex; align-items: center; justify-content: flex-end; gap: var(--rl-s1); flex-wrap: wrap }
.rl-input-num { width: 88px; padding: 3px 7px; border-radius: var(--rl-r-ctl); border: 1px solid var(--rl-line-strong); background: var(--rl-surface); color: inherit; font: inherit; font-size: var(--rl-f-sm) }
.rl-input-num[aria-invalid="true"] { border-color: var(--rl-bad) }
.rl-field-error { color: var(--rl-bad); font-size: var(--rl-f-xs); margin-top: 2px }
.rl-input-num::placeholder { color: inherit; opacity: .45 }
.rl-preset-row { display: flex; flex-wrap: wrap; gap: var(--rl-s2); align-items: center; margin-top: var(--rl-s1) }
.rl-preset { padding: 6px 12px; border-radius: var(--rl-r-chip); border: 1px solid var(--rl-line-strong); background: var(--rl-surface); color: inherit; font: inherit; font-size: var(--rl-f-sm); cursor: pointer; transition: background-color var(--rl-t), border-color var(--rl-t) }
.rl-preset:hover { background: var(--rl-hover) }
.rl-preset-active { background: var(--rl-accent-soft); border-color: var(--rl-accent); color: var(--rl-accent); font-weight: 600 }
.rl-preset-custom { opacity: .8; cursor: default }
.rl-endpoint-line { display: flex; align-items: center; gap: var(--rl-s2); flex-wrap: wrap; font-size: var(--rl-f-sm) }
.rl-registry-table { min-width: 480px }
.rl-registry-table > thead > tr > th:nth-child(1) { width: 22% }
.rl-registry-table > thead > tr > th:nth-child(2) { width: 20% }
.rl-registry-table > thead > tr > th:nth-child(3) { width: 14% }
.rl-registry-table > thead > tr > th:nth-child(4) { width: 44% }
@media (max-width: 1280px) { .rl-workbench { grid-template-columns: minmax(0, 1fr) } }
@media (max-width: 1080px) { .rl-split { grid-template-columns: 1fr } }
@media (max-width: 880px) {
  .rl-model-row { grid-template-columns: minmax(0, 1fr) minmax(120px, auto); grid-template-areas: "ident effort" "inputs inputs" "params params" }
}
@media (max-width: 620px) {
  .rl-model-row, .rl-workbench-narrow .rl-model-row { grid-template-columns: minmax(0, 1fr); grid-template-areas: "ident" "source" "summary" }
  .rl-param-row { grid-template-columns: minmax(0, 1fr) }
  .rl-param-controls { justify-content: flex-start }
}
@media (max-width: 1080px) { .rl-split { grid-template-columns: 1fr } }
@media (max-width: 900px) { .rl-stats-grid { grid-template-columns: repeat(2, minmax(0, 1fr)) } }
@media (max-width: 720px) {
  .rl-split { grid-template-columns: 1fr }
  .rl-hide-sm { display: none }
  .rl-header-main { flex-direction: column }
  .rl-header-actions { align-items: flex-start }
  .rl-seg-item { flex: 1 1 calc(33% - 8px); min-width: 0 }
  .rl-card { padding: var(--rl-s3) }
  .rl-table { font-size: var(--rl-f-xs) }
  .rl-th, .rl-td { padding: 5px 6px }
}
@media (max-width: 520px) { .rl-stats-grid { grid-template-columns: 1fr } }
/* 动效偏好：仅关闭颜色/透明度过渡，不改变布局与可读性（规范 §2.4） */
@media (prefers-reduced-motion: reduce) { .rl-root * { transition: none !important } }
`

    /** 一次性注入样式表；HMR/页面重挂载时按 id 幂等复用。 */
    function ensureStyles() {
      try {
        if (typeof document === 'undefined' || document === null || document.head === null || document.head === undefined) return
        if (typeof document.getElementById === 'function' && document.getElementById(STYLE_ID) !== null) return
        const style = document.createElement('style')
        style.id = STYLE_ID
        style.setAttribute('data-dsh-reasoning-level', '1')
        style.textContent = STYLESHEET
        document.head.appendChild(style)
      } catch (error) {
        // 样式是渐进增强：无 document（冒烟 vm 沙箱）或宿主 head 不可写时退化为
        // 无样式，但节点树必须照常渲染——冒烟只看结构与文本。
      }
    }

    // ── 基元组件（规范 §2/§3，全部只挂 .rl-* className）────────────────────
    /** 卡片：标题 + 可选副标题 + 可选右侧操作区（页头主操作下沉到卡片时用）。 */
    function Card(props) {
      const { title, subtitle, actions, children, className } = props
      const hasHead = title !== undefined || subtitle !== undefined || actions !== undefined
      return el('section', { className: 'rl-card' + (className !== undefined ? ' ' + className : '') },
        hasHead
          ? el('div', { className: 'rl-card-head' },
              el('div', { className: 'rl-card-head-main' },
                el('span', { className: 'rl-card-accent', 'aria-hidden': 'true' }),
                el('div', null,
                  title !== undefined ? el('h3', { className: 'rl-card-title' }, title) : null,
                  subtitle !== undefined ? el('p', { className: 'rl-card-sub' }, subtitle) : null)),
              actions !== undefined ? el('div', { className: 'rl-card-actions' }, actions) : null)
          : null,
        children)
    }

    /** 按钮四态：primary / secondary / danger / ghost；统一 type=button 防宿主表单误提交。 */
    function Button(props) {
      const { variant, size, className, children, ...rest } = props
      const cls = 'rl-btn rl-btn-' + (variant !== undefined ? variant : 'secondary')
        + (size === 'sm' ? ' rl-btn-sm' : '')
        + (className !== undefined ? ' ' + className : '')
      return el('button', { type: 'button', ...rest, className: cls }, children)
    }

    /** 等级徽章：variant 语义底色 + 可选尺寸（默认小号，矩阵/摘要用 md）。 */
    function LevelChip(props) {
      const { label, variant, size, title } = props
      return el('span', {
        className: 'rl-chip rl-chip-' + (variant !== undefined ? variant : 'neutral') + (size === 'md' ? ' rl-chip-md' : ''),
        title,
      }, label)
    }

    /** 概览磁贴：主值大号、副值 muted；extra 子树用于档位刻度条等结构化信息。 */
    function StatTile(props) {
      const { label, value, sub, tone, title, children } = props
      return el('div', { className: 'rl-stat', title },
        el('div', { className: 'rl-stat-label' }, label),
        el('div', { className: 'rl-stat-value' }, value),
        sub !== undefined ? el('div', { className: 'rl-stat-sub' + (tone === 'warn' ? ' rl-stat-sub-warn' : '') }, sub) : null,
        children)
    }

    function EmptyState(props) {
      const { title, hint, action } = props
      return el('div', { className: 'rl-empty' },
        title !== undefined ? el('div', { className: 'rl-empty-title' }, title) : null,
        hint !== undefined ? el('div', { className: 'rl-empty-hint' }, hint) : null,
        action !== undefined ? el('div', { className: 'rl-empty-action' }, action) : null)
    }

    function Toolbar(props) {
      const { children, meta } = props
      return el('div', { className: 'rl-toolbar' },
        el('div', { className: 'rl-toolbar-main' }, children),
        meta !== undefined ? el('div', { className: 'rl-toolbar-meta' }, meta) : null)
    }

    /**
     * 开关：原生 checkbox 在设置页里没有可见的状态语义，改用 role="switch" +
     * aria-checked（规范 §3.3.1），键盘 Enter/Space 由原生 button 触发。
     */
    function Switch(props) {
      const { checked, onChange, label, hint, disabled } = props
      return el('div', { className: 'rl-switch-field' },
        el('div', { className: 'rl-switch-line' },
          el('span', { className: 'rl-switch-text' }, label),
          el('button', {
            type: 'button',
            role: 'switch',
            'aria-checked': checked === true,
            'aria-label': label,
            disabled: disabled === true,
            className: 'rl-switch' + (checked === true ? ' rl-switch-on' : ''),
            onClick: () => { if (disabled !== true) onChange(checked !== true) },
          }, el('span', { className: 'rl-switch-thumb', 'aria-hidden': 'true' }))),
        hint !== undefined ? el('div', { className: 'rl-switch-hint' }, hint) : null)
    }

    /**
     * 7 档分段控件（规范 §3.3.2）：radiogroup/radio + aria-checked；
     * 方向键移动 roving focus，Enter/Space 由原生 button click 完成选中。
     * 当前档位无任何模型支持时，段内显示 ⚠（不隐藏，避免“我的设置去哪了”）。
     */
    function SegmentedControl(props) {
      const { t, lang, value, onChange, disabled, warnLevel } = props
      const [focusIndex, setFocusIndex] = useState(-1)
      const activeIndex = LEVELS.indexOf(value)
      const tabIndexFor = (index) => (index === (focusIndex >= 0 ? focusIndex : activeIndex) ? 0 : -1)
      const moveFocus = (event, delta) => {
        event.preventDefault()
        const base = focusIndex >= 0 ? focusIndex : (activeIndex >= 0 ? activeIndex : 0)
        const next = (base + delta + LEVELS.length) % LEVELS.length
        setFocusIndex(next)
        // 焦点移动只能在真实 DOM 上完成；冒烟沙箱没有 DOM，但 keydown 只在浏览器触发。
        const group = event.currentTarget !== undefined && event.currentTarget !== null ? event.currentTarget.parentNode : undefined
        const target = group !== undefined && group !== null && group.children !== undefined ? group.children[next] : undefined
        if (target !== undefined && target !== null && typeof target.focus === 'function') target.focus()
      }
      return el('div', { className: 'rl-seg', role: 'radiogroup', 'aria-label': t('level') },
        LEVELS.map((item, index) => {
          const checked = item === value
          const hint = levelHint(item, lang)
          const warn = checked && warnLevel === item
          return el('button', {
            key: item,
            type: 'button',
            role: 'radio',
            'aria-checked': checked,
            'data-level': item,
            tabIndex: disabled === true ? -1 : tabIndexFor(index),
            disabled: disabled === true,
            className: 'rl-seg-item' + (checked ? ' rl-seg-checked' : ''),
            title: hint !== undefined ? hint.scenario : undefined,
            onClick: () => {
              if (disabled === true) return
              setFocusIndex(index)
              // 与旧 <select> 对齐：选中已选中的档位不产生一次冗余写入。
              if (item !== value) onChange(item)
            },
            onKeyDown: (event) => {
              if (disabled === true) return
              if (event.key === 'ArrowRight' || event.key === 'ArrowDown') moveFocus(event, 1)
              else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') moveFocus(event, -1)
            },
          },
            el('span', { className: 'rl-seg-name' },
              levelLabel(item, lang),
              warn ? el('span', { className: 'rl-seg-warn-mark', 'aria-label': t('supportNo') }, ' ⚠') : null),
            el('span', { className: 'rl-seg-sub' }, hint !== undefined ? hint.meaning : ''))
        }))
    }

    function SearchField(props) {
      const { value, onChange, placeholder, label, disabled } = props
      return el('input', {
        type: 'search',
        className: 'rl-search',
        value: value !== undefined ? value : '',
        placeholder: placeholder !== undefined ? placeholder : '',
        'aria-label': label !== undefined ? label : placeholder,
        disabled: disabled === true,
        onChange: (event) => onChange(event.target.value),
      })
    }

    function Disclosure(props) {
      const { summary, children, open, className, summaryClassName } = props
      return el('details', {
        className: 'rl-disclosure' + (className !== undefined ? ' ' + className : ''),
        open: open === true ? true : undefined,
      },
        el('summary', { className: 'rl-disclosure-summary' + (summaryClassName !== undefined ? ' ' + summaryClassName : '') }, summary),
        el('div', { className: 'rl-disclosure-body' }, children))
    }

    function StatusPill(props) {
      const { variant, title, children } = props
      return el('span', {
        className: 'rl-pill rl-pill-' + (variant !== undefined ? variant : 'muted'),
        title,
        // 降级胶囊的可见文本只有「功能降级」，完整缺失清单在 title 里；补
        // aria-label 让辅助技术读到同一份原因（与鼠标悬停等价）。
        'aria-label': title !== undefined ? title : undefined,
      },
        el('span', { className: 'rl-pill-dot', 'aria-hidden': 'true' }),
        children)
    }

    /** 轻量 toast：成功用 polite status，失败用 alert/assertive（规范 §5.1）。 */
    function Toast(props) {
      const { message, kind, actionLabel, onAction } = props
      const bad = kind === 'bad'
      return el('div', {
        className: 'rl-toast ' + (bad ? 'rl-toast-bad' : 'rl-toast-ok'),
        role: bad ? 'alert' : 'status',
        'aria-live': bad ? 'assertive' : 'polite',
      },
        el('span', null, message),
        actionLabel !== undefined ? el(Button, { variant: 'ghost', size: 'sm', onClick: onAction }, actionLabel) : null)
    }

    // ── 影响预览的数据推导（规范 §3.3.3）────────────────────────────────────
    const asArray = (value) => (Array.isArray(value) ? value : [])
    /** probeEfforts 的 value 是 { level: wire }；null wire 表示 off 已实测支持，故按 key 取档。 */
    function measuredLevels(map) {
      if (map === null || map === undefined || typeof map !== 'object' || Array.isArray(map)) return null
      return Object.keys(map).filter((key) => LEVELS.includes(key))
    }

    /**
     * 某档位的支持面：probeEfforts（实测固化）> lastProbe.working（本次实测，含未写入
     * 配置的模型）> 目录声明 efforts > 未知。只有 blocked、没有 working/rejected 的
     * 探测结果不算“已知”——网关拒绝不等于模型不支持。
     */
    function computeImpact(options) {
      const { level, catalog, probeEfforts, lastProbe } = options
      const entries = new Map()
      for (const entry of asArray(catalog !== null && catalog !== undefined ? catalog.list : null)) {
        if (entry !== null && typeof entry === 'object' && typeof entry.key === 'string') entries.set(entry.key, entry)
      }
      const efforts = probeEfforts !== null && typeof probeEfforts === 'object' && !Array.isArray(probeEfforts) ? probeEfforts : {}
      const probeModels = lastProbe !== null && typeof lastProbe === 'object' && lastProbe.models !== null && typeof lastProbe.models === 'object'
        ? lastProbe.models
        : {}
      let supported = 0
      let skipped = 0
      let unknown = 0
      const skippedKeys = []
      for (const [key, entry] of entries) {
        let levels = measuredLevels(efforts[key])
        if (levels === null || levels.length === 0) {
          levels = null
          const probed = probeModels[key]
          if (probed !== null && typeof probed === 'object') {
            const working = asArray(probed.working).filter((item) => LEVELS.includes(item))
            const rejected = asArray(probed.rejected).filter((item) => LEVELS.includes(item))
            if (working.length > 0 || rejected.length > 0) levels = working
          }
        }
        if (levels === null) {
          const declared = asArray(entry.efforts).filter((item) => LEVELS.includes(item))
          if (declared.length > 0) levels = declared
        }
        if (levels === null) { unknown += 1; continue }
        if (levels.includes(level)) supported += 1
        else {
          skipped += 1
          // 预览用 provider: model 形态（§3.3 示例「cursor: glm-5.3-flash」），比原始
          // 的 provider/model 键更易读；模型列表仍保持原键。
          const sep = key.indexOf('/')
          skippedKeys.push(sep > 0 ? key.slice(0, sep) + ': ' + key.slice(sep + 1) : key)
        }
      }
      const known = entries.size - unknown
      return {
        total: entries.size,
        supported,
        skipped,
        unknown,
        known,
        skippedNames: skippedKeys.slice(0, 3),
        noKnownSupport: known > 0 && supported === 0,
      }
    }

    function ImpactPreview(props) {
      const { t, lang, level, impact } = props
      const parts = [t('impactPreview', levelLabel(level, lang), String(impact.supported))]
      if (impact.skipped > 0) parts.push(t('impactSkip', String(impact.skipped), impact.skippedNames.join(t('comma'))))
      if (impact.unknown > 0) parts.push(t('impactUnknown', String(impact.unknown)))
      return el('div', { className: 'rl-impact', role: 'status', 'aria-live': 'polite' },
        el('span', { className: 'rl-impact-text' + (impact.noKnownSupport ? ' rl-impact-warn' : '') }, parts.join(t('comma'))))
    }

    function fmtTime(ts) {
      const d = new Date(ts)
      const p = (n) => (n < 10 ? '0' + n : String(n))
      return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
    }

    /**
     * 大数字紧凑化（真实反馈：`~30926344 字` / `9263006 tok` / `17605595` 直接铺在
     * 单元格里，既占宽又读不出量级）。只改**显示**，原始值放 title 便于核对。
     * 万位以下保持原样（19,638 这类数字紧凑形式反而更难读，用分组更合适）。
     */
    function fmtNum(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      const abs = Math.abs(value)
      if (abs >= 1e9) return (value / 1e9).toFixed(2) + 'B'
      if (abs >= 1e7) return (value / 1e6).toFixed(1) + 'M'
      if (abs >= 1e6) return (value / 1e6).toFixed(2) + 'M'
      if (abs >= 1e5) return (value / 1e3).toFixed(0) + 'k'
      if (abs >= 1e4) return (value / 1e3).toFixed(1) + 'k'
      return String(Math.round(value))
    }

    /** 耗时紧凑化：≥1s 用秒（一位小数），否则整数毫秒。 */
    function fmtDuration(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
      if (ms >= 60000) return (ms / 60000).toFixed(1) + 'min'
      if (ms >= 1000) return (ms / 1000).toFixed(1) + 's'
      return Math.round(ms) + 'ms'
    }

    // ── 统计面板 ────────────────────────────────────────────────────────────
    /** 客户端单模型探测抓取超时：对齐服务端单模型最坏时长——候选级数上界 7（LEVELS）÷
     *  并发 3 = 3 波 × 30s（PROBE_TIMEOUT_MS）+ 5s 余量 = 95s；服务端中止后连接随即释放。 */
    const PROBE_FETCH_TIMEOUT_MS = 95000
    /** 计划端点只读 lastProbe 做决策、不跑模型：独立短超时，路由挂起时尽快回退全量探测。 */
    const PROBE_PLAN_TIMEOUT_MS = 15000
    /** 027-F4：持久化结局 → i18n key（未知值原样显示，避免服务端新增枚举击穿渲染）。 */
    const PERSISTED_KEYS = {
      'converged': 'persistedConverged',
      'written': 'persistedWritten',
      'no-change-already-correct': 'persistedNoChange',
      'pending-apply': 'persistedPending',
      'skipped:not-in-pi-ai-config': 'persistedNotInConfig',
      // FEAT-004 ⑦（设计 §10.1）：宿主官方适配器管辖——与「不在 pi-ai 配置」是不同结局
      'skipped:official-adapter': 'persistedOfficialAdapter',
      'skipped:no-working': 'persistedNoWorking',
      'persist-error': 'persistedError',
    }
    /** apply per-model outcome → 持久化结局（027-F1：apply 后刷新本地结果表列）。 */
    const OUTCOME_TO_PERSISTED = {
      'written': 'written',
      'persist-error': 'persist-error',
      'not-in-pi-ai-config': 'skipped:not-in-pi-ai-config',
      'no-working-levels': 'skipped:no-working',
    }
    /**
     * FEAT-004（设计 §10.1 第三态）：持久化结局 → { short, long }。
     * `skipped:not-in-pi-ai-config` 必须按 provider 是否已在 llm-pi-ai.providers 里分流：
     *  · provider 在、模型未列入 → 「在 <provider> 下没有这个模型——添加后即可固化」（下一步 = 添加模型）；
     *  · provider 整体不在 → 该模型由其他适配器提供（等级由提供方控制，无需固化）。
     * 判定依据只有一份事实源（describe 拿到的 provider 名集合），不靠文案猜测。
     *
     * 真机反馈（2026-10-21）：把完整解释直接塞进单元格，110px 的列被撑成 8 行，
     * 整张探测结果表高度翻几倍。单元格只放**短标签**，完整语义挂 `title`。
     */
    function persistedView(t, outcome, provider, piAiProviders) {
      if (outcome === undefined || outcome === null) return { short: '—', long: undefined }
      const shortTable = t('persistedShort')
      const shortOf = (name) => (shortTable !== undefined && shortTable[name] !== undefined ? shortTable[name] : t('persistedShortUnknown'))
      if (outcome === 'skipped:not-in-pi-ai-config') {
        const known = Array.isArray(piAiProviders) ? piAiProviders : []
        return known.includes(provider)
          ? { short: shortOf('skipped:not-in-pi-ai-config-model'), long: t('persistedNotInConfigModel', provider) }
          : { short: shortOf('skipped:not-in-pi-ai-config'), long: t('persistedOtherAdapter') }
      }
      const key = PERSISTED_KEYS[outcome]
      return { short: shortOf(outcome), long: key !== undefined ? t(key) : String(outcome) }
    }
    /**
     * FEAT-004 ⑦（设计 §6.2）：blocked 档位的错误归因映射。按设计表顺序匹配
     * code+message 文本特征；命中返回一句人话，未命中返回原样 `code: message`
     * （截断 120 字符）——绝不把未知错误硬塞进一个错误分类（开发原则 1：不编造）。
     * 旧 lastProbe / 旧服务端无 blockedReasons 时由渲染层按「未知原因」降级。
     */
    /**
     * blocked 原因归因规则（顺序敏感：先判「语义明确」的，再判基础设施类）。
     * R0 回查（2026-10-21 真实截图）修正两处误归因风险：
     *  · 原 `/model/i` 会让**任何**含 "model" 的消息（如 `model overloaded`、
     *    `unsupported model field`）都被说成「模型不存在」——收窄为真正的 not-found 语义；
     *  · 网关的枚举式拒绝（`Invalid option: expected one of "off"|…`）没有任何规则命中，
     *    于是整段 JSON 直接铺在表格里——新增 unsupported 规则并优先判定。
     */
    const PROBE_REASON_RULES = [
      { pattern: /expected one of|must be one of|invalid option|one of the following/i, key: 'probeReasonUnsupported' },
      { pattern: /auth|unauthorized|forbidden|api[ _-]?key|credential|401|403/i, key: 'probeReasonAuth' },
      { pattern: /not[ _-]?found|does not exist|unknown model|model[^\n]{0,20}(not exist|disabled|下线)|404/i, key: 'probeReasonNotFound' },
      { pattern: /rate|429|quota|too many/i, key: 'probeReasonRate' },
      { pattern: /abort|timeout|timed out|deadline/i, key: 'probeReasonTimeout' },
      { pattern: /transport|connect|econn|socket|network|fetch failed|dns|tls|certificate/i, key: 'probeReasonNetwork' },
    ]
    const PROBE_REASON_MAX_CHARS = 120
    /** blocked 档位的归因文案：reason 缺席/坏值 → 「未知原因」。 */
    function probeReasonText(t, reason) {
      if (reason === null || reason === undefined || typeof reason !== 'object' || Array.isArray(reason)) return t('probeReasonUnknown')
      const code = typeof reason.code === 'string' ? reason.code : ''
      const message = typeof reason.message === 'string' ? reason.message : ''
      const haystack = code + ' ' + message
      for (const rule of PROBE_REASON_RULES) {
        if (rule.pattern.test(haystack)) return t(rule.key)
      }
      const raw = code !== '' && message !== '' ? code + ': ' + message : (code !== '' ? code : message)
      if (raw === '') return t('probeReasonUnknown')
      return raw.length > PROBE_REASON_MAX_CHARS ? raw.slice(0, PROBE_REASON_MAX_CHARS) + '…' : raw
    }
    /** 等级对比的排序列：真实档位按 LEVELS 顺序，`(默认)` 桶排在最后。 */
    const levelCompareRank = (levelKey) => {
      const index = LEVELS.indexOf(levelKey)
      return index < 0 ? LEVELS.length : index
    }
    /**
     * FEAT-005（设计 §3.6.4/§10.4）：等级对比——同一模型不同等级的实际代价。
     * 唯一数据源 = stats.models[key].byLevel（服务端 v0.9.0 起的 per-level 聚合）；
     * 只渲染 ≥2 个等级桶的模型（单档无法对照）。**禁止**用 efforts 计数反推
     * token/耗时——历史调用没有 per-level 拆分，那些数字不存在（开发原则 1）。
     * 旧服务端（无 byLevel）→ 空态「数据自 v0.9.0 起累积」，不显示空表头。
     */
    const LEVEL_COMPARE_MIN_BUCKETS = 2
    function LevelCompare(props) {
      const { stats, t, lang } = props
      const models = stats !== null && typeof stats === 'object' && stats.models !== null && typeof stats.models === 'object' ? stats.models : {}
      const rows = []
      for (const [key, agg] of Object.entries(models)) {
        const byLevel = agg !== null && typeof agg === 'object' && agg.byLevel !== null
          && typeof agg.byLevel === 'object' && !Array.isArray(agg.byLevel)
          ? agg.byLevel
          : {}
        const buckets = []
        for (const [levelKey, bucket] of Object.entries(byLevel)) {
          if (levelKey !== '(默认)' && !LEVELS.includes(levelKey)) continue
          if (bucket === null || typeof bucket !== 'object' || Array.isArray(bucket)) continue
          const calls = typeof bucket.calls === 'number' && Number.isFinite(bucket.calls) && bucket.calls > 0 ? bucket.calls : 0
          if (calls === 0) continue
          buckets.push({ levelKey, bucket, calls })
        }
        if (buckets.length < LEVEL_COMPARE_MIN_BUCKETS) continue
        buckets.sort((a, b) => levelCompareRank(a.levelKey) - levelCompareRank(b.levelKey))
        rows.push({ key, buckets })
      }
      /**
       * R0-P3-6：空态归因。rows 为空可能是两种情况——
       *  · 模型只有非标准档（如自定义 effort `ultra`）：wire byLevel 被受控键集合
       *    （7 档 + `(默认)`）过滤后为空，但 efforts 里有非受控键 → 「档位不标准」；
       *  · 其余（旧快照无 byLevel / 样本不足）→ 设计 §10.4 的「数据自 v0.9.0 起累积」。
       * 只按事实判定（byLevel 无受控桶 && efforts 有非受控键），不猜测。
       */
      const hasOnlyNonStandardLevels = (() => {
        for (const agg of Object.values(models)) {
          if (agg === null || typeof agg !== 'object' || Array.isArray(agg)) continue
          const byLevel = agg.byLevel !== null && typeof agg.byLevel === 'object' && !Array.isArray(agg.byLevel) ? agg.byLevel : {}
          if (Object.keys(byLevel).some((key) => key === DEFAULT_EFFORT_KEY || LEVELS.includes(key))) continue
          const efforts = agg.efforts !== null && typeof agg.efforts === 'object' && !Array.isArray(agg.efforts) ? agg.efforts : {}
          if (Object.keys(efforts).some((key) => key !== DEFAULT_EFFORT_KEY && !LEVELS.includes(key))) return true
        }
        return false
      })()
      const average = (sum, calls) => (typeof sum === 'number' && Number.isFinite(sum) ? String(Math.round(sum / calls)) : '0')
      return el(Disclosure, { summary: t('levelCompare') },
        rows.length === 0
          ? el('div', { className: 'rl-muted-block' }, t(hasOnlyNonStandardLevels ? 'levelCompareNonStandard' : 'levelCompareEmpty'))
          : el('div', null, rows.map((row) => el('div', { key: row.key, className: 'rl-field' },
              el('div', { className: 'rl-field-label' }, row.key),
              el('div', { className: 'rl-table-wrap' },
                el('table', { className: 'rl-table rl-compare-table' },
                  el('thead', null, el('tr', null,
                    el('th', { className: 'rl-th', scope: 'col' }, t('effort')),
                    el('th', { className: 'rl-th rl-col-num', scope: 'col' }, t('levelCompareCalls')),
                    el('th', { className: 'rl-th rl-col-num', scope: 'col' }, t('levelCompareDuration')),
                    el('th', { className: 'rl-th rl-col-num', scope: 'col' }, t('levelCompareOutput')),
                    el('th', { className: 'rl-th rl-col-num', scope: 'col' }, t('levelCompareThinking')))),
                  el('tbody', null, row.buckets.map((item) => {
                    const view = item.bucket
                    const thinking = typeof view.reasoningTokens === 'number' && view.reasoningTokens > 0
                      ? fmtNum(average(view.reasoningTokens, item.calls)) + ' tok'
                      : '—'
                    // 网关未回报 reasoning tokens 时，用 title 说明「不可观测」而非「没有思考」；
                    // rt 与 rc 都无数据（R0-P2-5 / 设计 §10.2）→ 明确「该网关未回报 reasoning tokens」。
                    const thinkingTitle = typeof view.reasoningTokens === 'number' && view.reasoningTokens > 0
                      ? undefined
                      : (typeof view.reasoningChars === 'number' && view.reasoningChars > 0 ? t('thinkingApprox') : t('thinkingUnreported'))
                    return el('tr', { key: item.levelKey },
                      el('td', { className: 'rl-td' }, effortLabel(item.levelKey, lang, t)),
                      el('td', { className: 'rl-td rl-col-num' }, fmtNum(item.calls)),
                      el('td', { className: 'rl-td rl-col-num' }, fmtDuration(average(view.durationMs, item.calls))),
                      el('td', { className: 'rl-td rl-col-num' }, fmtNum(average(view.outputTokens, item.calls))),
                      el('td', { className: 'rl-td rl-col-num', title: thinkingTitle }, thinking))
                  }))))))))
    }
    /**
     * 探测编排（页面级，规范 §3.1/§5.2）：页头主按钮与观测卡共享同一份状态。
     * 请求形状与固化/回显语义保持原样（只把入口从观测卡上移到页头），失败仍红、
     * 重跑成功仍复位绿色（N2 语义）。
     */
    function useProbe(options) {
      const { t, targets, stats } = options
      // MAINT-049 R3：无目标时的可解释原因（按钮 title 与页头告警行共用）。
      const blockedReason = typeof options.blockedReason === 'string' ? options.blockedReason : ''
      const [probing, setProbing] = useState(false)
      const [progress, setProgress] = useState('')
      const [progressIndex, setProgressIndex] = useState(0)
      const [progressTotal, setProgressTotal] = useState(0)
      const [results, setResults] = useState([])
      const [summary, setSummary] = useState('')
      const [summaryOk, setSummaryOk] = useState(true)
      const probingRef = useRef(false)
      const lastProbeTRef = useRef(0)

      // 027-F3 持久化回显：渲染期派生首个快照，而不是“先空后填”的 effect——
      // 冒烟只渲染两轮，回显若晚一轮进入 state，结果表会错过断言窗口。
      // 去重键 = lastProbe.t：同一份持久化结果只回显一次，不覆盖用户本轮探测结果。
      let shownResults = results
      let shownSummary = summary
      const lastProbe = stats !== null && typeof stats === 'object' ? stats.lastProbe : undefined
      if (!probing && !probingRef.current && results.length === 0 && summary === ''
        && lastProbe !== null && lastProbe !== undefined && typeof lastProbe.t === 'number'
        && lastProbe.t !== lastProbeTRef.current) {
        const entries = Object.entries(lastProbe.models ?? {})
        if (entries.length > 0) {
          shownResults = entries.map(([key, entry]) => {
            const sep = key.indexOf('/')
            return {
              key,
              provider: sep > 0 ? key.slice(0, sep) : key,
              model: sep > 0 ? key.slice(sep + 1) : '',
              working: Array.isArray(entry.working) ? entry.working : [],
              rejected: Array.isArray(entry.rejected) ? entry.rejected : [],
              blocked: Array.isArray(entry.blocked) ? entry.blocked : [],
              // FEAT-004 ⑦：blocked 归因随持久化回显重建（旧 lastProbe 无该字段 → 缺席，
              // 渲染层按「未知原因」降级，不崩、不编造原因）。
              blockedReasons: entry.blockedReasons !== null && entry.blockedReasons !== undefined
                && typeof entry.blockedReasons === 'object' && !Array.isArray(entry.blockedReasons)
                ? entry.blockedReasons
                : undefined,
              persisted: typeof entry.persisted === 'string' ? entry.persisted : undefined,
            }
          })
          shownSummary = t('probeRestored', fmtTime(lastProbe.t))
        }
      }
      useEffect(() => {
        // 用户已开始新一轮探测时，旧的持久化快照不得覆盖本轮结果（回显只在挂载窗口生效）。
        if (probingRef.current || shownResults === results) return
        lastProbeTRef.current = lastProbe.t
        setResults(shownResults)
        setSummary(shownSummary)
        setSummaryOk(true)
      })

      /**
       * FEAT-009 增量探测：先向服务端取计划（哪些模型需要实测、哪些沿用上次固化结果），
       * 只实测 probe 列表，skip 列表作为 kept 行直接并入结果表；计划不可用（网络错误 /
       * 非 2xx / 响应形状或覆盖率不符）时回退为全量探测，行为与旧版一致。
       * force=true 用于「全量重探」：忽略已有结果，实测全部模型。
       */
      const runProbe = (force) => {
        // probingRef 同步守卫：连点两次时 state 尚未重渲染，只有 ref 能拦住第二轮
        if (probing || probingRef.current || targets.length === 0) return
        setProbing(true)
        probingRef.current = true
        setProgress('')
        setProgressIndex(0)
        // 计划返回前不知道实测数量：先置 0，拿到 probeList 后再定进度分母
        setProgressTotal(0)
        setSummary('')
        setSummaryOk(true)
        setResults([])
        ;(async () => {
          // 异步体统一收口：任何异常都不得让 UI 永久停在「测试中」
          try {
            // ① 取计划：失败/形状不符 → 全量回退（probeList=targets、skipList=[]）
            let probeList = targets
            let skipList = []
            try {
              const controller = new AbortController()
              const timer = window.setTimeout(() => controller.abort(), PROBE_PLAN_TIMEOUT_MS)
              try {
                const response = await fetch('/reasoning-level-stats/probe/plan', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({
                    targets: targets.map(({ provider, model }) => ({ provider, model })),
                    force,
                  }),
                  signal: controller.signal,
                })
                const data = await response.json()
                // P3-2/P3-3：逐元素校验（非法元素丢弃）+ key 覆盖率校验（缺一个即整份作废）。
                // 计划由服务端从 targets 派生，覆盖全部 target.key 才可信；否则回退全量探测。
                if (response.ok && data !== null && typeof data === 'object'
                  && Array.isArray(data.probe) && Array.isArray(data.skip)) {
                  const normalizePlanItem = (item) => {
                    if (item === null || typeof item !== 'object' || Array.isArray(item)) return null
                    const provider = typeof item.provider === 'string' ? item.provider : ''
                    const model = typeof item.model === 'string' ? item.model : ''
                    if (provider === '' || model === '') return null
                    const key = typeof item.key === 'string' && item.key !== '' ? item.key : provider + '/' + model
                    return { ...item, provider, model, key }
                  }
                  const planProbe = data.probe.map(normalizePlanItem).filter((item) => item !== null)
                  const planSkip = data.skip.map(normalizePlanItem).filter((item) => item !== null)
                  const covered = new Set()
                  for (const item of planProbe) covered.add(item.key)
                  for (const item of planSkip) covered.add(item.key)
                  // MAINT-047 N4：覆盖率双向校验——targets 必须全部被覆盖，且计划元素不得
                  // 含目标之外的 key（服务端计划由 targets 派生，多出 key 即不可信 → 整份作废）。
                  const targetKeys = new Set(targets.map((target) => target.key))
                  const inScope = (item) => targetKeys.has(item.key)
                  if (targets.every((target) => covered.has(target.key))
                    && planProbe.every(inScope) && planSkip.every(inScope)) {
                    probeList = planProbe
                    skipList = planSkip
                  }
                }
              } finally {
                window.clearTimeout(timer)
              }
            } catch (error) {
              probeList = targets
              skipList = []
            }
            setProgressTotal(probeList.length)
            // ② key → row：kept 行先入 Map，实测行每完成一个写入一个；渲染按 targets 顺序
            const rows = new Map()
            const orderedRows = () => {
              const list = []
              for (const target of targets) {
                const row = rows.get(target.key)
                if (row !== undefined) list.push(row)
              }
              return list
            }
            for (const item of skipList) {
              // 计划元素已在取计划阶段校验并补齐 provider/model/key
              const entry = item.entry !== null && typeof item.entry === 'object' && !Array.isArray(item.entry) ? item.entry : {}
              rows.set(item.key, {
                key: item.key,
                provider: item.provider,
                model: item.model,
                working: Array.isArray(entry.working) ? entry.working : [],
                rejected: Array.isArray(entry.rejected) ? entry.rejected : [],
                blocked: Array.isArray(entry.blocked) ? entry.blocked : [],
                // FEAT-004 ⑦：blocked 归因随 kept 行保留（仅普通对象；否则渲染层按未知原因降级）
                blockedReasons: entry.blockedReasons !== null && entry.blockedReasons !== undefined
                  && typeof entry.blockedReasons === 'object' && !Array.isArray(entry.blockedReasons)
                  ? entry.blockedReasons
                  : undefined,
                persisted: typeof entry.persisted === 'string' ? entry.persisted : undefined,
                kept: true,
              })
            }
            setResults(orderedRows())
            // ③ 只实测 probeList；kept 行不重复请求。
            // measured = 本轮全部探测尝试（含失败行，用于结果表展示）；
            // applicable = 仅成功行——失败/超时行不参与固化，否则服务端会按 working:[]
            // 产出 skipped:no-working / skipped:not-in-pi-ai-config 定论，下一次增量计划
            // 会把该模型判为 settled 永久跳过（与「探测失败才需要重测」相反）。
            const measured = []
            const applicable = []
            for (let i = 0; i < probeList.length; i++) {
              const target = probeList[i]
              setProgress(t('probing', String(i + 1), String(probeList.length), target.key))
              setProgressIndex(i + 1)
              // 每模型抓取超时（略大于服务端 30s）：服务端中止后连接随即释放，UI 不再永久悬挂
              const controller = new AbortController()
              const timer = window.setTimeout(() => controller.abort(), PROBE_FETCH_TIMEOUT_MS)
              let row
              let successful = false
              try {
                const response = await fetch('/reasoning-level-stats/probe', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ provider: target.provider, model: target.model }),
                  signal: controller.signal,
                })
                const data = await response.json()
                // 服务端异常响应可能缺 key：以本地 key 兜底，保证结果表首列不空白
                row = { key: target.key, ...data }
                // 服务端也可能在 2xx 响应里带 error 字段（如上游网关失败）：同样不固化。
                // MAINT-047 N1：非 2xx 一律不算成功——即使 body 无 error 字段（对称防御）。
                successful = response.ok && (typeof row.error !== 'string' || row.error === '')
              } catch (error) {
                row = { provider: target.provider, model: target.model, key: target.key, error: t('probeFail'), working: [], rejected: [], blocked: [] }
              } finally {
                window.clearTimeout(timer)
              }
              measured.push(row)
              if (successful) applicable.push(row)
              rows.set(target.key, row)
              setResults(orderedRows())
            }
            // ④ apply 只发送本轮成功实测结果（kept 行与失败行都不参与固化）
            const incrementalNone = force === false && skipList.length > 0 && probeList.length === 0
            let applyNote = ''
            if (applicable.length > 0 && !incrementalNone) {
              try {
                const response = await fetch('/reasoning-level-stats/probe/apply', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ results: applicable }),
                })
                const applied = await response.json()
                // 027-F1（MAINT-019 P2-2 措辞诚实化）+ R0-P2-1：按结局分类计数——
                // 「固化 0 处」不再掩盖「已与实测一致」「官方适配器管理」「其他适配器提供」
                // 「暂无可固化等级」的真实分布；两种「未写入」各有独立 reason（服务端分流）。
                const appliedSkipped = Array.isArray(applied.skipped) ? applied.skipped : []
                const countReason = (reason) => appliedSkipped.filter((s) => s !== null && s !== undefined && s.reason === reason).length
                applyNote = t('comma') + t('probeDone',
                  String(applicable.length),
                  String(applied.writes ?? (applied.error ? '—' : 0)),
                  String(countReason('already-verified')),
                  String(countReason('official-adapter')),
                  String(countReason('not-in-pi-ai-config')),
                  String(countReason('no-working-levels')))
                if (applied.error !== undefined) {
                  applyNote += t('paren', applied.error)
                  setSummaryOk(false)
                }
                // 027-F1/F4：按 apply per-model 结局刷新本地结果表的「持久化」列
                if (Array.isArray(applied.outcomes)) {
                  const outcomeByKey = new Map()
                  for (const o of applied.outcomes) {
                    if (o !== null && o !== undefined && typeof o.key === 'string') outcomeByKey.set(o.key, o.outcome)
                  }
                  setResults((prev) => prev.map((r) => {
                    if (!outcomeByKey.has(r.key)) return r
                    const oc = outcomeByKey.get(r.key)
                    let persisted = r.persisted
                    if (oc === 'not-in-pi-ai-config' && r.persisted === 'skipped:official-adapter') {
                      // FEAT-004 ⑦（设计 §10.1）：apply 的 not-in-pi-ai-config 结局不得覆盖
                      // 探测阶段已判定的官方适配器归因（两者是不同结局、不同用户动作）。
                      persisted = r.persisted
                    } else if (OUTCOME_TO_PERSISTED[oc] !== undefined) persisted = OUTCOME_TO_PERSISTED[oc]
                    else if (oc === 'already-verified') persisted = r.persisted !== undefined ? r.persisted : 'no-change-already-correct'
                    return { ...r, persisted }
                  }))
                }
              } catch (error) {
                applyNote = t('comma') + t('probeApplyFail')
                setSummaryOk(false)
              }
            }
            // ⑤ 汇总：增量语义只在「非强制 + 有计划跳过」时出现；全量/回退保持旧文案。
            // 「实测 X/Y」用尝试数 probeList.length（含失败行），与 apply 成功数无关。
            let summaryText = applyNote
            if (incrementalNone) {
              summaryText = t('probeIncrementalNone', String(targets.length))
            } else if (force === false && skipList.length > 0) {
              summaryText = t('probeIncrementalNote',
                String(probeList.length),
                String(targets.length),
                String(skipList.length)) + applyNote
            }
            // MAINT-047 N2：失败计数显式化——「实测 X/Y」（尝试数）与「写回 N 处」（成功数）
            // 口径不同，不披露会让用户把「写回 0」误读为增量失效；失败行未写回、下次仍重测。
            const failedCount = measured.length - applicable.length
            if (failedCount > 0) {
              summaryText += t('probeFailedCount', String(failedCount))
              setSummaryOk(false)
            }
            setSummary(summaryText)
          } finally {
            // 任何路径（含异常）都复位探测态，避免 UI 永久停在「测试中」
            setProgress('')
            setProgressIndex(0)
            setProgressTotal(0)
            setProbing(false)
            probingRef.current = false
          }
        })()
      }
      const probeAll = () => runProbe(false)
      const probeAllForce = () => runProbe(true)

      return {
        targets,
        probing,
        progress,
        progressIndex,
        progressTotal,
        results: shownResults,
        summary: shownSummary,
        summaryOk,
        probeAll,
        probeAllForce,
        blockedReason,
      }
    }

    /** 最近调用表渲染行数上限 = 服务端 wire 窗口（statsSnapshot: recent.slice(0,100)）。
     *  R0-P3-7：文案/设计 §3.6.1 声明的「最近 100 条」必须与真实渲染行数一致——
     *  wire 窗口保持 100 不变，渲染此前只取 20 行（已对齐为全量窗口）。 */
    const RECENT_ROWS_LIMIT = 100

    /** 模型聚合表可排序列的取值（数组 = 多级比较：token 主值 + 字符次值）。 */
    const statsSortValue = (key, agg) => {
      if (key === 'think') return [agg.reasoningTokens ?? 0, agg.reasoningChars ?? 0]
      if (key === 'output') return [agg.outputTokens ?? 0]
      if (key === 'avgDur') return [agg.calls > 0 ? (agg.durationMs ?? 0) / agg.calls : 0]
      if (key === 'errRate') return [agg.errRate ?? (agg.calls > 0 ? ((agg.errors ?? 0) / agg.calls) * 100 : 0)]
      return [agg.calls ?? 0]
    }

    function StatsPanel(props) {
      const { stats, statsFailed, probe } = props
      const t = props.t || zhT
      const lang = langOf(t)
      const piAiProviders = Array.isArray(props.piAiProviders) ? props.piAiProviders : []
      const paused = props.paused === true
      const onTogglePause = typeof props.onTogglePause === 'function' ? props.onTogglePause : undefined
      // hooks 必须先于任何 early return：stats 从 null → loaded 是同一组件的合法状态
      // 切换，条件 hook 会触发 React「Rendered more hooks than during the previous
      // render」致命错误（生产环境白屏）。
      const [onlyIssues, setOnlyIssues] = useState(false)
      const [sortKey, setSortKey] = useState('calls')
      const [sortDir, setSortDir] = useState('desc')

      const exportCsv = () => {
        // R0-P3-7（设计 §9.6「CSV 增列」）：既有 8 列顺序/语义保持不破，行尾追加
        // per-level calls 列（受控键：7 档 + `(默认)`；无该等级桶导出 0）。
        const levelKeys = [...LEVELS, DEFAULT_EFFORT_KEY]
        const rows = [[t('model'), t('calls'), t('effortDist'), t('thinkTokens'), t('thinkChars'), t('outputTokens'), t('avgDurMs'), t('errRateCol'),
          ...levelKeys.map((level) => effortLabel(level, lang, t) + ' ' + t('calls'))]]
        for (const [key, agg] of Object.entries(stats.models ?? {})) {
          const byLevel = agg.byLevel !== null && agg.byLevel !== undefined && typeof agg.byLevel === 'object' && !Array.isArray(agg.byLevel) ? agg.byLevel : {}
          // CSV 内容跟随当前语言（规范 §4.1）：等级键用档名而非 wire id。
          rows.push([key, agg.calls, Object.entries(agg.efforts ?? {}).map(([k, v]) => effortLabel(k, lang, t) + '=' + v).join('|'),
            agg.reasoningTokens ?? 0, agg.reasoningChars ?? 0, agg.outputTokens ?? 0,
            agg.calls > 0 ? Math.round((agg.durationMs ?? 0) / agg.calls) : 0, agg.errRate ?? 0,
            ...levelKeys.map((level) => {
              const bucket = byLevel[level]
              if (bucket === null || bucket === undefined || typeof bucket !== 'object' || Array.isArray(bucket)) return 0
              return typeof bucket.calls === 'number' && Number.isFinite(bucket.calls) ? bucket.calls : 0
            })])
        }
        const csv = rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n')
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = 'reasoning-level-stats.csv'
        a.click()
        URL.revokeObjectURL(url)
      }

      if (statsFailed && stats === null) {
        return el(Card, { title: t('stats') }, el(EmptyState, { title: t('statsUnavailable') }))
      }
      if (stats === null) {
        return el(Card, { title: t('stats') }, el('div', { className: 'rl-loading' }, t('statsLoading')))
      }

      // 纯客户端派生（§5.3：不改请求）：只看异常过滤 + 列头排序（默认 calls 降序）。
      // 「只看异常」= 过滤掉 errors===0 且无建议的行（新服务端结构化 suggestionKind
      // 与旧服务端 suggestion 字符串都算「有建议」）。
      const allRows = Object.entries(stats.models ?? {})
      const hasSuggestion = (agg) => Boolean(agg.suggestion) || agg.suggestionKind !== undefined
      const filteredRows = onlyIssues === true
        ? allRows.filter(([, agg]) => (agg.errors ?? 0) !== 0 || hasSuggestion(agg))
        : allRows
      const direction = sortDir === 'asc' ? 1 : -1
      const modelRows = filteredRows.slice().sort(([ak, aa], [bk, ba]) => {
        const av = statsSortValue(sortKey, aa)
        const bv = statsSortValue(sortKey, ba)
        for (let i = 0; i < Math.max(av.length, bv.length); i++) {
          const diff = (av[i] ?? 0) - (bv[i] ?? 0)
          if (diff !== 0) return diff * direction
        }
        return ak < bk ? -1 : (ak > bk ? 1 : 0)
      })
      const toggleSort = (key) => {
        if (key === sortKey) { setSortDir(sortDir === 'asc' ? 'desc' : 'asc'); return }
        setSortKey(key)
        setSortDir('desc')
      }
      // 可排序列头 = button（键盘可达）+ th[aria-sort]（当前排序列标注方向）。
      const sortTh = (key, label) => el('th', {
        className: 'rl-th',
        scope: 'col',
        'aria-sort': sortKey === key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none',
      }, el('button', {
        type: 'button',
        className: 'rl-sort-btn',
        title: t('sortBy') + ': ' + label,
        onClick: () => toggleSort(key),
      }, label, sortKey === key ? (sortDir === 'asc' ? ' ↑' : ' ↓') : null))
      const blackEntries = Object.entries(stats.blacklist ?? {})
      const avgDuration = (agg) => (agg.calls > 0 && typeof agg.durationMs === 'number' ? fmtDuration(agg.durationMs / agg.calls) : '—')
      // 等级分布徽章：占比最高档高亮（primary），其余中性；桶键统一走 effortLabel
      //（R0-P2-4：`(默认)` 在 en 下必须显示 `(default)`，不能漏成中文）。
      const distChips = (efforts) => {
        const entries = Object.entries(efforts)
        const maxCount = entries.reduce((m, [, v]) => Math.max(m, v), 0)
        return el('div', { className: 'rl-chips' },
          entries.map(([k, v]) => el(LevelChip, { key: k, label: effortLabel(k, lang, t) + '×' + fmtNum(v), variant: v === maxCount ? 'primary' : 'neutral' })))
      }
      const levelChips = (list, variant) => el('div', { className: 'rl-chips' },
        (list ?? []).map((l) => el(LevelChip, { key: l, label: levelLabel(l, lang), variant })))
      /**
       * R0-P2-4（UX-002/FEAT-004「en 全量」）：建议列渲染。新服务端只下发结构化字段
       * （suggestionKind + suggestionParams），客户端按当前语言渲染；旧服务端只有
       * suggestion 字符串 → 原样展示（旧 wire 字段保留，只加不删）。未知 kind 不编造
       * 文案，退回旧 suggestion（仍无则 '—'）。
       */
      const suggestionText = (agg) => {
        const params = agg.suggestionParams !== null && agg.suggestionParams !== undefined
          && typeof agg.suggestionParams === 'object' && !Array.isArray(agg.suggestionParams) ? agg.suggestionParams : {}
        if (agg.suggestionKind === 'high-error-rate') {
          const rate = typeof params.errorRate === 'number' && Number.isFinite(params.errorRate)
            ? params.errorRate
            : (typeof agg.errRate === 'number' ? agg.errRate : 0)
          return t('errHigh', String(rate))
        }
        if (agg.suggestionKind === 'rejected-levels') {
          const rejected = asArray(params.rejected).map((level) => levelLabel(level, lang))
          // 空 rejected 属异常服务端数据：不渲染半截句子，退回旧字段/占位。
          if (rejected.length > 0) {
            const highest = typeof params.highest === 'string' && params.highest !== '' ? levelLabel(params.highest, lang) : undefined
            return t('rejectSug', rejected, highest)
          }
        }
        return typeof agg.suggestion === 'string' && agg.suggestion !== '' ? agg.suggestion : '—'
      }
      /**
       * 探测结果「不可用」列（2026-10-21 真实反馈后合并：原「实测拒绝」+「其他错误」
       * 两列在宿主面板里把 chip 压成竖排、把错误 JSON 糊满整行）。合并规则：
       *  · 红色 chips = 实测拒绝（语义明确：该档位不被模型/协议接受）；
       *  · 黄色 chips = 其他错误（原因不明：鉴权/网络/限流…）；
       *  · 每类原因只渲染一行（真实数据常见「7 档同一错误」），原因行按 code/message
       *    归因成人话，原始文本放 title 供排查；`blockedReasons` 缺席即「未知原因」，
       *    不编造分类。
       */
      const unavailableCell = (r) => {
        const rejected = asArray(r.rejected)
        const blocked = asArray(r.blocked)
        if (rejected.length === 0 && blocked.length === 0) {
          return r.error !== undefined ? r.error : '—'
        }
        const reasons = r.blockedReasons !== null && typeof r.blockedReasons === 'object' && !Array.isArray(r.blockedReasons) ? r.blockedReasons : {}
        const groups = []
        if (rejected.length > 0) groups.push(el('div', { key: '__rejected', className: 'rl-chips' },
          rejected.map((l) => el(LevelChip, { key: l, label: levelLabel(l, lang), variant: 'danger' }))))
        if (blocked.length > 0) groups.push(el('div', { key: '__blocked', className: 'rl-chips' },
          blocked.map((l) => el(LevelChip, { key: l, label: levelLabel(l, lang), variant: 'warning' }))))
        const seen = new Set()
        const lines = []
        for (const level of blocked) {
          const reason = reasons[level]
          const text = probeReasonText(t, reason)
          if (seen.has(text)) continue
          seen.add(text)
          const raw = reason !== null && typeof reason === 'object' && !Array.isArray(reason)
            ? [typeof reason.code === 'string' ? reason.code : '', typeof reason.message === 'string' ? reason.message : ''].filter((part) => part !== '').join(': ')
            : ''
          lines.push(el('div', { key: level, className: 'rl-cell-sub', title: raw !== '' ? raw : undefined }, text))
        }
        return el('div', null, groups, lines)
      }
      // 027-F3：空态文案区分「从未探测」（lastProbe 缺席/空 vs 已回显）
      const lastProbeEmpty = stats.lastProbe === undefined || stats.lastProbe === null
        || Object.keys(stats.lastProbe.models ?? {}).length === 0

      return el(Card, { title: t('stats') },
        el('div', { className: 'rl-subtitle' }, t('probeLabel')),
        el(Toolbar, { meta: t('probeFooter', String(probe.targets.length)) },
          el(Button, { variant: 'secondary', onClick: exportCsv }, t('export')),
          // FEAT-009：增量探测的逃生口——忽略已有结果、重新实测全部模型
          el(Button, {
            variant: 'secondary',
            size: 'sm',
            disabled: probe.probing || probe.targets.length === 0,
            title: t('probeAllForceHint'),
            onClick: probe.probeAllForce,
          }, t('probeAllForce'))),
        probe.targets.length === 0
          ? el('div', { className: 'rl-muted-block' }, t('probeEmpty'))
          : null,
        probe.results.length === 0 && probe.probing === false && lastProbeEmpty
          ? el('div', { className: 'rl-muted-block' }, t('neverProbed'))
          : null,
        probe.progress !== '' ? el('div', { className: 'rl-status' }, probe.progress) : null,
        probe.summary !== ''
          ? el('div', {
              className: 'rl-status rl-probe-summary ' + (probe.summaryOk ? 'rl-status-ok' : 'rl-status-bad'),
            }, probe.summary)
          : null,
        probe.results.length > 0
          ? el(Disclosure, {
              // 真机反馈（2026-10-21）：默认折叠——探测结果表一行就有多列 chips +
              // 结局，展开时把整页撑满；折叠后上方仍保留「探测完成/已载入」摘要行，
              // 需要细节时再展开。
              summary: t('probeResultsTitle') + ' · ' + t('probeFooter', String(probe.results.length)),
              className: 'rl-probe-disclosure',
            },
              el('div', { className: 'rl-table-wrap' },
                el('table', { className: 'rl-table rl-probe-table' },
                  el('thead', null, el('tr', null,
                    el('th', { className: 'rl-th rl-col-key', scope: 'col' }, t('probeColModel')),
                    el('th', { className: 'rl-th rl-col-levels', scope: 'col' }, t('probeColWorking')),
                    // 真实反馈（2026-10-21）：5 列表在宿主设置面板里放不下，被挤成
                    // 「每列 90px、chip 竖排、错误文本糊满一行」。把「实测拒绝」与
                    // 「其他错误」合成一列「不可用」——对用户而言两者都是「这档用不了」，
                    // 区分交给颜色（红=明确不支持 / 黄=失败原因不明）+ 一行原因。
                    el('th', { className: 'rl-th rl-col-unavailable', scope: 'col' }, t('probeColUnavailable')),
                    el('th', { className: 'rl-th rl-col-persisted', scope: 'col' }, t('probeColPersisted')),
                  )),
                  el('tbody', null, probe.results.map((r, i) => {
                    const persisted = persistedView(
                      t,
                      r.persisted,
                      typeof r.provider === 'string' ? r.provider : (typeof r.key === 'string' && r.key.indexOf('/') > 0 ? r.key.slice(0, r.key.indexOf('/')) : ''),
                      piAiProviders,
                    )
                    return el('tr', { key: i },
                      el('td', { className: 'rl-td rl-cell-key' },
                        r.key,
                        // FEAT-009：kept 行来自服务端计划（沿用上次固化结果，本轮未实测）
                        r.kept === true ? el('div', { className: 'rl-cell-sub' }, t('probeKeptTag')) : null),
                      el('td', { className: 'rl-td' }, (r.working ?? []).length > 0 ? levelChips(r.working, 'success') : '—'),
                      el('td', { className: 'rl-td rl-cell-error' }, unavailableCell(r)),
                      // 单元格只放短标签，完整语义挂 title（真机反馈：长句把每行撑成 8 行）
                      el('td', { className: 'rl-td rl-col-persisted', title: persisted.long }, persisted.short))
                  })),
                ),
              ),
              el('div', { className: 'rl-hint' }, t('probeNote')))
          : null,
        el('div', { className: 'rl-status' },
          t('since') + ' ' + fmtTime(stats.since) + ' ' + t('totalCalls') + ' ' + (stats.totalCalls ?? 0) + ' ' + t('callsSuffix')),
        blackEntries.length > 0
          ? el('div', { className: 'rl-status rl-status-warn' },
              t('blacklist') + blackEntries.map(([k, v]) => t('rejectEntry', k, v.join('/'))).join(t('semiSep')))
          : null,
        // 模型聚合表工具栏（FEAT-004 §3.6.1/§5.3）：暂停只停 2s 轮询（由页面 effect
        // 控制），不影响本组件渲染——「最近调用」表在暂停时照常显示。
        el(Toolbar, { meta: t('statsToolbarMeta') },
          el(Button, {
            variant: 'secondary',
            size: 'sm',
            'aria-pressed': paused,
            disabled: onTogglePause === undefined,
            onClick: () => { if (onTogglePause !== undefined) onTogglePause() },
          }, paused ? t('resumeRefresh') : t('pauseRefresh')),
          el(Button, {
            variant: 'secondary',
            size: 'sm',
            'aria-pressed': onlyIssues,
            onClick: () => setOnlyIssues(onlyIssues !== true),
          }, t('onlyIssues'))),
        el('div', { className: 'rl-table-wrap' },
          el('table', { className: 'rl-table rl-stats-table' },
            el('thead', null, el('tr', null,
              el('th', { className: 'rl-th rl-col-key', scope: 'col' }, t('model')),
              sortTh('calls', t('calls')),
              el('th', { className: 'rl-th rl-col-levels', scope: 'col' }, t('effortDist')),
              sortTh('think', t('think')),
              sortTh('output', t('output')),
              sortTh('avgDur', t('avgDur')),
            )),
            el('tbody', null, modelRows.length === 0
              ? [el('tr', { key: '__empty' }, el('td', { className: 'rl-td', colSpan: 6 }, onlyIssues === true ? t('noIssuesFound') : '—'))]
              : modelRows.map(([key, agg]) => {
                  const thinking = agg.reasoningTokens > 0
                    ? fmtNum(agg.reasoningTokens) + ' tok'
                    : (agg.reasoningChars > 0 ? '~' + fmtNum(agg.reasoningChars) + t('charsUnit') : '—')
                  // R0-P2-5（设计 §10.2）：rt 与 rc 都无数据时明确「该网关未回报
                  // reasoning tokens」（不是「无思考」）；rt=0/rc>0 仍用字符近似说明。
                  const thinkingTitle = agg.reasoningTokens > 0 ? undefined : (agg.reasoningChars > 0 ? t('thinkingApprox') : t('thinkingUnreported'))
                  // 紧凑显示 + 原始值 title：大数字（30926344 字）不要横向铺满单元格
                  const rawThinking = agg.reasoningTokens > 0 ? String(agg.reasoningTokens) : (agg.reasoningChars > 0 ? String(agg.reasoningChars) : undefined)
                  // 建议不再是独立列：它是「对某行的注解」而非指标，独立成列会把 8 列表
                  // 撑出面板（真实反馈：平均耗时右侧被裁掉）。改成模型名下的警示小字。
                  // 「错误率」也不再独立成列（2026-10-21 第二次真机反馈：统计表右端仍被
                  // 裁切）——真实数据里这一列几乎恒为 0/1%，为它留 70px 不值；改成
                  // 调用数旁的红色小标记，仅在有错时出现。
                  const errRate = typeof agg.errRate === 'number' ? agg.errRate : 0
                  return el('tr', { key },
                    el('td', { className: 'rl-td rl-cell-key' },
                      el('div', null, key),
                      hasSuggestion(agg) ? el('div', { className: 'rl-cell-sub rl-text-warn' }, suggestionText(agg)) : null),
                    el('td', { className: 'rl-td rl-col-num' },
                      fmtNum(agg.calls),
                      errRate > 0 ? el('span', { className: 'rl-err-badge', title: t('errRateCol') + ': ' + errRate }, ' ⚠' + errRate + '%') : null),
                    el('td', { className: 'rl-td' }, distChips(agg.efforts)),
                    el('td', { className: 'rl-td rl-col-num', title: rawThinking !== undefined && thinkingTitle === undefined ? rawThinking : thinkingTitle }, thinking),
                    el('td', { className: 'rl-td rl-col-num' }, fmtNum(agg.outputTokens)),
                    el('td', { className: 'rl-td rl-col-num' }, avgDuration(agg)),
                  )
                })),
          ),
        ),
        // FEAT-005（设计 §3.6.4）：等级对比视图（默认折叠；只消费 per-level 聚合）
        el(LevelCompare, { stats, t, lang }),
        el('div', { className: 'rl-subtitle' }, t('recentCalls')),
        el('div', { className: 'rl-table-wrap' },
          el('table', { className: 'rl-table rl-stats-table rl-recent-table' },
            el('thead', null, el('tr', null,
              el('th', { className: 'rl-th', scope: 'col' }, t('time')),
              el('th', { className: 'rl-th rl-col-key', scope: 'col' }, t('model')),
              el('th', { className: 'rl-th', scope: 'col' }, t('effort')),
              el('th', { className: 'rl-th rl-col-num', scope: 'col' }, t('think')),
              el('th', { className: 'rl-th rl-col-num', scope: 'col' }, t('output')),
              el('th', { className: 'rl-th rl-col-num', scope: 'col' }, t('duration')),
              el('th', { className: 'rl-th', scope: 'col' }, t('result')),
            )),
            el('tbody', null, (stats.recent ?? []).slice(0, RECENT_ROWS_LIMIT).map((r, i) => el('tr', { key: i },
              el('td', { className: 'rl-td rl-td-nowrap' }, fmtTime(r.t)),
              el('td', { className: 'rl-td rl-cell-key' }, r.provider + '/' + r.model),
              // 028-F3：(默认) 复合标注——入口无显式等级时如标注服务端推导出的将
              // 物化路由默认（defaulted），wire 实际携带该值（物化发生在插件 hook 后）
              el('td', { className: 'rl-td' }, r.effort === null
                ? (typeof r.defaulted === 'string' && r.defaulted !== '' ? t('defaultedTag', levelLabel(r.defaulted, lang)) : t('defaultTag'))
                : levelLabel(r.effort, lang)),
              el('td', { className: 'rl-td rl-col-num' }, r.rt !== null ? fmtNum(r.rt) + ' tok' : (r.rc !== null ? '~' + fmtNum(r.rc) + t('charsUnit') : '—')),
              el('td', { className: 'rl-td rl-col-num' }, r.ot === null ? '—' : fmtNum(r.ot)),
              el('td', { className: 'rl-td rl-col-num' }, r.duration === null ? '—' : fmtDuration(r.duration)),
              el('td', { className: 'rl-td' + (r.finish === 'error' ? ' rl-td-warn' : '') }, r.finish ?? '—'),
            ))),
          ),
        ),
      )
    }
    // ── UX-004：四视图 tabs + 模型中心工作台 ─────────────────────────────────
    /** 四视图 tabs（设计 §7）：button + role=tab + aria-selected，方向键移动焦点。 */
    function TabBar(props) {
      const { t, active, onChange } = props
      const labels = {
        models: t('tabModels'),
        defaults: t('tabDefaults'),
        observability: t('tabObservability'),
        diagnostics: t('tabDiagnostics'),
      }
      const focusTo = (event, index) => {
        event.preventDefault()
        const next = ((index % VIEW_TABS.length) + VIEW_TABS.length) % VIEW_TABS.length
        const id = VIEW_TABS[next]
        onChange(id)
        const target = event.currentTarget !== undefined && event.currentTarget !== null
          && event.currentTarget.parentNode !== undefined && event.currentTarget.parentNode !== null
          ? event.currentTarget.parentNode.children[next] : undefined
        if (target !== undefined && target !== null && typeof target.focus === 'function') target.focus()
      }
      return el('div', { className: 'rl-tabs', role: 'tablist', 'aria-label': t('tabsLabel') },
        VIEW_TABS.map((id, index) => el('button', {
          key: id,
          type: 'button',
          role: 'tab',
          id: 'rl-tab-' + id,
          'aria-selected': active === id,
          'aria-controls': 'rl-panel-' + id,
          tabIndex: active === id ? 0 : -1,
          'data-view': id,
          className: 'rl-tab' + (active === id ? ' rl-tab-active' : ''),
          onClick: () => { if (active !== id) onChange(id) },
          onKeyDown: (event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowDown') focusTo(event, index + 1)
            else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') focusTo(event, index - 1)
          },
        }, labels[id])))
    }

    function ParamHostChip(props) {
      const { t, param } = props
      const active = param.hostSupport === HOST_ACTIVE
      return el(LevelChip, {
        label: active ? t('hostActive') : t('hostReserved'),
        variant: active ? 'success' : 'warning',
        title: !active && param.reason !== undefined,
      })
    }

    function inputSourceText(t, source) {
      if (source === 'config') return t('inputSourceConfig')
      if (source === 'catalog') return t('inputSourceCatalog')
      if (source === 'default') return t('inputSourceDefault')
      return t('inputSourceUnknown')
    }
    function effortSourceText(t, source) {
      if (source === 'endpoint') return t('reasoningSourceEndpoint')
      if (source === 'catalog') return t('reasoningSourceCatalog')
      if (source === 'measured') return t('reasoningSourceMeasured')
      return t('reasoningSourceUnknown')
    }
    function paramSourceText(t, source) {
      if (source === 'model') return t('paramOverride')
      if (source === 'global') return t('paramSourceGlobal')
      return t('paramSourceHost')
    }
    function paramLabel(param, lang) {
      return bilingual(param.label, lang) || param.id
    }
    function inputSummary(t, input) {
      const list = Array.isArray(input) ? input : []
      const parts = [t('textLabel')]
      if (list.includes('image')) parts.push(t('imageLabel'))
      return parts.join(' + ')
    }
    /** 模型行内思考强度下拉：跟随全局 + 该模型已知支持的档位（不支持项禁用并注明）。 */
    function EffortSelect(props) {
      const { t, lang, row, value, onChange, disabled, dataAttr, onFollow } = props
      const current = typeof row.configuredEffort === 'string' ? row.configuredEffort : 'follow'
      const known = row.efforts.length > 0
      const levels = known ? row.efforts.slice() : LEVELS.slice()
      if (current !== 'follow' && LEVELS.includes(current) && !levels.includes(current)) levels.push(current)
      const globalLevel = isObject(value) && LEVELS.includes(value.level) ? value.level : 'high'
      const optionOf = (id, label, extraDisabled, extraLabel) => el('option', {
        key: id,
        value: id,
        disabled: extraDisabled === true,
      }, label + (extraLabel !== undefined ? extraLabel : ''))
      const options = [optionOf('follow', t('effortFollowGlobal', levelLabel(globalLevel, lang)))]
      for (const level of LEVELS) {
        if (!levels.includes(level)) {
          options.push(optionOf(level, levelLabel(level, lang), true, ' · ' + t('unsupportedLevel')))
        } else {
          options.push(optionOf(level, levelLabel(level, lang)))
        }
      }
      const selectProps = {
        value: current,
        disabled: disabled === true,
        className: 'rl-select',
        'aria-label': t('reasoningLevelShort') + ' · ' + row.key,
        onClick: (event) => {
          if (event !== null && event !== undefined && typeof event.stopPropagation === 'function') event.stopPropagation()
        },
        onChange: (event) => {
          const next = event.target.value
          if (next === 'follow') {
            if (typeof onFollow === 'function') onFollow()
            else if (typeof row.configuredEffort === 'string') onChange({ removeModelKeys: row.writeKeys })
            return
          }
          const models = isObject(value.models) ? value.models : {}
          const nextModels = { ...models }
          for (const key of row.writeKeys) nextModels[key] = next
          onChange({ models: nextModels })
        },
      }
      if (dataAttr !== undefined) selectProps[dataAttr] = row.key
      return el('select', selectProps, options)
    }

    /**
     * 数字参数输入（R2）：本地 draft，blur/Enter 才提交；输入法 composition 期间不提交。
     * 空值仅在已有 override 时提交 null（恢复跟随默认）；非法值只显示内联错误，绝不写设置。
     */
    function ParamNumberField(props) {
      const { t, param, committed, hasOverride, disabled, placeholder, ariaLabel, dataAttrs, onCommit } = props
      const [draft, setDraft] = useState(committed !== undefined ? String(committed) : '')
      const [focused, setFocused] = useState(false)
      const [error, setError] = useState(null)
      const composing = useRef(false)
      const sent = useRef({ value: committed, remove: false })
      const lastCommitted = useRef(committed)
      useEffect(() => {
        if (focused) return
        // 非法 draft 的错误必须在 blur 后保留；只有 committed 变化/合法态才同步。
        if (error !== null) return
        setDraft(committed !== undefined ? String(committed) : '')
        if (!Object.is(committed, lastCommitted.current)) {
          lastCommitted.current = committed
          sent.current = { value: committed, remove: false }
        }
      }, [committed, focused, error])
      const reset = () => {
        setDraft(committed !== undefined ? String(committed) : '')
        setError(null)
      }
      const commit = () => {
        if (composing.current) return
        const raw = draft.trim()
        if (raw === '') {
          setError(null)
          if (hasOverride !== true || sent.current.remove === true) return
          sent.current = { value: undefined, remove: true }
          onCommit(null)
          return
        }
        const num = Number(raw)
        if (!Number.isFinite(num)) {
          setError(t('paramInvalidNumber'))
          return
        }
        const min = typeof param.min === 'number' ? param.min : -Infinity
        const max = typeof param.max === 'number' ? param.max : Infinity
        if (num < min || num > max) {
          setError(t('paramInvalidRange', String(min), String(max)))
          return
        }
        const parsed = parseParamInput(param, raw)
        if (parsed === null || parsed.remove === true) {
          setError(t('paramInvalidNumber'))
          return
        }
        setError(null)
        if (parsed.value === committed || parsed.value === sent.current.value) return
        sent.current = { value: parsed.value, remove: false }
        onCommit(parsed)
      }
      const inputProps = {
        type: 'text',
        className: 'rl-input-num',
        inputMode: param.type === 'integer' ? 'numeric' : 'decimal',
        value: draft,
        placeholder,
        disabled: disabled === true,
        'aria-label': ariaLabel,
        'aria-invalid': error !== null,
        onFocus: () => setFocused(true),
        onBlur: () => { setFocused(false); commit() },
        onChange: (event) => {
          setDraft(event.target.value)
          if (error !== null) setError(null)
        },
        onKeyDown: (event) => {
          if (event.key === 'Enter') { event.preventDefault(); commit() }
          else if (event.key === 'Escape') { event.preventDefault(); reset() }
        },
        onCompositionStart: () => { composing.current = true },
        onCompositionEnd: () => { composing.current = false },
      }
      Object.assign(inputProps, dataAttrs)
      return el('div', { className: 'rl-param-field' },
        el('input', inputProps),
        error !== null ? el('div', { className: 'rl-field-error', role: 'alert', 'data-param-error': param.id }, error) : null)
    }

    /** 模型详情（宽屏右侧面板 / 窄屏展开行共用；无 hook，便于冒烟与既有测试直接渲染）。 */
    function ModelDetail(props) {
      const { t, lang, row, params, defaultsParams, onChange, busy, inline, onClose } = props
      const key = row.key
      const configuredParams = isObject(row.configuredParams) ? row.configuredParams : {}
      const globalLevelLabel = levelLabel(isObject(props.value) && LEVELS.includes(props.value.level) ? props.value.level : 'high', lang)
      const directoryInput = Array.isArray(row.directoryInput) && row.directoryInput.length > 0 ? row.directoryInput : ['text']
      const directoryText = inputSummary(t, directoryInput)
      const overrideParts = []
      if (row.configuredEffort !== undefined) overrideParts.push(t('badgeEffort', levelLabel(row.configuredEffort, lang)))
      if (row.configuredInput !== null) overrideParts.push(t('badgeImage', row.configuredInput.includes('image')))
      for (const [paramId, value] of Object.entries(configuredParams)) {
        const param = params.find((item) => item.id === paramId)
        overrideParts.push(t('badgeParam', param !== undefined ? paramLabel(param, lang) : paramId, formatParamValue(param, value)))
      }
      const kv = (label, value) => el('div', { className: 'rl-kv' },
        el('div', { className: 'rl-kv-label' }, label),
        el('div', { className: 'rl-kv-value' }, value))
      const paramRows = params.map((param) => {
        const hasOverride = Object.prototype.hasOwnProperty.call(configuredParams, param.id)
        const effective = effectiveParamValue(param, configuredParams, defaultsParams)
        const fallback = effectiveParamValue(param, null, defaultsParams)
        const fallbackText = fallback.value !== undefined ? formatParamValue(param, fallback.value) : t('unsetValue')
        const followLabel = fallback.source === 'global'
          ? t('paramFollowGlobalAction', fallbackText)
          : t('paramFollowHostAction')
        const invalidHint = param.reason !== undefined && param.hostSupport !== HOST_ACTIVE
          ? bilingual(param.reason, lang) : undefined
        const valueText = effective.value !== undefined ? formatParamValue(param, effective.value) : t('unsetValue')
        const effectiveText = t('paramEffective', valueText, paramSourceText(t, effective.source))
        const paramHint = param.hostSupport === HOST_ACTIVE
          ? effectiveText
          : (invalidHint !== undefined ? invalidHint : t('hostReservedHint')) + ' · ' + effectiveText
        return el('div', { className: 'rl-param-row', key: param.id },
          el('div', { className: 'rl-param-main' },
            el('div', { className: 'rl-param-label' }, t('paramControlLabel', paramLabel(param, lang)), el(ParamHostChip, { t, param })),
            el('div', { className: 'rl-field-hint', title: invalidHint }, paramHint)),
          el('div', { className: 'rl-param-controls' },
            el(ParamNumberField, {
              t,
              param,
              committed: hasOverride ? configuredParams[param.id] : undefined,
              hasOverride,
              disabled: busy === true,
              placeholder: fallbackText,
              ariaLabel: t('paramControlLabel', paramLabel(param, lang)),
              dataAttrs: { 'data-model-param': key, 'data-param': param.id },
              onCommit: (parsed) => {
                const nextBag = withParam(configuredParams, param.id, parsed === null ? { remove: true } : parsed)
                onChange({ modelParams: { keys: row.writeKeys, params: nextBag } })
              },
            }),
            el(Button, {
              variant: hasOverride ? 'secondary' : 'ghost',
              size: 'sm',
              disabled: busy === true || !hasOverride,
              'aria-pressed': hasOverride !== true,
              'data-param-follow': param.id,
              title: followLabel,
              onClick: () => {
                if (!hasOverride) return
                const nextBag = withParam(configuredParams, param.id, { remove: true })
                onChange({ modelParams: { keys: row.writeKeys, params: nextBag } })
              },
            }, followLabel)))
      })
      return el('section', {
        id: 'rl-detail-' + key,
        className: 'rl-detail' + (inline === true ? ' rl-detail-inline' : ''),
        'aria-label': t('modelDetail') + ' · ' + key,
      },
        el('div', { className: 'rl-detail-head' },
          el('div', null,
            el('h4', { className: 'rl-detail-title' }, row.name),
            el('div', { className: 'rl-model-id' }, key)),
          el('div', { className: 'rl-card-actions' },
            row.overridden ? el(LevelChip, { label: t('overrideSummary', overrideParts.length > 0 ? overrideParts : [t('overridden')]), variant: 'primary' }) : null,
            el(Button, {
              variant: 'ghost',
              size: 'sm',
              'data-detail-close': key,
              'aria-label': t('closeDetail'),
              onClick: () => { if (typeof onClose === 'function') onClose() },
            }, '✕'))),
        el('div', { className: 'rl-detail-grid' },
          kv(t('identity'), key),
          kv('kind', row.kind !== undefined ? row.kind : '—'),
          kv(t('contextWindow'), row.contextWindow !== undefined ? fmtNum(row.contextWindow) : '—'),
          kv(t('maxOutput'), row.maxTokens !== undefined ? fmtNum(row.maxTokens) : '—')),
        el('div', { className: 'rl-field' },
          el('div', { className: 'rl-field-label' }, t('reasoningLevelShort')),
          el(EffortSelect, {
            t, lang, row, value: isObject(props.value) ? props.value : {}, onChange, disabled: busy,
            dataAttr: 'data-detail-effort',
            onFollow: () => onChange({ removeModelEffortKeys: row.writeKeys }),
          }),
          el('div', { className: 'rl-field-hint' },
            t('sourceEffective',
              row.configuredEffort !== undefined ? t('custom') : t('followGlobal'),
              row.configuredEffort !== undefined ? levelLabel(row.configuredEffort, lang) : globalLevelLabel),
            row.efforts.length === 0 ? ' · ' + t('capabilityUnknown') : '',
            row.defaultEffort !== undefined ? ' · ' + t('defaultLevel', levelLabel(row.defaultEffort, lang)) : '')),
        el('div', { className: 'rl-field' },
          el('div', { className: 'rl-field-label' }, t('multimodal')),
          el('select', {
            className: 'rl-select',
            value: row.configuredInput === null ? 'follow' : (row.configuredInput.includes('image') ? 'image' : 'text'),
            'aria-label': t('multimodal'),
            'data-detail-image': key,
            disabled: busy === true,
            onChange: (event) => {
              const next = event.target.value
              if (next === 'follow') {
                onChange({ removeModelInputKeys: row.writeKeys })
                return
              }
              const nextInputs = {}
              for (const routeKey of row.writeKeys) nextInputs[routeKey] = next === 'image' ? ['text', 'image'] : ['text']
              onChange({ modelInput: nextInputs })
            },
          }, [
            el('option', { key: 'follow', value: 'follow' }, t('inputFollowCatalog', directoryText)),
            el('option', { key: 'text', value: 'text' }, t('inputCustomText')),
            el('option', { key: 'image', value: 'image' }, t('inputCustomImage')),
          ]),
          el('div', { className: 'rl-field-hint' },
            t('sourceEffective',
              row.configuredInput === null ? t('inputFollowCatalog', directoryText) : t('custom'),
              inputSummary(t, row.effectiveInput)))),
        el('div', { className: 'rl-field' },
          el('div', { className: 'rl-field-label' }, t('paramsTitle')),
          el('div', { className: 'rl-field-hint' }, t('defaultParamsHint')),
          paramRows),
        el('div', { className: 'rl-pills' },
          el(Button, {
            variant: 'danger',
            size: 'sm',
            disabled: busy === true || !row.overridden,
            'data-reset-model': key,
            onClick: () => onChange({ resetModelKeys: row.writeKeys }),
          }, t('resetModel')),
          el('span', { className: 'rl-muted' }, t('resetModelHint'))))
    }

    /**
     * 模型视图（设计 §7）：按模型提供商分组 + 搜索/模型提供商筛选/仅显示自定义；
     * 行只读「配置来源」摘要；点击行打开详情（宽屏右侧 / 窄屏展开行）。
     */
    function ModelWorkbench(props) {
      const { t, lang, view, modelsFeed, catalog, stats, params, modalities, defaultsParams, onChange, busy } = props
      const narrowProp = props.narrow === true
      const [query, setQuery] = useState('')
      const [providerFilter, setProviderFilter] = useState('all')
      const [onlyOverridden, setOnlyOverridden] = useState(false)
      const [selected, setSelected] = useState(null)
      const [customNotice, setCustomNotice] = useState(null)
      useEffect(() => { if (busy === true) setCustomNotice(null) }, [busy])
      // 真实设置页是 modal（内容宽约 559px）而视口可达 1440px——布局必须按**容器宽度**
      // 判定，不能只看 viewport（否则右侧 300px 详情列把列表挤到约 200px）。
      const rootRef = useRef(null)
      const [compact, setCompact] = useState(false)
      useEffect(() => {
        const win = typeof window !== 'undefined' && window !== null ? window : undefined
        const node = rootRef.current
        const apply = (width) => { if (typeof width === 'number' && width > 0) setCompact(width < WORKBENCH_COMPACT_WIDTH) }
        if (node !== null && node !== undefined && typeof node.getBoundingClientRect === 'function') apply(node.getBoundingClientRect().width)
        else if (win !== undefined && typeof win.innerWidth === 'number') apply(win.innerWidth)
        const RO = typeof ResizeObserver === 'function' ? ResizeObserver : (win !== undefined ? win.ResizeObserver : undefined)
        if (node !== null && node !== undefined && typeof RO === 'function') {
          const observer = new RO(() => { if (typeof node.getBoundingClientRect === 'function') apply(node.getBoundingClientRect().width) })
          observer.observe(node)
          return () => observer.disconnect()
        }
        return undefined
      }, [])
      useEffect(() => {
        if (selected === null) return undefined
        if (typeof document === 'undefined' || document === null || typeof document.addEventListener !== 'function') return undefined
        const onKey = (event) => { if (event !== null && event !== undefined && event.key === 'Escape') setSelected(null) }
        document.addEventListener('keydown', onKey)
        return () => { if (typeof document.removeEventListener === 'function') document.removeEventListener('keydown', onKey) }
      }, [selected])
      const effectiveNarrow = narrowProp || compact === true || props.compact === true
      const value = view !== null && view !== undefined && isObject(view.value) ? view.value : {}
      const feed = modelsFeed !== null && modelsFeed !== undefined && modelsFeed.state === 'ok' ? modelsFeed.data : null
      const rows = buildModelRows({ feed, catalog, value, stats })
      const providers = []
      for (const row of rows) if (!providers.includes(row.provider)) providers.push(row.provider)
      const lowered = query.trim().toLowerCase()
      const filtered = rows.filter((row) => {
        if (providerFilter !== 'all' && row.provider !== providerFilter) return false
        if (onlyOverridden === true && row.overridden !== true) return false
        if (lowered === '') return true
        return row.key.toLowerCase().includes(lowered) || row.name.toLowerCase().includes(lowered)
      })
      const groups = []
      for (const row of filtered) {
        let group = groups.find((entry) => entry.provider === row.provider)
        if (group === undefined) { group = { provider: row.provider, rows: [] }; groups.push(group) }
        group.rows.push(row)
      }
      const selectedRow = selected !== null ? rows.find((row) => row.key === selected) : undefined
      const closeDetail = () => { setSelected(null); setCustomNotice(null) }
      const toggleSelected = (key) => { setCustomNotice(null); setSelected((previous) => (previous === key ? null : key)) }
      const renderRow = (row) => {
        const open = selected === row.key
        const customParts = []
        if (row.configuredEffort !== undefined) customParts.push(t('badgeEffort', levelLabel(row.configuredEffort, lang)))
        if (row.configuredInput !== null) customParts.push(t('badgeImage', row.configuredInput.includes('image')))
        for (const [paramId, paramValue] of Object.entries(isObject(row.configuredParams) ? row.configuredParams : {})) {
          const param = params.find((item) => item.id === paramId)
          customParts.push(t('badgeParam', param !== undefined ? paramLabel(param, lang) : paramId, formatParamValue(param, paramValue)))
        }
        const defaultParamParts = []
        for (const param of params) {
          if (Object.prototype.hasOwnProperty.call(isObject(defaultsParams) ? defaultsParams : {}, param.id)) {
            defaultParamParts.push(paramLabel(param, lang) + ' ' + formatParamValue(param, defaultsParams[param.id]))
          }
        }
        const globalLevel = levelLabel(isObject(value) && LEVELS.includes(value.level) ? value.level : 'high', lang)
        const summary = row.overridden
          ? t('rowCustomSummary', customParts.length > 0 ? customParts : [t('overridden')])
          : t('rowFollowSummary', globalLevel, inputSummary(t, row.effectiveInput), defaultParamParts.join(' · '))
        return el('div', {
          key: row.key,
          className: 'rl-model-row' + (open ? ' rl-model-row-active' : ''),
          'data-model-key': row.key,
          'data-model-write-keys': row.writeKeys.join(','),
          onClick: (event) => {
            if (event !== null && event !== undefined && typeof event.stopPropagation === 'function') event.stopPropagation()
            toggleSelected(row.key)
          },
        },
          el('div', { className: 'rl-model-ident' },
            el('button', {
              type: 'button',
              className: 'rl-model-open',
              'aria-expanded': open,
              'aria-controls': 'rl-detail-' + row.key,
              'aria-label': t('openModelDetail') + ' · ' + row.key,
              'data-model-open': row.key,
              onClick: (event) => {
                if (event !== null && event !== undefined && typeof event.stopPropagation === 'function') event.stopPropagation()
                toggleSelected(row.key)
              },
            },
              el('span', { className: 'rl-model-name' }, row.name),
              el('span', { className: 'rl-model-id' }, row.key))),
          el('div', { className: 'rl-model-cell rl-model-source' },
            el('select', {
              className: 'rl-select',
              value: row.overridden ? 'custom' : 'follow',
              'aria-label': t('modelSource') + ' · ' + row.key,
              'data-model-source': row.key,
              disabled: busy === true,
              onClick: (event) => {
                if (event !== null && event !== undefined && typeof event.stopPropagation === 'function') event.stopPropagation()
              },
              onChange: (event) => {
                if (event.target.value === 'follow') {
                  setCustomNotice(null)
                  onChange({ resetModelKeys: row.writeKeys })
                } else {
                  setCustomNotice(row.overridden ? null : row.key)
                }
              },
            }, [
              el('option', { key: 'follow', value: 'follow' }, t('followGlobal')),
              el('option', { key: 'custom', value: 'custom' }, t('custom')),
            ]),
            customNotice === row.key ? el('div', { className: 'rl-field-hint' }, t('customSourceHint')) : null),
          el('div', { className: 'rl-model-summary', 'data-model-summary': row.key, title: summary }, summary))
      }
      const singleColumn = effectiveNarrow === true || selectedRow === undefined
      return el('div', {
        ref: rootRef,
        className: 'rl-workbench' + (singleColumn ? ' rl-workbench-single' : '') + (effectiveNarrow ? ' rl-workbench-narrow' : ''),
      },
        el('div', { className: 'rl-workbench-list' },
          modelsFeed !== null && modelsFeed !== undefined && modelsFeed.state === 'fallback'
            ? el('div', { className: 'rl-status rl-status-warn' }, t('fallbackNotice'))
            : null,
          el(Toolbar, { meta: t('modelCountSummary', String(filtered.length), String(rows.length)) },
            el('div', { className: 'rl-search-wrap rl-search-grow' },
              el(SearchField, {
                value: query,
                onChange: (next) => { setQuery(next); setCustomNotice(null) },
                placeholder: t('searchModels'),
                label: t('searchModels'),
              })),
            el('select', {
              className: 'rl-select',
              value: providerFilter,
              'aria-label': t('filterProvider'),
              'data-provider-filter': '1',
              onChange: (event) => { setProviderFilter(event.target.value); setCustomNotice(null) },
            }, [el('option', { key: '__all', value: 'all' }, t('filterAll'))].concat(
              providers.map((provider) => el('option', { key: provider, value: provider }, provider)))),
            el(Button, {
              variant: 'secondary',
              size: 'sm',
              'aria-pressed': onlyOverridden,
              'data-only-overridden': '1',
              onClick: () => { setOnlyOverridden(onlyOverridden !== true); setCustomNotice(null) },
            }, t('onlyOverridden'))),
          rows.length === 0
            ? (modelsFeed === null && catalog === null
                ? el('div', { className: 'rl-loading' }, t('loading'))
                : el(EmptyState, { title: t('modelsEmpty'), hint: t('modelsEmptyHint') }))
            : (filtered.length === 0
                ? el(EmptyState, { title: t('noModelsMatch'), hint: t('searchEmpty') })
                : null),
          groups.map((group) => {
            const nodes = [el('div', { key: '__head', className: 'rl-provider-head' },
              el('span', null, group.provider),
              el('span', { className: 'rl-provider-count' }, t('providerModelCount', String(group.rows.length))))]
            for (const row of group.rows) {
              nodes.push(renderRow(row))
              if (effectiveNarrow === true && selected === row.key) {
                nodes.push(el(ModelDetail, {
                  key: 'detail-' + row.key,
                  t, lang, row, params, modalities, defaultsParams,
                  onChange, busy, inline: true, onClose: closeDetail, value,
                }))
              }
            }
            return el('div', { key: group.provider, className: 'rl-provider', 'data-provider': group.provider }, nodes)
          })),
        effectiveNarrow !== true && selectedRow !== undefined
          ? el('aside', { className: 'rl-workbench-detail', 'aria-label': t('modelDetail') },
              el(ModelDetail, {
                t, lang, row: selectedRow, params, modalities, defaultsParams,
                onChange, busy, onClose: closeDetail, value,
              }))
          : null)
    }

    /** 采样预设 chips（精确/均衡/创意 + 自定义状态）+ 全局默认参数控件。 */
    function PresetsPanel(props) {
      const { t, lang, params, defaultsParams, preset, onChange, busy } = props
      const activePreset = typeof preset === 'string' ? preset : (Object.keys(defaultsParams).length > 0 ? 'custom' : undefined)
      const customHint = t('presetCustomHint')
      return el('div', null,
        el('div', { className: 'rl-preset-row', role: 'group', 'aria-label': t('presetsTitle') },
          PRESET_ORDER.map((id) => {
            const def = PARAM_PRESETS[id]
            return el('button', {
              key: id,
              type: 'button',
              className: 'rl-preset' + (activePreset === id ? ' rl-preset-active' : ''),
              'aria-pressed': activePreset === id,
              'data-preset': id,
              disabled: busy === true,
              onClick: () => onChange({ defaultsParams: { preset: id, params: { ...def.params } } }),
            }, t(def.labelKey))
          }),
          el('span', {
            className: 'rl-preset rl-preset-custom' + (activePreset === 'custom' ? ' rl-preset-active' : ''),
            title: customHint,
          }, t('presetCustom'))),
        el('div', { className: 'rl-field-hint' }, t('presetHint')),
        el('div', { className: 'rl-subtitle' }, t('defaultsParamsTitle')),
        el('div', null, params.map((param) => {
          const hasOverride = Object.prototype.hasOwnProperty.call(defaultsParams, param.id)
          return el('div', { className: 'rl-param-row', key: param.id },
            el('div', { className: 'rl-param-main' },
              el('div', { className: 'rl-param-label' }, t('paramControlLabel', paramLabel(param, lang)), el(ParamHostChip, { t, param })),
              el('div', { className: 'rl-field-hint' },
                param.hostSupport === HOST_ACTIVE
                  ? t('paramEffective', hasOverride ? formatParamValue(param, defaultsParams[param.id]) : t('unsetValue'), hasOverride ? t('paramSourceGlobal') : t('paramSourceHost'))
                  : (bilingual(param.reason, lang) || t('hostReservedHint')))),
            el('div', { className: 'rl-param-controls' },
              el(ParamNumberField, {
                t,
                param,
                committed: hasOverride ? defaultsParams[param.id] : undefined,
                hasOverride,
                disabled: busy === true,
                placeholder: t('defaultParams'),
                ariaLabel: t('paramControlLabel', paramLabel(param, lang)),
                dataAttrs: { 'data-default-param': param.id },
                onCommit: (parsed) => {
                  const nextBag = withParam(defaultsParams, param.id, parsed === null ? { remove: true } : parsed)
                  onChange({ defaultsParams: { preset: 'custom', params: nextBag } })
                },
              }),
              el(Button, {
                variant: hasOverride ? 'secondary' : 'ghost',
                size: 'sm',
                disabled: busy === true || !hasOverride,
                'data-default-param-clear': param.id,
                'aria-pressed': hasOverride !== true,
                onClick: () => {
                  if (!hasOverride) return
                  const nextBag = withParam(defaultsParams, param.id, { remove: true })
                  onChange({ defaultsParams: { preset: 'custom', params: nextBag } })
                },
              }, t('paramClear'))))
        })),
        el('div', { className: 'rl-field-hint' }, t('defaultParamsHint')))
    }

    /** 默认与预设视图：全局思考默认（原全局卡）+ 预设 + 辅助调用 + 优先级说明。 */
    function DefaultsPanel(props) {
      const { t, lang, view, enabled, level, summary, appliedText, mismatched, impact, catalog, busy, onChange, params, defaultsParams, preset } = props
      const value = view !== null && view !== undefined && isObject(view.value) ? view.value : {}
      return el('div', { className: 'rl-cards' },
        el(Card, { title: t('globalSettings') + ' · ' + t('defaultsThinkingTitle') },
          el(Switch, {
            checked: enabled,
            disabled: busy,
            onChange: (next) => onChange({ enabled: next }),
            label: t('enable'),
            hint: enabled ? t('switchOnHint') : t('switchOffHint'),
          }),
          el('div', { className: 'rl-field' },
            el('div', { className: 'rl-field-label' }, t('level')),
            el(SegmentedControl, {
              t, lang, value: level,
              disabled: busy || !enabled,
              onChange: (next) => onChange({ level: next }),
              warnLevel: impact.noKnownSupport ? level : undefined,
            }),
            catalog === null
              ? el('div', { className: 'rl-muted-block' }, t('loading'))
              : el(ImpactPreview, { t, lang, level, impact }),
            level === 'off' ? el('div', { className: 'rl-hint' }, t('offBillingNote')) : null),
          el(Switch, {
            checked: value.syncDefaultAgent === true,
            disabled: busy || !enabled,
            onChange: (next) => onChange({ syncDefaultAgent: next }),
            label: t('syncAgent'),
            hint: t('syncAgentHint'),
          }),
          el('div', { className: 'rl-applied' + (mismatched ? ' rl-applied-warn' : '') }, appliedText)),
        el(Card, { title: t('defaultsParamsTitle') },
          el(PresetsPanel, { t, lang, params, defaultsParams, preset, onChange, busy })),
        el(Card, { title: t('purposeLevels') },
          el(PurposeDefaults, { view, onChange, t })),
        el(Card, { title: t('defaultsPriority') },
          el('div', { className: 'rl-hint' }, t('priority')),
          el('div', { className: 'rl-hint' }, t('defaultParamsHint')),
          el(Disclosure, { summary: t('prioritySummary') },
            el('div', { className: 'rl-hint' }, t('modelCapNote'), t('pageHintMain'), t('pageHintRoute')))))
    }

    /** 诊断视图（设计 §7）：契约健康 / agentSelection / 扩展注册表 / 探测与固化 / 端点状态。 */
    function DiagnosticsPanel(props) {
      const { t, lang, stats, statsFailed, modelsFeed, params, modalities, probe, clientRows } = props
      // MAINT-049 R3：诊断页的探测按钮与页头同一条不可用原因（title 可读）。
      const probeTitle = typeof probe.blockedReason === 'string' && probe.blockedReason !== ''
        ? t('probeAllHint') + ' ' + probe.blockedReason
        : t('probeAllHint')
      const health = modelsFeed !== null && modelsFeed !== undefined && modelsFeed.state === 'ok'
        && modelsFeed.data !== null && isObject(modelsFeed.data.contractHealth)
        ? modelsFeed.data.contractHealth
        : (stats !== null && isObject(stats.contractHealth) ? stats.contractHealth : undefined)
      const missing = health !== undefined && Array.isArray(health.missing) ? health.missing : []
      const agent = isObject(health) && isObject(health.agentSelection)
        ? health.agentSelection
        : (stats !== null && isObject(stats.contractHealth) && isObject(stats.contractHealth.agentSelection)
            ? stats.contractHealth.agentSelection : undefined)
      const lastProbe = stats !== null && isObject(stats.lastProbe) ? stats.lastProbe : undefined
      const lastProbeModels = lastProbe !== undefined && isObject(lastProbe.models) ? Object.keys(lastProbe.models).length : 0
      // FEAT-010 切片 B：能力矩阵 = 宿主上报（host-service/host-event/loader-seam）
      // + 客户端自报（client-remote）。宿主字段从 stats.contractHealth 读取：
      // models feed 的 contractHealth 形状被端点契约锁定为 {ok,missing}，故两处
      // 都看（feed 优先，stats 兜底），不改变既有 health 选择语义。
      const hostCapabilities = isObject(health) && isObject(health.hostCapabilities)
        ? health.hostCapabilities
        : (stats !== null && isObject(stats.contractHealth) && isObject(stats.contractHealth.hostCapabilities)
            ? stats.contractHealth.hostCapabilities : undefined)
      const hostCapabilityRows = isObject(hostCapabilities) && Array.isArray(hostCapabilities.rows) ? hostCapabilities.rows : []
      const capabilityRows = hostCapabilityRows.concat(Array.isArray(clientRows) ? clientRows : [])
      const capabilitySummary = capabilitySummaryOf(capabilityRows)
      // F5：宿主无矩阵时按 stats 生命周期区分文案——加载中 ≠ stats 失败 ≠ 旧宿主。
      // 只有 stats 成功且确无字段才是「旧宿主未上报」；statsFailed 不得被误报成代际问题。
      // F5 残余（R2）：字段存在但 rows 为空 = 投影 fail-soft 降级后的空矩阵，既不是
      // 旧宿主，也不能当「无数据」留白——单独给出「投影降级」文案。
      const statsReady = stats !== null && stats !== undefined && typeof stats === 'object'
      const hostMatrixReported = hostCapabilities !== undefined
      const capabilityMessage = hostCapabilityRows.length > 0
        ? null
        : (!statsReady && statsFailed !== true
            ? t('capabilityMatrixLoading')
            : (statsFailed === true
                ? t('capabilityMatrixUnavailable')
                : (hostMatrixReported ? t('capabilityMatrixEmpty') : t('capabilityMatrixMissing'))))
      const registrySource = modelsFeed !== null && modelsFeed !== undefined && modelsFeed.state === 'ok' ? 'endpoint' : 'fallback'
      const endpointState = modelsFeed === null || modelsFeed === undefined ? 'loading'
        : (modelsFeed.state === 'ok' ? 'ok' : 'fallback')
      const endpointValue = endpointState === 'ok' ? t('endpointAvailable')
        : (endpointState === 'loading' ? t('loading') : t('endpointUnavailable'))
      const statusOf = (ok) => (ok ? t('endpointAvailable') : t('endpointUnavailable'))
      return el('div', { className: 'rl-panel' },
        el('div', { className: 'rl-cards' },
          el(Card, { title: t('contractHealth') },
            health === undefined
              ? el('div', { className: 'rl-muted-block' }, t('contractUnknown'))
              : el('div', null,
                  el('div', { className: 'rl-status ' + (health.ok === false ? 'rl-status-bad' : 'rl-status-ok') },
                    health.ok === false ? t('contractDegraded') : t('contractOk')),
                  health.ok === false
                    ? el('div', { className: 'rl-hint' }, t('contractMissing') + missing.join(', '))
                    : null,
                  typeof health.checkedAt === 'number' ? el('div', { className: 'rl-muted' }, t('contractCheckedAt', fmtTime(health.checkedAt))) : null)),
          el(Card, { title: t('agentSelection') },
            agent === undefined
              ? el('div', { className: 'rl-muted-block' }, t('agentSelectionUnknown'))
              : el('div', null,
                  el('div', { className: 'rl-status' }, t('agentSelectionMode', typeof agent.mode === 'string' ? agent.mode : t('agentSelectionUnknown'))),
                  typeof agent.lastTarget === 'string' && agent.lastTarget !== ''
                    ? el('div', { className: 'rl-muted' }, t('agentSelectionTarget', agent.lastTarget)) : null,
                  typeof agent.lastError === 'string' && agent.lastError !== ''
                    ? el('div', { className: 'rl-status rl-status-warn' }, t('agentSelectionError', agent.lastError)) : null,
                  el('div', { className: 'rl-hint' }, t('agentSelectionHint'))))),
        el(Card, { title: t('capabilityMatrix') },
          capabilityMessage !== null
            ? el('div', { className: 'rl-muted-block' }, capabilityMessage)
            : null,
          capabilityRows.length > 0
            ? el('div', null,
                el('div', { className: 'rl-table-wrap' },
                  el('table', { className: 'rl-table rl-capability-table' },
                    el('thead', null, el('tr', null,
                      el('th', { className: 'rl-th', scope: 'col' }, t('capabilityColCapability')),
                      el('th', { className: 'rl-th', scope: 'col' }, t('capabilityColPlane')),
                      el('th', { className: 'rl-th', scope: 'col' }, t('capabilityColLevel')),
                      el('th', { className: 'rl-th', scope: 'col' }, t('capabilityColPresence')),
                      el('th', { className: 'rl-th', scope: 'col' }, t('capabilityColDetail')))),
                    el('tbody', null, capabilityRows.map((row, index) => {
                      const capability = isObject(row) ? row : {}
                      const detected = typeof capability.detected === 'string' ? capability.detected : 'unknown'
                      const rowClass = detected === 'absent'
                        ? 'rl-status-bad'
                        : (detected === 'unknown' ? 'rl-capability-unknown' : '')
                      return el('tr', {
                        key: (typeof capability.id === 'string' && capability.id !== '' ? capability.id : 'capability') + '-' + index,
                        className: rowClass,
                      },
                        el('td', { className: 'rl-td' }, typeof capability.title === 'string' && capability.title !== '' ? capability.title : String(capability.id ?? '—')),
                        el('td', { className: 'rl-td' }, typeof capability.plane === 'string' ? capability.plane : '—'),
                        el('td', { className: 'rl-td' }, capability.level === 'required' ? t('capabilityRequired') : (capability.level === 'optional' ? t('capabilityOptional') : '—')),
                        el('td', { className: 'rl-td rl-td-nowrap' }, capabilityDetectedLabel(t, detected)),
                        el('td', { className: 'rl-td rl-cell-error' }, typeof capability.detail === 'string' && capability.detail !== '' ? capability.detail : (typeof capability.degrade === 'string' ? capability.degrade : '—')))
                    })))),
                el('div', { className: 'rl-hint' },
                  t('capabilityMatrixSummary', String(capabilitySummary.present), String(capabilitySummary.absent), String(capabilitySummary.unknown))))
            : null),
        el(Card, { title: t('endpointStatus') },
          el('div', { className: 'rl-endpoint-line' },
            el('span', null, t('endpointModels') + ': ' + endpointValue),
            endpointState === 'fallback' ? el(LevelChip, { label: t('endpointFallback'), variant: 'warning' }) : null,
            el('span', null, t('endpointStats') + ': ' + statusOf(stats !== null && statsFailed !== true)),
            el('span', null, t('endpointProbe') + ': ' + statusOf(stats !== null))),
          modelsFeed !== null && modelsFeed !== undefined && modelsFeed.state === 'fallback'
            ? el('div', { className: 'rl-hint' }, t('fallbackNotice')) : null),
        el(Card, { title: t('registryTitle') },
          el('div', { className: 'rl-field-hint' },
            registrySource === 'endpoint' ? t('registrySourceEndpoint') : t('registrySourceFallback')),
          el('div', { className: 'rl-subtitle' }, t('registryParams')),
          el('div', { className: 'rl-table-wrap' },
            el('table', { className: 'rl-table rl-registry-table' },
              el('thead', null, el('tr', null,
                el('th', { className: 'rl-th', scope: 'col' }, t('registryColId')),
                el('th', { className: 'rl-th', scope: 'col' }, t('registryColLabel')),
                el('th', { className: 'rl-th', scope: 'col' }, t('registryColStatus')),
                el('th', { className: 'rl-th', scope: 'col' }, t('registryColReason')))),
              el('tbody', null, params.map((param) => el('tr', { key: param.id },
                el('td', { className: 'rl-td' }, param.id),
                el('td', { className: 'rl-td' }, paramLabel(param, lang)),
                el('td', { className: 'rl-td' },
                  el(LevelChip, {
                    label: param.hostSupport === HOST_ACTIVE ? t('hostActive') : t('hostReserved'),
                    variant: param.hostSupport === HOST_ACTIVE ? 'success' : 'warning',
                  })),
                el('td', { className: 'rl-td rl-cell-error' },
                  param.hostSupport === HOST_ACTIVE
                    ? (bilingual(param.hint, lang) || '—')
                    : (bilingual(param.reason, lang) || t('hostReservedHint')))))))),
          el('div', { className: 'rl-subtitle' }, t('registryModalities')),
          el('div', { className: 'rl-table-wrap' },
            el('table', { className: 'rl-table rl-registry-table' },
              el('thead', null, el('tr', null,
                el('th', { className: 'rl-th', scope: 'col' }, t('registryColId')),
                el('th', { className: 'rl-th', scope: 'col' }, t('registryColLabel')),
                el('th', { className: 'rl-th', scope: 'col' }, t('registryColRequired')))),
              el('tbody', null, modalities.map((item) => el('tr', { key: item.id },
                el('td', { className: 'rl-td' }, item.id),
                el('td', { className: 'rl-td' }, bilingual(item.label, lang) || item.id),
                el('td', { className: 'rl-td' }, item.required === true ? '✓' : '—'))))))),
        el(Card, { title: t('probeState') },
          el('div', { className: 'rl-status' }, t('probeStateTargets', String(probe.targets.length))),
          el('div', { className: 'rl-muted' },
            lastProbe !== undefined && typeof lastProbe.t === 'number'
              ? t('probeStateLast', fmtTime(lastProbe.t))
              : t('probeStateNever')),
          lastProbeModels > 0 ? el('div', { className: 'rl-muted' }, t('probeStatePersisted', String(lastProbeModels))) : null,
          el('div', { className: 'rl-field-row' },
            el(Button, {
              variant: 'secondary',
              size: 'sm',
              disabled: probe.probing || probe.targets.length === 0,
              title: probeTitle,
              onClick: probe.probeAll,
            }, probe.probing ? t('testing') : t('probeAll'))),
          el(Disclosure, { summary: t('probeNoteSummary') },
            el('div', { className: 'rl-hint' }, t('probeNote'), t('testingNote')))))
    }


    /** 目录声明 → 支持集合（无实测数据时用于 ✓ 与来源标注）。 */
    function declaredLevels(entry) {
      return asArray(entry !== null && entry !== undefined ? entry.efforts : null).filter((item) => LEVELS.includes(item))
    }
    /**
     * 单模型 × 7 档支持矩阵行。优先级与 computeImpact 一致
     * （probeEfforts 实测固化 > lastProbe working/rejected > 目录 efforts），但
     * ✗ 只标「实测拒绝」：某档未出现在实测可用集合里并不等于实测拒绝（可能被
     * blocked 或未测），无证据的档位一律 ?——开发原则 1（不编造）。
     */
    function supportMatrixRow(entry, probeEfforts, lastProbeModels) {
      const efforts = probeEfforts !== null && typeof probeEfforts === 'object' && !Array.isArray(probeEfforts) ? probeEfforts : {}
      const measured = measuredLevels(efforts[entry.key])
      const probedEntry = lastProbeModels[entry.key]
      const probedObject = probedEntry !== null && probedEntry !== undefined && typeof probedEntry === 'object' && !Array.isArray(probedEntry)
      const working = asArray(probedObject ? probedEntry.working : null).filter((item) => LEVELS.includes(item))
      const rejected = asArray(probedObject ? probedEntry.rejected : null).filter((item) => LEVELS.includes(item))
      const measuredWorking = measured !== null && measured.length > 0 ? measured : (working.length > 0 ? working : null)
      const measuredRejected = rejected.length > 0 ? rejected : null
      const declared = declaredLevels(entry)
      const cells = LEVELS.map((level) => {
        if (measuredWorking !== null && measuredWorking.includes(level)) return { level, state: 'yes', source: 'measured' }
        if (measuredRejected !== null && measuredRejected.includes(level)) return { level, state: 'no', source: 'measured' }
        if (measuredWorking !== null || measuredRejected !== null) return { level, state: 'unknown', source: 'unknown' }
        if (declared.includes(level)) return { level, state: 'yes', source: 'catalog' }
        return { level, state: 'unknown', source: 'unknown' }
      })
      return {
        key: entry.key,
        label: typeof entry.label === 'string' ? entry.label : entry.key,
        probed: measuredWorking !== null || measuredRejected !== null,
        supportCount: cells.filter((cell) => cell.state === 'yes').length,
        cells,
      }
    }
    /**
     * 支持矩阵（设计 §3.4.3）：默认折叠，标题带覆盖率摘要；行 = 模型，列 = 7 档，
     * 单元格 ✓/✗/?；排序 = 已探测在前 → 支持档数降序 → 键名升序。
     */
    function SupportMatrix(props) {
      const { t, lang, models, probeEfforts, lastProbe } = props
      const lastProbeModels = lastProbe !== null && lastProbe !== undefined && typeof lastProbe === 'object'
        && lastProbe.models !== null && typeof lastProbe.models === 'object' && !Array.isArray(lastProbe.models)
        ? lastProbe.models
        : {}
      const rows = asArray(models !== null && models !== undefined ? models.list : null)
        .map((entry) => supportMatrixRow(entry, probeEfforts, lastProbeModels))
      rows.sort((a, b) => {
        if (a.probed !== b.probed) return a.probed ? -1 : 1
        if (a.supportCount !== b.supportCount) return b.supportCount - a.supportCount
        return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0)
      })
      const probedCount = rows.filter((row) => row.probed).length
      const cellTitle = (cell) => {
        if (cell.state === 'no') return t('supportSourceRejected')
        if (cell.state === 'yes') return cell.source === 'catalog' ? t('supportSourceCatalog') : t('supportSourceMeasured')
        return t('supportUnknown')
      }
      const headRow = el('tr', null,
        el('th', { className: 'rl-th', scope: 'col' }, t('model')),
        LEVELS.map((level) => el('th', { key: level, className: 'rl-th', scope: 'col' }, levelLabel(level, lang))))
      const bodyRows = rows.map((row) => el('tr', { key: row.key, 'data-matrix-model': row.key },
        el('td', { className: 'rl-td' }, row.label),
        row.cells.map((cell) => el('td', {
          key: cell.level,
          className: 'rl-td rl-matrix-cell rl-matrix-' + (cell.state === 'yes' ? 'yes' : (cell.state === 'no' ? 'no' : 'unknown')),
          title: cellTitle(cell),
          'aria-label': levelLabel(cell.level, lang) + ' ' + (cell.state === 'yes' ? t('supportYes') : (cell.state === 'no' ? t('supportNo') : t('supportUnknown'))),
        }, cell.state === 'yes' ? '✓' : (cell.state === 'no' ? '✗' : '?')))))
      const body = rows.length === 0
        ? el('div', { className: 'rl-muted-block' }, t('probeEmpty'))
        : el('div', { className: 'rl-matrix-wrap' },
            el('table', { className: 'rl-table rl-matrix-table' },
              el('thead', null, headRow),
              el('tbody', null, bodyRows)))
      return el(Disclosure, {
        summary: t('supportMatrix') + ' · ' + t('supportMatrixSummary', String(rows.length), String(probedCount), String(rows.length)),
      }, body)
    }
    const SEARCH_RESULT_LIMIT = 8
    // ── 模型级默认编辑器（按各模型实际支持的等级过滤，数据来自 llm.models 实时探测）──
    function ModelDefaults(props) {
      const { view, onChange, models, lastProbe } = props
      const t = props.t || zhT
      const lang = langOf(t)
      // 搜索框是唯一新增入口（设计 §3.4.1）：输入即过滤、点击即添加；精确的
      // provider/model 键即使不在目录里也可直接添加（保留原「任意 key」能力）。
      const [query, setQuery] = useState('')
      const configured = (view.value && view.value.models) || {}
      const entries = Object.entries(configured)
      const modelList = (models && models.list) || []
      const byKey = new Map(modelList.map((m) => [m.key, m]))
      // 等级排序权重（档位从低到高）
      const rank = (l) => { const i = LEVELS.indexOf(l); return i < 0 ? -1 : i }
      const highest = (efforts) => efforts.slice().sort((a, b) => rank(b) - rank(a))[0]

      const trimmed = query.trim()
      const lowered = trimmed.toLowerCase()
      const exact = trimmed !== '' ? byKey.get(trimmed) : undefined
      // 空输入不铺候选列表（2026-10-21 真机反馈：一进页面就把 20 条模型压出来，
      // 既是噪音又把下面的「已配置行」推走——用户要的是「想加的时候搜得到」，
      // 不是「一进来先看一遍目录」）。输入即过滤。
      let matches = trimmed === ''
        ? []
        : modelList.filter((m) => m.key.toLowerCase().includes(lowered) || m.label.toLowerCase().includes(lowered))
      // 精确键必须可见：即使被过滤/截断也要给出可点击项（§3.4.1「可直接添加」）
      if (exact !== undefined && !matches.includes(exact)) matches = [exact].concat(matches)
      if (trimmed !== '') {
        matches = matches.slice().sort((a, b) => (a.key === trimmed ? -1 : (b.key === trimmed ? 1 : (a.key < b.key ? -1 : 1))))
      }
      matches = matches.slice(0, SEARCH_RESULT_LIMIT)
      const exactKeyForm = /^[^\s/]+\/[^\s/]+$/.test(trimmed)
      const arbitraryExact = exactKeyForm && exact === undefined && !matches.some((m) => m.key === trimmed)

      const addModel = (key) => {
        const normalized = typeof key === 'string' ? key.trim() : ''
        if (normalized === '') return
        const entry = byKey.get(normalized)
        const fallback = entry !== undefined && entry.efforts.length > 0 ? highest(entry.efforts) : 'high'
        // 写路径语义不变（§3.4.1）：仍是一次 models 深合并 patch。
        onChange({ models: { ...configured, [normalized]: fallback } })
        setQuery('')
      }
      const setLevel = (key, level) => {
        const next = { ...configured }
        next[key] = level
        onChange({ models: next })
      }
      const removeEntry = (key) => {
        onChange({ removeModelKey: key })
      }
      const optionLabel = (id) => levelLabel(id, lang) + ' (' + id + ')'
      // 搜索结果行：provider / model + 支持 chips（§3.4.1）
      const candidate = (entry) => el('button', {
        key: entry.key,
        type: 'button',
        role: 'option',
        'aria-selected': false,
        'data-model-key': entry.key,
        className: 'rl-search-item',
        onClick: () => addModel(entry.key),
      },
        el('span', { className: 'rl-search-item-main' }, entry.label),
        el('span', { className: 'rl-search-item-chips' },
          entry.efforts.length > 0
            ? entry.efforts.map((level) => el(LevelChip, { key: level, label: levelLabel(level, lang), variant: 'neutral' }))
            : el('span', { className: 'rl-muted' }, t('unknown'))))

      const rows = entries.map(([key, level]) => {
        const info = byKey.get(key)
        const efforts = info !== undefined && info.efforts.length > 0 ? info.efforts : LEVELS
        const supported = efforts.includes(level)
        const options = efforts.map((item) =>
          el('option', { key: item, value: item }, optionLabel(item)))
        if (!supported) {
          // 已配置等级不在该模型支持列表：保留当前值并明示“运行时将跳过”
          options.push(el('option', { key: '__current', value: level }, optionLabel(level) + t('unsupportedOpt')))
        }
        return el('tr', { key },
          el('td', { className: 'rl-td' },
            el('div', null, key),
            el('div', { className: 'rl-cell-sub' },
              info !== undefined && info.efforts.length > 0
                ? [el('span', { key: '__supports', className: 'rl-muted' }, t('supports'))].concat(
                    efforts.map((item) => el(LevelChip, { key: item, label: levelLabel(item, lang), variant: item === level ? 'primary' : 'neutral' })),
                    supported ? [] : [el(LevelChip, { key: '__current', label: levelLabel(level, lang) + ' ⚠', variant: 'warning' })])
                : el('span', { className: 'rl-muted' }, t('unknown')))),
          el('td', { className: 'rl-td' },
            el('select', {
              value: level,
              onChange: (event) => setLevel(key, event.target.value),
              className: 'rl-select' + (!supported ? ' rl-select-warn' : ''),
              'aria-label': t('colDefaultLevel') + ' ' + key,
            }, options)),
          el('td', { className: 'rl-td rl-td-nowrap' },
            el(Button, { variant: 'danger', onClick: () => removeEntry(key) }, t('delete'))),
        )
      })

      return el('div', null,
        el('div', { className: 'rl-field' },
          el('div', { className: 'rl-field-label' }, t('addModel')),
          el(SearchField, {
            value: query,
            onChange: setQuery,
            placeholder: t('searchModel'),
            label: t('searchModel'),
            disabled: models === null,
          }),
          // 精确键提示只在用户开始输入后才出现（空输入时它是无对象的说明文字）
          trimmed !== '' ? el('div', { className: 'rl-field-hint' }, t('searchExactKey')) : null,
          models === null
            ? el('div', { className: 'rl-muted-block' }, t('loadModels'))
            : el('div', { className: 'rl-search-wrap' },
                matches.length > 0
                  ? el('div', { className: 'rl-search-list', role: 'listbox', 'aria-label': t('searchModel') }, matches.map(candidate))
                  : null,
                arbitraryExact
                  ? el('div', { className: 'rl-search-exact' },
                      el(Button, { variant: 'primary', size: 'sm', onClick: () => addModel(trimmed) }, t('add') + ': ' + trimmed))
                  : null,
                trimmed !== '' && matches.length === 0 && !arbitraryExact
                  ? el('div', { className: 'rl-muted-block' }, t('searchEmpty'))
                  : (trimmed === '' && modelList.length === 0
                      ? el('div', { className: 'rl-muted-block' }, t('searchEmpty'))
                      : null),
                exact !== undefined && exact.efforts.length > 0
                  ? el('div', { className: 'rl-muted-block' }, t('addHint', exact.efforts.join('/'), levelLabel(highest(exact.efforts), lang)))
                  : null)),
        entries.length === 0
          ? el('div', { className: 'rl-hint' }, t('noModels'))
          : el('div', { className: 'rl-table-wrap' },
              el('table', { className: 'rl-table rl-defaults-table' },
                el('thead', null, el('tr', null,
                  el('th', { className: 'rl-th rl-col-key', scope: 'col' }, t('colModelCap')),
                  el('th', { className: 'rl-th', scope: 'col' }, t('colDefaultLevel')),
                  el('th', { className: 'rl-th', scope: 'col' }, t('colActions')),
                )),
                el('tbody', null, rows),
              ),
            ),
        // 支持矩阵（§3.4.3）：默认折叠；数据源 = view.probeEfforts + stats.lastProbe + 目录
        el(SupportMatrix, {
          t,
          lang,
          models,
          probeEfforts: view.value ? view.value.probeEfforts : undefined,
          lastProbe,
        }),
        el(Disclosure, { summary: t('prioritySummary') },
          el('div', { className: 'rl-hint' }, t('modelCapNote'), t('priority'))),
      )
    }
    // ── purpose 级默认（compaction / session-title 独立等级）──────────────
    function PurposeDefaults(props) {
      const { view, onChange } = props
      const t = props.t || zhT
      const lang = langOf(t)
      const purposes = (view.value && view.value.purposes) || {}
      const setPurpose = (key, level) => {
        const next = { ...purposes }
        if (level === 'follow') delete next[key]
        else next[key] = level
        onChange({ purposes: next })
      }
      const row = (key, label) => {
        const current = purposes[key]
        return el('div', { className: 'rl-field-row', key },
          el('span', { className: 'rl-field-row-label' }, label),
          el('select', {
            value: current !== undefined ? current : 'follow',
            onChange: (event) => setPurpose(key, event.target.value),
            className: 'rl-select',
            'aria-label': label,
          }, ['follow', ...LEVELS].map((item) =>
            el('option', { key: item, value: item }, levelLabel(item, lang)))),
          current !== undefined
            ? el('span', { className: 'rl-muted' }, t('purposeActive', label))
            : null,
        )
      }
      return el('div', null,
        row('compaction', t('purposeCompaction')),
        row('session-title', t('purposeTitle')),
        el('div', { className: 'rl-hint' }, t('purposeHint')),
      )
    }
    // ── 页面骨架（规范 §3）────────────────────────────────────────────────
    /** ① 页头（§7）：标题「统一模型管理」+ 状态胶囊 + 刷新/一键探测。 */
    function PageHeader(props) {
      const { t, lang, enabled, level, summary, contractWarn, probe } = props
      // MAINT-049 R3：按钮灰掉时 title 必须带上不可用原因（与页头告警行同源）。
      const probeTitle = typeof probe.blockedReason === 'string' && probe.blockedReason !== ''
        ? t('probeAllHint') + ' ' + probe.blockedReason
        : t('probeAllHint')
      const routes = typeof props.routeCount === 'number' ? String(props.routeCount) : '—'
      const models = typeof props.modelCount === 'number' ? String(props.modelCount)
        : (summary !== null ? String(summary.models) : '—')
      const overridden = typeof props.overriddenCount === 'number' ? String(props.overriddenCount) : '—'
      return el('header', { className: 'rl-header' },
        el('div', { className: 'rl-header-main' },
          el('div', null,
            el('h2', { className: 'rl-header-title' }, t('title')),
            el('p', { className: 'rl-header-sub' }, t('pageSubtitle'))),
          el('div', { className: 'rl-header-actions' },
            el('div', { className: 'rl-pills' },
              el(Button, {
                variant: 'secondary',
                size: 'sm',
                'data-action': 'refresh',
                disabled: props.refreshing === true,
                onClick: () => { if (typeof props.onRefresh === 'function') props.onRefresh() },
              }, t('refresh')),
              el(Button, {
                variant: 'primary',
                disabled: probe.probing || probe.targets.length === 0,
                title: probeTitle,
                onClick: probe.probeAll,
              }, probe.probing ? t('testing') : t('probeAll'))),
            probe.probing && probe.progress !== ''
              ? el('div', {
                  className: 'rl-progress-text',
                  role: 'progressbar',
                  'aria-valuemin': 0,
                  'aria-valuemax': probe.progressTotal,
                  'aria-valuenow': probe.progressIndex,
                  'aria-label': probe.progress,
                }, probe.progress)
              : null)),
        el('div', { className: 'rl-pills' },
          el(StatusPill, { variant: enabled ? 'ok' : 'muted' }, enabled ? t('statusEnabled') : t('statusDisabled')),
          el(StatusPill, { variant: 'primary' }, t('statusDefault', levelLabel(level, lang))),
          el(StatusPill, { variant: 'muted' }, t('statusScope', routes, models)),
          el(StatusPill, { variant: 'muted', title: t('overviewCovered', overridden, models) }, t('overviewCovered', overridden, models)),
          contractWarn !== '' ? el(StatusPill, { variant: 'bad', title: contractWarn }, t('statusDegraded')) : null))
    }

    /** ② 概览条（§7）：思考档位分布 · 多模态启用数 · 参数覆盖数 · 契约健康。 */
    function Overview(props) {
      const { t, lang, level, rows, params, defaultsParams, contract } = props
      const list = Array.isArray(rows) ? rows : []
      const total = list.length
      const overridden = list.filter((row) => row.overridden === true).length
      const imageEnabled = list.filter((row) => row.effectiveInput !== null && row.effectiveInput.includes('image')).length
      const paramModels = list.filter((row) => Object.keys(isObject(row.configuredParams) ? row.configuredParams : {}).length > 0).length
      const defaultCount = Object.keys(isObject(defaultsParams) ? defaultsParams : {}).length
      const missing = contract !== undefined && Array.isArray(contract.missing) ? contract.missing.length : 0
      const contractValue = contract === undefined
        ? t('overviewContractUnknown')
        : (contract.ok === false ? t('overviewContractDegraded') : t('overviewContractOk'))
      const hint = levelHint(level, lang)
      const activeIndex = LEVELS.indexOf(level)
      const providerCount = new Set(list.map((row) => row.provider)).size
      return el('div', { className: 'rl-overview' },
        el('div', { className: 'rl-hint', 'data-overview-scope': '1' }, t('overviewScope', String(total), String(providerCount))),
        el('div', { className: 'rl-stats-grid' },
        el(StatTile, {
          label: t('overviewThinkingDist'),
          value: levelLabel(level, lang),
          sub: t('overviewCovered', String(overridden), String(total)),
          title: hint !== undefined ? hint.scenario : undefined,
        }, el('div', { className: 'rl-scale', 'aria-hidden': 'true' },
          LEVELS.map((item, index) => el('span', {
            key: item,
            className: 'rl-scale-seg' + (index <= activeIndex ? ' rl-scale-seg-on' : ''),
          })))),
        el(StatTile, {
          label: t('overviewMultimodal'),
          value: String(imageEnabled),
          sub: t('overviewMultimodalSub', String(imageEnabled), String(total)),
        }),
        el(StatTile, {
          label: t('overviewParamOverrides'),
          value: String(paramModels),
          sub: t('overviewParamOverridesSub', String(paramModels), String(defaultCount)),
          title: params.length > 0 ? params.map((param) => paramLabel(param, lang)).join(', ') : undefined,
        }),
        el(StatTile, {
          label: t('overviewContract'),
          value: contractValue,
          sub: missing > 0 ? t('overviewContractMissing', String(missing)) : undefined,
          tone: contract !== undefined && contract.ok === false ? 'warn' : undefined,
        })))
    }

    /**
     * 宽/窄布局判定（设计 §7「宽屏右侧面板 / 窄屏展开行」）：只在浏览器有窗口面时
     * 读取 matchMedia/innerWidth；vm 冒烟无窗口面 → 默认宽屏（组件另有 narrow prop）。
     */
    function useNarrowLayout() {
      const [narrow, setNarrow] = useState(false)
      useEffect(() => {
        if (typeof window === 'undefined' || window === null) return undefined
        const read = () => {
          let next = false
          if (typeof window.matchMedia === 'function') {
            try { next = window.matchMedia('(max-width: 1280px)').matches === true } catch (error) { next = false }
          } else if (typeof window.innerWidth === 'number') {
            next = window.innerWidth <= 1280
          }
          setNarrow(next)
        }
        read()
        if (typeof window.addEventListener === 'function') {
          window.addEventListener('resize', read)
          return () => window.removeEventListener('resize', read)
        }
        return undefined
      }, [])
      return narrow
    }

    // ── 页面 ────────────────────────────────────────────────────────────────
    function ReasoningPage(props) {
      // 首帧也注入一次：apply 在宿主启动时可能早于 document.head 就绪，且 HMR
      // 重挂载会保留模块闭包而重建页面——ensureStyles 幂等，重复调用无副作用。
      ensureStyles()
      const api = props.api
      const t = props.t || zhT
      const lang = langOf(t)
      // FEAT-010 切片 B：客户端 remote 面在场快照（渲染时惰性采集，服务重挂后
      // 取最新）。任何异常 → 空行：诊断卡片仍渲染「宿主未上报」提示，绝不让
      // 诊断失败击穿整页（fail-soft，与宿主侧投影同一纪律）。
      let clientRows = []
      try {
        clientRows = clientCapabilityRows(api !== null && api !== undefined && typeof api.facesSnapshot === 'function' ? api.facesSnapshot() : undefined)
      } catch (error) {
        clientRows = []
      }
      const [view, setView] = useState(null) // llm-reasoning namespace view
      const [summary, setSummary] = useState(null)
      const [busy, setBusy] = useState(false)
      // 单一 toast（设计 §5.1）：成功 = 「已保存」+「撤销」（3s 自动消失）；失败 = 红。
      // 旧 notice 曾在 loading 态与页尾两处渲染，重构后只保留这一条通道。
      const [toast, setToast] = useState(null)
      // 统计轮询暂停（设计 §3.6.1/§5.3）：只停 2s 轮询，不影响「最近调用」等渲染。
      const [paused, setPaused] = useState(false)
      const toastTimer = useRef(0)
      // R0-P2-3：撤销删除模型默认时写回的是「撤销时刻」的 models（而非点击删除时的
      // 旧快照）——ref 每次 render 后同步，toast 的 onAction 闭包读到的永远是最新值。
      const viewRef = useRef(null)
      useEffect(() => { viewRef.current = view })
      // 页面级共享目录（§3.3/§3.4）：ModelDefaults 与影响预览消费同一份 llm.models，
      // 避免两个消费者各自发一次 modelCatalog RPC；null = 尚未加载（ModelDefaults
      // 仍显示原「加载模型列表」文案）。
      const [catalog, setCatalog] = useState(null)
      // MAINT-049 R3：远端模型目录失败原因——空目录不再是「无原因」，页头据此
      // 显示可解释告警（含宿主版本不兼容文案）；成功时清空避免陈旧原因残留。
      const [catalogReason, setCatalogReason] = useState('')
      // MAINT-049 复审 NIT：目录加载与页面 refresh 共用同一函数（loadCatalog）——
      // 挂载与点「刷新」都重拉目录，告警不会因只在首帧加载而无法消除。ref 防
      // 卸载后 setState（宿主 HMR 重挂载语义与旧 alive 守卫一致）。
      const catalogAlive = useRef(true)
      const [stats, setStats] = useState(null)
      const [statsFailed, setStatsFailed] = useState(false)
      const [contractWarn, setContractWarn] = useState('')
      // UX-004：四视图 + 模型信息端点（端点不可用 → fallback，继续用 catalog 渲染）。
      const [activeTab, setActiveTab] = useState('models')
      const [modelsFeed, setModelsFeed] = useState(null) // null=loading | {state:'ok',data} | {state:'fallback',reason}
      const [refreshing, setRefreshing] = useState(false)
      const narrow = useNarrowLayout()

      const loadModelsFeed = () => {
        if (typeof fetch !== 'function') {
          setModelsFeed({ state: 'fallback', reason: 'fetch-unavailable' })
          return
        }
        const controller = typeof AbortController === 'function' ? new AbortController() : undefined
        // 端点超时只影响本面板：超时后走 catalog 降级，不阻塞 describe/stats。
        const timer = controller !== undefined && typeof window.setTimeout === 'function'
          ? window.setTimeout(() => controller.abort(), MODEL_ENDPOINT_TIMEOUT_MS) : 0
        const done = () => { if (timer !== 0 && typeof window.clearTimeout === 'function') window.clearTimeout(timer) }
        fetch(MODEL_ENDPOINT_PATH, { cache: 'no-store', signal: controller !== undefined ? controller.signal : undefined })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error('http ' + response.status))))
          .then((payload) => {
            done()
            const data = normalizeModelsPayload(payload)
            if (data === null) setModelsFeed({ state: 'fallback', reason: 'shape' })
            else setModelsFeed({ state: 'ok', data, fetchedAt: Date.now() })
          })
          .catch((error) => {
            done()
            setModelsFeed({ state: 'fallback', reason: (error && error.message) || 'unavailable' })
          })
      }

      /** 统一 toast 通道：自动清理上一枚 3s 定时器；dismissMs 仅成功类使用。 */
      const showToast = (next) => {
        if (toastTimer.current !== 0) {
          if (typeof window !== 'undefined' && window !== null && typeof window.clearTimeout === 'function') window.clearTimeout(toastTimer.current)
          toastTimer.current = 0
        }
        setToast(next === undefined ? null : next)
        if (next !== null && next !== undefined && typeof next.dismissMs === 'number' && next.dismissMs > 0
          && typeof window !== 'undefined' && window !== null && typeof window.setTimeout === 'function') {
          toastTimer.current = window.setTimeout(() => {
            toastTimer.current = 0
            setToast(null)
          }, next.dismissMs)
        }
      }
      useEffect(() => () => {
        if (toastTimer.current !== 0 && typeof window !== 'undefined' && window !== null && typeof window.clearTimeout === 'function') window.clearTimeout(toastTimer.current)
        toastTimer.current = 0
      }, [])

      // 页面级共享目录唯一加载点（ModelDefaults / 影响预览 / 探测目标共用）：
      // llm.models 一次返回全部 provider 的分组目录（运行时从各 adapter 实时解析）：
      // {groups: [{id, name, models: [{id, name, reasoning?: {efforts: [{id}], defaultEffort?}}]}], failures: []}
      // 上提到页面后 ModelDefaults 不再自取——它只是把同一份目录映射成下拉/能力 chips。
      useEffect(() => {
        catalogAlive.current = true
        return () => { catalogAlive.current = false }
      }, [])
      const loadCatalog = () => {
        api.llm.models({}).then((response) => {
          if (!catalogAlive.current) return
          if (!response || !response.result || !response.result.ok) {
            // MAINT-049 R3：远端能力链失败必须留下可解释原因（结构化 error.message
            // 已点名绑定与宿主版本不兼容含义），供页头告警与按钮 title 显示；
            // 不再把失败吞成「空目录」。
            const failure = response && response.result ? response.result.error : undefined
            setCatalogReason(failure !== null && failure !== undefined && typeof failure.message === 'string' ? failure.message : '')
            setCatalog({ list: [], grouped: [], groups: [] })
            return
          }
          setCatalogReason('')
          const groups = (response.result.value && response.result.value.groups) || []
          const list = []
          const grouped = []
          for (const group of groups) {
            if (typeof group.id !== 'string') continue
            const groupModels = []
            for (const model of group.models ?? []) {
              if (typeof model.id !== 'string' || model.id === '') continue
              const reasoning = model.reasoning
              const efforts = reasoning && Array.isArray(reasoning.efforts)
                ? reasoning.efforts.map((e) => e.id).filter((id) => LEVELS.includes(id))
                : []
              const entry = {
                key: group.id + '/' + model.id,
                label: group.id + ' / ' + (model.name || model.id),
                provider: group.id,
                efforts,
                defaultEffort: reasoning && reasoning.defaultEffort !== undefined ? reasoning.defaultEffort : undefined,
              }
              list.push(entry)
              groupModels.push(entry)
            }
            if (groupModels.length > 0) grouped.push({ provider: group.id, models: groupModels })
          }
          setCatalog({ list, grouped, groups })
        }).catch((error) => {
          if (!catalogAlive.current) return
          setCatalogReason(error !== null && error !== undefined && typeof error.message === 'string' ? error.message : '')
          setCatalog({ list: [], grouped: [], groups: [] })
        })
      }

      const refresh = () => {
        setRefreshing(true)
        loadModelsFeed()
        loadCatalog()
        api.settings.describe({}).then((response) => {
          if (!response.result.ok) {
            showToast({ message: t('readFail', (response.result.error && response.result.error.message) || t('unknownErr')), kind: 'bad' })
            return
          }
          const namespaces = (response.result.value && response.result.value.namespaces) || []
          // R-1（REVIEW-FEAT-001-R1）：ns 值改读镜像段（HOST_REMOTE_CONTRACT.namespaces =
          // HOST_NAMESPACES 镜像），值逐字节等值零行为变更——两平面一致性由单源测试锚定。
          const rl = namespaces.find((entry) => entry.ns === HOST_REMOTE_CONTRACT.namespaces.self)
          const pi = namespaces.find((entry) => entry.ns === HOST_REMOTE_CONTRACT.namespaces.piAi)
          const ds = namespaces.find((entry) => entry.ns === HOST_REMOTE_CONTRACT.namespaces.deepseek)
          setView(rl || null)
          // 028-F2：路由默认按「值」收集——存在性计数会把陈旧值也计成「已应用」，
          // 掩盖路由当前值 ≠ 全局目标的失配（RCA §2.1/:743-744）
          const routeItems = []
          let models = 0
          const providers = pi && pi.value && pi.value.providers ? pi.value.providers : {}
          for (const [name, profile] of Object.entries(providers)) {
            // R2b：router 是另一插件的内部产物，不参与「已应用」/失配警示。
            if (name.endsWith('-router')) continue
            if (profile.reasoning !== undefined) routeItems.push({ name, level: profile.reasoning })
            if (Array.isArray(profile.models)) {
              for (const model of profile.models) {
                if (model.reasoningEfforts !== undefined) models += 1
              }
            }
          }
          setSummary({
            routes: routeItems,
            models,
            // FEAT-004（设计 §10.1）：provider 名集合是 persisted 三态判定的唯一事实源。
            // P3-5：包含隐藏 -router（仅用于归因；不参与可见计数/渲染）。
            piAiProviders: Object.keys(providers),
            deepseek: ds && ds.value ? (ds.value.reasoningEffort === undefined ? null : ds.value.reasoningEffort) : null,
          })
        }).catch((error) => {
          // MAINT-022 R0-F1：适配层 fail-loud 的结构化错误文本（宿主命名空间缺失
          // 等）直入页面——不再吞成无差别「读取状态失败」，用户可据此报告版本组合。
          showToast({ message: t('readFail', (error && error.message) || t('unknownErr')), kind: 'bad' })
        }).then(() => setRefreshing(false))
      }

      useEffect(() => { refresh() }, [])

      useEffect(() => {
        let alive = true
        const tick = () => {
          fetch('/reasoning-level-stats', { cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error('http ' + r.status))))
            .then((data) => {
              if (!alive) return
              setStats(data)
              setStatsFailed(false)
              // MAINT-036：契约自检结果 → 页头「功能降级」胶囊（静默失效 → 可见降级）
              const ch = data !== null && typeof data === 'object' ? data.contractHealth : undefined
              setContractWarn(ch !== null && ch !== undefined && ch.ok === false
                ? t('hostContractWarn', Array.isArray(ch.missing) ? ch.missing.join(', ') : '')
                : '')
            })
            .catch(() => { if (alive) setStatsFailed(true) })
        }
        // 暂停 = 不建 interval、不发请求（保留已有 stats 快照继续渲染）；
        // 恢复时本 effect 因 paused 变化重跑 → 先 tick() 立即拉一次（设计 §5.3）。
        if (paused === true) return () => { alive = false }
        tick()
        const timer = window.setInterval(tick, 2000)
        return () => { alive = false; if (timer) window.clearInterval(timer) }
      }, [paused])

      // 探测目标 = 全部可调用模型；跳过 id 以 '-router' 结尾的组（疑似路由包装组：能力与
      // 底层路由一致，避免重复实测烧请求）。该命名约定未能在本地 DSH 安装树确证——本环境中
      // 未发现任何以 '-router' 结尾的模型组 id（仅有插件/命名空间 id，如 dsh-agent-router、
      // vision-router）；属未证实的启发式，按观察保留，待上游/真实部署确认后再收紧或放宽。
      //
      // MAINT-049 R2：来源优先级 = 自有端点 /reasoning-level-models（modelsFeed，不依赖
      // 宿主 remote face）→ 远端模型目录 catalog（回退）。两源按 provider/model 去重
      // （端点命中即不再追加同键），沿用既有的「空 provider / -router 组跳过」规则。
      // 这样即使 0.3.0 两条远端绑定都缺失，探测按钮仍可用（端点数据独立可达）。
      const probeTargets = []
      const seenProbeTargets = new Set()
      const addProbeTarget = (provider, model) => {
        // MAINT-047 N3：空 provider 不进目标集——否则 target.key '/model' 永远无法被服务端计划
        // 覆盖（planProbe 跳过空 provider），覆盖率校验会让计划静默永久回退全量。
        if (typeof provider !== 'string' || provider === '' || provider.endsWith('-router')) return
        if (typeof model !== 'string' || model === '') return
        const key = provider + '/' + model
        if (seenProbeTargets.has(key)) return
        seenProbeTargets.add(key)
        probeTargets.push({ provider, model, key })
      }
      const probeFeed = modelsFeed !== null && modelsFeed.state === 'ok' && modelsFeed.data !== null
        ? modelsFeed.data : null
      if (probeFeed !== null && Array.isArray(probeFeed.models)) {
        for (const entry of probeFeed.models) {
          if (entry === null || typeof entry !== 'object') continue
          addProbeTarget(entry.provider, entry.model)
        }
      }
      const probeCatalogGroups = catalog !== null && Array.isArray(catalog.groups) ? catalog.groups : []
      for (const group of probeCatalogGroups) {
        if (group === null || typeof group !== 'object') continue
        for (const model of group.models ?? []) {
          if (model === null || typeof model !== 'object') continue
          addProbeTarget(group.id, model.id)
        }
      }
      // MAINT-049 R3/F3：两条来源都拿不到目标时必须给出可解释原因（页头告警行 +
      // 探测按钮 title）。仍在加载（**任一**来源 null）时不误报——`&&` 而非 `||`：
      // 自有端点尚在加载时目录失败也不得提前下「不可用」结论。
      const probeSourcesSettled = modelsFeed !== null && catalog !== null
      // 目录侧事实分支：① 调用失败（catalogReason 非空）；② 成功但目标被过滤为 0；
      // ③ 成功且目录为空（两源都没有目标 = 暂无可探测模型）。
      const probeCatalogGroupCount = catalog !== null && Array.isArray(catalog.groups) ? catalog.groups.length : 0
      const probeCatalogDetail = catalogReason !== ''
        ? catalogReason
        : probeCatalogGroupCount > 0
          ? t('catalogAllFiltered', String(probeCatalogGroupCount))
          : t('catalogNoProbeTargets')
      const probeBlockedReason = probeTargets.length === 0 && probeSourcesSettled
        ? t('probeTargetsUnavailable',
            REMOTE_MODEL_CATALOG_BINDINGS.join(' / '),
            probeCatalogDetail,
            modelsFeed !== null && modelsFeed.state === 'ok'
              ? t('catalogOwnEndpointEmpty', MODEL_ENDPOINT_PATH)
              : t('catalogOwnEndpointFailed', MODEL_ENDPOINT_PATH,
                  modelsFeed !== null && typeof modelsFeed.reason === 'string' && modelsFeed.reason !== ''
                    ? modelsFeed.reason
                    : t('unknownErr')))
        : ''
      const probe = useProbe({ t, targets: probeTargets, stats, blockedReason: probeBlockedReason })

      /**
       * 撤销计划（设计 §5.1 + §10.3）：记录本次写入涉及键的旧值，撤销 = 反向写。
       * 关键事实：宿主 settings.update 是 mergeLayers 深合并（@deepseek-ai/dsh-settings
       * lib/index.js:281-290）——「新增的键」无法靠回写旧对象删除，所以 models /
       * purposes 按差集拆成 {patch: 回写旧值, ops: 删除新增键}；删除模型默认（unset）
       * 的撤销按 §10.3 明确为 update 写回被删的 { [key]: oldLevel }——R0-P2-3 起只记录
       * 该键（restoreModelKey），写回时以撤销时刻的最新 models 为基线，不回写旧快照。
       * 仅保留一层撤销：每次 change 都会覆盖上一枚 toast，撤销点随之更新。
       */
      const undoPlanFor = (patch, currentValue) => {
        const current = currentValue !== null && typeof currentValue === 'object' ? currentValue : {}
        const previousModels = current.models !== null && typeof current.models === 'object' && !Array.isArray(current.models) ? current.models : {}
        if (patch.removeModelKey !== undefined || patch.removeModelKeys !== undefined) {
          const keys = Array.isArray(patch.removeModelKeys) ? patch.removeModelKeys : [patch.removeModelKey]
          // R0-P2-3（设计 §10.3）：只记录被删的 {key, level}；写回在 runUndo 内按
          // 「撤销时刻」的最新 models 构造，不得回写点击删除时的旧整张快照——否则
          // 3s 窗口内其他标签页/外部写者对**别的**模型的改动会被静默回滚。
          return {
            restoreModelKeys: keys.filter((key) => typeof key === 'string').map((key) => ({
              key,
              level: typeof previousModels[key] === 'string' ? previousModels[key] : 'high',
            })),
            patch: null,
            ops: [],
          }
        }
        if (patch.removeModelEffortKeys !== undefined) {
          const keys = Array.isArray(patch.removeModelEffortKeys) ? patch.removeModelEffortKeys : []
          return {
            restoreModelKeys: keys.filter((key) => typeof key === 'string').map((key) => ({
              key,
              level: typeof previousModels[key] === 'string' ? previousModels[key] : 'high',
            })),
            patch: null,
            ops: [],
          }
        }
        if (patch.removeModelInputKeys !== undefined) {
          const keys = Array.isArray(patch.removeModelInputKeys) ? patch.removeModelInputKeys : []
          const restoreInputs = {}
          for (const key of keys) {
            if (typeof key === 'string' && isObject(current.modelInput) && Array.isArray(current.modelInput[key])) {
              restoreInputs[key] = current.modelInput[key]
            }
          }
          return { restoreModelInputs: restoreInputs, patch: null, ops: [] }
        }
        if (patch.resetModelKeys !== undefined || patch.resetModelKey !== undefined) {
          const keys = Array.isArray(patch.resetModelKeys) ? patch.resetModelKeys : [patch.resetModelKey]
          const restoreModels = {}
          const restoreParams = {}
          const restoreInputs = {}
          for (const key of keys) {
            if (typeof key !== 'string') continue
            if (previousModels[key] !== undefined) restoreModels[key] = previousModels[key]
            if (isObject(current.modelParams) && Object.prototype.hasOwnProperty.call(current.modelParams, key)) restoreParams[key] = current.modelParams[key]
            if (isObject(current.modelInput) && Object.prototype.hasOwnProperty.call(current.modelInput, key)) restoreInputs[key] = current.modelInput[key]
          }
          return { restoreResetKeys: { models: restoreModels, params: restoreParams, inputs: restoreInputs }, patch: null, ops: [] }
        }
        if (patch.modelParams !== undefined) {
          const entry = isObject(patch.modelParams) ? patch.modelParams : {}
          const keys = Array.isArray(entry.keys) ? entry.keys : [entry.key]
          const restoreParams = { set: {}, unset: [] }
          for (const key of keys) {
            if (typeof key !== 'string') continue
            if (isObject(current.modelParams) && Object.prototype.hasOwnProperty.call(current.modelParams, key)) restoreParams.set[key] = current.modelParams[key]
            else restoreParams.unset.push(key)
          }
          return { restoreModelParams: restoreParams, patch: null, ops: [] }
        }
        const ops = []
        const restore = {}
        const collectDiff = (previous, next, parentKey) => {
          for (const key of Object.keys(next)) {
            if (Object.prototype.hasOwnProperty.call(previous, key)) {
              if (previous[key] !== next[key]) {
                if (restore[parentKey] === undefined) restore[parentKey] = {}
                restore[parentKey][key] = previous[key]
              }
            } else {
              ops.push({ op: 'unset', path: [parentKey, key] })
            }
          }
          for (const key of Object.keys(previous)) {
            if (!Object.prototype.hasOwnProperty.call(next, key)) {
              if (restore[parentKey] === undefined) restore[parentKey] = {}
              restore[parentKey][key] = previous[key]
            }
          }
        }
        if (patch.models !== undefined && patch.models !== null && typeof patch.models === 'object' && !Array.isArray(patch.models)) {
          collectDiff(previousModels, patch.models, 'models')
        }
        if (patch.purposes !== undefined && patch.purposes !== null && typeof patch.purposes === 'object' && !Array.isArray(patch.purposes)) {
          const previousPurposes = current.purposes !== null && typeof current.purposes === 'object' && !Array.isArray(current.purposes) ? current.purposes : {}
          collectDiff(previousPurposes, patch.purposes, 'purposes')
        }
        // 标量开关/等级：回写「当前生效值」（缺省即默认，避免把 undefined 写进 schema）
        if (patch.enabled !== undefined) restore.enabled = current.enabled !== false
        if (patch.level !== undefined) restore.level = LEVELS.includes(current.level) ? current.level : 'high'
        if (patch.syncDefaultAgent !== undefined) restore.syncDefaultAgent = current.syncDefaultAgent === true
        if (Object.keys(restore).length === 0 && ops.length === 0) return null
        return { patch: Object.keys(restore).length > 0 ? restore : null, ops }
      }
      /** 执行反向写；成功绿 toast，失败红 toast（saveFail，不静默）。 */
      const runUndo = (plan) => {
        if (plan === null || plan === undefined) return
        setBusy(true)
        showToast(null)
        const ns = HOST_REMOTE_CONTRACT.namespaces.self
        let patch = plan.patch !== null && plan.patch !== undefined ? plan.patch : null
        let overwroteExisting = false
        if (plan.restoreModelKey !== undefined) {
          const key = plan.restoreModelKey.key
          const oldLevel = plan.restoreModelKey.level
          // R0-P2-3：唯一写回 = 被删的 {key: oldLevel}；其余键取撤销时刻的最新
          // view.value.models（同值写入 = 无变化），不回滚他人写入。
          const latestView = viewRef.current
          const latestValue = latestView !== null && latestView !== undefined && typeof latestView === 'object' ? latestView.value : undefined
          const currentModels = latestValue !== null && latestValue !== undefined && typeof latestValue === 'object'
            && latestValue.models !== null && typeof latestValue.models === 'object' && !Array.isArray(latestValue.models)
            ? latestValue.models
            : {}
          // 该 key 已被他人重新添加 → 本键直接覆盖为原值（其余键仍按当前值写）。
          overwroteExisting = Object.prototype.hasOwnProperty.call(currentModels, key)
          patch = { models: { ...currentModels, [key]: oldLevel } }
        }
        if (Array.isArray(plan.restoreModelKeys) && plan.restoreModelKeys.length > 0) {
          const latestView = viewRef.current
          const latestValue = latestView !== null && latestView !== undefined && typeof latestView === 'object' ? latestView.value : undefined
          const currentModels = latestValue !== null && latestValue !== undefined && typeof latestValue === 'object'
            && latestValue.models !== null && typeof latestValue.models === 'object' && !Array.isArray(latestValue.models)
            ? latestValue.models
            : {}
          patch = { models: { ...currentModels } }
          for (const entry of plan.restoreModelKeys) {
            overwroteExisting = overwroteExisting || Object.prototype.hasOwnProperty.call(currentModels, entry.key)
            patch.models[entry.key] = entry.level
          }
        }
        if (plan.restoreResetKeys !== undefined) {
          const latestView = viewRef.current
          const latestValue = latestView !== null && latestView !== undefined && typeof latestView === 'object' ? latestView.value : undefined
          const currentModels = latestValue !== null && latestValue !== undefined && typeof latestValue === 'object'
            && latestValue.models !== null && typeof latestValue.models === 'object' && !Array.isArray(latestValue.models)
            ? latestValue.models
            : {}
          const restore = plan.restoreResetKeys
          const modelKeys = Object.keys(restore.models)
          if (modelKeys.length > 0) {
            patch = { models: { ...currentModels } }
            for (const key of modelKeys) patch.models[key] = restore.models[key]
          }
          const ops = []
          for (const [key, value] of Object.entries(restore.params)) ops.push({ op: 'set', path: ['modelParams', key], value })
          for (const [key, value] of Object.entries(restore.inputs)) ops.push({ op: 'set', path: ['modelInput', key], value })
          plan.ops = ops
        }
        if (plan.restoreModelParams !== undefined) {
          const ops = []
          for (const [key, value] of Object.entries(plan.restoreModelParams.set)) ops.push({ op: 'set', path: ['modelParams', key], value })
          for (const key of plan.restoreModelParams.unset) ops.push({ op: 'unset', path: ['modelParams', key] })
          plan.ops = ops
        }
        if (plan.restoreModelInputs !== undefined) {
          const ops = []
          for (const [key, value] of Object.entries(plan.restoreModelInputs)) ops.push({ op: 'set', path: ['modelInput', key], value })
          plan.ops = ops
        }
        const steps = []
        if (patch !== null) steps.push(() => api.settings.update({ ns, patch }))
        if (Array.isArray(plan.ops) && plan.ops.length > 0) steps.push(() => api.settings.mutate({ ns, ops: plan.ops }))
        steps.reduce((chain, step) => chain.then(() => step().then((response) => {
          if (!response || !response.result || response.result.ok !== true) {
            const error = response && response.result ? response.result.error : undefined
            throw new Error((error && error.message) || t('unknownErr'))
          }
        })), Promise.resolve())
          .then(() => {
            refresh()
            showToast({
              message: overwroteExisting ? t('undoRestoredOverride') : t('undoSucceeded'),
              kind: 'ok',
              dismissMs: 3000,
            })
          })
          .catch((error) => {
            showToast({ message: t('saveFail', (error && error.message) || t('unknownErr')), kind: 'bad' })
          })
          .then(() => setBusy(false))
      }

      const change = (patch) => {
        const ns = HOST_REMOTE_CONTRACT.namespaces.self
        const current = view !== null && isObject(view.value) ? view.value : {}
        let call
        // 删除模型级默认：update 是深合并（无法删键），改走 mutate unset
        // （ns 改读镜像段 namespaces.self——R-1，值等值零行为变更）
        if (patch.removeModelKey !== undefined || patch.removeModelKeys !== undefined) {
          const keys = Array.isArray(patch.removeModelKeys) ? patch.removeModelKeys : [patch.removeModelKey]
          const ops = []
          for (const key of keys) {
            if (typeof key !== 'string' || key === '') continue
            ops.push({ op: 'unset', path: ['models', key] })
          }
          if (ops.length === 0) return
          call = api.settings.mutate({ ns, ops })
        } else if (patch.removeModelEffortKeys !== undefined) {
          const keys = Array.isArray(patch.removeModelEffortKeys) ? patch.removeModelEffortKeys : []
          const ops = []
          for (const key of keys) {
            if (typeof key === 'string' && key !== '') ops.push({ op: 'unset', path: ['models', key] })
          }
          if (ops.length === 0) return
          call = api.settings.mutate({ ns, ops })
        } else if (patch.removeModelInputKeys !== undefined) {
          const keys = Array.isArray(patch.removeModelInputKeys) ? patch.removeModelInputKeys : []
          const ops = []
          for (const key of keys) {
            if (typeof key === 'string' && key !== '') ops.push({ op: 'unset', path: ['modelInput', key] })
          }
          if (ops.length === 0) return
          call = api.settings.mutate({ ns, ops })
        } else if (patch.resetModelKey !== undefined || patch.resetModelKeys !== undefined) {
          // 恢复此模型默认（UX-004/R2）：清掉全部真实 key 在 models / modelParams / modelInput 的覆盖。
          const keys = Array.isArray(patch.resetModelKeys) ? patch.resetModelKeys : [patch.resetModelKey]
          const ops = []
          for (const key of keys) {
            if (typeof key !== 'string' || key === '') continue
            if (isObject(current.models) && Object.prototype.hasOwnProperty.call(current.models, key)) ops.push({ op: 'unset', path: ['models', key] })
            if (isObject(current.modelParams) && Object.prototype.hasOwnProperty.call(current.modelParams, key)) ops.push({ op: 'unset', path: ['modelParams', key] })
            if (isObject(current.modelInput) && Object.prototype.hasOwnProperty.call(current.modelInput, key)) ops.push({ op: 'unset', path: ['modelInput', key] })
          }
          if (ops.length === 0) return
          call = api.settings.mutate({ ns, ops })
        } else if (patch.modelParams !== undefined) {
          // 参数包按 key 整体 set（深合并 update 无法把「跟随默认」删掉的字段清除）。
          const entry = isObject(patch.modelParams) ? patch.modelParams : {}
          const keys = Array.isArray(entry.keys) ? entry.keys : [entry.key]
          const ops = []
          for (const key of keys) {
            if (typeof key !== 'string' || key === '') continue
            ops.push({ op: 'set', path: ['modelParams', key], value: isObject(entry.params) ? entry.params : {} })
          }
          if (ops.length === 0) return
          call = api.settings.mutate({ ns, ops })
        } else if (patch.defaultsParams !== undefined) {
          const entry = isObject(patch.defaultsParams) ? patch.defaultsParams : {}
          const ops = []
          if (typeof entry.preset === 'string') ops.push({ op: 'set', path: ['defaults', 'preset'], value: entry.preset })
          ops.push({ op: 'set', path: ['defaults', 'params'], value: isObject(entry.params) ? entry.params : {} })
          call = api.settings.mutate({ ns, ops })
        } else {
          call = api.settings.update({ ns, patch })
        }
        const undo = view !== null ? undoPlanFor(patch, current) : null
        setBusy(true)
        showToast(null)
        call.then((response) => {
          if (!response.result.ok) {
            showToast({ message: t('saveFail', (response.result.error && response.result.error.message) || t('unknownErr')), kind: 'bad' })
            // 失败回滚 UI：重新读取宿主投影，让控件回到服务端真实值（不做乐观写）。
            refresh()
          } else {
            refresh()
            showToast({
              message: t('savedNotice'),
              kind: 'ok',
              actionLabel: undo !== null ? t('undoAction') : undefined,
              onAction: undo !== null ? () => runUndo(undo) : undefined,
              dismissMs: 3000,
            })
          }
        }).catch(() => { showToast({ message: t('saveFailShort'), kind: 'bad' }) }).then(() => setBusy(false))
      }

      // MAINT-022 R0-F1：数据面失败（describe 信封 ok:false / 适配层 fail-loud）
      // 时 view 恒 null——错误提示必须在 loading 态渲染，否则页面永远停在
      // 「加载中…」（审查实测证伪的原实现：notice 只在 loaded 视图渲染）。
      // 全页仅此一处 Toast（重构后不再有第二处 notice 渲染点）。
      if (view === null) {
        return el('div', { className: 'rl-root rl-page' },
          toast !== null
            ? el(Toast, { message: toast.message, kind: toast.kind, actionLabel: toast.actionLabel, onAction: toast.onAction })
            : el('div', { className: 'rl-loading' }, t('loading')))
      }

      const value = view.value || {}
      const enabled = value.enabled !== false
      const level = LEVELS.includes(value.level) ? value.level : 'high'
      const feed = modelsFeed !== null && modelsFeed !== undefined && modelsFeed.state === 'ok' ? modelsFeed.data : null
      const modelRows = buildModelRows({ feed, catalog, value, stats })
      const deepseekText = summary === null || summary.deepseek === null
        ? t('dsUnset')
        : t('dsSet', levelLabel(summary.deepseek, lang))
      // 028-F2：值核对——路由当前值 ≠ 全局目标时如实警示（warning 色 + ≠全局标注）
      const routeList = summary !== null && Array.isArray(summary.routes) ? summary.routes : []
      const mismatched = routeList.length > 0 && routeList.some((r) => r.level !== level)
      const routesText = summary === null
        ? ''
        : (routeList.length === 0
            ? t('zeroRoutes')
            : routeList.map((r) => r.level === level
                ? t('routeItem', r.name, levelLabel(r.level, lang))
                : t('routeItemMismatch', r.name, levelLabel(r.level, lang), levelLabel(level, lang))).join(t('semiSep')))
      const appliedText = summary === null
        ? t('summarizing')
        : t('appliedSummary', routesText, String(modelRows.length), deepseekText)
      const impact = computeImpact({
        level,
        catalog,
        probeEfforts: value.probeEfforts,
        lastProbe: stats !== null && typeof stats === 'object' ? stats.lastProbe : undefined,
      })

      const defaults = isObject(value.defaults) ? value.defaults : {}
      const defaultsParams = isObject(defaults.params) ? defaults.params : {}
      const preset = typeof defaults.preset === 'string' ? defaults.preset : undefined
      const registryParams = normalizeParamRegistry(feed !== null ? feed.params : undefined)
      const modalities = normalizeModalityRegistry(feed !== null ? feed.modalities : undefined)
      const contract = feed !== null && isObject(feed.contractHealth)
        ? feed.contractHealth
        : (stats !== null && isObject(stats.contractHealth) ? stats.contractHealth : undefined)
      const routeCount = new Set(modelRows.map((row) => row.provider)).size
      const overriddenCount = modelRows.filter((row) => row.overridden === true).length
      const panelProps = (id) => ({
        id: 'rl-panel-' + id,
        role: 'tabpanel',
        'aria-labelledby': 'rl-tab-' + id,
        hidden: activeTab !== id,
        className: 'rl-panel',
      })

      return el('div', { className: 'rl-root rl-page' },
        el(PageHeader, {
          t, lang, enabled, level, summary, contractWarn, probe,
          onRefresh: refresh,
          refreshing,
          routeCount,
          modelCount: modelRows.length,
          overriddenCount,
        }),
        // MAINT-049 R3：模型目录不可用 → 可见告警行（不只把按钮灰掉）。文案含
        // 两条远端绑定、实际失败原因与自有端点状态，用户可直接据此报告版本组合。
        probeBlockedReason !== ''
          ? el('div', { className: 'rl-status rl-status-bad', role: 'alert', 'data-probe-blocked': '1' }, probeBlockedReason)
          : null,
        el(Overview, { t, lang, level, rows: modelRows, params: registryParams, defaultsParams, contract }),
        el(TabBar, { t, active: activeTab, onChange: setActiveTab }),
        el('section', panelProps('models'),
          el(Card, { title: t('modelManagement') },
            el('div', { className: 'rl-field-hint' }, t('modelsSubtitle')),
            el(ModelWorkbench, {
              t, lang, narrow, view, modelsFeed, catalog, stats,
              params: registryParams,
              modalities,
              defaultsParams,
              onChange: change,
              busy,
            })),
          el(Disclosure, { summary: t('advancedKeyEditor') },
            el(ModelDefaults, {
              view,
              onChange: change,
              models: catalog,
              lastProbe: stats !== null && typeof stats === 'object' ? stats.lastProbe : undefined,
              t,
            }))),
        el('section', panelProps('defaults'),
          DefaultsPanel({
            t, lang, view, enabled, level, summary, appliedText, mismatched, impact, catalog, busy,
            onChange: change,
            params: registryParams,
            defaultsParams,
            preset,
          })),
        el('section', panelProps('observability'),
          el('div', { className: 'rl-hint' }, t('observabilityHint')),
          el(StatsPanel, {
            stats,
            statsFailed,
            probe,
            t,
            // FEAT-004（§10.1）：persisted 三态判定要 provider 名集合（describe 实测值）
            piAiProviders: summary !== null && Array.isArray(summary.piAiProviders) ? summary.piAiProviders : [],
            paused,
            onTogglePause: () => setPaused((previous) => previous !== true),
          }),
          el(Disclosure, { summary: t('hintSummary') },
            el('div', { className: 'rl-hint' },
              t('pageHintMain'),
              t('pageHintRoute'),
              t('statsHint')))),
        el('section', panelProps('diagnostics'),
          el(DiagnosticsPanel, {
            t, lang, stats, statsFailed, modelsFeed,
            params: registryParams,
            modalities,
            probe,
            clientRows,
          })),
        toast !== null
          ? el(Toast, { message: toast.message, kind: toast.kind, actionLabel: toast.actionLabel, onAction: toast.onAction })
          : null,
      )
    }

    // ── host-compat 客户端镜像段（SINGLE-SOURCE-MIRROR）────────────────────────
    // 与 lib/host-compat.js 的 HOST_REMOTE_CONTRACT 同源；由
    // test/host-compat-single-source.test.mjs 加载两平面真实工件 deep-equal 锚定，
    // 任何一侧漂移即 CI 红。本段只允许数据字面量，禁止逻辑。dsh 升级时与
    // host-compat.js 同一变更单元内同步修改（FEAT-001，设计 §3.3 方案 A——
    // 宿主 makeRequire 无文件系统解析，客户端无法 require 共享模块，只能镜像）。
    // 本段必须留在 client.js 工厂内（cordis 入口契约：inject 从入口导出）。
    const HOST_REMOTE_CONTRACT = {
      faces: { settings: 'remote.settings', session: 'remote.session', models: 'remote.models' },
      clientInject: ['slots', 'locale', 'remote', 'remote.settings', 'remote.session'],
      namespaces: { self: 'llm-reasoning', deepseek: 'llm-deepseek', deepseekAccount: 'llm-deepseek-account', piAi: 'llm-pi-ai', agentDefaultModel: 'agent-default-model' },
      methods: {
        'settings.describe': { arity: 0, params: [] },
        'settings.update': { arity: 3, params: ['ns', 'patch', 'expectedRevision'], thirdParamAcceptsUndefined: true },
        'settings.replace': { arity: 3, params: ['ns', 'section', 'expectedRevision'], thirdParamAcceptsUndefined: true },
        'settings.mutate': { arity: 3, params: ['ns', 'ops', 'expectedRevision'], thirdParamAcceptsUndefined: true, opShapes: ['set', 'unset'] },
        'session.modelCatalog': { arity: 0, params: [], since: '0.1.2-rc.1', until: '0.3.0-rc.2', legacy: true },
        'models.catalog': { arity: 0, params: [], since: '0.3.0-rc.2' },
      },
      responseEnvelope: 'direct:{ok,value|error}',
      legacyEnvelope: '{result:{ok,value|error}}',
    }

    // ── MAINT-022：宿主客户端面适配（DSH 0.1.1-rc.x → 0.1.2-rc.1）────────────
    // 用户报障（2026-09-05，截图 sha256:f3515191）：设置 → 统一推理等级内容区
    // 整页空白（导航项在）。RCA（宿主源码实证 + 同源先例 dsh-agent-router
    // FIX-028 f0438f9 用户复验通过）：
    //  · dsh-client-connection 0.1.2-rc.1 lib/client.js:4754-4825 的 connection
    //    handle 仅 isLoopback/generation/state/rpc/reconnect/
    //    registerGenerationSource/start——`api` 字段已移除；旧实现
    //    `const api = ctx.get('connection').api` → undefined → ReasoningPage
    //    首次数据调用同步抛 TypeError → dsh-client-ui-renderer SlotErrorBoundary
    //    捕获（渲染空 div + 条目退位）→ 内容区空白。
    //  · 新面 = dsh-api-remotes typed remote 命名空间：remote.settings
    //    （describe/update/replace/mutate——位置参数 + {ok, value|error} 直面）+
    //    remote.session.modelCatalog（ModelCatalog.groups 形状与旧
    //    api.llm.models 的 groups 一致）。官方消费先例：
    //    dsh-client-ui-settings-models 静态 inject remote.credentials/llm/settings。
    //  · MAINT-025 元数契约（根因报告 docs/retro/rca-MAINT-025.md——本文件
    //    曾漏第三参，每次设置写入被宿主网关元数守卫确定性拒绝）：describe/
    //    modelCatalog 零参；update/mutate/replace 三参（ns, patch/ops/section,
    //    expectedRevision）——第三参必须占位（.d.ts 为 number|undefined，非
    //    optional），值可 undefined（宿主文档化语义 "undefined writes
    //    unconditionally"，事实源 dsh-api-settings-controller lib/index.js）。
    //    客户端网关在 RPC 发起前严格校验元数（dsh-api-gateway lib/client.js
    //    元数守卫段，values.length !== parameters.length 即 throw）——任何转发
    //    改动先跑判别测试 test/host-face-contract.test.mjs（真实宿主工件判别）。
    //  · MAINT-035（0.2.0-rc.2 复核，消费面零改动）：describe RPC result 实证
    //    形状 = {writable, hasDocument, namespaces:[描述符]}（dsh-api-remotes
    //    settings describe result schema）——页面消费 response.result.value.
    //    namespaces 包装不变；描述符字段为超集（ns/schema/revision/value/base/
    //    user/autoGenerate/applies——新增字段透传无碍），rl/pi/ds 消费点
    //    （.value.providers、.value.reasoningEffort 路径）不变。
    // 本适配层把新面收敛成页面既有消费面（旧信封 {result:{ok,value?,error?}}），
    // 页面/组件消费点零改动；调用时惰性解析 ctx.get('remote.*')（服务重挂后取
    // 最新，不缓存旧引用）；命名空间缺失 = 宿主版本不兼容 → fail-loud（结构化
    // 错误进页面「读取失败」行，禁裸 TypeError 击穿面板——P8，先例 FIX-028）。
    function hostApiFace(ctx) {
      const faceOf = (name) => {
        const viaGet = ctx.get(HOST_REMOTE_CONTRACT.faces[name])
        return viaGet !== undefined ? viaGet : (ctx.remote ? ctx.remote[name] : undefined)
      }
      const unavailable = (name) => {
        throw new Error(`dsh-reasoning-level: host remote face "${name}" 不可用——宿主 remote.${name} 命名空间未挂载或插件版本与宿主不兼容`)
      }
      const envelopeOf = (response) => {
        if (response && typeof response === 'object' && typeof response.ok === 'boolean') {
          return {
            result: {
              ok: response.ok,
              ...(response.ok
                ? { value: response.value }
                : { error: response.error && response.error.message ? response.error : { message: errorText(response.error !== undefined ? response.error : response) } }),
            },
          }
        }
        return { result: { ok: false, error: { message: `dsh-reasoning-level: host remote answered ${String(response)}` } } }
      }
      // MAINT-049：模型目录归一与结构化失败（错误文案必须点名绑定、实际形状与
      // 可操作方向，禁止裸 TypeError / 静默空目录——P8）。
      const describeShape = (value) => {
        if (value === null) return 'null'
        if (Array.isArray(value)) return `array(${value.length})`
        if (typeof value !== 'object') return typeof value
        const keys = Object.keys(value)
        return `object{${keys.length > 0 ? keys.slice(0, 8).join(',') : '空'}}`
      }
      const catalogFailure = (binding, message) => ({
        result: { ok: false, error: { message: `dsh-reasoning-level: ${binding} ${message}` } },
      })
      /**
       * 错误文本归一（MAINT-049 F4c）：error.message 非字符串时禁止退化成
       * "[object Object]"——优先字符串 message，其次 JSON.stringify 保真结构
       * （纯对象错误如 {code:'E_GATEWAY'} 可直接用于报障），最后 String(error.message ?? error)。
       */
      const errorText = (error) => {
        if (typeof error === 'string') return error
        if (error !== null && typeof error === 'object') {
          if (typeof error.message === 'string' && error.message !== '') return error.message
          try {
            const serialized = JSON.stringify(error)
            if (typeof serialized === 'string' && serialized !== '') return serialized
          } catch (serializationError) {
            // 循环引用/不可序列化：继续走下面的兜底
          }
        }
        return String(error !== null && error !== undefined && error.message !== undefined ? error.message : error)
      }
      const catalogThrown = (binding, error) => {
        const raw = errorText(error)
        return { result: { ok: false, error: { message: `dsh-reasoning-level: ${binding} 调用失败：${raw}` } } }
      }
      /**
       * 模型目录响应归一 → 页面消费面 {result:{ok,value:{groups,failures}}}。
       * 0.3.0-rc.2 实证返回 {ok,value|error} 信封（api-gateway invoke），但这里
       * 仍「信封优先、裸值兜底」双兼容（防网关未来摊平 direct 结果）；binding
       * 只用于失败文案。0.3.0 的 ModelCatalog 类型**包含** failures 字段
       * （dsh-api-settings-controller/src/types.ts 87-92）——归一必须透传
       * （非数组才兜底 []），不得写死 []。groups 必须是数组：非数组与缺字段
       * 同属形状断裂（静默成 [] 会把「宿主实现变更」伪装成「空目录」）。
       */
      const normalizeCatalog = (response, binding) => {
        let value = response
        if (isObject(response) && typeof response.ok === 'boolean') {
          if (!response.ok) {
            const failure = errorText(response.error !== undefined ? response.error : '未知错误')
            return catalogFailure(binding, `调用失败：${failure}`)
          }
          value = response.value
        }
        if (!isObject(value)) {
          return catalogFailure(binding, `返回形状不符——期望对象 {groups:[…]}（或信封 {ok,value}），实得 ${describeShape(value)}（宿主版本不兼容或网关实现变更）`)
        }
        if (!Object.prototype.hasOwnProperty.call(value, 'groups')) {
          const keys = Object.keys(value)
          return catalogFailure(binding, `返回形状不符——缺少 groups 字段（实得 ${describeShape(value)}；顶层键：${keys.length > 0 ? keys.join(',') : '无'}；宿主版本不兼容）`)
        }
        if (!Array.isArray(value.groups)) {
          const keys = Object.keys(value)
          return catalogFailure(binding, `返回形状不符——groups 字段不是数组（实得 groups=${describeShape(value.groups)}；顶层键：${keys.length > 0 ? keys.join(',') : '无'}；宿主版本不兼容）`)
        }
        return {
          result: {
            ok: true,
            value: {
              groups: value.groups,
              failures: Array.isArray(value.failures) ? value.failures : [],
            },
          },
        }
      }
      const requireSettings = () => {
        const settings = faceOf('settings')
        if (!settings || typeof settings.describe !== 'function' || typeof settings.update !== 'function' || typeof settings.mutate !== 'function') unavailable('settings')
        return settings
      }
      // FEAT-010 切片 B：诊断页能力矩阵的客户端事实源。**不缓存**（服务重挂后
      // face 引用会变）；返回纯数据快照，页面不 import 宿主模块。
      const facesSnapshot = () => clientCapabilitySnapshot(ctx, faceOf)
      return {
        facesSnapshot,
        settings: {
          describe: async () => envelopeOf(await requireSettings().describe()),
          update: async (payload) => {
            const input = payload && typeof payload === 'object' ? payload : {}
            // MAINT-025 F1：三参元数契约——expectedRevision 必须占位（值可
            // undefined = 无条件写入；2 参转发会被宿主网关元数守卫拒绝）。
            return envelopeOf(await requireSettings().update(input.ns, input.patch, input.expectedRevision))
          },
          mutate: async (payload) => {
            const input = payload && typeof payload === 'object' ? payload : {}
            return envelopeOf(await requireSettings().mutate(input.ns, Array.isArray(input.ops) ? input.ops : [], input.expectedRevision))
          },
        },
        llm: {
          models: async () => {
            // ① 新面（0.3.0-rc.2+）：remote.models.catalog。仅当命名空间/方法
            // 不存在才回退——调用抛出的业务错误不回退（否则会把新宿主上的真实
            // 失败掩盖成 legacy 空目录）。
            const modelsFace = faceOf('models')
            if (modelsFace && typeof modelsFace.catalog === 'function') {
              try {
                return normalizeCatalog(await modelsFace.catalog(), 'remote.models.catalog')
              } catch (error) {
                return catalogThrown('remote.models.catalog', error)
              }
            }
            // ② legacy（≤0.2.x）：remote.session.modelCatalog——信封处理一致
            // （仍要求直面信封 {ok,value|error}，不做裸值兜底）。与 MAINT-022
            // 时期有两处有意差异（R3 改进，勿回退）：错误文案前缀改为
            // remote.session.modelCatalog；旧实现的 reject 改为 result.ok=false
            // （页面按结构化失败渲染可见告警，不再被 catch 吞成裸异常）。
            const sessionFace = faceOf('session')
            if (sessionFace && typeof sessionFace.modelCatalog === 'function') {
              try {
                const catalog = await sessionFace.modelCatalog()
                if (!catalog || typeof catalog !== 'object' || typeof catalog.ok !== 'boolean') {
                  return { result: { ok: false, error: { message: 'dsh-reasoning-level: remote.session.modelCatalog 直面响应形状不符' } } }
                }
                if (!catalog.ok) return envelopeOf(catalog)
                const value = catalog.value ?? {}
                return { result: { ok: true, value: { groups: Array.isArray(value.groups) ? value.groups : [], failures: Array.isArray(value.failures) ? value.failures : [] } } }
              } catch (error) {
                return catalogThrown('remote.session.modelCatalog', error)
              }
            }
            // ③ 两条绑定都不可用：点名两条绑定 + 宿主版本不兼容含义（P8 可操作）。
            return {
              result: {
                ok: false,
                error: {
                  message: `dsh-reasoning-level: host remote 模型目录绑定不可用——已尝试 ${REMOTE_MODEL_CATALOG_BINDINGS.join(' 与 ')} 均未挂载（宿主版本不兼容：0.3.0+ 提供 remote.models.catalog，≤0.2.x 提供 remote.session.modelCatalog；请升级 DSH 或换用匹配的插件版本）`,
                },
              },
            }
          },
        },
      }
    }

    // C2 触点单一事实位：镜像段的 clientInject 拷贝（拷贝而非引用，防外部变更）。
    // MAINT-049：0.3.0 起模型目录新面是 remote.models，但该命名空间**不**进
    // inject——runner 激活门控等待不可满足会让 ≤0.2.x 宿主整插件不加载；
    // hostApiFace 在调用时惰性解析，两条绑定任一在场即可工作。
    const inject = [...HOST_REMOTE_CONTRACT.clientInject]

    function apply(ctx) {
      // 样式只注入一次；页面首帧再调（见 ReasoningPage）覆盖 HMR/重挂载。
      ensureStyles()
      // MAINT-022：宿主 0.1.2-rc.1 起 connection.api 已移除——统一经 remote.*
      // 命名空间适配（hostApiFace 单点）。旧实现 `ctx.get('connection').api`
      // 升级后恒 undefined（页面加载失败，用户截图实证），已删除（P5：被取代
      // 路径禁止并存）。inject 声明同时拿到两点保证：runner 激活门控等待
      // 命名空间就绪（页面永不早于宿主面加载）、属性面可见（官方先例
      // dsh-client-ui-settings-models 静态 inject）。
      const api = hostApiFace(ctx)
      const locale = ctx.get('locale')
      let localeValue = 'zh'
      if (locale !== undefined && typeof locale.getSnapshot === 'function') {
        try {
          const snap = locale.getSnapshot()
          if (snap !== undefined && snap.active !== undefined) localeValue = snap.active
        } catch (error) { /* 快照读取失败回退 zh */ }
      }
      const t = makeT(localeValue)
      ctx.slots.inject('settings.section', () => ctx.slots.register(
        { name: 'settings.section', id: 'reasoning-level', order: 12, label: () => t('title') || '统一推理等级' },
        (props) => el(ReasoningPage, { api: props.api !== undefined ? props.api : api, t: props.t !== undefined ? props.t : t }),
      ))
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
