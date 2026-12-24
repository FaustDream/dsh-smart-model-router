/**
 * 智能模型路由 · 应用内用量统计
 *
 * 出现在「插件 → 智能模型路由」详情页的一个区块，直接展示智能路由专用用量。
 * 数据来自 Host 已注册的 GET /smart-router/v5/events（同源 fetch，带自定义头）。
 * 普通客户端模块：window.__ModuleLoader__.load + ctx.slots，不 import 任何 DSH 客户端包。
 */
window.__ModuleLoader__.load({
  id: 'dsh-smart-model-router',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState, useCallback, useRef } = React

    const NAME = 'dsh-smart-model-router'
    const inject = ['slots']

    const L = {
      zh: {
        title: '智能路由用量（仅智能会话）',
        viewLabel: '智能路由', viewTitle: '智能模型路由', viewHint: '与 DSH 智能模型路由插件共享同一份运行时数据，只读展示。', viewHitRate: '缓存命中率',
        viewStatus: '实时状态', viewEvents: '事件流 · 最近的路由决策', viewTime: '时间', viewRole: '用途', viewRoute: '从 → 到', viewReason: '说明', viewSession: '会话',
        viewNoEvents: '暂无事件。路由决策、难度降级、视觉分流、粗加工、菜单开关等都会记到这里。',
        viewCurrent: '当前会话用量', viewPeak: '峰时', viewOffPeak: '谷时', viewAll: '本会话全部调用', viewSmart: '智能路由用量（仅当前会话）', viewSessionHint: '仅统计当前会话；峰/谷按调用时刻的北京时间时段。',
        calls: '智能调用', input: '输入 token', output: '输出 token', cache: '缓存读取', cost: '估算费用', saved: '相对主模型已省',
        byRole: '按用途', byModel: '按模型', role: '用途', model: '模型',
        rPrimary: '主模型（闲时/峰时）', rVision: '截图/图片识别', rSubagent: '子智能体', rReader: '文档摘要',
        rDifficulty: '难度路由（简单任务→便宜模型）', rDistill: '大内容粗加工',
        empty: '暂无数据。当某个会话开启「智能选择」并产生调用后，这里会自动显示。',
        refresh: '刷新', refreshed: '已刷新', failed: '读取失败',
        menuLabel: '智能选择', menuOn: '已开启', menuOff: '已关闭', menuBusy: '切换中…',
        menuPaneLabel: '开启智能选择',
        menuDesc: '开启后本会话由智能路由按规则选模型；未开启的会话完全不受影响。',
        cfg: {
          title: '智能模型路由',
          loading: '加载中…', probing: '自检中…',
          // 顶部状态
          effective: '生效模式', selftest: '自检', peakNow: '当前时段',
          on: '已开启', off: '已关闭', route: '路由', observe: '观察', idle: '空闲', high: '高峰',
          passed: '通过', failed: '未通过', unknown: '未知',
          runTest: '运行自检',
          // 模型搭配
          modelsTitle: '模型搭配',
          readModels: '已读取 %s 个订阅 · %s 个模型',
          readModelsNone: '未读取到模型，请先在 DSH「设置 → 模型」启用订阅',
          refreshModels: '刷新模型',
          presetTitle: '快速配置',
          presetHsyq: '火山方舟',
          presetHsyqDesc: '用火山方舟默认模型搭配',
          presetSmart: '智能配置',
          presetSmartDesc: '按价格与能力从全部模型自动挑选',
          presetApply: '应用',
          presetApplying: '应用中…',
          presetCurrent: '当前',
          presetPrimary: '主模型：%s',
          presetOnlyModels: '只替换模型搭配，不改开关与路由模式',
          presetDone: '已应用：主模型 %s；候选池 %s 个；读取 %s 个模型 / %s 个订阅',
          presetNoHsyq: '未找到火山方舟（hsyq）模型',
          presetNoModels: '未读取到可用模型',
          presetUnavailable: '不可用',
          modelsAll: '全部模型（%s）',
          colModel: '模型', colProvider: '订阅', colCap: '能力', colPrice: '空闲价 入/出',
          priceUnknown: '未定价', priceFree: '免费',
          capCtx: '上下文 %sK', capImage: '图片', capEfforts: '推理 %s 档',
          modelsEmpty: '暂无模型',
          offPeak: '空闲主模型', peak: '高峰主模型',
          candidate: '候选池', candidateHint: '难度分流时按价格从低到高选；也是允许路由的模型白名单',
          vision: '视觉分流', visionHint: '截图 / 图片请求改用便宜的视觉模型', visionModels: '视觉模型',
          pin: '子智能体', pinHint: '子智能体启动时用经济模型', subagent: '子智能体模型',
          smartRead: '文档摘要', smartReadHint: 'smart_read 工具：便宜模型读大文档并返回摘要', readerModels: '摘要模型',
          distill: '内容粗加工', distillHint: '大内容先由便宜模型提炼，再交主模型处理', distillModels: '粗加工模型',
          choose: '请选择模型', current: '当前值（目录外）', noneSelected: '未选择', done: '完成',
          outside: '不在订阅目录里', nModels: '个',
          priority: '优先顺序：', firstUse: '首选', up: '↑', down: '↓', upHint: '上移', downHint: '下移', remove: '移除',
          addModel: '勾选添加；顺序即优先级', dup: '已在列表中',
          // 路由设置
          routingTitle: '路由设置',
          mode: '路由模式', modeObserve: '观察（不改模型）', modeRoute: '路由（按规则选模型）',
          modeHint: '仅对开启「智能选择」的会话生效',
          reasoning: '推理等级', reasoningHint: '仅对声明了该档位的模型生效',
          difficulty: '难度分流', difficultyHint: '简单任务用便宜候选，复杂任务用主模型',
          sensConservative: '保守', sensBalanced: '均衡', sensAggressive: '激进', sensCustom: '自定义',
          diffHint: '保守=只放最简单任务；激进=更多任务用便宜模型',
          // 高级设置
          advancedTitle: '高级设置', advancedHint: '默认值即可正常使用，一般无需修改',
          adaptiveTitle: '自适应与结果校验',
          adaptive: '自适应避让', adaptiveMinSamples: '最少样本', adaptiveMinSuccessRate: '最低成功率',
          adaptiveHint: '按「任务类型 × 模型」的成功率避开不健康候选；样本不足不判断。',
          cacheAffinity: '缓存亲和', cacheAffinityMinTokens: '缓存阈值 tokens', cacheAffinityHint: '缓存量大时不轻易换模型',
          verify: '结果校验', verifyBufferMaxChars: '缓冲上限 字符', verifyHint: 'json / 代码先校验，失败回主模型',
          emptyOutput: '空输出判失败', truncated: '截断判失败',
          feedback: '纠偏反馈', feedbackPenaltyStep: '纠偏步长', modelPenaltyDecayHours: '惩罚衰减 小时', feedbackHint: '在用量页标记降级好坏，系统据此调整难度分',
          numInvalid: '数值无效',
          // 保存与提示
          saveModels: '保存模型配置', saved: '已保存', saveFail: '保存失败', actionFail: '操作失败',
          cooldownRetry: '自检冷却中：约 %s 秒后可重试', cooldownPassed: '自检已通过；约 %s 秒后可再次运行', selftestRunning: '自检进行中，请稍候',
          // 价格
          pricesTitle: '模型价格', pricesSub: '火山方舟快照 · 元 / 百万 token',
          editPrices: '编辑价格', savePrices: '保存价格', resetPrices: '恢复快照', closePrices: '收起',
          priceColModel: '模型', priceColOff: '空闲 入 / 出 / 缓存', priceColPeak: '高峰 入 / 出 / 缓存',
          priceTitles: ['输入', '输出', '缓存读'], priceInvalid: '价格必须是 0~1000000 的数字',
          // 用量页沿用
          provider: '服务商', status: '运行状态',
          netSaved: '净节省（已省 − 失败浪费）', wasted: '失败浪费（守门员判失败）', failedCalls: '失败调用',
          feedbackTitle: '纠偏反馈', feedbackGood: '好', feedbackWrongDown: '降过头', feedbackWrongUp: '降得不够',
          feedbackNote: '对最近一次难度降级结果标记：系统据此调整该任务类型的难度分与候选模型健康度（「降过头」少降级，「降得不够」多尝试便宜模型）。',
          feedbackDisabled: '纠偏反馈已在设置中关闭（enableFeedback=false）', feedbackEmpty: '暂无可反馈的降级记录', feedbackFail: '反馈失败', feedbackBusy: '提交中…', feedbackTotal: '累计反馈', feedbackPenalty: '当前难度惩罚',
          healthTitle: '模型健康度（按任务类型）', healthTask: '任务 × 模型', healthCalls: '调用', healthRate: '成功率', healthAvgMs: '平均耗时', healthCost: '费用', healthSaved: '已省', healthEmpty: '暂无样本（产生难度分流调用后统计）',
          distillStats: '本次提炼', distillOff: '关闭',
        },
        dm: {
          title: '默认路由模型配置（火山方舟）',
          ok: '默认模型齐全：主模型可用，备用池各有其一即可。',
          missing: '缺少默认模型，请补齐后再开启智能选择',
          providerMissing: '未检测到火山方舟（hsyq）订阅的模型：请先在 DSH「设置 → 模型」启用火山方舟订阅',
          addModel: '缺少必配「%s」：%s（火山方舟）',
          addPool: '「%s」没有可用模型，至少添加其中一个即可：%s',
          how: '在 DSH「设置 → 模型」启用对应订阅/模型后本页会自动刷新；备用池有一个就够，不需要全部都有。',
          shortAlert: '默认路由模型缺失 %s 项，请到「设置 → 智能模型路由」查看需要补的模型',
        },
        fb: {
          title: '反馈与使用情况（发给维护者）',
          desc: '写下建议或遇到的问题，插件会自动附带本机使用情况摘要，生成一份可复制/导出的反馈包；不联网、不自动上传，复制或下载后自行发送给我。',
          category: '反馈类型',
          catSuggestion: '功能建议', catSaving: '省钱与路由效果', catQuality: '回答质量', catBug: '异常 / 缺陷', catOther: '其他',
          message: '反馈内容', messagePlaceholder: '例如：某类任务降级后回答变差、希望增加某个开关、费用估算对不上……',
          contact: '联系方式（选填）', contactPlaceholder: '微信号 / 邮箱，便于回复你',
          includeUsage: '附带本机使用情况摘要（仅统计元数据，不含提示词、回答正文或文件）',
          submit: '生成反馈包', busy: '生成中…',
          emptyMessage: '请填写反馈内容', failFail: '生成失败', privacy: '本功能只在本机生成文件，不联网、不自动上报；费用为估算值。',
          generated: '反馈包已生成：请点「复制反馈包」或下载后发送给我',
          copy: '复制反馈包', copied: '已复制', copyFail: '复制失败，请展开预览后手动复制',
          downloadMd: '下载 .md', downloadJson: '下载 .json',
          preview: '查看反馈包内容', hidePreview: '收起预览',
          historyTitle: '本机反馈记录', historyEmpty: '暂无记录', delete: '删除', clear: '清空记录',
        },
      },
      en: {
        title: 'Smart routing usage (smart sessions only)',
        viewLabel: 'Smart routing', viewTitle: 'Smart model router', viewHint: 'Read-only view of the same runtime data as the DSH smart model router plugin.', viewHitRate: 'Cache hit rate',
        viewStatus: 'Live status', viewEvents: 'Event stream · recent routing decisions', viewTime: 'Time', viewRole: 'Role', viewRoute: 'From → to', viewReason: 'Reason', viewSession: 'Session',
        viewNoEvents: 'No events yet. Routing decisions, difficulty downgrades, vision routing, coarse processing and menu toggles appear here.',
        viewCurrent: 'Current-session usage', viewPeak: 'Peak', viewOffPeak: 'Off-peak', viewAll: 'All calls this session', viewSmart: 'Smart-router usage (this session only)', viewSessionHint: 'Only this session; peak/off-peak use Beijing time at call time.',
        calls: 'Smart calls', input: 'Input tokens', output: 'Output tokens', cache: 'Cache read', cost: 'Est. cost', saved: 'Saved vs. primary',
        byRole: 'By role', byModel: 'By model', role: 'Role', model: 'Model',
        rPrimary: 'Primary (off/peak)', rVision: 'Screenshot / image', rSubagent: 'Subagent', rReader: 'Doc summary',
        empty: 'No data yet. Enable Smart in a session and this fills in automatically.',
        refresh: 'Refresh', refreshed: 'Refreshed', failed: 'Load failed',
        menuLabel: 'Smart selection', menuOn: 'On', menuOff: 'Off', menuBusy: 'Switching…',
        menuPaneLabel: 'Enable smart selection',
        menuDesc: 'When on, smart routing selects models for this session by rule; sessions left off are untouched.',
        cfg: {
          title: 'Smart model router',
          loading: 'Loading…', probing: 'Testing…',
          effective: 'Effective mode', selftest: 'Self-test', peakNow: 'Period',
          on: 'On', off: 'Off', route: 'Route', observe: 'Observe', idle: 'Off-peak', high: 'Peak',
          passed: 'Passed', failed: 'Failed', unknown: 'Unknown',
          runTest: 'Run self-test',
          modelsTitle: 'Model mix',
          readModels: '%s subscriptions · %s models loaded',
          readModelsNone: 'No models yet — enable a subscription in DSH Settings → Models',
          refreshModels: 'Refresh models',
          presetTitle: 'Presets',
          presetHsyq: 'Volcengine Ark',
          presetHsyqDesc: 'Use the default Ark model mix',
          presetSmart: 'Smart',
          presetSmartDesc: 'Pick from all models by price and capability',
          presetApply: 'Apply',
          presetApplying: 'Applying…',
          presetCurrent: 'Current',
          presetPrimary: 'Primary: %s',
          presetOnlyModels: 'Replaces model choices only; switches and routing mode stay as they are',
          presetDone: 'Applied: primary %s; %s candidates; %s models / %s subscriptions read',
          presetNoHsyq: 'No Volcengine Ark (hsyq) models found',
          presetNoModels: 'No usable models found',
          presetUnavailable: 'Unavailable',
          modelsAll: 'All models (%s)',
          colModel: 'Model', colProvider: 'Subscription', colCap: 'Capability', colPrice: 'Off-peak in/out',
          priceUnknown: 'Unpriced', priceFree: 'Free',
          capCtx: 'ctx %sK', capImage: 'image', capEfforts: '%s reasoning levels',
          modelsEmpty: 'No models',
          offPeak: 'Off-peak primary', peak: 'Peak primary',
          candidate: 'Candidate pool', candidateHint: 'Cheapest-first for difficulty routing; also the allow-list',
          vision: 'Vision routing', visionHint: 'Use a cheap vision model for screenshots / images', visionModels: 'Vision models',
          pin: 'Subagents', pinHint: 'Use an economy model for subagents', subagent: 'Subagent models',
          smartRead: 'Doc summary', smartReadHint: 'smart_read tool: a cheap model summarizes large docs', readerModels: 'Summary models',
          distill: 'Coarse processing', distillHint: 'Distill large content with a cheap model before the primary', distillModels: 'Distill models',
          choose: 'Choose a model', current: 'Current value (outside catalog)', noneSelected: 'None selected', done: 'Done',
          outside: 'Not in subscription catalog', nModels: '',
          priority: 'Priority: ', firstUse: 'First', up: '↑', down: '↓', upHint: 'Move up', downHint: 'Move down', remove: 'Remove',
          addModel: 'Check to add; order = priority', dup: 'already in list',
          routingTitle: 'Routing',
          mode: 'Routing mode', modeObserve: 'Observe (no model changes)', modeRoute: 'Route (switch by rule)',
          modeHint: 'Applies only to sessions with Smart selection enabled',
          reasoning: 'Reasoning level', reasoningHint: 'Applied only to models that declare it',
          difficulty: 'Difficulty routing', difficultyHint: 'Simple tasks use cheap candidates; complex tasks stay on the primary',
          sensConservative: 'Conservative', sensBalanced: 'Balanced', sensAggressive: 'Aggressive', sensCustom: 'Custom',
          diffHint: 'Conservative = easiest tasks only; Aggressive = more tasks use cheap models',
          advancedTitle: 'Advanced', advancedHint: 'Defaults work fine; usually no need to change',
          adaptiveTitle: 'Adaptive & verification',
          adaptive: 'Adaptive avoidance', adaptiveMinSamples: 'Min samples', adaptiveMinSuccessRate: 'Min success rate',
          adaptiveHint: 'Skips unhealthy candidates by per-task/model success rate; low sample counts are ignored.',
          cacheAffinity: 'Cache affinity', cacheAffinityMinTokens: 'Cache threshold tokens', cacheAffinityHint: 'Think twice before switching with a large cache',
          verify: 'Result check', verifyBufferMaxChars: 'Buffer cap chars', verifyHint: 'Verify json / code first; fall back to primary on failure',
          emptyOutput: 'Empty output fails', truncated: 'Truncated fails',
          feedback: 'Correction feedback', feedbackPenaltyStep: 'Feedback step', modelPenaltyDecayHours: 'Penalty decay hours', feedbackHint: 'Mark downgrades in usage; difficulty scores adjust accordingly',
          numInvalid: 'Invalid number',
          saveModels: 'Save model config', saved: 'Saved', saveFail: 'Save failed', actionFail: 'Action failed',
          cooldownRetry: 'Self-test cooling down: retry in ~%s s', cooldownPassed: 'Self-test already passed; run again in ~%s s', selftestRunning: 'Self-test already running, please wait',
          pricesTitle: 'Model prices', pricesSub: 'Volcengine Ark snapshot · CNY / 1M tokens',
          editPrices: 'Edit prices', savePrices: 'Save prices', resetPrices: 'Reset to snapshot', closePrices: 'Close',
          priceColModel: 'Model', priceColOff: 'Off-peak in/out/cache', priceColPeak: 'Peak in/out/cache',
          priceTitles: ['input', 'output', 'cache read'], priceInvalid: 'Price must be a number from 0 to 1000000',
          provider: 'Provider', status: 'Status',
          netSaved: 'Net saved (saved − wasted)', wasted: 'Wasted on failed calls', failedCalls: 'Failed calls',
          feedbackTitle: 'Correction feedback', feedbackGood: 'Good', feedbackWrongDown: 'Downgraded too far', feedbackWrongUp: 'Not downgraded enough',
          feedbackNote: 'Mark the latest difficulty downgrade: the plugin adjusts that task type\'s difficulty penalty and candidate health accordingly.',
          feedbackDisabled: 'Correction feedback is disabled in settings (enableFeedback=false)', feedbackEmpty: 'No downgrade records to rate yet', feedbackFail: 'Feedback failed', feedbackBusy: 'Submitting…', feedbackTotal: 'Total feedback', feedbackPenalty: 'Current difficulty penalty',
          healthTitle: 'Model health (by task type)', healthTask: 'Task × model', healthCalls: 'Calls', healthRate: 'Success rate', healthAvgMs: 'Avg ms', healthCost: 'Cost', healthSaved: 'Saved', healthEmpty: 'No samples yet (filled after difficulty-routed calls)',
          distillStats: 'Distilled', distillOff: 'Off',
        },
        dm: {
          title: 'Default routing models (Volcengine Ark)',
          ok: 'Default models ready: primary available, one model per backup pool is enough.',
          missing: 'Default models missing — add them before enabling Smart selection',
          providerMissing: 'No Volcengine Ark (hsyq) models detected: enable the Volcengine Ark subscription in DSH Settings → Models first',
          addModel: 'Missing required "%s": %s (Volcengine Ark)',
          addPool: '"%s" has no available model; add at least one of: %s',
          how: 'This page refreshes automatically after enabling the subscription/models in DSH Settings → Models; one model per backup pool is enough, not all.',
          shortAlert: '%s default routing model(s) missing; see Settings → Smart model router for details',
        },
        fb: {
          title: 'Feedback & usage (send to maintainer)',
          desc: 'Write a suggestion or report a problem. The plugin attaches a local usage summary and builds a copyable/exportable feedback package. Nothing is uploaded automatically — copy or download it and send it to me yourself.',
          category: 'Category',
          catSuggestion: 'Feature suggestion', catSaving: 'Savings & routing', catQuality: 'Answer quality', catBug: 'Bug / error', catOther: 'Other',
          message: 'Your feedback', messagePlaceholder: 'E.g. a downgraded task gave a poor answer, a desired toggle, a cost mismatch…',
          contact: 'Contact (optional)', contactPlaceholder: 'WeChat / email so I can reply',
          includeUsage: 'Attach local usage summary (metadata only; no prompts, answers or files)',
          submit: 'Generate feedback package', busy: 'Generating…',
          emptyMessage: 'Please enter your feedback', failFail: 'Generation failed', privacy: 'Generated locally only; no network upload. Costs are estimates.',
          generated: 'Feedback package ready: copy or download it and send to me',
          copy: 'Copy package', copied: 'Copied', copyFail: 'Copy failed — expand preview and copy manually',
          downloadMd: 'Download .md', downloadJson: 'Download .json',
          preview: 'Preview package', hidePreview: 'Hide preview',
          historyTitle: 'Local feedback history', historyEmpty: 'No records yet', delete: 'Delete', clear: 'Clear history',
        },
      },
    }
    const pickLang = () => {
      const l = (typeof navigator !== 'undefined' && (navigator.language || '')) || ''
      return l.toLowerCase().startsWith('zh') ? L.zh : L.en
    }
    const nf = (n) => Number(n || 0).toLocaleString()
    const money = (n) => '¥' + Number(n || 0).toFixed(4)
    const fill = (s, ...args) => String(s).replace(/%s/g, () => String(args.shift() ?? ''))
    const H = { 'x-smart-router': '1' }
    // 默认路由模型配置核对（火山方舟）：主模型必配，备用池各有其一即可；缺什么提醒补什么。
    function defaultModelNotice(check, compact) {
      const c = pickLang().dm
      if (!check) return null
      if (check.ok) return compact ? null : h('div', {
        role: 'status', style: { fontSize: 12, color: 'var(--dsw-alias-state-success-primary, #2e9b5b)', margin: '0 0 10px' },
      }, h('div', { style: { fontWeight: 600 } }, c.title), h('div', null, c.ok))
      const req = (check.missingRequired || []).map(r => fill(c.addModel, r.label, r.defaultModel))
      const pools = (check.missingPools || []).map(p => fill(c.addPool, p.label, (p.models || []).slice(0, 3).join(' / ')))
      const lines = [...(check.providerAvailable === false ? [c.providerMissing] : []), ...req, ...pools]
      if (!lines.length) return null
      if (compact) return h('div', {
        role: 'alert', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary, #c9443b)', marginBottom: 8 },
      }, fill(c.shortAlert, lines.length))
      return h('div', {
        role: 'alert',
        style: {
          border: '1px solid var(--dsw-alias-state-error-primary, #c9443b)', borderRadius: 8,
          padding: '8px 10px', marginBottom: 10, fontSize: 12,
          color: 'var(--dsw-alias-state-error-primary, #c9443b)',
        },
      },
        h('div', { style: { fontWeight: 600, marginBottom: 4 } }, c.title + ' · ' + c.missing),
        lines.map((line, i) => h('div', { key: i, style: { marginTop: 2 } }, line)),
        h('div', { style: { color: 'var(--dsw-alias-label-secondary, #888)', marginTop: 5 } }, c.how))
    }
    const toSid = (v) => {
      if (v == null) return ''
      if (typeof v === 'string') return v
      if (typeof v === 'object') return String(v.id || v.sessionId || '')
      return String(v)
    }

    // 模型菜单里的「智能选择」：第一页是入口行（跳二级页），第二页才是开关。纯 opt-in。
    const MENU_PANE_KEY = 'smart-router'
    const menuRowStyle = {
      display: 'flex', alignItems: 'center', gap: 6, boxSizing: 'border-box', width: '100%', height: 34,
      padding: '0 8px', border: 0, borderRadius: 'var(--dsw-radius-md, 6px)', background: 'transparent',
      color: 'var(--dsw-alias-label-primary, inherit)', fontFamily: 'inherit', fontSize: 13, fontWeight: 400,
      lineHeight: '20px', textAlign: 'start', cursor: 'pointer',
    }
    const labelSpanStyle = { flex: 1, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }
    const stateSpanStyle = { flex: 'none', color: 'var(--dsw-alias-label-tertiary, #888)' }
    const chevronStyle = { flex: 'none', width: 12, height: 12, color: 'var(--dsw-alias-label-tertiary, #888)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }

    // 会话智能态：入口行与二级页共用一套读取/切换，避免两处逻辑漂移。
    function useSmartSession(sid, reportFailure, label) {
      const [smart, setSmart] = useState(false)
      const [model, setModel] = useState('')
      const [busy, setBusy] = useState(false)
      const [loaded, setLoaded] = useState(false)
      const activeSid = useRef(sid)
      const readSeq = useRef(0)
      const writeSeq = useRef(0)
      const busyRef = useRef(false)
      const controllers = useRef(new Set())
      const refresh = useCallback(() => {
        if (!sid || busyRef.current) return Promise.resolve()
        const id = ++readSeq.current
        const ac = new AbortController()
        controllers.current.add(ac)
        return fetch('/smart-router/v5/session?sessionId=' + encodeURIComponent(sid), { headers: H, cache: 'no-store', signal: ac.signal })
          .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
          .then((j) => {
            if (id !== readSeq.current || activeSid.current !== sid) return
            setSmart(Boolean(j && j.smart)); setModel(String((j && j.model) || '')); setLoaded(true)
          })
          .catch(() => {})
          .then(() => { controllers.current.delete(ac) }, () => { controllers.current.delete(ac) })
      }, [sid])
      useEffect(() => {
        activeSid.current = sid
        readSeq.current += 1
        writeSeq.current += 1
        busyRef.current = false
        setSmart(false); setModel(''); setBusy(false); setLoaded(false)
        if (!sid) return
        refresh()
        const id = setInterval(() => { if (!busyRef.current) refresh() }, 5000) // 用户手动选具体模型会自动退出，勾选态要跟上
        return () => {
          clearInterval(id)
          readSeq.current += 1
          writeSeq.current += 1
          busyRef.current = false
          for (const c of controllers.current) c.abort()
          controllers.current.clear()
        }
      }, [sid, refresh])
      const toggle = useCallback(() => {
        if (!sid || busyRef.current) return
        busyRef.current = true
        setBusy(true)
        readSeq.current += 1 // 作废切换前发出的轮询响应
        const wid = ++writeSeq.current
        const action = smart ? 'off' : 'on'
        const ac = new AbortController()
        controllers.current.add(ac)
        fetch('/smart-router/v5/session', {
          method: 'POST', headers: { ...H, 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: sid, action }),
          signal: ac.signal,
        })
          .then((r) => r.json().catch(() => ({})).then((j) => ({ ok: r.ok, j })))
          .then(({ ok, j }) => {
            if (!ok || (j && j.ok === false)) throw new Error((j && j.error) || ('HTTP ' + ok))
            if (wid !== writeSeq.current || activeSid.current !== sid) return
            setSmart(Boolean(j && j.smart))
            if (j && j.model) setModel(String(j.model))
            setLoaded(true)
          })
          .catch((e) => {
            if (e && e.name === 'AbortError') return
            if (wid !== writeSeq.current || activeSid.current !== sid) return
            if (typeof reportFailure === 'function') reportFailure(label + ': ' + String(e && e.message ? e.message : e))
          })
          .then(() => {
            controllers.current.delete(ac)
            if (wid !== writeSeq.current || activeSid.current !== sid) return
            busyRef.current = false
            setBusy(false)
            refresh()
          }, () => { controllers.current.delete(ac) })
      }, [sid, smart, reportFailure, refresh, label])
      return { smart, model, busy, loaded, toggle }
    }

    // 第一页入口行：只负责打开二级页，不在本页切换。
    // 数值输入：本地草稿 + 失焦/回车提交；外部配置值变化时回填。组件类型稳定（定义在工厂作用域），不会因父级重渲染丢焦点。
    function NumField({ label, value, disabled, min, max, step, onCommit, invalidText }) {
      const [text, setText] = useState(String(value == null ? '' : value))
      const [err, setErr] = useState('')
      const last = useRef(value)
      useEffect(() => {
        if (!Object.is(last.current, value)) { last.current = value; setText(String(value == null ? '' : value)); setErr('') }
      }, [value])
      const commit = () => {
        const raw = String(text).trim()
        const n = Number(raw)
        if (raw === '' || !Number.isFinite(n) || (min != null && n < min) || (max != null && n > max)) {
          setErr(invalidText || 'invalid'); return
        }
        setErr('')
        if (n !== Number(value)) onCommit(n)
      }
      return h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 5 } },
        h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #888)', whiteSpace: 'nowrap' } }, label),
        h('input', {
          type: 'number', value: text, disabled: Boolean(disabled), min, max, step: step || 'any',
          'aria-label': label, title: label,
          onChange: (e) => { setText(e.target.value); setErr('') },
          onBlur: commit,
          onKeyDown: (e) => { if (e && e.key === 'Enter') commit() },
          style: { width: 86, padding: '4px 6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))', borderRadius: 4, background: 'transparent', color: 'inherit', fontSize: 12, boxSizing: 'border-box' },
        }),
        err ? h('span', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary, #c9443b)', fontSize: 11 } }, err) : null)
    }

    function SmartMenuOption({ sessionId, locked, openPane, reportFailure }) {
      const t = pickLang()
      const sid = toSid(sessionId)
      const { smart, model, busy, loaded } = useSmartSession(sid, reportFailure, t.menuLabel)
      if (!sid || typeof openPane !== 'function') return null
      const state = busy ? t.menuBusy : (smart ? t.menuOn : t.menuOff)
      return h('button', {
        type: 'button',
        role: 'menuitem',
        'data-model-menu-pane': MENU_PANE_KEY,
        'data-model-menu-smart-router': smart ? 'on' : 'off',
        'aria-label': t.menuLabel + ': ' + state,
        disabled: Boolean(locked) || busy || !loaded,
        onClick: () => openPane({ key: MENU_PANE_KEY, title: t.menuLabel }),
        title: smart && model ? model : t.menuLabel,
        style: { ...menuRowStyle, opacity: (!loaded || locked || busy) ? 0.5 : 1, cursor: (locked || busy || !loaded) ? 'default' : 'pointer' },
      },
        h('span', { style: labelSpanStyle }, t.menuLabel),
        h('span', { style: stateSpanStyle }, state),
        h('span', { 'aria-hidden': true, style: chevronStyle }, '›')
      )
    }

    // 第二页：与 DSH 内置 agent-team 开关一致的原生外观（粗体标题 + 胶囊 Switch + 说明）。
    // 切完留在本页即可看到状态，返回由菜单 owner 处理（Esc / Shift+Tab / 返回按钮）。
    function SmartMenuPane({ sessionId, locked, reportFailure }) {
      const t = pickLang()
      const sid = toSid(sessionId)
      const { smart, model, busy, loaded, toggle } = useSmartSession(sid, reportFailure, t.menuLabel)
      if (!sid) return null
      const disabled = Boolean(locked) || busy || !loaded
      // 复刻 dsh-client-ui-primitives Switch.module.css / TeamModeToggle.module.css（用 inline style 避免引入外部模块依赖）。
      const trackStyle = {
        boxSizing: 'border-box', position: 'relative', flex: '0 0 auto',
        width: 36, height: 20, padding: 2, border: 0, borderRadius: 999,
        background: smart ? 'var(--dsw-alias-brand-primary, #3b6bd6)' : 'var(--dsw-alias-border-l3, rgba(128,128,128,0.4))',
        cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1,
      }
      const thumbStyle = {
        display: 'block', width: 16, height: 16, borderRadius: '50%', cornerShape: 'round',
        background: smart ? 'var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base, #fff))' : 'var(--dsw-alias-switch-thumb, var(--dsw-alias-label-secondary, #888))',
        transition: 'transform 120ms ease', transform: smart ? 'translateX(16px)' : 'none',
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
        h('div', { style: { position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, minHeight: 34, padding: '0 8px', borderRadius: 'var(--dsw-radius-md, 6px)', color: 'var(--dsw-alias-label-primary, inherit)', fontSize: 13, lineHeight: '20px' } },
          h('span', { style: { minWidth: 0, overflowWrap: 'anywhere', fontWeight: 600 } }, t.menuPaneLabel),
          h('button', {
            type: 'button', role: 'switch', 'aria-checked': smart ? 'true' : 'false',
            'aria-label': t.menuLabel, 'data-model-menu-smart-router': smart ? 'on' : 'off',
            'aria-describedby': 'smart-router-menu-desc',
            disabled: disabled, autoFocus: true, onClick: toggle,
            title: smart && model ? model : t.menuPaneLabel, style: trackStyle,
          }, h('span', { 'aria-hidden': true, style: thumbStyle }))
        ),
        h('p', { id: 'smart-router-menu-desc', style: { margin: 0, padding: '4px 8px', color: 'var(--dsw-alias-label-secondary, #888)', fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere' } }, t.menuDesc)
      )
    }

    function UsageSection() {
      const t = pickLang()
      const [snap, setSnap] = useState(null)
      const [error, setError] = useState(null)
      const [tick, setTick] = useState(0)
      const [fbBusy, setFbBusy] = useState(null)
      const [fbMsg, setFbMsg] = useState(null)

      const load = useCallback(() => {
        fetch('/smart-router/v5/events', { headers: { 'x-smart-router': '1' }, cache: 'no-store' })
          .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
          .then((j) => { setSnap(j || null); setError(null) })
          .catch((e) => { setError(String(e && e.message ? e.message : e)) })
      }, [])

      useEffect(() => {
        load()
        const id = setInterval(load, 5000)
        return () => clearInterval(id)
      }, [load])

      const sendFeedback = (rec, verdict) => {
        const d = (rec && rec.decision) || {}
        setFbBusy(String(rec.ts || '') + ':' + verdict)
        setFbMsg(null)
        fetch('/smart-router/v5/feedback', {
          method: 'POST', headers: { ...H, 'content-type': 'application/json' },
          body: JSON.stringify({ verdict, sessionId: rec.session || '', taskType: d.taskType || '', model: d.picked || rec.to || '' }),
        })
          .then((r) => r.json().catch(() => ({})).then((j) => ({ ok: r.ok, j })))
          .then(({ ok, j }) => {
            if (!ok || !j || j.ok === false) throw new Error((j && j.error) || 'HTTP')
            const verdictText = { good: t.cfg.feedbackGood, 'wrong-downgrade': t.cfg.feedbackWrongDown, 'wrong-upgrade': t.cfg.feedbackWrongUp }[verdict] || t.cfg.feedbackGood
            setFbMsg({ ok: true, text: verdictText })
            load()
          })
          .catch((e) => { setFbMsg({ ok: false, text: t.cfg.feedbackFail + ': ' + String(e && e.message ? e.message : e) }) })
          .then(() => setFbBusy(null), () => setFbBusy(null))
      }

      const su = (snap && snap.smartUsage) || {}
      const fb = (snap && snap.feedback) || {}
      const ms = (snap && snap.modelStats) || {}
      const ad = (snap && snap.adaptive) || {}
      const byRole = su.byRole || {}
      const byModel = su.byModel || {}
      const roleName = {
        primary: t.rPrimary, vision: t.rVision, subagent: t.rSubagent, reader: t.rReader, difficulty: t.rDifficulty, distill: t.rDistill,
        'difficulty-cache-skip': t.cfg.cacheAffinity, 'difficulty-verify-fail': t.cfg.verify, feedback: t.cfg.feedbackTitle,
      }
      const rows = (map, nameFn) => Object.keys(map)
        .map((k) => ({ key: k, name: nameFn(k), ...(map[k] || {}) }))
        .sort((a, b) => (Number(b.cost) || 0) - (Number(a.cost) || 0))

      const card = {
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))',
        borderRadius: 12, padding: '14px 16px', margin: '12px 0',
        background: 'var(--dsw-alias-bg-layer-1, transparent)',
      }
      const h2 = { fontSize: 14, margin: '0 0 6px', color: 'var(--dsw-alias-brand-text, #3b6bd6)' }
      const note = { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #888)', margin: '0 0 12px' }
      const kv = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: '8px 14px', fontSize: 13, marginBottom: 10 }
      const kvk = { color: 'var(--dsw-alias-label-secondary, #888)' }
      const table = { width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }
      const th = { textAlign: 'left', padding: '5px 8px', borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))', color: 'var(--dsw-alias-label-secondary, #888)' }
      const td = { padding: '5px 8px', borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))' }
      const btn = { background: 'var(--dsw-alias-brand-primary, #3b6bd6)', color: 'var(--dsw-alias-label-primary-foreground)', border: 0, borderRadius: 6, padding: '5px 12px', cursor: 'pointer', fontSize: 12 }
      const miniBtn = { ...btn, padding: '2px 8px', fontSize: 11.5, marginRight: 6, marginTop: 3 }
      const ghost = { ...miniBtn, background: 'transparent', color: 'var(--dsw-alias-brand-text, #3b6bd6)', border: '1px solid var(--dsw-alias-brand-primary, #3b6bd6)' }
      const net = Number(su.netSaved || 0)

      const usageTable = (list, headName) => h('table', { style: table },
        h('thead', null, h('tr', null,
          h('th', { style: th }, headName), h('th', { style: th }, t.calls), h('th', { style: th }, t.input),
          h('th', { style: th }, t.output), h('th', { style: th }, t.cache), h('th', { style: th }, t.cost), h('th', { style: th }, t.saved))),
        h('tbody', null, list.length
          ? list.map((r) => h('tr', { key: r.key },
              h('td', { style: td }, r.name), h('td', { style: td }, nf(r.calls)), h('td', { style: td }, nf(r.inTokens)),
              h('td', { style: td }, nf(r.outTokens)), h('td', { style: td }, nf(r.cacheRead)), h('td', { style: td }, money(r.cost)),
              h('td', { style: td }, money(r.saved))))
          : h('tr', null, h('td', { style: { ...td, color: 'var(--dsw-alias-label-secondary, #888)' }, colSpan: 7 }, t.empty))))

      // 最近一次难度降级记录（用于纠偏反馈）：取 snapshot.recent 中带 decision.taskType 的 difficulty 记录。
      const recentDiff = ((snap && snap.recent) || []).filter((r) => r && r.role === 'difficulty' && r.decision && r.decision.taskType).slice(0, 5)
      const fbCounts = fb.counts || {}
      const penalties = fb.penalties || {}
      const modelPenalties = fb.modelPenalties || {}
      const activeModelPenalties = fb.activeModelPenalties || modelPenalties
      const fbRecent = (fb.recent || []).slice(0, 5)
      const statsRows = Object.keys(ms).map((k) => {
        const st = ms[k] || {}
        const calls = Number(st.calls) || 0
        const rate = calls > 0 ? Math.round(((Number(st.ok) || 0) / calls) * 100) : 0
        const avgMs = calls > 0 ? Math.round((Number(st.ms) || 0) / calls) : 0
        const parts = String(k).split('::')
        return { key: k, task: parts[0] || k, model: parts.slice(1).join('::') || '', calls, rate, avgMs, cost: Number(st.cost) || 0, saved: Number(st.saved) || 0 }
      }).sort((a, b) => b.calls - a.calls)

      const feedbackBlock = h('div', null,
        h('h3', { style: { fontSize: 12.5, margin: '14px 0 4px' } }, t.cfg.feedbackTitle),
        h('p', { style: { ...note, margin: '0 0 8px' } }, t.cfg.feedbackNote),
        ad.enableFeedback === false
          ? h('div', { style: { ...note, margin: '0 0 6px' } }, t.cfg.feedbackDisabled)
          : recentDiff.length
            ? h('div', null, recentDiff.map((r) => {
                const d = r.decision || {}
                const key = String(r.ts || '')
                return h('div', { key, style: { padding: '6px 0', borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))', fontSize: 12.5 } },
                  h('div', null, `${d.taskType} · ${String(d.picked || r.to || '').split('::').pop()} · 分数 ${d.score != null ? d.score : '?'}`),
                  h('div', null,
                    h('button', { type: 'button', disabled: !!fbBusy, onClick: () => sendFeedback(r, 'good'), style: ghost, 'aria-label': t.cfg.feedbackGood + ' ' + d.taskType }, t.cfg.feedbackGood),
                    h('button', { type: 'button', disabled: !!fbBusy, onClick: () => sendFeedback(r, 'wrong-downgrade'), style: ghost, 'aria-label': t.cfg.feedbackWrongDown + ' ' + d.taskType }, t.cfg.feedbackWrongDown),
                    h('button', { type: 'button', disabled: !!fbBusy, onClick: () => sendFeedback(r, 'wrong-upgrade'), style: ghost, 'aria-label': t.cfg.feedbackWrongUp + ' ' + d.taskType }, t.cfg.feedbackWrongUp)))
              }))
            : h('div', { style: note }, t.cfg.feedbackEmpty),
        fbMsg ? h('div', { role: fbMsg.ok ? 'status' : 'alert', style: { fontSize: 12, color: fbMsg.ok ? 'var(--dsw-alias-state-success-primary, #2e9b5b)' : 'var(--dsw-alias-state-error-primary, #c9443b)' } }, fbMsg.text) : null,
        h('div', { style: { fontSize: 12.5, marginTop: 8 } },
          `${t.cfg.feedbackTotal}: ${nf(fb.total)} · ${t.cfg.feedbackGood} ${nf(fbCounts.good)} · ${t.cfg.feedbackWrongDown} ${nf(fbCounts['wrong-downgrade'])} · ${t.cfg.feedbackWrongUp} ${nf(fbCounts['wrong-upgrade'])}`),
        Object.keys(penalties).length
          ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #888)', marginTop: 4 } },
              t.cfg.feedbackPenalty + ': ' + Object.keys(penalties).map((k) => `${k} ${penalties[k] > 0 ? '+' : ''}${penalties[k]}`).join(' · '))
          : null,
        Object.keys(activeModelPenalties).length
          ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #888)', marginTop: 2 } },
              Object.keys(activeModelPenalties).filter((k) => Number(activeModelPenalties[k]) > 0).map((k) => `${k} ×${activeModelPenalties[k]}`).join(' · '))
          : null,
        fbRecent.length ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #888)', marginTop: 4 } },
          fbRecent.map((f) => `${f.taskType || '-'} ${f.verdict} ${f.model || ''}`).join(' | ')) : null)

      return h('section', { style: card },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
          h('h2', { style: { ...h2, flex: 1 } }, t.title),
          h('button', { type: 'button', style: btn, onClick: () => { load(); setTick(tick + 1) } }, t.refresh)),
        error ? h('div', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary, #c9443b)', fontSize: 12 } }, t.failed + ': ' + error) : null,
        defaultModelNotice(snap && snap.defaultModelCheck, true),
        h('div', { style: kv },
          h('div', null, h('div', { style: kvk }, t.calls), h('div', null, nf(su.calls) + ' ')),
          h('div', null, h('div', { style: kvk }, t.input), h('div', null, nf(su.inTokens))),
          h('div', null, h('div', { style: kvk }, t.output), h('div', null, nf(su.outTokens))),
          h('div', null, h('div', { style: kvk }, t.cache), h('div', null, nf(su.cacheRead))),
          h('div', null, h('div', { style: kvk }, t.cost), h('div', null, money(su.cost))),
          h('div', null, h('div', { style: kvk }, t.saved), h('div', { style: { color: 'var(--dsw-alias-state-success-primary, #2e9b5b)' } }, money(su.saved))),
          h('div', null, h('div', { style: kvk }, t.cfg.netSaved), h('div', { style: { color: net >= 0 ? 'var(--dsw-alias-state-success-primary, #2e9b5b)' : 'var(--dsw-alias-state-error-primary, #c9443b)' } }, money(su.netSaved))),
          h('div', null, h('div', { style: kvk }, t.cfg.wasted), h('div', null, money(su.wastedCost))),
          h('div', null, h('div', { style: kvk }, t.cfg.failedCalls), h('div', null, nf(su.failedCalls)))),
        h('h3', { style: { fontSize: 12.5, margin: '8px 0 4px' } }, t.byRole),
        usageTable(rows(byRole, (k) => roleName[k] || k), t.role),
        h('h3', { style: { fontSize: 12.5, margin: '12px 0 4px' } }, t.byModel),
        usageTable(rows(byModel, (k) => k), t.model),
        feedbackBlock,
        h('h3', { style: { fontSize: 12.5, margin: '14px 0 4px' } }, t.cfg.healthTitle),
        h('table', { style: table },
          h('thead', null, h('tr', null,
            h('th', { style: th }, t.cfg.healthTask), h('th', { style: th }, t.cfg.healthCalls), h('th', { style: th }, t.cfg.healthRate),
            h('th', { style: th }, t.cfg.healthAvgMs), h('th', { style: th }, t.cfg.healthCost), h('th', { style: th }, t.cfg.healthSaved))),
          h('tbody', null, statsRows.length
            ? statsRows.map((r) => h('tr', { key: r.key },
                h('td', { style: td }, r.task + ' · ' + r.model),
                h('td', { style: td }, nf(r.calls)),
                h('td', { style: { ...td, color: r.rate < 60 ? 'var(--dsw-alias-state-error-primary, #c9443b)' : 'inherit' } }, r.rate + '%'),
                h('td', { style: td }, r.avgMs + ' ms'),
                h('td', { style: td }, money(r.cost)),
                h('td', { style: td }, money(r.saved))))
            : h('tr', null, h('td', { style: { ...td, color: 'var(--dsw-alias-label-secondary, #888)' }, colSpan: 6 }, t.cfg.healthEmpty))))
      )
    }

    // 会话顶部的「智能路由」标签页（conversation.view，和云枢工作台标签页同级）。
    // 与 UsageSection 同源（/smart-router/v5/events），只读；进入即读，5 秒刷新。
    function RouterView({ sessionId } = {}) {
      const t = pickLang()
      const [snap, setSnap] = useState(null)
      const [error, setError] = useState(null)
      const load = useCallback(() => {
        const url = '/smart-router/v5/events' + (sessionId ? '?sessionId=' + encodeURIComponent(sessionId) : '')
        fetch(url, { headers: H, cache: 'no-store' })
          .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
          .then((j) => { setSnap(j || null); setError(null) })
          .catch((e) => setError(String(e && e.message ? e.message : e)))
      }, [sessionId])
      useEffect(() => {
        load()
        const id = setInterval(load, 5000)
        return () => clearInterval(id)
      }, [load])

      const sv = snap && snap.selftest
      const selftest = sv ? (sv.passed ? t.cfg.passed : t.cfg.failed) : '—'
      const ss = (snap && snap.sessionStats) || null
      const tt = (ss && ss.all) || {}
      const su = (ss && ss.smart) || {}
      const sp = (tt && tt.peak) || {}
      const sf = (tt && tt.offPeak) || {}
      const smp = (su && su.peak) || {}
      const smf = (su && su.offPeak) || {}
      const totalInput = Number(tt.inTokens || 0) + Number(tt.cacheRead || 0)
      const recent = snap && Array.isArray(snap.recent) ? snap.recent : []
      const roleName = {
        primary: t.rPrimary, vision: t.rVision, subagent: t.rSubagent, reader: t.rReader,
        difficulty: t.rDifficulty, distill: t.rDistill, 'difficulty-cache-skip': t.cfg.cacheAffinity,
        'difficulty-verify-fail': t.cfg.verify, feedback: t.cfg.feedbackTitle,
      }
      const card = {
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))', borderRadius: 12, padding: '14px 16px',
        margin: '12px 0', background: 'var(--dsw-alias-bg-layer-1, transparent)',
      }
      const kv = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: '8px 14px', fontSize: 13 }
      const kvk = { color: 'var(--dsw-alias-label-secondary, #888)', fontSize: 12 }
      const note = { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #888)', margin: '0 0 10px' }
      const table = { width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }
      const th = { textAlign: 'left', padding: '5px 8px', borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))', color: 'var(--dsw-alias-label-secondary, #888)' }
      const td = { padding: '5px 8px', borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))' }
      const item = (label, value) => h('div', { key: label }, h('div', { style: kvk }, label), h('div', null, value))

      return h('div', {
        'data-smart-router-view': '1',
        style: { height: '100%', minHeight: 0, overflow: 'auto', boxSizing: 'border-box', padding: '20px 24px 32px', background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-label-primary)' },
      },
        h('div', { style: { maxWidth: 1180, margin: '0 auto' } },
          h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 4 } },
            h('h1', { style: { fontSize: 20, margin: 0 } }, t.viewTitle),
            h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #888)' } }, t.viewHint)),
          error ? h('div', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary, #c9443b)', fontSize: 12 } }, t.failed + ': ' + error) : null,
          h('section', { style: card },
            h('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 8 } }, t.viewStatus),
            snap ? h('div', { style: kv },
              item(t.cfg.mode, snap.mode || '—'),
              item(t.cfg.effective, snap.effectiveMode || '—'),
              item(t.cfg.selftest, selftest),
              item(t.cfg.peakNow, snap.peak ? t.cfg.high : t.cfg.idle),
              item(t.viewSession, nf(snap.smartSessions))) : h('div', { style: note }, t.loading),
            snap ? h('div', { style: { ...kv, marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))' } },
              item(t.calls, nf(tt.calls)),
              item(t.cost, money(tt.cost)),
              item(t.saved, money(su.saved)),
              item(t.viewHitRate, totalInput > 0 ? Number(tt.cacheHitRate || 0).toFixed(1) + '%' : '—')) : null),
          snap ? h('section', { style: card, 'data-smart-router-session': (ss && ss.sessionId) || '' },
            h('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 6 } }, t.viewCurrent),
            h('div', { style: note }, t.viewSessionHint),
            h('div', { style: kv },
              item(t.viewAll, nf(tt.calls) + ' ' + t.calls + ' · ' + money(tt.cost)),
              item(t.viewPeak, nf(sp.calls) + ' ' + t.calls + ' · ' + money(sp.cost)),
              item(t.viewOffPeak, nf(sf.calls) + ' ' + t.calls + ' · ' + money(sf.cost)),
              item(t.viewSmart, nf(su.calls) + ' ' + t.calls + ' · ' + money(su.cost)),
              item(t.viewSmart + ' · ' + t.viewPeak, nf(smp.calls) + ' · ' + money(smp.cost)),
              item(t.viewSmart + ' · ' + t.viewOffPeak, nf(smf.calls) + ' · ' + money(smf.cost))),
            h('div', { style: note }, t.saved + ': ' + money(su.saved))) : null,
          h('section', { style: card },
            h('h2', { style: { fontSize: 14, margin: '0 0 6px', color: 'var(--dsw-alias-brand-text, #3b6bd6)' } }, t.viewEvents),
            recent.length
              ? h('div', { style: { maxHeight: 440, overflow: 'auto' } },
                  h('table', { style: table },
                    h('thead', null, h('tr', null,
                      h('th', { style: th }, t.viewTime), h('th', { style: th }, t.viewRole),
                      h('th', { style: th }, t.viewRoute), h('th', { style: th }, t.viewReason), h('th', { style: th }, t.viewSession))),
                    h('tbody', null, recent.map((r, i) => h('tr', { key: String(r.ts || i) },
                      h('td', { style: td }, new Date(Number(r.ts) || 0).toLocaleTimeString()),
                      h('td', { style: td }, roleName[r.role] || r.role || ''),
                      h('td', { style: td }, (r.from || '') + (r.to ? (' → ' + r.to) : '')),
                      h('td', { style: td }, String(r.reason || '').slice(0, 200)),
                      h('td', { style: td }, String(r.session || '').replace(/^session-/, '').slice(0, 8)))))))
              : h('div', { style: note }, t.viewNoEvents)))
      )
    }

    function apply(ctx) {
      if (!ctx || !ctx.slots || typeof ctx.slots.register !== 'function') return

      // 用户反馈包：填反馈 → 本地附带脱敏使用摘要 → 生成 Markdown / JSON，一键复制或下载。
      // 与「纠偏反馈」相互独立：这里不调用 /feedback，不改动路由策略。
      const FB_API = '/smart-router/v5/user-feedback'
      async function copyText(text) {
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text)
            return true
          }
        } catch {}
        try {
          if (typeof document === 'undefined') return false
          const ta = document.createElement('textarea')
          ta.value = text
          ta.style.position = 'fixed'
          ta.style.opacity = '0'
          document.body.appendChild(ta)
          ta.select()
          const ok = document.execCommand('copy')
          document.body.removeChild(ta)
          return Boolean(ok)
        } catch { return false }
      }
      function downloadText(text, filename, mime) {
        try {
          if (typeof document === 'undefined' || typeof Blob === 'undefined' || !URL || !URL.createObjectURL) return false
          const url = URL.createObjectURL(new Blob([text], { type: mime }))
          const a = document.createElement('a')
          a.href = url
          a.download = filename
          document.body.appendChild(a)
          a.click()
          document.body.removeChild(a)
          setTimeout(() => URL.revokeObjectURL(url), 1000)
          return true
        } catch { return false }
      }
      function FeedbackPanel() {
        const c = pickLang().fb
        const [category, setCategory] = useState('suggestion')
        const [message, setMessage] = useState('')
        const [contact, setContact] = useState('')
        const [includeUsage, setIncludeUsage] = useState(true)
        const [busy, setBusy] = useState(false)
        const [error, setError] = useState(null)
        const [notice, setNotice] = useState(null)
        const [result, setResult] = useState(null)
        const [showPreview, setShowPreview] = useState(false)
        const [items, setItems] = useState([])
        const loadHistory = useCallback(() => {
          fetch(FB_API, { headers: H, cache: 'no-store' })
            .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
            .then((j) => { if (j && j.ok) setItems(j.items || []) })
            .catch(() => {})
        }, [])
        useEffect(() => { loadHistory() }, [loadHistory])
        const submit = () => {
          const msg = message.trim()
          if (!msg) { setError(c.emptyMessage); return }
          setBusy(true)
          setError(null)
          setNotice(null)
          fetch(FB_API, {
            method: 'POST', headers: { ...H, 'content-type': 'application/json' },
            body: JSON.stringify({ category, message: msg, contact: contact.trim(), includeUsage }),
          })
            .then((r) => r.json().catch(() => ({})).then((j) => ({ ok: r.ok, j })))
            .then(({ ok, j }) => {
              if (!ok || !j || j.ok === false) throw new Error((j && j.error) || 'HTTP')
              setResult(j)
              setMessage('')
              setContact('')
              setNotice(c.generated)
              loadHistory()
            })
            .catch((e) => { setError(c.failFail + ': ' + String(e && e.message ? e.message : e)) })
            .then(() => setBusy(false), () => setBusy(false))
        }
        const doDelete = (id) => {
          fetch(FB_API + (id ? '?id=' + encodeURIComponent(id) : ''), { method: 'DELETE', headers: H })
            .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
            .then((j) => { if (j && j.ok) { setItems(j.items || []); if (result && (!id || result.id === id)) setResult(null) } })
            .catch(() => {})
        }
        const card = {
          border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))',
          borderRadius: 12, padding: '14px 16px', margin: '12px 0',
          background: 'var(--dsw-alias-bg-layer-1, transparent)',
        }
        const h2 = { fontSize: 14, margin: '0 0 6px', color: 'var(--dsw-alias-brand-text, #3b6bd6)' }
        const note = { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #888)', margin: '0 0 10px' }
        const fieldLabel = { display: 'block', fontSize: 12.5, margin: '8px 0 4px' }
        const input = {
          boxSizing: 'border-box', width: '100%', padding: '6px 8px', fontSize: 12.5,
          border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))',
          borderRadius: 6, background: 'var(--dsw-alias-bg-layer-1, transparent)',
          color: 'var(--dsw-alias-label-primary, inherit)', fontFamily: 'inherit',
        }
        const btn = { background: 'var(--dsw-alias-brand-primary, #3b6bd6)', color: 'var(--dsw-alias-label-primary-foreground)', border: 0, borderRadius: 6, padding: '6px 12px', cursor: 'pointer', fontSize: 12 }
        const ghost = { ...btn, background: 'transparent', color: 'var(--dsw-alias-brand-text, #3b6bd6)', border: '1px solid var(--dsw-alias-brand-primary, #3b6bd6)', padding: '4px 10px', marginRight: 6 }
        const catLabel = { suggestion: c.catSuggestion, saving: c.catSaving, quality: c.catQuality, bug: c.catBug, other: c.catOther }
        const catOptions = ['suggestion', 'saving', 'quality', 'bug', 'other']
        const packageActions = (pkg) => h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, margin: '6px 0' } },
          h('button', { type: 'button', style: btn, onClick: () => copyText(pkg.markdown || '').then((ok) => setNotice(ok ? c.copied : c.copyFail)) }, c.copy),
          h('button', { type: 'button', style: ghost, onClick: () => downloadText(pkg.markdown || '', 'smart-router-feedback-' + pkg.id + '.md', 'text/markdown;charset=utf-8') }, c.downloadMd),
          h('button', { type: 'button', style: ghost, onClick: () => downloadText(pkg.json || '', 'smart-router-feedback-' + pkg.id + '.json', 'application/json;charset=utf-8') }, c.downloadJson),
          h('button', { type: 'button', style: ghost, onClick: () => setShowPreview(!showPreview) }, showPreview ? c.hidePreview : c.preview))
        return h('section', { style: card },
          h('h2', { style: h2 }, c.title),
          h('p', { style: note }, c.desc),
          h('label', { style: fieldLabel, htmlFor: 'smart-router-fb-cat' }, c.category),
          h('select', {
            id: 'smart-router-fb-cat', 'aria-label': c.category, value: category,
            onChange: (e) => setCategory(e.target.value), style: { ...input, maxWidth: 260 },
          }, catOptions.map((k) => h('option', { key: k, value: k }, catLabel[k]))),
          h('label', { style: fieldLabel, htmlFor: 'smart-router-fb-msg' }, c.message),
          h('textarea', {
            id: 'smart-router-fb-msg', 'aria-label': c.message, placeholder: c.messagePlaceholder,
            value: message, maxLength: 2000, rows: 4, onChange: (e) => setMessage(e.target.value), style: { ...input, resize: 'vertical' },
          }),
          h('label', { style: fieldLabel, htmlFor: 'smart-router-fb-contact' }, c.contact),
          h('input', {
            id: 'smart-router-fb-contact', type: 'text', 'aria-label': c.contact, placeholder: c.contactPlaceholder,
            value: contact, maxLength: 120, onChange: (e) => setContact(e.target.value), style: { ...input, maxWidth: 320 },
          }),
          h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 12, margin: '10px 0', cursor: 'pointer' } },
            h('input', { type: 'checkbox', checked: includeUsage, onChange: (e) => setIncludeUsage(e.target.checked) }),
            h('span', null, c.includeUsage)),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
            h('button', { type: 'button', disabled: busy, style: btn, onClick: submit }, busy ? c.busy : c.submit),
            h('span', { style: note, margin: 0 }, c.privacy)),
          error ? h('div', { role: 'alert', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary, #c9443b)', marginTop: 8 } }, error) : null,
          notice ? h('div', { role: 'status', style: { fontSize: 12, color: 'var(--dsw-alias-state-success-primary, #2e9b5b)', marginTop: 8 } }, notice) : null,
          result ? h('div', { style: { marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))' } },
            packageActions(result),
            showPreview ? h('pre', { style: { ...input, maxHeight: 260, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: 11.5 } }, result.markdown) : null) : null,
          h('h3', { style: { fontSize: 12.5, margin: '14px 0 4px' } }, c.historyTitle),
          items.length
            ? h('div', null,
                h('button', { type: 'button', style: ghost, onClick: () => doDelete('') }, c.clear),
                items.map((it) => h('div', { key: it.id, style: { padding: '6px 0', borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))', fontSize: 12 } },
                  h('div', null, `${catLabel[it.category] || it.category} · ${it.at ? new Date(it.at).toLocaleString() : '-'} · ${it.message.slice(0, 100)}`),
                  packageActions(it),
                  h('button', { type: 'button', style: ghost, onClick: () => doDelete(it.id) }, c.delete))))
            : h('div', { style: note }, c.historyEmpty))
      }

      // 一级「设置 → 智能模型路由」配置页：读写走既有 /config 端点（configEditor 持久化 + 重新协调）。
      // 这是用户能在「设置」里直接找到的配置入口，且 Plugins 页也会带一条跳转（settings.section 的宿主行为）。
      function ConfigSection() {
        const t = pickLang()
        const c = t.cfg
        const [cfg, setCfg] = useState(null)
        const [ev, setEv] = useState(null)
        const [loadError, setLoadError] = useState(null)
        const [actionError, setActionError] = useState(null)
        const [actionNotice, setActionNotice] = useState(null)
        const [busy, setBusy] = useState(false)
        const [draft, setDraft] = useState(null)
        const [dirty, setDirty] = useState(false)
        const [unified, setUnified] = useState(null)
        const [presets, setPresets] = useState(null)
        const [presetBusy, setPresetBusy] = useState('')
        const [openPool, setOpenPool] = useState(null)
        const [priceOpen, setPriceOpen] = useState(false)
        const [priceDraft, setPriceDraft] = useState(null)
        const dirtyRef = useRef(false)
        const loadSeq = useRef(0)
        const reloadTimer = useRef(null)
        const mountedRef = useRef(true)
        // 记录由「运行自检」写下的 actionError 原文；轮询到 selftest.passed=true 时据此自动清除这条过时提示。
        const selftestErrorRef = useRef('')

        const arrToText = (a) => Array.isArray(a) ? a.join('\n') : ''
        const textToArr = (s) => String(s || '').split(/[\n,，]+/).map(x => x.trim()).filter(Boolean)
        const refSep = '::'
        const displayRef = (value, defaultProvider) => {
          if (!value) return ''
          return String(value).includes(refSep) ? value : (defaultProvider || '') + refSep + value
        }
        const draftFrom = (j) => ({
          provider: j.provider || '',
          primaryOffPeak: displayRef(j.primaryOffPeak, j.provider),
          primaryPeak: displayRef(j.primaryPeak, j.provider),
          candidateModels: arrToText((j.candidateModels || []).map(m => displayRef(m, j.provider))),
          subagentModels: arrToText((j.subagentModels || []).map(m => displayRef(m, j.provider))),
          visionModels: arrToText((j.visionModels || []).map(m => displayRef(m, j.provider))),
          readerModels: arrToText((j.readerModels || []).map(m => displayRef(m, j.provider))),
          distillModels: arrToText((j.distillModels || []).map(m => displayRef(m, j.provider))),
        })

        const load = useCallback(() => {
          if (!mountedRef.current) return Promise.resolve()
          const id = ++loadSeq.current
          return Promise.all([
            fetch('/smart-router/v5/config', { headers: H, cache: 'no-store' }),
            fetch('/smart-router/v5/events', { headers: H, cache: 'no-store' }),
          ])
            .then(([cr, er]) => {
              if (!cr.ok) throw new Error('config HTTP ' + cr.status)
              if (!er.ok) throw new Error('events HTTP ' + er.status)
              return Promise.all([cr.json(), er.json()])
            })
            .then(([j, evj]) => {
              if (id !== loadSeq.current) return
              setCfg(j)
              setDraft(d => (dirtyRef.current ? d : draftFrom(j)))
              setEv(evj)
              // 自检实际已通过（以 /events 的 selftest.passed 为准）→ 自动清掉残留在页面上的自检失败提示。
              // 只清自检来源的那条错误，不误清保存/价格等其它操作错误。
              const staleSelftestError = selftestErrorRef.current
              if (evj && evj.selftest && evj.selftest.passed === true && staleSelftestError) {
                setActionError(prev => (prev === staleSelftestError ? null : prev))
                selftestErrorRef.current = ''
              }
              if (j.unifiedModels) setUnified({ providers: j.unifiedProviders || [], models: j.unifiedModels })
              setPresets(j.presets || null)
              setLoadError(null)
            })
            .catch((e) => { if (id === loadSeq.current) setLoadError(String(e && e.message ? e.message : e)) })
        }, [])
        const scheduleReload = useCallback(() => {
          if (!mountedRef.current) return
          loadSeq.current += 1 // 作废在途旧轮询与迟到的 GET
          clearTimeout(reloadTimer.current)
          reloadTimer.current = setTimeout(load, 600)
        }, [load])

        const refreshModels = useCallback(() => {
          setBusy(true)
          setActionError(null)
          fetch('/smart-router/v5/models?refresh=1', { headers: H, cache: 'no-store' })
            .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
            .then((j) => {
              if (!mountedRef.current) return
              if (!j.ok) throw new Error(j.error || 'refresh failed')
              setUnified({ providers: j.providers || [], models: j.models || [] })
              if (j.presets) setPresets(j.presets)
            })
            .catch((e) => { if (mountedRef.current) setActionError(String(e && e.message ? e.message : e)) })
            .then(() => { if (mountedRef.current) setBusy(false) }, () => { if (mountedRef.current) setBusy(false) })
        }, [])

        useEffect(() => { dirtyRef.current = dirty }, [dirty])
        useEffect(() => {
          mountedRef.current = true
          load()
          const id = setInterval(load, 6000)
          return () => { mountedRef.current = false; clearInterval(id); clearTimeout(reloadTimer.current); loadSeq.current += 1 }
        }, [load])

        const savePatch = useCallback((patch) => {
          setBusy(true)
          setActionError(null)
          return fetch('/smart-router/v5/config', {
            method: 'POST',
            headers: { ...H, 'content-type': 'application/json' },
            body: JSON.stringify(patch),
          })
            .then((r) => r.json().catch(() => ({})))
            .then((j) => {
              if (!mountedRef.current) return false
              if (!j.ok) throw new Error(j.error || 'save failed')
              // 先乐观更新本地配置，避免 600ms 重载窗口内开关仍显示旧值、
              // 用户再次点击时把同一方向重复保存。
              setCfg(prev => prev ? { ...prev, ...patch } : prev)
              scheduleReload()
              return true
            })
            .catch((e) => { if (mountedRef.current) setActionError(String(e && e.message ? e.message : e)); return false })
            .then((ok) => { if (mountedRef.current) setBusy(false); return ok }, () => { if (mountedRef.current) setBusy(false); return false })
        }, [scheduleReload])
        const save = useCallback((key, value) => savePatch({ [key]: value }), [savePatch])

        // 价格自定义：打开时从快照拷一份草稿；保存时只提交「改动过或原本就是自定义」的行。
        const SENS = { conservative: { difficultyLowMax: 12, difficultyHighMin: 55 }, balanced: { difficultyLowMax: 18, difficultyHighMin: 45 }, aggressive: { difficultyLowMax: 26, difficultyHighMin: 36 } }
        const openPrices = () => {
          const base = (ev && ev.prices) || []
          if (!base.length) { setActionError(c.unknown + ': prices'); return }
          const rawCustom = new Map(((cfg && cfg.customPrices) || []).map(r => [r.model, r]))
          const nums = (arr) => [0, 1, 2].map(i => { const n = Number(arr && arr[i]); return Number.isFinite(n) ? n : 0 })
          const text = (arr) => arr.map(v => String(v))
          setPriceDraft(base.map(p => {
            const off = nums(p.off)
            const peak = nums(p.peak)
            const raw = rawCustom.get(p.model)
            return {
              model: p.model, off: text(off), peak: text(peak), orig: JSON.stringify([off, peak]),
              custom: Boolean(raw) || /自定义/.test(p.note || ''), note: raw && typeof raw.note === 'string' ? raw.note : '',
            }
          }))
          setPriceOpen(true)
        }
        const setPriceCell = (idx, kind, i, val) => {
          setPriceDraft(list => (list || []).map((r, j) => (j === idx ? { ...r, [kind]: r[kind].map((x, k) => (k === i ? String(val) : x)) } : r)))
        }
        const savePrices = () => {
          if (!priceDraft) return
          const parse = (v) => {
            const s = String(v == null ? '' : v).trim()
            if (s === '') return null
            const n = Number(s)
            return Number.isFinite(n) && n >= 0 && n <= 1000000 ? n : null
          }
          const changed = []
          for (const r of priceDraft) {
            const off = r.off.map(parse)
            const peak = r.peak.map(parse)
            if (off.length !== 3 || peak.length !== 3 || off.some(v => v == null) || peak.some(v => v == null)) {
              setActionError(c.priceInvalid + ': ' + shortRef(r.model))
              return
            }
            if (r.custom || JSON.stringify([off, peak]) !== r.orig) {
              changed.push({ model: r.model, off, peak, note: r.note || '' })
            }
          }
          if (!changed.length) { setPriceOpen(false); return }
          savePatch({ customPrices: changed })
            .then((ok) => { if (ok && mountedRef.current) { setPriceOpen(false); setPriceDraft(null) } })
        }

        const editField = (key, value) => {
          dirtyRef.current = true
          setDirty(true)
          setDraft(d => ({ ...(d || {}), [key]: value }))
        }

        const saveModels = useCallback(() => {
          if (!draft) return
          const norm = (v) => String(v || '').trim()
          const body = {
            primaryOffPeak: norm(draft.primaryOffPeak),
            primaryPeak: norm(draft.primaryPeak),
            candidateModels: textToArr(draft.candidateModels),
            subagentModels: textToArr(draft.subagentModels),
            visionModels: textToArr(draft.visionModels),
            readerModels: textToArr(draft.readerModels),
            distillModels: textToArr(draft.distillModels),
          }
          setBusy(true)
          setActionError(null)
          fetch('/smart-router/v5/config', {
            method: 'POST',
            headers: { ...H, 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
            .then((r) => r.json().catch(() => ({})))
            .then((j) => {
              if (!mountedRef.current) return
              if (!j.ok) throw new Error(j.error || 'save failed')
              setCfg(prev => prev ? { ...prev, ...body } : prev)
              dirtyRef.current = false
              setDirty(false)
              scheduleReload() // 作废旧轮询，直到 600ms 后重新读取新配置
              // 保留已提交的草稿，直到 GET 真正返回新配置；避免重载失败时表单变空后误保存空值。
            })
            .catch((e) => { if (mountedRef.current) setActionError(String(e && e.message ? e.message : e)) })
            .then(() => { if (mountedRef.current) setBusy(false) }, () => { if (mountedRef.current) setBusy(false) })
        }, [draft, scheduleReload])

        // 一键应用配置方案（火山方舟 / 智能配置）：服务端算好并落盘，这里只负责发请求与回填。
        const applyPreset = useCallback((name) => {
          setPresetBusy(name)
          setActionError(null)
          setActionNotice(null)
          fetch('/smart-router/v5/preset', {
            method: 'POST',
            headers: { ...H, 'content-type': 'application/json' },
            body: JSON.stringify({ preset: name }),
          })
            .then((r) => r.json().catch(() => ({})).then((j) => ({ ok: r.ok, j })))
            .then(({ ok, j }) => {
              if (!mountedRef.current) return
              if (!ok || !j || j.ok === false) throw new Error((j && j.error) || 'preset failed')
              const patch = j.patch || {}
              const merged = { ...(cfg || {}), ...patch }
              setCfg((prev) => (prev ? { ...prev, ...patch } : prev))
              setDraft(draftFrom(merged))
              dirtyRef.current = false
              setDirty(false)
              setPresets((prev) => (prev ? { ...prev, current: name } : prev))
              const s = j.summary || {}
              setActionNotice(fill(
                c.presetDone,
                s.primaryName || patch.primaryOffPeak || '',
                String(s.candidateCount != null ? s.candidateCount : (patch.candidateModels || []).length),
                String(s.modelCount != null ? s.modelCount : ''),
                String(s.providerCount != null ? s.providerCount : ''),
              ))
              scheduleReload()
            })
            .catch((e) => { if (mountedRef.current) setActionError(String(e && e.message ? e.message : e)) })
            .then(() => { if (mountedRef.current) setPresetBusy('') }, () => { if (mountedRef.current) setPresetBusy('') })
        }, [cfg, scheduleReload])

        const runTest = useCallback(() => {
          setBusy(true)
          setActionError(null)
          setActionNotice(null)
          fetch('/smart-router/v5/selftest', { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: '{}' })
            .then((r) => r.json().catch(() => ({})).then(j => ({ ok: r.ok, status: r.status, j })))
            .then(({ ok, status, j }) => {
              if (!mountedRef.current) return
              // 冷却（cooldown）或正在自检（running）是「可重试」状态，不是失败：用中性提示展示剩余秒数/状态。
              if (j && (j.cooldown === true || j.running === true)) {
                const secs = Math.max(1, Math.ceil(Number(j.retryAfterMs || 0) / 1000))
                setActionNotice(j.running === true ? c.selftestRunning : fill(j.passed === true ? c.cooldownPassed : c.cooldownRetry, secs))
                return
              }
              if (!ok) throw new Error(j.error || ('HTTP ' + status))
              if (!j.passed) throw new Error(j.error || 'self-test did not pass')
              setActionError(null)
              selftestErrorRef.current = ''
            })
            .catch((e) => {
              if (!mountedRef.current) return
              const msg = String(e && e.message ? e.message : e)
              selftestErrorRef.current = msg
              setActionError(msg)
            })
            .then(() => { if (!mountedRef.current) return; setBusy(false); load() }, () => { if (!mountedRef.current) return; setBusy(false); load() })
        }, [load])

        const borderCol = 'var(--dsw-alias-border-l2, rgba(128,128,128,0.35))'
        const secondary = 'var(--dsw-alias-label-secondary, #888)'
        const brand = 'var(--dsw-alias-brand-text, #3b6bd6)'
        const brandBg = 'var(--dsw-alias-brand-primary, #3b6bd6)'
        const okCol = 'var(--dsw-alias-state-success-primary, #2e9b5b)'
        const errCol = 'var(--dsw-alias-state-error-primary, #c9443b)'
        const card = { border: '1px solid ' + borderCol, borderRadius: 12, padding: '16px 18px', margin: '10px 0', background: 'var(--dsw-alias-bg-layer-1, transparent)' }
        const h2 = { fontSize: 16, margin: 0, color: 'var(--dsw-alias-label-primary, inherit)' }
        const h3 = { fontSize: 13, fontWeight: 600, margin: '0 0 8px' }
        const note = { fontSize: 12, color: secondary, margin: '0 0 10px', lineHeight: 1.6 }
        const row = { display: 'flex', alignItems: 'center', gap: 10, padding: '7px 0', borderBottom: '1px solid ' + borderCol }
        const lab = { flex: '0 0 118px', fontSize: 13 }
        const sel = { flex: 1, minWidth: 0, width: '100%', padding: '6px 8px', border: '1px solid ' + borderCol, borderRadius: 6, background: 'var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, transparent))', color: 'var(--dsw-alias-label-primary, inherit)', fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
        const btn = { background: brandBg, color: 'var(--dsw-alias-label-primary-foreground)', border: 0, borderRadius: 6, padding: '6px 12px', cursor: 'pointer', fontSize: 12 }
        const ghost = { ...btn, background: 'transparent', color: brand, border: '1px solid ' + brandBg }
        const linkBtn = { ...ghost, border: 0, background: 'transparent', padding: '2px 4px' }
        const pill = (on) => h('span', { style: { color: on ? okCol : secondary, fontSize: 12 } }, on ? c.on : c.off)
        const chip = (text, color) => h('span', { style: { fontSize: 12, padding: '2px 9px', borderRadius: 999, border: '1px solid ' + (color || borderCol), color: color || secondary, whiteSpace: 'nowrap' } }, text)
        const sectionHead = (text, right) => h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 } },
          h('div', { style: { ...h3, margin: 0 } }, text),
          h('span', { style: { flex: 1 } }),
          right || null)

        const U = unified || { providers: (cfg && cfg.unifiedProviders) || [], models: (cfg && cfg.unifiedModels) || [] }
        const groups = {}
        for (const m of (U.models || [])) {
          const key = m.provider || '?'
          ;(groups[key] || (groups[key] = { name: m.providerName || key, items: [] })).items.push(m)
        }
        const groupList = Object.keys(groups).map(k => ({ id: k, ...groups[k] }))
        const shortRef = (ref) => String(ref || '').split(refSep).pop()
        const modelNameOf = (ref) => {
          const m = (U.models || []).find(x => x.ref === ref)
          return m ? m.name : shortRef(ref)
        }

        // 这些是没有 hooks 的渲染函数，直接调用而不是作为组件类型传入 h()：
        // 作为函数组件时每次 ConfigSection 渲染都是新类型，轮询/输入会导致整棵子树重挂载、丢焦点。
        const renderToggle = ({ id, value, label }) => h('button', {
          type: 'button', role: 'switch', 'aria-checked': value ? 'true' : 'false',
          'aria-label': label || id,
          disabled: busy, onClick: () => save(id, !value), style: { ...ghost, minWidth: 64, padding: '5px 10px' },
        }, pill(value))

        // 单选：按 DSH 订阅分组的下拉，选项值即 "provider::model" 引用。只显示友好名，避免长 ID 撑破选择框；完整引用放在 title。
        const renderModelPick = ({ field, label }) => {
          const val = (draft && draft[field]) || ''
          const inList = (U.models || []).some(m => m.ref === val)
          const opts = [h('option', { value: '' }, c.choose)]
          if (val && !inList) opts.push(h('option', { key: 'cur', value: val }, (c.current || '当前值') + ': ' + shortRef(val)))
          for (const g of groupList) opts.push(h('optgroup', { key: g.id, label: g.name },
            g.items.map(m => h('option', { key: m.ref, value: m.ref, title: m.ref }, m.name))))
          return h('select', {
            value: val, disabled: busy, onChange: (e) => editField(field, e.target.value), style: sel,
            'aria-label': label || field,
            title: val ? modelNameOf(val) + ' (' + val + ')' : c.choose,
          }, opts)
        }

        // 多选池：勾选增删，顺序即优先级（pickFrom 取第一个可用的）。运行时实际选用的模型从 events.routes.picked 读出来标出来。
        const renderPoolPick = ({ field, pickKey, label: labelText }) => {
          const current = textToArr((draft && draft[field]) || '')
          const set = new Set(current)
          const isOpen = openPool === field
          const commit = (arr) => editField(field, arr.join('\n'))
          const toggle = (ref) => {
            const next = new Set(set)
            if (next.has(ref)) next.delete(ref); else next.add(ref)
            commit([...next])
          }
          const move = (idx, delta) => {
            const j = idx + delta
            if (j < 0 || j >= current.length) return
            const next = current.slice()
            const tmp = next[idx]; next[idx] = next[j]; next[j] = tmp
            commit(next)
          }
          const picked = (pickKey && ev && ev.routes && ev.routes.picked && ev.routes.picked[pickKey]) || ''
          const pickedRef = picked && current.find(r => r === picked) ? picked : ''
          const shown = pickedRef || current[0] || ''
          const label = current.length ? `${modelNameOf(shown)} · ${current.length}${c.nModels}` : c.noneSelected
          const outside = current.filter(ref => !(U.models || []).some(m => m.ref === ref))
          const panel = { position: 'absolute', zIndex: 30, left: 0, right: 0, top: '100%', maxHeight: 340, overflow: 'auto',
            border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))', borderRadius: 8, background: 'var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, transparent))',
            padding: '8px 10px', boxShadow: '0 8px 24px rgba(0,0,0,.15)' }
          const mini = { background: 'transparent', border: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.4))', borderRadius: 4,
            color: 'var(--dsw-alias-brand-text, #3b6bd6)', cursor: 'pointer', fontSize: 11, padding: '0 5px', lineHeight: '18px' }
          const subline = { fontSize: 11, color: 'var(--dsw-alias-label-secondary, #888)', fontWeight: 600, marginBottom: 3 }
          // key 跟着模型引用走，而不是跟着下标走：上移/下移不能让按钮被卸载重建（否则会丢焦点）。
          const keyCounts = new Map()
          const ordered = current.length ? h('div', { style: { marginBottom: 8, paddingBottom: 8, borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))' } },
            h('div', { style: subline }, c.priority),
            current.map((ref, idx) => {
              const occ = keyCounts.get(ref) || 0
              keyCounts.set(ref, occ + 1)
              const isPicked = pickedRef && ref === pickedRef
              return h('div', { key: ref + '#' + occ, style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, padding: '2px 0' } },
                h('span', { style: { minWidth: 16, color: 'var(--dsw-alias-label-secondary, #888)' } }, String(idx + 1) + '.'),
                h('span', { title: ref, style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: isPicked ? 700 : 400 } },
                  modelNameOf(ref) + (isPicked ? ' · ' + c.firstUse : '')),
                h('button', { type: 'button', disabled: busy || idx === 0, title: c.upHint || c.up, 'aria-label': c.up + ': ' + modelNameOf(ref), onClick: () => move(idx, -1), style: mini }, c.up),
                h('button', { type: 'button', disabled: busy || idx === current.length - 1, title: c.downHint || c.down, 'aria-label': c.down + ': ' + modelNameOf(ref), onClick: () => move(idx, 1), style: mini }, c.down),
                h('button', { type: 'button', disabled: busy, title: c.remove || '✕', 'aria-label': (c.remove || '✕') + ': ' + modelNameOf(ref), onClick: () => toggle(ref), style: mini }, '✕'))
            })) : null
          const groupNode = (g) => h('div', { key: g.id, style: { marginBottom: 6 } },
            h('div', { style: subline }, g.name),
            g.items.map(m => h('label', { key: m.ref, style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '2px 0', cursor: 'pointer' } },
              h('input', { type: 'checkbox', checked: set.has(m.ref), disabled: busy, onChange: () => toggle(m.ref) }),
              h('span', { title: m.ref }, m.name))))
          return h('div', { style: { flex: 1, position: 'relative' } },
            h('button', { type: 'button', disabled: busy, title: current.join('\n'), 'aria-label': (labelText || field) + ': ' + label, 'aria-expanded': isOpen ? 'true' : 'false', onClick: () => setOpenPool(isOpen ? null : field), style: { ...sel, textAlign: 'left', cursor: 'pointer' } },
              label + '  ▾'),
            isOpen ? h('div', { style: panel },
              ordered,
              h('div', { style: subline }, c.addModel),
              outside.length ? h('div', { style: { marginBottom: 8 } },
                h('div', { style: subline }, c.outside),
                outside.map(ref => h('label', { key: ref, style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '2px 0', cursor: 'pointer' } },
                  h('input', { type: 'checkbox', checked: true, disabled: busy, onChange: () => toggle(ref) }),
                  h('span', null, shortRef(ref))))) : null,
              groupList.map(groupNode),
              h('div', { style: { textAlign: 'right', marginTop: 6 } },
                h('button', { type: 'button', disabled: busy, onClick: () => setOpenPool(null), style: ghost }, c.done))) : null)
        }

        // 标签保持简洁，说明放到 title 提示里（hover 可见）。
        const hints = {
          [c.candidate]: c.candidateHint, [c.vision]: c.visionHint, [c.pin]: c.pinHint,
          [c.smartRead]: c.smartReadHint, [c.distill]: c.distillHint, [c.difficulty]: c.difficultyHint,
          [c.mode]: c.modeHint, [c.reasoning]: c.reasoningHint,
          [c.adaptive]: c.adaptiveHint, [c.cacheAffinity]: c.cacheAffinityHint,
          [c.verify]: c.verifyHint, [c.feedback]: c.feedbackHint,
        }
        const renderField = (label, ...children) => h('div', { style: row, role: 'group', 'aria-label': label },
          h('div', { style: lab, title: hints[label] || undefined }, label),
          h('div', { style: { flex: 1, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } }, children))

        // 配置方案卡片：显示是否当前命中 + 主模型预览 + 应用按钮。
        const presetErr = (pv) => !pv ? c.presetUnavailable : (pv.error === 'no-hsyq-models' ? c.presetNoHsyq : pv.error === 'no-models' ? c.presetNoModels : String(pv.error || c.presetUnavailable))
        const presetCards = () => h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: 10, marginBottom: 6 } },
          [['hsyq', c.presetHsyq, c.presetHsyqDesc], ['smart', c.presetSmart, c.presetSmartDesc]].map(([key, title, desc]) => {
            const pv = presets && presets[key]
            const ok = Boolean(pv && pv.ok)
            const active = Boolean(presets && presets.current === key)
            const prim = ok && pv.summary && pv.summary.primaryName ? fill(c.presetPrimary, pv.summary.primaryName) : ''
            return h('div', { key, style: { border: '1px solid ' + (active ? brandBg : borderCol), borderRadius: 10, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 4 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
                h('span', { style: { fontSize: 13, fontWeight: 600 } }, title),
                active ? h('span', { style: { fontSize: 11, color: brand, border: '1px solid ' + brandBg, borderRadius: 999, padding: '0 6px' } }, c.presetCurrent) : null),
              h('div', { style: { fontSize: 12, color: ok ? secondary : errCol, flex: 1 } }, ok ? desc : presetErr(pv)),
              prim ? h('div', { style: { fontSize: 11.5, color: secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: prim }, prim) : null,
              h('div', null,
                h('button', { type: 'button', disabled: busy || !ok || Boolean(presetBusy), onClick: () => applyPreset(key), style: active ? ghost : btn }, presetBusy === key ? c.presetApplying : c.presetApply)))
          }))

        // 全部模型清单（来自 DSH 已启用订阅）：名称 / 订阅 / 能力 / 闲时价，供核对智能配置依据。
        const inventory = (presets && Array.isArray(presets.models)) ? presets.models : []
        const modelCount = inventory.length || (U.models || []).length
        const providerCount = new Set((inventory.length ? inventory : (U.models || [])).map(m => m.provider).filter(Boolean)).size
        const inventoryBlock = () => {
          if (!inventory.length) return h('div', { style: { fontSize: 12, color: secondary } }, c.modelsEmpty)
          const th = { textAlign: 'left', fontWeight: 500, padding: '4px 6px', color: secondary, whiteSpace: 'nowrap' }
          const td = { padding: '4px 6px', borderTop: '1px solid ' + borderCol, verticalAlign: 'top' }
          const priceText = (m) => m.free ? c.priceFree : (Array.isArray(m.off) ? '¥' + m.off[0] + ' / ' + m.off[1] : c.priceUnknown)
          const capText = (m) => {
            const parts = []
            if (m.contextWindow) parts.push(fill(c.capCtx, Math.round(m.contextWindow / 1000)))
            if (m.image) parts.push(c.capImage)
            if (m.efforts) parts.push(fill(c.capEfforts, m.efforts))
            return parts.join(' · ') || '—'
          }
          return h('div', { style: { overflowX: 'auto' } },
            h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 12 } },
              h('thead', null, h('tr', null,
                h('th', { style: th }, c.colModel), h('th', { style: th }, c.colProvider),
                h('th', { style: th }, c.colCap), h('th', { style: th }, c.colPrice))),
              h('tbody', null, inventory.map((m, i) => h('tr', { key: m.ref || i },
                h('td', { style: { ...td, title: m.ref } }, m.name),
                h('td', { style: { ...td, whiteSpace: 'nowrap' } }, m.providerName || m.provider || ''),
                h('td', { style: { ...td, whiteSpace: 'nowrap' } }, capText(m)),
                h('td', { style: { ...td, whiteSpace: 'nowrap' } }, priceText(m)))))))
        }

        const numIn = { width: 58, padding: '3px 4px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))', borderRadius: 4, background: 'transparent', color: 'inherit', fontSize: 12, boxSizing: 'border-box' }
        const thS = { textAlign: 'left', fontWeight: 500, padding: '4px 6px', color: 'var(--dsw-alias-label-secondary, #888)', whiteSpace: 'nowrap' }
        const tdS = { padding: '3px 6px', verticalAlign: 'middle' }

        if (!cfg) return h('section', { style: card },
          h('h2', { style: h2 }, c.title), h('p', { style: note }, loadError ? (t.failed + ': ' + loadError) : c.loading))

        const eff = ev && ev.effectiveMode ? ev.effectiveMode : c.unknown
        const selftestText = ev && ev.selftest ? (ev.selftest.passed ? c.passed : c.failed) : c.unknown
        const peakText = ev ? (ev.peak ? c.high : c.idle) : c.unknown
        const curSens = (cfg.difficultyLowMax === 12 && cfg.difficultyHighMin === 55) ? 'conservative'
          : (cfg.difficultyLowMax === 18 && cfg.difficultyHighMin === 45) ? 'balanced'
            : (cfg.difficultyLowMax === 26 && cfg.difficultyHighMin === 36) ? 'aggressive' : 'custom'
        const numCells = (r, idx, kind) => [0, 1, 2].map(i => h('input', {
          key: kind + i, type: 'number', min: 0, max: 1000000, step: 0.001, disabled: busy, value: String(r[kind][i] == null ? '' : r[kind][i]), title: c.priceTitles[i],
          'aria-label': shortRef(r.model) + ' ' + (kind === 'off' ? c.idle : c.high) + ' ' + c.priceTitles[i], inputMode: 'decimal',
          onChange: (e) => setPriceCell(idx, kind, i, e.target.value), style: numIn,
        }))
        const priceRow = (r, idx) => h('tr', { key: r.model },
          h('td', { style: { ...tdS, whiteSpace: 'nowrap' }, title: r.model }, shortRef(r.model)),
          h('td', { style: tdS }, numCells(r, idx, 'off')),
          h('td', { style: tdS }, numCells(r, idx, 'peak')))
        const effLabel = eff === 'route' ? c.route : eff === 'observe' ? c.observe : eff
        return h('section', { style: card },
          // ---- 标题 + 自检 ----
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 } },
            h('h2', { style: { ...h2, flex: 1, minWidth: 120 } }, c.title),
            h('button', { type: 'button', disabled: busy, onClick: runTest, style: btn }, busy ? c.probing : c.runTest)),
          // ---- 状态 ----
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 10 } },
            chip(c.effective + '：' + effLabel, eff === 'route' ? okCol : undefined),
            chip(c.selftest + '：' + selftestText, ev && ev.selftest && ev.selftest.passed ? okCol : errCol),
            chip(c.peakNow + '：' + peakText)),
          loadError ? h('div', { role: 'alert', style: { color: errCol, fontSize: 12, marginBottom: 8 } }, t.failed + ': ' + loadError) : null,
          actionError ? h('div', { role: 'alert', style: { color: errCol, fontSize: 12, marginBottom: 8 } }, c.actionFail + ': ' + actionError) : null,
          actionNotice ? h('div', { role: 'status', style: { color: secondary, fontSize: 12, marginBottom: 8 } }, actionNotice) : null,
          defaultModelNotice(ev && ev.defaultModelCheck),

          // ---- 模型搭配 ----
          sectionHead(c.modelsTitle, h('button', { type: 'button', disabled: busy, onClick: refreshModels, style: linkBtn }, c.refreshModels)),
          h('div', { style: { fontSize: 12, color: modelCount ? secondary : errCol, marginBottom: 8 } }, modelCount ? fill(c.readModels, providerCount, modelCount) : c.readModelsNone),
          h('div', { style: { fontSize: 12, color: secondary, margin: '2px 0 6px' } }, c.presetTitle),
          presetCards(),
          h('div', { style: { fontSize: 11.5, color: secondary, marginBottom: 6 } }, c.presetOnlyModels),
          renderField(c.offPeak, renderModelPick({ field: 'primaryOffPeak', label: c.offPeak })),
          renderField(c.peak, renderModelPick({ field: 'primaryPeak', label: c.peak })),
          renderField(c.candidate, renderPoolPick({ field: 'candidateModels', label: c.candidate })),
          renderField(c.vision,
            renderToggle({ key: 'tg', id: 'visionRouting', label: c.vision, value: !!cfg.visionRouting }),
            renderPoolPick({ key: 'pool', field: 'visionModels', pickKey: 'vision', label: c.visionModels })),
          renderField(c.pin,
            renderToggle({ key: 'tg', id: 'pinSubagents', label: c.pin, value: !!cfg.pinSubagents }),
            renderPoolPick({ key: 'pool', field: 'subagentModels', pickKey: 'subagent', label: c.subagent })),
          renderField(c.smartRead,
            renderToggle({ key: 'tg', id: 'enableSmartReadTool', label: c.smartRead, value: !!cfg.enableSmartReadTool }),
            renderPoolPick({ key: 'pool', field: 'readerModels', pickKey: 'reader', label: c.readerModels })),
          renderField(c.distill,
            renderToggle({ key: 'tg', id: 'enableDistill', label: c.distill, value: !!cfg.enableDistill }),
            renderPoolPick({ field: 'distillModels', label: c.distillModels })),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', paddingTop: 8 } },
            h('button', { type: 'button', disabled: busy || !dirty, onClick: saveModels, style: btn }, c.saveModels)),

          // ---- 路由设置 ----
          h('div', { style: { marginTop: 12, paddingTop: 12, borderTop: '1px solid ' + borderCol } },
            h('div', { style: h3 }, c.routingTitle),
            renderField(c.mode,
              h('select', { value: cfg.mode || '', disabled: busy, 'aria-label': c.mode, title: c.modeHint, onChange: (e) => save('mode', e.target.value), style: sel },
                h('option', { value: 'observe' }, c.modeObserve),
                h('option', { value: 'route' }, c.modeRoute))),
            renderField(c.reasoning,
              h('select', { value: cfg.reasoningLevel || '', disabled: busy, 'aria-label': c.reasoning, title: c.reasoningHint, onChange: (e) => save('reasoningLevel', e.target.value), style: sel },
                ['low', 'medium', 'high'].map((v) => h('option', { key: v, value: v }, v)))),
            renderField(c.difficulty,
              renderToggle({ key: 'tg', id: 'enableDifficultyRouting', label: c.difficulty, value: !!cfg.enableDifficultyRouting }),
              h('select', {
                key: 'sens', value: curSens, disabled: busy, title: c.diffHint, 'aria-label': c.difficulty,
                onChange: (e) => { if (e.target.value !== 'custom') savePatch(SENS[e.target.value] || SENS.balanced) }, style: { ...sel, flex: '0 0 150px' },
              },
                curSens === 'custom' ? h('option', { value: 'custom' }, c.sensCustom + ' (' + cfg.difficultyLowMax + '/' + cfg.difficultyHighMin + ')') : null,
                h('option', { value: 'conservative' }, c.sensConservative),
                h('option', { value: 'balanced' }, c.sensBalanced),
                h('option', { value: 'aggressive' }, c.sensAggressive))),
            h('details', { style: { marginTop: 6 } },
              h('summary', { style: { cursor: 'pointer', fontSize: 13, padding: '6px 0', color: secondary } }, c.advancedTitle),
              h('div', { style: { paddingTop: 2 } },
                h('div', { style: { fontSize: 12, color: secondary, marginBottom: 4 } }, c.adaptiveHint),
                renderField(c.adaptive,
                  renderToggle({ key: 'tg', id: 'enableAdaptiveRouting', label: c.adaptive, value: !!cfg.enableAdaptiveRouting }),
                  h(NumField, { key: 'samples', label: c.adaptiveMinSamples, value: cfg.adaptiveMinSamples, disabled: busy, min: 1, step: 1, invalidText: c.numInvalid, onCommit: (v) => save('adaptiveMinSamples', Math.round(v)) }),
                  h(NumField, { key: 'rate', label: c.adaptiveMinSuccessRate, value: cfg.adaptiveMinSuccessRate, disabled: busy, min: 0, max: 1, step: 0.05, invalidText: c.numInvalid, onCommit: (v) => save('adaptiveMinSuccessRate', v) })),
                renderField(c.cacheAffinity,
                  renderToggle({ key: 'tg', id: 'protectCacheAffinity', label: c.cacheAffinity, value: !!cfg.protectCacheAffinity }),
                  h(NumField, { key: 'tokens', label: c.cacheAffinityMinTokens, value: cfg.cacheAffinityMinTokens, disabled: busy, min: 0, step: 100, invalidText: c.numInvalid, onCommit: (v) => save('cacheAffinityMinTokens', Math.round(v)) })),
                renderField(c.verify,
                  renderToggle({ key: 'tg', id: 'verifyBeforeEmit', label: c.verify, value: !!cfg.verifyBeforeEmit }),
                  h(NumField, { key: 'max', label: c.verifyBufferMaxChars, value: cfg.verifyBufferMaxChars, disabled: busy, min: 0, step: 1000, invalidText: c.numInvalid, onCommit: (v) => save('verifyBufferMaxChars', Math.round(v)) }),
                  renderToggle({ key: 'tg2', id: 'emptyOutputIsFailure', label: c.emptyOutput, value: !!cfg.emptyOutputIsFailure }),
                  renderToggle({ key: 'tg3', id: 'truncatedIsFailure', label: c.truncated, value: !!cfg.truncatedIsFailure })),
                renderField(c.feedback,
                  renderToggle({ key: 'tg', id: 'enableFeedback', label: c.feedback, value: !!cfg.enableFeedback }),
                  h(NumField, { key: 'step', label: c.feedbackPenaltyStep, value: cfg.feedbackPenaltyStep, disabled: busy, min: 0, max: 60, step: 1, invalidText: c.numInvalid, onCommit: (v) => save('feedbackPenaltyStep', Math.round(v)) }),
                  h(NumField, { key: 'decay', label: c.modelPenaltyDecayHours, value: cfg.modelPenaltyDecayHours, disabled: busy, min: 0, step: 1, invalidText: c.numInvalid, onCommit: (v) => save('modelPenaltyDecayHours', v) }))))),

          // ---- 模型价格 ----
          h('div', { style: { marginTop: 12, paddingTop: 12, borderTop: '1px solid ' + borderCol } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('div', { style: { flex: 1, minWidth: 160 } },
                h('div', { style: { fontSize: 13, fontWeight: 600 } }, c.pricesTitle),
                h('div', { style: { fontSize: 11.5, color: secondary } }, c.pricesSub)),
              priceOpen ? h('button', { type: 'button', disabled: busy || !ev, onClick: () => savePatch({ customPrices: [] }).then((ok) => { if (ok) { setPriceOpen(false); setPriceDraft(null) } }), style: ghost }, c.resetPrices) : null,
              h('button', { type: 'button', disabled: busy || (!priceOpen && !ev), onClick: () => (priceOpen ? (setPriceOpen(false), setPriceDraft(null), setActionError(null)) : openPrices()), style: ghost }, priceOpen ? c.closePrices : c.editPrices),
              priceOpen ? h('button', { type: 'button', disabled: busy || !priceDraft, onClick: savePrices, style: btn }, c.savePrices) : null),
            priceOpen && priceDraft ? h('div', { style: { overflowX: 'auto', marginTop: 8 } },
              h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 12 } },
                h('thead', null, h('tr', null,
                  h('th', { style: thS }, c.priceColModel),
                  h('th', { style: thS }, c.priceColOff),
                  h('th', { style: thS }, c.priceColPeak))),
                h('tbody', null, priceDraft.map(priceRow))
              )
            ) : null),

          // ---- 全部模型（只读清单） ----
          h('details', { style: { marginTop: 12, borderTop: '1px solid ' + borderCol, paddingTop: 10 } },
            h('summary', { style: { cursor: 'pointer', fontSize: 13, color: secondary } }, fill(c.modelsAll, modelCount)),
            h('div', { style: { marginTop: 8 } }, inventoryBlock())),

          h(FeedbackPanel)
        )
      }

      const mountSettings = () => ctx.slots.register(
        { name: 'settings.section', id: 'smart-router-config', order: 14, label: () => pickLang().cfg.title },
        () => h(ConfigSection),
      )
      if (typeof ctx.slots.inject === 'function') ctx.slots.inject('settings.section', mountSettings)
      else mountSettings()

      const mountUsage = () => ctx.slots.register(
        { name: 'plugins.detail.section', id: 'smart-router-usage', order: 40 },
        (ownerProps = {}) => {
          const subject = ownerProps.subject
          const pkgName = subject && subject.pkg && subject.pkg.name
          return pkgName === NAME ? h(UsageSection) : null
        },
      )
      if (typeof ctx.slots.inject === 'function') ctx.slots.inject('plugins.detail.section', mountUsage)
      else mountUsage()

      // 插件详情页的独立反馈区块（与设置页共享同一后端与本地记录）
      const mountFeedback = () => ctx.slots.register(
        { name: 'plugins.detail.section', id: 'smart-router-feedback', order: 50 },
        (ownerProps = {}) => {
          const subject = ownerProps.subject
          const pkgName = subject && subject.pkg && subject.pkg.name
          return pkgName === NAME ? h(FeedbackPanel) : null
        },
      )
      if (typeof ctx.slots.inject === 'function') ctx.slots.inject('plugins.detail.section', mountFeedback)
      else mountFeedback()

      // 模型菜单里的 opt-in：第一页入口行 + 第二页开关（与用量区块共用同一个 client 模块）
      const mountMenu = () => ctx.slots.register(
        { name: 'conversation.input.model.options', id: 'smart-router-menu', order: 50, label: () => pickLang().menuLabel },
        (ownerProps = {}) => h(SmartMenuOption, {
          sessionId: ownerProps.sessionId,
          locked: ownerProps.locked,
          openPane: ownerProps.openPane,
          reportFailure: ownerProps.reportFailure,
        }),
      )
      const mountMenuPane = () => ctx.slots.register(
        { name: 'conversation.input.model.pane', key: MENU_PANE_KEY },
        (ownerProps = {}) => h(SmartMenuPane, {
          sessionId: ownerProps.sessionId,
          locked: ownerProps.locked,
          reportFailure: ownerProps.reportFailure,
        }),
      )
      if (typeof ctx.slots.inject === 'function') {
        ctx.slots.inject('conversation.input.model.options', mountMenu)
        ctx.slots.inject('conversation.input.model.pane', mountMenuPane)
      } else {
        mountMenu()
        mountMenuPane()
      }

      // 会话顶部的「智能路由」标签页：在会话标签栏里与「对话 / 轨迹 / 云枢工作台」同级。
      const mountView = () => ctx.slots.register(
        { name: 'conversation.view', id: 'smart-router', order: 70, label: () => pickLang().viewLabel },
        (ownerProps = {}) => h(RouterView, { sessionId: ownerProps.sessionId || '' }),
      )
      if (typeof ctx.slots.inject === 'function') ctx.slots.inject('conversation.view', mountView)
      else mountView()
    }

    const module = { exports: {} }
    module.exports.name = NAME
    module.exports.inject = inject
    module.exports.apply = apply
    return module.exports
  },
})
