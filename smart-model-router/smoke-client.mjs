// 客户端回归测试：不依赖浏览器，用迷你 hooks 运行时渲染 client.js 的原生设置页与会话菜单。
// 覆盖：异步加载/竞态、保存与错误恢复、草稿保护、价格校验、可访问性与暗色 token。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const dir = path.dirname(fileURLToPath(import.meta.url))
const src = fs.readFileSync(path.join(dir, 'client.js'), 'utf8')

let factory = null
const win = { __ModuleLoader__: { load(m) { factory = m.factory } } }
new Function('window', src)(win)

Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

// ---------- 迷你 hooks 运行时 ----------
// 真实 React 不在本目录依赖里；这里只实现 client.js 用到的 4 个 hooks，
// 保持组件实例路径、依赖比较、清理函数与重新渲染语义。
const roots = new Set()
let currentInst = null

const React = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true) }
  },
  useState(init) {
    const inst = currentInst
    const i = inst.cursor++
    if (!(i in inst.hooks)) inst.hooks[i] = { kind: 'state', value: typeof init === 'function' ? init() : init }
    const cell = inst.hooks[i]
    if (cell.kind !== 'state') throw new Error('hook order changed: useState')
    return [cell.value, (v) => {
      const next = typeof v === 'function' ? v(cell.value) : v
      if (Object.is(next, cell.value)) return
      cell.value = next
      inst.root.schedule()
    }]
  },
  useRef(init) {
    const inst = currentInst
    const i = inst.cursor++
    if (!(i in inst.hooks)) inst.hooks[i] = { kind: 'ref', current: init }
    if (inst.hooks[i].kind !== 'ref') throw new Error('hook order changed: useRef')
    return inst.hooks[i]
  },
  useCallback(fn, deps) {
    const inst = currentInst
    const i = inst.cursor++
    let cell = inst.hooks[i]
    if (!cell) { cell = { kind: 'callback', fn, deps }; inst.hooks[i] = cell }
    if (cell.kind !== 'callback') throw new Error('hook order changed: useCallback')
    if (!sameDeps(cell.deps, deps)) { cell.fn = fn; cell.deps = deps }
    return cell.fn
  },
  useEffect(cb, deps) {
    const inst = currentInst
    const i = inst.cursor++
    let cell = inst.hooks[i]
    if (!cell) { cell = { kind: 'effect', deps: undefined, cleanup: null, hasDeps: false }; inst.hooks[i] = cell }
    if (cell.kind !== 'effect') throw new Error('hook order changed: useEffect')
    if (!cell.hasDeps || !sameDeps(cell.deps, deps)) inst.root.effects.push({ inst, i, cb, deps })
  },
}
const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))

function kindOf(node) {
  if (!node) return 'empty'
  if (typeof node.type === 'string') return 'h:' + node.type
  if (typeof node.type === 'function') return 'c:' + (node.type.name || 'anon')
  return 'other'
}

function createRoot(vnode) {
  const root = {
    vnode, tree: null, pending: false, rendering: false, unmounted: false, error: null, instances: new Map(), effects: [],
    schedule() { if (this.unmounted) return; this.pending = true; if (!this.rendering) queueMicrotask(() => this.flush()) },
    flush() {
      if (this.unmounted || this.rendering || !this.pending) return
      this.pending = false
      try { this.render() } catch (e) { this.error = e }
    },
    render() {
      this.rendering = true
      this.effects = []
      try {
        const used = new Set()
        this.tree = this.visit(this.vnode, 'root', used)
        for (const [p, inst] of this.instances) {
          if (used.has(p)) continue
          for (const cell of inst.hooks) if (cell && cell.kind === 'effect' && typeof cell.cleanup === 'function') { try { cell.cleanup() } catch {} }
          this.instances.delete(p)
        }
      } catch (e) {
        this.rendering = false
        throw e
      }
      this.rendering = false
      for (const e of this.effects) {
        const cell = e.inst.hooks[e.i]
        if (typeof cell.cleanup === 'function') { try { cell.cleanup() } catch {}; cell.cleanup = null }
        cell.deps = e.deps
        cell.hasDeps = true
        e.inst.root.rendering = false
        try {
          const cleanup = e.cb()
          if (typeof cleanup === 'function') cell.cleanup = cleanup
        } catch (err) { this.error = err }
      }
    },
    visit(node, p, used) {
      if (node === null || node === undefined || typeof node === 'boolean') return null
      if (typeof node === 'string' || typeof node === 'number') return node
      if (typeof node !== 'object') return null
      if (Array.isArray(node)) return node.map((n, i) => this.visit(n, p + '/i' + i, used)).filter((n) => n !== null)
      if (typeof node.type === 'string') {
        const children = node.children.map((c, i) => this.visit(c, p + '/i' + i + ':' + kindOf(c), used)).filter((n) => n !== null)
        return { ...node, children }
      }
      if (typeof node.type === 'function') {
        let inst = this.instances.get(p)
        if (!inst) { inst = { path: p, hooks: [], cursor: 0, root: this }; this.instances.set(p, inst) }
        used.add(p)
        inst.cursor = 0
        const prev = currentInst
        currentInst = inst
        let out
        try {
          const children = node.children.length === 0 ? undefined : (node.children.length === 1 ? node.children[0] : node.children)
          out = node.type({ ...node.props, children })
        } finally { currentInst = prev }
        return this.visit(out, p, used)
      }
      throw new Error('unsupported node type: ' + String(node.type))
    },
    set(vnode) { this.vnode = vnode; this.pending = true; this.flush() },
    unmount() {
      this.unmounted = true
      for (const inst of this.instances.values()) {
        for (const cell of inst.hooks) if (cell && cell.kind === 'effect' && typeof cell.cleanup === 'function') { try { cell.cleanup() } catch {} }
      }
      this.instances.clear()
      roots.delete(this)
    },
  }
  root.vnode = vnode
  root.pending = true
  roots.add(root)
  root.flush()
  if (root.error) throw root.error
  return root
}

async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve()
    for (const r of [...roots]) r.flush()
    if (i % 3 === 2) await new Promise((r) => setTimeout(r, 0))
  }
  for (const r of [...roots]) r.flush()
  for (const r of roots) if (r.error) throw r.error
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function walk(node, fn) {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) { for (const n of node) walk(n, fn); return }
  if (typeof node !== 'object') return
  fn(node)
  if (Array.isArray(node.children)) for (const c of node.children) walk(c, fn)
}
const textOf = (tree) => {
  const acc = []
  walk(tree, (n) => { for (const c of n.children || []) if (typeof c === 'string' || typeof c === 'number') acc.push(String(c)) })
  return acc.join(' ')
}
const findAll = (tree, pred) => { const acc = []; walk(tree, (n) => { if (pred(n)) acc.push(n) }); return acc }
const findOne = (tree, pred, what = 'node') => {
  const hits = findAll(tree, pred)
  if (!hits.length) throw new Error('not found: ' + what)
  return hits[0]
}
const buttonByText = (tree, text) => findOne(tree, (n) => n.type === 'button' && textOf(n).includes(text), 'button ' + text)
const nodeText = (n) => textOf([n])
// 价格输入框（aria-label 含「空闲/高峰」时段）；与设置页自适应区块的数值框区分开
const priceNums = (tree) => findAll(tree, (n) => n.type === 'input' && n.props.type === 'number' && /空闲|高峰/.test(String(n.props['aria-label'] || '')))

// ---------- 假定时器（只接管轮询 interval；保存后的 600ms 重载用真实 setTimeout） ----------
const realSetInterval = globalThis.setInterval
const realClearInterval = globalThis.clearInterval
let intervalId = 0
const intervals = new Map()
globalThis.setInterval = (fn, ms) => { const id = ++intervalId; intervals.set(id, { fn, ms }); return id }
globalThis.clearInterval = (id) => { intervals.delete(id) }
function tickIntervals(ms) {
  for (const { fn, ms: each } of [...intervals.values()]) if (each === ms) fn()
}

// ---------- fetch 与接口模拟 ----------
const calls = []
let handler = null
let feedbackHandler = null   // 默认给反馈历史接口一个空响应，避免既有设置页测试被新增 GET 打断
globalThis.fetch = async (url, opts = {}) => {
  const rec = { url: String(url), method: (opts.method || 'GET').toUpperCase(), body: opts.body ? JSON.parse(opts.body) : null, opts }
  const u = q(rec.url)
  // 默认反馈历史空响应不记入 calls，避免影响既有测试的接口调用序列断言
  if (u === '/smart-router/v5/user-feedback') {
    if (feedbackHandler) { calls.push(rec); return feedbackHandler(rec) }
    if (rec.method === 'GET') return res({ ok: true, version: '1.1.0', categories: ['suggestion', 'saving', 'quality', 'bug', 'other'], privacy: '', items: [] })
  }
  calls.push(rec)
  if (!handler) throw new Error('no fetch handler for ' + rec.url)
  return handler(rec)
}
const res = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) })
const q = (url) => new URL(url, 'http://localhost').pathname + new URL(url, 'http://localhost').search

function deferred() {
  let resolve, reject
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}

const MODELS = [
  { ref: 'hsyq::doubao-seed-2-0-mini-260428', name: '豆包 Seed 2.0 Mini', provider: 'hsyq', providerName: '火山方舟', model: 'doubao-seed-2-0-mini-260428' },
  { ref: 'hsyq::deepseek-v4-1-flash-261214', name: 'DeepSeek V4.1 Flash', provider: 'hsyq', providerName: '火山方舟', model: 'deepseek-v4-1-flash-261214' },
  { ref: 'hsyq::deepseek-v4-1-flash-economy-261214', name: 'DeepSeek Economy', provider: 'hsyq', providerName: '火山方舟', model: 'deepseek-v4-1-flash-economy-261214' },
]
const mini = 'doubao-seed-2-0-mini-260428'
const flash = 'deepseek-v4-1-flash-261214'
const economy = 'deepseek-v4-1-flash-economy-261214'

function defaultPresets(overrides = {}) {
  const hsyqPatch = {
    provider: 'hsyq', primaryOffPeak: 'hsyq::' + flash, primaryPeak: 'hsyq::' + economy,
    candidateModels: ['hsyq::' + mini], subagentModels: [], visionModels: ['hsyq::' + mini, 'hsyq::' + flash],
    readerModels: ['hsyq::' + mini], distillModels: ['hsyq::' + mini, 'hsyq::' + flash],
  }
  const smartPatch = {
    provider: 'magpie', primaryOffPeak: 'magpie::trae-cn/deepseek-v4.1-flash-1214-max', primaryPeak: 'magpie::trae-cn/deepseek-v4.1-flash-1214-max',
    candidateModels: ['magpie::workbuddy/hy4flash-free', 'hsyq::' + mini],
    subagentModels: ['magpie::workbuddy/hy4flash-free'], visionModels: ['magpie::workbuddy/hy4flash-free'],
    readerModels: ['magpie::workbuddy/hy4flash-free'], distillModels: ['magpie::workbuddy/hy4flash-free'],
  }
  return {
    current: 'custom',
    hsyq: { ok: true, preset: 'hsyq', patch: hsyqPatch, summary: { primaryName: 'DeepSeek V4.1 Flash', candidateCount: 1, modelCount: 5, providerCount: 2 } },
    smart: { ok: true, preset: 'smart', patch: smartPatch, summary: { primaryName: 'DeepSeek-V4.1-Flash-1214 (Max)', candidateCount: 2, modelCount: 5, providerCount: 2 } },
    models: [
      { ref: 'hsyq::doubao-seed-2-0-mini-260428', name: '豆包 Seed 2.0 Mini', provider: 'hsyq', providerName: '火山方舟', contextWindow: 262144, maxTokens: 131072, efforts: 1, image: true, off: [0.2, 2, 0.04], peak: [0.2, 2, 0.04], free: false, chat: true },
      { ref: 'hsyq::deepseek-v4-1-flash-261214', name: 'DeepSeek V4.1 Flash', provider: 'hsyq', providerName: '火山方舟', contextWindow: 400000, maxTokens: 128000, efforts: 1, image: true, off: [1, 4, 0.02], peak: [2, 8, 0.04], free: false, chat: true },
      { ref: 'hsyq::deepseek-v4-1-flash-economy-261214', name: 'DeepSeek Economy', provider: 'hsyq', providerName: '火山方舟', contextWindow: 400000, maxTokens: 128000, efforts: 1, image: true, off: [0.8, 3.2, 0.016], peak: [1.6, 6.4, 0.032], free: false, chat: true },
      { ref: 'magpie::workbuddy/hy4flash-free', name: 'Hy4 flash (FREE)', provider: 'magpie', providerName: 'Magpie', contextWindow: 400000, maxTokens: 393216, efforts: 1, image: true, off: [0, 0, 0], peak: [0, 0, 0], free: true, chat: true },
      { ref: 'magpie::ling-3.2-flash', name: 'Ling-3.2-flash', provider: 'magpie', providerName: 'Magpie', contextWindow: 400000, maxTokens: 128000, efforts: 1, image: true, off: null, peak: null, free: false, chat: true },
    ],
    ...overrides,
  }
}

function defaultCfg(overrides = {}) {
  return {
    provider: 'hsyq', mode: 'route', reasoningLevel: 'medium',
    primaryOffPeak: flash, primaryPeak: economy,
    candidateModels: [mini], subagentModels: [], visionModels: [mini, flash], readerModels: [mini], distillModels: [mini, flash],
    visionRouting: false, pinSubagents: false, enableSmartReadTool: false, enableDistill: false, enableDifficultyRouting: true,
    difficultyLowMax: 18, difficultyHighMin: 45,
    enableAdaptiveRouting: true, adaptiveMinSamples: 3, adaptiveMinSuccessRate: 0.6,
    protectCacheAffinity: true, cacheAffinityMinTokens: 2000,
    verifyBeforeEmit: true, verifyBufferMaxChars: 12000, emptyOutputIsFailure: true,
    enableFeedback: true, feedbackPenaltyStep: 12,
    truncatedIsFailure: true, modelPenaltyDecayHours: 24,
    unifiedProviders: ['hsyq'], unifiedModels: MODELS,
    presets: defaultPresets(),
    customPrices: [{ model: flash, off: [1, 2, 0.2], peak: [2, 4, 0.4], note: 'keep me' }],
    ...overrides,
  }
}
function defaultEv(overrides = {}) {
  return {
    effectiveMode: 'route', selftest: { passed: true }, peak: false,
    nativeServices: { compaction: false, toolResultPruner: false, tokenMeter: true },
    routes: { picked: { vision: mini } },
    prices: [
      { model: mini, off: [0.2, 0.4, 0.04], peak: [0.2, 0.4, 0.04], note: '' },
      { model: flash, off: [1, 2, 0.2], peak: [2, 4, 0.4], note: '（自定义）' },
    ],
    ...overrides,
  }
}

const slots = []
const req = (name) => { if (name === 'react') return React; throw new Error('unexpected require ' + name) }
const exportsObj = factory(req)
assert.equal(typeof exportsObj.apply, 'function')
exportsObj.apply({ slots: { register(def, comp) { slots.push({ def, comp }) }, inject(_n, fn) { fn() } } })
const slot = (name, extra) => {
  const s = slots.find((x) => x.def.name === name && (!extra || Object.entries(extra).every(([k, v]) => x.def[k] === v)))
  assert.ok(s, 'slot registered: ' + name)
  return s
}
const settingsSlot = slot('settings.section')

function renderSettings() {
  const root = createRoot(settingsSlot.comp({}))
  return root
}
function renderUsage(pkgName = 'dsh-smart-model-router') {
  const s = slot('plugins.detail.section', { id: 'smart-router-usage' })
  return createRoot(s.comp({ subject: { pkg: { name: pkgName } } }))
}
function renderMenuOption(sid, openPane = () => {}) {
  const s = slot('conversation.input.model.options')
  return createRoot(s.comp({ sessionId: sid, locked: false, openPane, reportFailure: () => {} }))
}
function renderMenuPane(sid, reportFailure = () => {}) {
  const s = slot('conversation.input.model.pane', { key: 'smart-router' })
  return createRoot(s.comp({ sessionId: sid, locked: false, reportFailure }))
}
function renderRouterView() {
  const s = slot('conversation.view', { id: 'smart-router' })
  return createRoot(s.comp({ sessionId: 'session-test' }))
}

const tests = []
const test = (name, fn) => tests.push({ name, fn })

// ---------- 测试 ----------
test('首屏加载配置并用本地 tokens/aria-label 渲染', async () => {
  let cfg = defaultCfg()
  let ev = defaultEv()
  handler = async (r) => {
    const u = q(r.url)
    if (u === '/smart-router/v5/config') return res(cfg)
    if (u === '/smart-router/v5/events') return res(ev)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  assert.match(textOf(root.tree), /加载中/)
  await settle()
  const text = textOf(root.tree)
  assert.match(text, /智能模型路由/)
  assert.match(text, /难度分流/)
  assert.match(text, /模型价格/)
  assert.doesNotMatch(text, /仅新会话/)
  const switches = findAll(root.tree, (n) => n.type === 'button' && n.props.role === 'switch')
  assert.equal(switches.length, 11)
  for (const s of switches) assert.ok(s.props['aria-label'], 'switch needs accessible name')
  assert.ok(findAll(root.tree, (n) => n.type === 'select' && n.props['aria-label'] === '空闲主模型').length === 1)
  assert.ok(findAll(root.tree, (n) => n.type === 'select' && n.props['aria-label'] === '高峰主模型').length === 1)
  // 自适应/缓存亲和/守门员/纠偏 数值项
  const numLabels = findAll(root.tree, (n) => n.type === 'input' && n.props.type === 'number').map((n) => n.props['aria-label'])
  assert.equal(numLabels.length, 6, '自适应区块应有 6 个数值项')
  assert.ok(numLabels.includes('最少样本') && numLabels.includes('最低成功率') && numLabels.includes('缓冲上限 字符'))
  assert.ok(numLabels.includes('惩罚衰减 小时'))
  // 配置页的组件实例路径应稳定（ConfigSection + 固定位置的 NumField 子组件），不随渲染变化
  assert.equal(root.instances.size, 8, '配置页不应创建随渲染变化的子函数组件（否则轮询/输入会重挂载丢焦点；含 FeedbackPanel）')
  // 价格编辑前不渲染价格输入框（自适应数值框不算）
  assert.equal(findAll(root.tree, (n) => n.type === 'input' && n.props.type === 'number' && /空闲|高峰/.test(String(n.props['aria-label'] || ''))).length, 0)
  // 无旧版不存在 token
  const styles = JSON.stringify(root.tree)
  assert.doesNotMatch(styles, /--dsw-alias-(line|accent|bg-container|danger|success)(?![a-z-])/)
  root.unmount()
})

test('保存开关立即乐观更新，POST 失败显示错误并在下次成功后清除', async () => {
  let cfg = defaultCfg()
  let ev = defaultEv()
  let mode = 'fail'
  let hold = null
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') return res(cfg)
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(ev)
    if (r.method === 'POST' && u === '/smart-router/v5/config') {
      if (mode === 'fail') return res({ ok: false, error: '保存被拒绝' }, 200)
      if (mode === 'hold') { hold = deferred(); await hold.promise }
      cfg = { ...cfg, ...r.body }
      return res({ ok: true })
    }
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  let sw = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-label'] === '视觉分流')
  assert.equal(sw.props['aria-checked'], 'false')
  sw.props.onClick()
  await settle()
  assert.equal(calls.at(-1).url, '/smart-router/v5/config')
  assert.deepEqual(calls.at(-1).body, { visionRouting: true })
  assert.equal(findAll(root.tree, (n) => n.props.role === 'alert').some((n) => nodeText(n).includes('保存被拒绝')), true)
  // 失败不改本地状态
  sw = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-label'] === '视觉分流')
  assert.equal(sw.props['aria-checked'], 'false')

  // 第二次：挂起响应，验证响应到达后即使 600ms 重载尚未发生也已更新开关
  mode = 'hold'
  sw.props.onClick()
  await settle()
  const pendingSwitch = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-label'] === '视觉分流')
  assert.equal(pendingSwitch.props.disabled, true, '保存中应禁用控件')
  assert.equal(findAll(root.tree, (n) => n.props.role === 'alert').some((n) => nodeText(n).includes('保存被拒绝')), false, '发起新操作应清除旧错误')
  hold.resolve()
  await settle()
  const optimistic = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-label'] === '视觉分流')
  assert.equal(optimistic.props['aria-checked'], 'true', '保存成功后应立即反映新状态')
  // 600ms 后重新加载应保留新值
  await sleep(650)
  await settle()
  const after = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-label'] === '视觉分流')
  assert.equal(after.props['aria-checked'], 'true')
  root.unmount()
})

test('模型草稿保存后重载失败仍保留草稿，不把空表单覆盖回服务端', async () => {
  let cfg = defaultCfg()
  let ev = defaultEv()
  let failNextConfigGet = false
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') {
      if (failNextConfigGet) { failNextConfigGet = false; throw new Error('network down') }
      return res(cfg)
    }
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(ev)
    if (r.method === 'POST' && u === '/smart-router/v5/config') {
      if (!r.body.candidateModels) throw new Error('unexpected patch')
      cfg = { ...cfg, ...r.body }
      failNextConfigGet = true // 模拟保存后的 600ms 重载失败
      return res({ ok: true })
    }
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  // 打开候选池，勾选第二个模型加入
  const poolBtn = findOne(root.tree, (n) => n.type === 'button' && String(n.props['aria-label'] || '').startsWith('候选池:'), '候选池按钮')
  assert.match(poolBtn.props['aria-label'], /1个/)
  poolBtn.props.onClick()
  await settle()
  const instKeys = [...root.instances.keys()].sort()
  tickIntervals(6000)
  await settle()
  assert.deepEqual([...root.instances.keys()].sort(), instKeys, '轮询后组件实例路径应保持不变（否则输入会重挂载丢焦点）')
  const boxes = findAll(root.tree, (n) => n.type === 'input' && n.props.type === 'checkbox' && !n.props.checked)
  assert.ok(boxes.length >= 1, '应列出可添加的未选模型')
  // 选第一个未选模型（深度优先为 flash）
  boxes[0].props.onChange()
  await settle()
  const priorityKeys = () => findAll(root.tree, (n) => n.type === 'div' && typeof n.props.key === 'string'
    && n.props.key.startsWith('hsyq::') && n.props.key.includes('#')).map((n) => n.props.key)
  const keysBeforeMove = priorityKeys()
  assert.equal(keysBeforeMove.length, 2, '应有两行优先级模型')
  const down = findAll(root.tree, (n) => n.type === 'button' && String(n.props['aria-label'] || '').startsWith('↓: ') && !n.props.disabled)[0]
  assert.ok(down, '应有可用的下移按钮')
  down.props.onClick()
  await settle()
  assert.deepEqual(priorityKeys().slice().sort(), keysBeforeMove.slice().sort(), '下移优先级不应改变行 key（否则按钮会被卸载重建、丢焦点）')
  const up = findAll(root.tree, (n) => n.type === 'button' && String(n.props['aria-label'] || '').startsWith('↑: ') && !n.props.disabled)[0]
  assert.ok(up, '应有可用的上移按钮')
  up.props.onClick()
  await settle()
  assert.deepEqual(priorityKeys(), keysBeforeMove, '上移恢复顺序后行 key 与顺序都应恢复')
  const saveModels = buttonByText(root.tree, '保存模型配置')
  assert.equal(saveModels.props.disabled, false, '修改草稿后保存按钮应可用')
  saveModels.props.onClick()
  await settle()
  const post = calls.filter((c) => c.method === 'POST' && c.url.endsWith('/config')).at(-1)
  assert.ok(post, '应提交模型配置')
  assert.deepEqual(post.body.candidateModels, ['hsyq::' + mini, 'hsyq::' + flash])
  assert.deepEqual(post.body.visionModels, ['hsyq::' + mini, 'hsyq::' + flash], '未编辑的其他池不应丢失')
  // 等待 600ms 后重载失败
  await sleep(650)
  await settle()
  assert.match(textOf(root.tree), /读取失败/)
  // 草稿仍在：候选池按钮仍显示 2 个；未因 reload 失败被清空
  const afterPool = findOne(root.tree, (n) => n.type === 'button' && String(n.props['aria-label'] || '').startsWith('候选池:'), '失败后候选池按钮')
  assert.match(afterPool.props['aria-label'], /2个/, '重载失败后草稿应保留')
  // 已成功提交，草稿视为干净；重载失败后按钮禁用，但草稿已保留。
  // 再编辑一个字段时，必须基于保留的完整草稿提交，而不是空数组。
  assert.equal(buttonByText(root.tree, '保存模型配置').props.disabled, true)
  const checkedBoxes = findAll(root.tree, (n) => n.type === 'input' && n.props.type === 'checkbox' && n.props.checked && n.props.disabled === false)
  assert.equal(checkedBoxes.length, 2, '草稿中的两个已选模型应仍在')
  checkedBoxes[1].props.onChange()
  await settle()
  const saveAfter = buttonByText(root.tree, '保存模型配置')
  assert.equal(saveAfter.props.disabled, false, '重新编辑后应可再次保存')
  saveAfter.props.onClick()
  await settle()
  const post2 = calls.filter((c) => c.method === 'POST' && c.url.endsWith('/config')).at(-1)
  assert.deepEqual(post2.body.candidateModels, ['hsyq::' + mini], '再次保存应带着保留的草稿，而不是空值')
  root.unmount()
})

test('保存响应在组件卸载后才返回时，不再建立重载定时器或发起额外请求', async () => {
  const cfg = defaultCfg()
  const ev = defaultEv()
  let hold = null
  let configGets = 0
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') { configGets++; return res(cfg) }
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(ev)
    if (r.method === 'POST' && u === '/smart-router/v5/config') {
      hold = deferred()
      await hold.promise
      return res({ ok: true })
    }
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  const before = configGets
  const sw = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-label'] === '视觉分流')
  sw.props.onClick()
  await settle()
  assert.ok(hold, '保存请求应已发出并挂起')
  root.unmount()
  hold.resolve()
  await settle()
  await sleep(650)
  await settle()
  assert.equal(configGets, before, '卸载后迟到的保存响应不得再触发配置重载')
})

test('自定义价格：字符串草稿、非法值阻止保存、保留备注且只提交改动或自定义行', async () => {
  let cfg = defaultCfg()
  let ev = defaultEv()
  const posts = []
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') return res(cfg)
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(ev)
    if (r.method === 'POST' && u === '/smart-router/v5/config') {
      posts.push(r.body); cfg = { ...cfg, ...r.body }; return res({ ok: true })
    }
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  buttonByText(root.tree, '编辑价格').props.onClick()
  await settle()
  let nums = priceNums(root.tree)
  assert.equal(nums.length, 12, '2 行 × 2 时段 × 3 维')
  assert.equal(nums[0].props.value, '0.2')
  // 改成非法空串：草稿保留字符串；点击保存阻止请求并提示
  nums[0].props.onChange({ target: { value: '' } })
  await settle()
  nums = priceNums(root.tree)
  assert.equal(nums[0].props.value, '')
  buttonByText(root.tree, '保存价格').props.onClick()
  await settle()
  assert.equal(posts.length, 0, '非法价格不得提交')
  assert.match(textOf(root.tree), /价格必须是 0~1000000 的数字/)
  // 输入负数也阻止
  nums[0].props.onChange({ target: { value: '-1' } })
  await settle()
  buttonByText(root.tree, '保存价格').props.onClick()
  await settle()
  assert.equal(posts.length, 0)
  // 合法修改 mini 闲时输入 0.2 → 0.3
  nums = priceNums(root.tree)
  nums[0].props.onChange({ target: { value: '0.3' } })
  await settle()
  buttonByText(root.tree, '保存价格').props.onClick()
  await settle()
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0].customPrices, [
    { model: mini, off: [0.3, 0.4, 0.04], peak: [0.2, 0.4, 0.04], note: '' },
    { model: flash, off: [1, 2, 0.2], peak: [2, 4, 0.4], note: 'keep me' },
  ])
  // 保存成功后价格面板关闭
  assert.equal(findOne(root.tree, (n) => n.type === 'button' && textOf(n).includes('编辑价格')).children.length > 0, true)
  root.unmount()
})

test('价格面板未改动时点保存不发请求', async () => {
  const cfg = defaultCfg({ customPrices: [] })
  const ev = defaultEv({ prices: [{ model: mini, off: [0.2, 0.4, 0.04], peak: [0.2, 0.4, 0.04], note: '' }] })
  const posts = []
  handler = async (r) => {
    const u = q(r.url)
    if (u === '/smart-router/v5/config' && r.method === 'GET') return res(cfg)
    if (u === '/smart-router/v5/events') return res(ev)
    if (u === '/smart-router/v5/config' && r.method === 'POST') { posts.push(r.body); return res({ ok: true }) }
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  buttonByText(root.tree, '编辑价格').props.onClick()
  await settle()
  assert.equal(priceNums(root.tree).length, 6)
  buttonByText(root.tree, '保存价格').props.onClick()
  await settle()
  assert.equal(posts.length, 0)
  root.unmount()
})

test('价格在 events 缺失时禁用，状态显示未知', async () => {
  const cfg = defaultCfg()
  handler = async (r) => {
    const u = q(r.url)
    if (u === '/smart-router/v5/config') return res(cfg)
    if (u === '/smart-router/v5/events') return res({}, 503)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  assert.match(textOf(root.tree), /读取失败/)
  // 首次加载失败不显示过期配置；无编辑价格按钮
  assert.equal(findAll(root.tree, (n) => n.type === 'button' && textOf(n).includes('编辑价格')).length, 0)
  root.unmount()
})

test('自检失败与成功都会清除/提示操作错误', async () => {
  const cfg = defaultCfg()
  let ev = Object.assign(defaultEv(), { selftest: { passed: false } })
  let fail = true
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') return res(cfg)
    if (u === '/smart-router/v5/events') return res(ev)
    if (u === '/smart-router/v5/selftest') {
      if (fail) return res({ ok: false, passed: false, error: '探针失败' })
      return res({ ok: true, passed: true })
    }
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  buttonByText(root.tree, '运行自检').props.onClick()
  await settle()
  assert.match(textOf(root.tree), /探针失败/)
  fail = false
  ev = Object.assign(defaultEv(), { selftest: { passed: true } })
  buttonByText(root.tree, '运行自检').props.onClick()
  await settle(12)
  assert.doesNotMatch(textOf(root.tree), /探针失败/)
  root.unmount()
})

test('轮询到 selftest.passed=true 时自动清除残留的 self-test did not pass 提示', async () => {
  const cfg = defaultCfg()
  let ev = Object.assign(defaultEv(), { selftest: { passed: false } })
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') return res(cfg)
    if (u === '/smart-router/v5/events') return res(ev)
    if (u === '/smart-router/v5/selftest') return res({ passed: false })
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  buttonByText(root.tree, '运行自检').props.onClick()
  await settle()
  assert.match(textOf(root.tree), /未通过/)
  assert.match(textOf(root.tree), /self-test did not pass/)
  ev = Object.assign(defaultEv(), { selftest: { passed: true } })
  tickIntervals(6000)
  await settle()
  assert.doesNotMatch(textOf(root.tree), /self-test did not pass/)
  assert.doesNotMatch(textOf(root.tree), /未通过/)
  root.unmount()
})

test('自检冷却提示给出剩余秒数（可重试），不显示为操作失败', async () => {
  const cfg = defaultCfg()
  const ev = Object.assign(defaultEv(), { selftest: { passed: false } })
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') return res(cfg)
    if (u === '/smart-router/v5/events') return res(ev)
    if (u === '/smart-router/v5/selftest') return res({ error: 'probe cooldown 60s', at: 1, cooldown: true, retryable: true, retryAfterMs: 42000, retryAt: 42001, passed: false, selftestAt: 0 })
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  buttonByText(root.tree, '运行自检').props.onClick()
  await settle()
  const txt = textOf(root.tree)
  assert.match(txt, /自检冷却中：约 42 秒后可重试/)
  assert.doesNotMatch(txt, /操作失败/)
  assert.ok(findAll(root.tree, (n) => n.props && n.props.role === 'status').length > 0)
  root.unmount()
})

test('自检冷却且已通过时提示无需重试', async () => {
  const cfg = defaultCfg()
  const ev = defaultEv()
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') return res(cfg)
    if (u === '/smart-router/v5/events') return res(ev)
    if (u === '/smart-router/v5/selftest') return res({ error: 'probe cooldown 60s', at: 1, cooldown: true, retryable: true, retryAfterMs: 30000, retryAt: 30001, passed: true, selftestAt: 1 })
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  buttonByText(root.tree, '运行自检').props.onClick()
  await settle()
  assert.match(textOf(root.tree), /自检已通过；约 \d+ 秒后可再次运行/)
  assert.doesNotMatch(textOf(root.tree), /操作失败/)
  root.unmount()
})

test('自检响应在组件卸载后才返回时，不再触发重载或额外请求', async () => {
  const cfg = defaultCfg()
  const ev = defaultEv()
  let hold = null
  let configGets = 0
  let eventGets = 0
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') { configGets++; return res(cfg) }
    if (r.method === 'GET' && u === '/smart-router/v5/events') { eventGets++; return res(ev) }
    if (r.method === 'POST' && u === '/smart-router/v5/selftest') {
      hold = deferred()
      await hold.promise
      return res({ ok: true, passed: true })
    }
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  const beforeConfig = configGets
  const beforeEvents = eventGets
  buttonByText(root.tree, '运行自检').props.onClick()
  await settle()
  assert.ok(hold, '自检请求应已发出并挂起')
  root.unmount()
  hold.resolve()
  await settle()
  await sleep(650)
  await settle()
  assert.equal(configGets, beforeConfig, '卸载后迟到的自检响应不得再触发配置重载')
  assert.equal(eventGets, beforeEvents, '卸载后迟到的自检响应不得再触发用量重载')
  assert.equal(findAll(root.tree, (n) => n.type === 'button' && textOf(n).includes('运行自检')).length, 0, '卸载后的根不应重新渲染')
  // 对照：没有卸载时自检成功会按预期重新读取配置与用量
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') { configGets++; return res(cfg) }
    if (r.method === 'GET' && u === '/smart-router/v5/events') { eventGets++; return res(ev) }
    if (r.method === 'POST' && u === '/smart-router/v5/selftest') return res({ ok: true, passed: true })
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const live = renderSettings()
  await settle()
  const liveBefore = { config: configGets, events: eventGets }
  buttonByText(live.tree, '运行自检').props.onClick()
  await settle(12)
  assert.ok(configGets > liveBefore.config, '未卸载时自检成功应重载配置')
  assert.ok(eventGets > liveBefore.events, '未卸载时自检成功应重载用量')
  live.unmount()
})

test('会话入口：切换会话中止旧请求、旧 GET 响应不覆盖新会话、加载完成前禁用', async () => {
  const get1 = deferred(), get2 = deferred()
  const gets = [get1, get2]
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u.startsWith('/smart-router/v5/session')) {
      const d = gets.shift()
      assert.ok(d, 'unexpected extra session GET')
      return d.promise
    }
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const opened = []
  const comp = slot('conversation.input.model.options').comp
  const root = createRoot(comp({ sessionId: 's1', locked: false, openPane: (p) => opened.push(p), reportFailure: () => {} }))
  await settle()
  let btn = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'menuitem')
  assert.equal(btn.props.disabled, true, '会话态未加载前不能点击')
  // 切到 s2：旧 s1 请求应被 abort/作废，并发出 s2 GET
  root.set(comp({ sessionId: 's2', locked: false, openPane: (p) => opened.push(p), reportFailure: () => {} }))
  await settle()
  assert.equal(calls.filter((c) => c.url.startsWith('/smart-router/v5/session')).length, 2)
  const oldCall = calls[0]
  assert.equal(oldCall.opts.signal?.aborted, true, '切换会话应 abort 旧请求')
  btn = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'menuitem')
  assert.equal(btn.props.disabled, true)
  // 旧请求迟到返回，不得把 s1 的状态写到 s2
  get1.resolve(res({ smart: true, model: 'old-s1-model' }))
  await settle()
  btn = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'menuitem')
  assert.equal(btn.props['data-model-menu-smart-router'], 'off')
  assert.equal(btn.props.disabled, true)
  // 新请求返回后启用，入口只打开二级页而不直接切换
  get2.resolve(res({ smart: false, model: 'new-s2-model' }))
  await settle()
  btn = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'menuitem')
  assert.equal(btn.props['data-model-menu-smart-router'], 'off')
  assert.equal(btn.props.disabled, false)
  assert.match(btn.props['aria-label'], /智能选择/)
  btn.props.onClick()
  assert.equal(opened.length, 1)
  assert.equal(opened[0].key, 'smart-router')
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0)
  root.unmount()
})

test('会话二级页：切换成功后旧轮询与在途响应不覆盖新状态；失败上报并恢复可点', async () => {
  let smart = false
  let report = []
  let mode = 'ok'
  const pendingGET = []
  const postQueue = []
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u.startsWith('/smart-router/v5/session')) {
      if (pendingGET.length) return pendingGET.shift().promise
      return res({ smart, model: smart ? 'new-model' : 'old-model' })
    }
    if (r.method === 'POST' && u === '/smart-router/v5/session') {
      if (mode === 'fail') return res({ ok: false, error: '切换失败' }, 500)
      const d = deferred(); postQueue.push({ d, body: r.body }); return d.promise
    }
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderMenuPane('s1', (m) => report.push(m))
  await settle()
  let sw = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch')
  assert.equal(sw.props['aria-checked'], 'false')
  // 触发一次轮询 GET（挂起），随后点击开关注销该读序号
  const staleGet = deferred(); pendingGET.push(staleGet)
  tickIntervals(5000)
  await settle()
  const getsBefore = calls.filter((c) => c.method === 'GET' && c.url.includes('/session')).length
  assert.ok(getsBefore >= 2)
  sw = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch')
  sw.props.onClick()
  await settle()
  // POST 在途：旧 GET 先返回 false，不应覆盖 busy 状态/结果
  staleGet.resolve(res({ smart: false, model: 'stale-old' }))
  await settle()
  sw = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch')
  assert.equal(sw.props.disabled, true, '切换中开关应禁用')
  // 让 POST 成功；客户端应随后 refresh 拉取新状态
  smart = true
  const post = postQueue.shift()
  assert.deepEqual(post.body, { sessionId: 's1', action: 'on' })
  post.d.resolve(res({ ok: true, smart: true, model: 'new-model' }))
  await settle()
  sw = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch')
  assert.equal(sw.props['aria-checked'], 'true')
  assert.equal(sw.props.disabled, false)
  // 失败路径：上报 reportFailure 且按钮恢复可用，状态保持原值
  mode = 'fail'
  sw.props.onClick()
  await settle()
  sw = findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch')
  assert.equal(sw.props.disabled, false)
  assert.ok(report.some((m) => String(m).includes('切换失败')), '失败应通过 reportFailure 上报')
  assert.equal(sw.props['aria-checked'], 'true')
  root.unmount()
})

// ---------- 2026-12-21：自适应 / 守门员 / 缓存亲和 / 纠偏反馈 / 净节省 的新 UI ----------
function usageSnapshot(overrides = {}) {
  return {
    smartUsage: {
      calls: 10, inTokens: 5000, outTokens: 800, cacheRead: 2000, cost: 0.2, saved: 2.0,
      wastedCost: 0.5, failedCalls: 2, netSaved: 1.5,
      byRole: {
        difficulty: { calls: 4, inTokens: 2000, outTokens: 300, cacheRead: 800, cost: 0.05, saved: 1.2 },
        'difficulty-cache-skip': { calls: 1, inTokens: 100, outTokens: 20, cacheRead: 0, cost: 0.01, saved: 0 },
        'difficulty-verify-fail': { calls: 2, inTokens: 200, outTokens: 40, cacheRead: 0, cost: 0.5, saved: 0 },
        feedback: { calls: 1, inTokens: 0, outTokens: 0, cacheRead: 0, cost: 0, saved: 0 },
      },
      byModel: {
        'doubao-seed-2-0-mini-260428': { calls: 6, inTokens: 3000, outTokens: 500, cacheRead: 1200, cost: 0.1, saved: 1.5 },
        'deepseek-v4-1-flash-261214': { calls: 4, inTokens: 2000, outTokens: 300, cacheRead: 800, cost: 0.1, saved: 0.5 },
      },
    },
    feedback: {
      total: 3, counts: { good: 1, 'wrong-downgrade': 2, 'wrong-upgrade': 0 },
      penalties: { chat: 24 }, modelPenalties: { 'doubao-seed-2-0-mini-260428': 2 },
      activeModelPenalties: { 'doubao-seed-2-0-mini-260428': 1 }, decayHours: 24,
      recent: [{ taskType: 'chat', verdict: 'wrong-downgrade', model: 'doubao-seed-2-0-mini-260428' }],
    },
    modelStats: {
      'chat::doubao-seed-2-0-mini-260428': { calls: 4, ok: 3, fail: 1, ms: 1600, inTokens: 1000, outTokens: 200, cacheRead: 0, cost: 0.05, saved: 0.4 },
      'code::deepseek-v4-1-flash-economy-261214': { calls: 1, ok: 1, fail: 0, ms: 1000, inTokens: 500, outTokens: 100, cacheRead: 0, cost: 0.02, saved: 0.1 },
    },
    adaptive: {
      enabled: true, minSamples: 3, minSuccessRate: 0.6, protectCacheAffinity: true, cacheAffinityMinTokens: 2000,
      verifyBeforeEmit: true, verifyBufferMaxChars: 12000, emptyOutputIsFailure: true, enableFeedback: true, feedbackPenaltyStep: 12,
      truncatedIsFailure: true, modelPenaltyDecayHours: 24,
    },
    recent: [
      { ts: 1001, session: 's1', role: 'difficulty', to: 'hsyq::doubao-seed-2-0-mini-260428',
        decision: { taskType: 'chat', score: 5, effectiveScore: 17, picked: 'hsyq::doubao-seed-2-0-mini-260428' } },
    ],
    ...overrides,
  }
}

test('用量页：净节省、失败浪费、新角色名与模型健康度表渲染', async () => {
  let snap = usageSnapshot()
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(snap)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  // 非本插件详情页不渲染
  const other = renderUsage('other-plugin')
  await settle()
  assert.equal(other.tree, null, '其它插件详情页不应渲染智能路由用量')
  other.unmount()
  const root = renderUsage()
  await settle()
  const text = textOf(root.tree)
  assert.match(text, /净节省（已省 − 失败浪费）/)
  assert.match(text, /¥1\.5000/)
  assert.match(text, /失败浪费（守门员判失败）/)
  assert.match(text, /¥0\.5000/)
  assert.match(text, /失败调用/)
  assert.match(text, /模型健康度（按任务类型）/)
  assert.match(text, /chat · doubao-seed-2-0-mini-260428/)
  assert.match(text, /75%/)
  assert.match(text, /400 ms/)
  assert.match(text, /code · deepseek-v4-1-flash-economy-261214/)
  assert.match(text, /100%/)
  // 新角色名使用本地化文案而非原始 role key
  assert.match(text, /缓存亲和/)
  assert.match(text, /结果校验/)
  assert.doesNotMatch(text, /difficulty-cache-skip|difficulty-verify-fail/)
  // 纠偏反馈区：计数、惩罚、最近标记
  assert.match(text, /纠偏反馈/)
  assert.match(text, /累计反馈: 3/)
  assert.match(text, /chat \+24/)
  assert.match(text, /doubao-seed-2-0-mini-260428 ×1/)
  assert.match(text, /chat wrong-downgrade doubao-seed-2-0-mini-260428/)
  // 最近一次难度记录给出三个反馈按钮（aria-label 带任务类型）
  for (const label of ['好 chat', '降过头 chat', '降得不够 chat']) {
    assert.ok(findAll(root.tree, (n) => n.type === 'button' && n.props['aria-label'] === label).length === 1, 'button ' + label)
  }
  // 刷新按钮重新拉取 events
  const before = calls.length
  buttonByText(root.tree, '刷新').props.onClick()
  await settle()
  assert.ok(calls.slice(before).some((c) => c.method === 'GET' && q(c.url) === '/smart-router/v5/events'))
  root.unmount()
})

test('用量页：纠偏反馈按钮 POST 正确载荷，成功刷新、失败提示', async () => {
  let snap = usageSnapshot()
  let mode = 'ok'
  const posts = []
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(snap)
    if (r.method === 'POST' && u === '/smart-router/v5/feedback') {
      posts.push(r.body)
      if (mode === 'fail') return res({ ok: false, error: '纠偏反馈已关闭（enableFeedback=false）' }, 400)
      return res({ ok: true, total: 4 })
    }
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderUsage()
  await settle()
  const btn = (label) => findOne(root.tree, (n) => n.type === 'button' && n.props['aria-label'] === label)
  btn('降过头 chat').props.onClick()
  await settle()
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0], { verdict: 'wrong-downgrade', sessionId: 's1', taskType: 'chat', model: 'hsyq::doubao-seed-2-0-mini-260428' })
  assert.ok(findAll(root.tree, (n) => n.props.role === 'status').some((n) => nodeText(n).includes('降过头')), '成功提示应与实际 verdict 一致')
  // 成功后重新拉取 events 刷新计数
  assert.ok(calls.filter((c) => c.method === 'GET' && q(c.url) === '/smart-router/v5/events').length >= 2)
  // 失败：显示错误文本，不显示成功状态
  mode = 'fail'
  btn('好 chat').props.onClick()
  await settle()
  assert.equal(posts.length, 2)
  assert.equal(posts[1].verdict, 'good')
  const alerts = findAll(root.tree, (n) => n.props.role === 'alert')
  assert.ok(alerts.some((n) => nodeText(n).includes('纠偏反馈已关闭（enableFeedback=false）')))
  root.unmount()
})

test('用量页：纠偏反馈关闭时禁用并提示，无反馈按钮；空状态文案', async () => {
  const snap = usageSnapshot({ adaptive: { ...usageSnapshot().adaptive, enableFeedback: false }, recent: [] })
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(snap)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderUsage()
  await settle()
  const text = textOf(root.tree)
  assert.match(text, /纠偏反馈已在设置中关闭（enableFeedback=false）/)
  assert.equal(findAll(root.tree, (n) => n.type === 'button' && /好|降过头|降得不够/.test(String(n.props['aria-label'] || ''))).length, 0)
  root.unmount()
  // 无 recent 记录时显示空态
  const snap2 = usageSnapshot({ recent: [], modelStats: {} })
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(snap2)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root2 = renderUsage()
  await settle()
  assert.match(textOf(root2.tree), /暂无可反馈的降级记录/)
  root2.unmount()
})

test('设置页：自适应区块开关与数值项即时提交，非法数值阻止保存并提示', async () => {
  let cfg = defaultCfg()
  const ev = defaultEv()
  const posts = []
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') return res(cfg)
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(ev)
    if (r.method === 'POST' && u === '/smart-router/v5/config') {
      posts.push(r.body); cfg = { ...cfg, ...r.body }; return res({ ok: true })
    }
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  const toggle = (label) => findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-label'] === label)
  const num = (label) => findOne(root.tree, (n) => n.type === 'input' && n.props.type === 'number' && n.props['aria-label'] === label)
  // 开关：自适应 / 缓存亲和 / 守门员 / 空输出 / 截断 / 纠偏反馈
  for (const [label, key] of [
    ['自适应避让', 'enableAdaptiveRouting'],
    ['缓存亲和', 'protectCacheAffinity'],
    ['结果校验', 'verifyBeforeEmit'],
    ['空输出判失败', 'emptyOutputIsFailure'],
    ['截断判失败', 'truncatedIsFailure'],
    ['纠偏反馈', 'enableFeedback'],
  ]) {
    const sw = toggle(label)
    assert.equal(sw.props['aria-checked'], 'true', label + ' 默认开')
    const n = posts.length
    sw.props.onClick()
    await settle()
    assert.equal(posts.length, n + 1, label + ' 点击应保存')
    assert.deepEqual(posts[n], { [key]: false })
  }
  // 数值项：合法修改提交
  let input = num('最少样本')
  input.props.onChange({ target: { value: '5' } })
  await settle()
  input = num('最少样本')
  input.props.onBlur()
  await settle()
  assert.deepEqual(posts.at(-1), { adaptiveMinSamples: 5 })
  input = num('纠偏步长')
  input.props.onChange({ target: { value: '20' } })
  await settle()
  input = num('纠偏步长')
  input.props.onKeyDown({ key: 'Enter' })
  await settle()
  assert.deepEqual(posts.at(-1), { feedbackPenaltyStep: 20 })
  // 模型惩罚衰减（小时）：0 表示永不衰减，允许提交 0
  input = num('惩罚衰减 小时')
  input.props.onChange({ target: { value: '0' } })
  await settle()
  input = num('惩罚衰减 小时')
  input.props.onBlur()
  await settle()
  assert.deepEqual(posts.at(-1), { modelPenaltyDecayHours: 0 })
  // 负数（低于 min=0）阻止保存并提示
  const p = posts.length
  input = num('惩罚衰减 小时')
  input.props.onChange({ target: { value: '-1' } })
  await settle()
  input = num('惩罚衰减 小时')
  input.props.onBlur()
  await settle()
  assert.equal(posts.length, p, '负数衰减不得提交')
  assert.match(textOf(root.tree), /数值无效/)
  // 非法值：超过 max（最低成功率上限 1）阻止保存并提示
  const n = posts.length
  input = num('最低成功率')
  input.props.onChange({ target: { value: '1.5' } })
  await settle()
  input = num('最低成功率')
  input.props.onBlur()
  await settle()
  assert.equal(posts.length, n, '非法数值不得提交')
  assert.match(textOf(root.tree), /数值无效/)
  // 未修改直接失焦不发请求
  const m = posts.length
  input = num('缓冲上限 字符')
  input.props.onBlur()
  await settle()
  assert.equal(posts.length, m, '未改动不提交')
  root.unmount()
})

test('设置页：默认配置暴露自适应/守门员/纠偏字段，关闭态开关 aria-checked=false', async () => {
  const cfg = defaultCfg({ enableAdaptiveRouting: false, verifyBeforeEmit: false, enableFeedback: false })
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') return res(cfg)
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(defaultEv())
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  const sw = (label) => findOne(root.tree, (n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-label'] === label)
  assert.equal(sw('自适应避让').props['aria-checked'], 'false')
  assert.equal(sw('结果校验').props['aria-checked'], 'false')
  assert.equal(sw('纠偏反馈').props['aria-checked'], 'false')
  assert.equal(sw('缓存亲和').props['aria-checked'], 'true')
  // 数值回填
  const val = (label) => findOne(root.tree, (n) => n.type === 'input' && n.props['aria-label'] === label).props.value
  assert.equal(val('最少样本'), '3')
  assert.equal(val('最低成功率'), '0.6')
  assert.equal(val('缓存阈值 tokens'), '2000')
  assert.equal(val('缓冲上限 字符'), '12000')
  assert.equal(val('纠偏步长'), '12')
  assert.equal(val('惩罚衰减 小时'), '24')
  root.unmount()
})

test('会话标签页：conversation.view 注册「智能路由」标签，与云枢工作台同级', async () => {
  const s = slot('conversation.view', { id: 'smart-router' })
  assert.equal(s.def.name, 'conversation.view')
  assert.equal(typeof s.def.label, 'function')
  assert.equal(s.def.label(), '智能路由')
  assert.ok(Number.isFinite(s.def.order), 'conversation.view 需要数字 order 排序')
  const ids = slots.filter((x) => x.def.name === 'conversation.view').map((x) => x.def.id)
  assert.equal(new Set(ids).size, ids.length, 'conversation.view id 不能重复')
  assert.equal(typeof s.comp, 'function')
})

test('会话标签页：渲染状态卡、用量与事件流（只读，5 秒轮询）', async () => {
  const ev = {
    ...defaultEv(), mode: 'route', smartSessions: 3,
    totals: { calls: 12, inTokens: 1000, outTokens: 500, cacheRead: 2000, cacheHitRate: 66.7, cost: 1.5 },
    smartUsage: { calls: 4, saved: 2.5 },
    sessionStats: {
      sessionId: 'session-test',
      all: { calls: 3, inTokens: 300, outTokens: 30, cacheRead: 40, cacheHitRate: 88.2, cost: 1.25, saved: 0.42,
        peak: { calls: 2, cost: 1.0 }, offPeak: { calls: 1, cost: 0.25 } },
      smart: { calls: 1, cost: 0.1, saved: 0.2, peak: { calls: 1, cost: 0.1 }, offPeak: { calls: 0, cost: 0 } },
    },
    recent: [{ ts: Date.now(), session: 'session-abcdef123', role: 'primary', from: 'a/b', to: 'c/d', reason: '测试原因-路由' }],
  }
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/events?sessionId=session-test') return res(ev)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderRouterView()
  await settle()
  const text = textOf(root.tree)
  assert.match(text, /智能模型路由/)
  assert.match(text, /实时状态/)
  assert.match(text, /缓存命中率/)
  assert.match(text, /智能路由用量/)
  assert.match(text, /测试原因-路由/)
  assert.match(text, /事件流/)
  assert.match(text, /当前会话用量/)
  assert.match(text, /本会话全部调用/)
  assert.match(text, /仅统计当前会话/)
  assert.doesNotMatch(text, /智能路由用量（仅智能会话）/)
  assert.ok(calls.every((c) => c.method === 'GET'), '会话标签页只读，不应发 POST')
  assert.ok(calls.some((c) => q(c.url) === '/smart-router/v5/events?sessionId=session-test'), '会话标签页请求要带 sessionId')
  const n = calls.filter((c) => q(c.url) === '/smart-router/v5/events?sessionId=session-test').length
  tickIntervals(5000)
  await settle()
  assert.ok(calls.filter((c) => q(c.url) === '/smart-router/v5/events?sessionId=session-test').length > n, '5 秒轮询应再次拉取 /events')
  root.unmount()
  assert.equal(intervals.size, 0, 'unmount 应清掉轮询 interval')
})

let pass = 0
const failures = []
// ---------- 默认路由模型配置（火山方舟）核对与提醒 ----------
test('默认模型配置-齐全时设置页显示通过状态', async () => {
  let cfg = defaultCfg()
  let ev = defaultEv({
    defaultModelCheck: {
      ok: true, provider: 'hsyq', providerName: '火山方舟', providerAvailable: true,
      required: [{ role: 'primaryOffPeak', ok: true }, { role: 'primaryPeak', ok: true }],
      pools: [], missingRequired: [], missingPools: [],
    },
  })
  handler = async (r) => {
    const u = q(r.url)
    if (u === '/smart-router/v5/config') return res(cfg)
    if (u === '/smart-router/v5/events') return res(ev)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  const text = textOf(root.tree)
  assert.match(text, /默认路由模型配置（火山方舟）/)
  assert.match(text, /默认模型齐全/)
  assert.doesNotMatch(text, /缺少必配/)
  root.unmount()
})

test('默认模型配置-缺失时设置页提示补哪个模型，用量页显示简短提醒', async () => {
  let cfg = defaultCfg()
  let ev = defaultEv({
    defaultModelCheck: {
      ok: false, provider: 'hsyq', providerName: '火山方舟', providerAvailable: true,
      required: [], pools: [],
      missingRequired: [{ role: 'primaryOffPeak', label: '空闲主模型', defaultModel: 'deepseek-v4-1-flash-261214' }],
      missingPools: [{ field: 'visionModels', label: '视觉 / 截图模型', models: ['doubao-seed-2-0-mini-260428', 'doubao-seed-2-1-lite-260915', 'glm-5-3-flash-260828'] }],
    },
  })
  handler = async (r) => {
    const u = q(r.url)
    if (u === '/smart-router/v5/config') return res(cfg)
    if (u === '/smart-router/v5/events') return res(ev)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  const text = textOf(root.tree)
  assert.match(text, /缺少必配「空闲主模型」：deepseek-v4-1-flash-261214/)
  assert.match(text, /「视觉 \/ 截图模型」没有可用模型，至少添加其中一个即可/)
  assert.match(text, /不需要全部都有/)
  root.unmount()

  const usage = renderUsage()
  await settle()
  assert.match(textOf(usage.tree), /默认路由模型缺失 2 项/)
  usage.unmount()
})

// ---------- 用户反馈包（本地生成、复制/导出，不自动上报） ----------
const markdownSample = '# 智能模型路由 · 用户反馈包\n\n希望增加开关\n\n## 使用情况摘要\n- 全部调用：3 次'
const jsonSample = JSON.stringify({ schema: 'dsh-smart-model-router/feedback-v1', feedback: { id: 'fb-1', message: '希望增加开关' }, usage: null })
const feedbackItem = { id: 'fb-1', at: 1760000000000, category: 'suggestion', message: '历史反馈内容', contact: '', includeUsage: true, markdown: markdownSample, json: jsonSample }

test('用户反馈包-设置页与插件详情页均渲染，提交生成反馈包并展示历史', async () => {
  let cfg = defaultCfg()
  let ev = defaultEv()
  let items = [feedbackItem]
  let lastPost = null
  handler = async (r) => {
    const u = q(r.url)
    if (u === '/smart-router/v5/config') return res(cfg)
    if (u === '/smart-router/v5/events') return res(ev)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  feedbackHandler = async (r) => {
    if (r.method === 'GET') return res({ ok: true, version: '1.1.0', categories: ['suggestion', 'saving', 'quality', 'bug', 'other'], items })
    if (r.method === 'POST') {
      lastPost = r.body
      const item = { id: 'fb-2', at: Date.now(), ...r.body, markdown: markdownSample, json: jsonSample }
      items = [item, ...items]
      return res({ ok: true, ...item })
    }
    if (r.method === 'DELETE') {
      const id = new URL(r.url, 'http://localhost').searchParams.get('id')
      items = id ? items.filter((x) => x.id !== id) : []
      return res({ ok: true, items })
    }
    throw new Error('unexpected ' + r.method)
  }
  try {
    const root = renderSettings()
    await settle()
    const text = textOf(root.tree)
    assert.match(text, /反馈与使用情况（发给维护者）/)
    assert.match(text, /生成反馈包/)
    assert.match(text, /附带本机使用情况摘要/)
    assert.match(text, /历史反馈内容/)
    assert.match(text, /本机反馈记录/)
    assert.equal(findAll(root.tree, (n) => n.type === 'button' && textOf(n).includes('下载 .md')).length, 1, '历史条目应提供下载按钮')
    const cat = findOne(root.tree, (n) => n.type === 'select' && n.props['aria-label'] === '反馈类型')
    cat.props.onChange({ target: { value: 'saving' } })
    const ta = findOne(root.tree, (n) => n.type === 'textarea' && n.props['aria-label'] === '反馈内容')
    ta.props.onChange({ target: { value: '希望增加开关' } })
    const contact = findOne(root.tree, (n) => n.type === 'input' && n.props['aria-label'] === '联系方式（选填）')
    contact.props.onChange({ target: { value: 'wx123' } })
    const chk = findOne(root.tree, (n) => n.type === 'input' && n.props.type === 'checkbox' && !n.props.disabled)
    chk.props.onChange({ target: { checked: false } })
    await settle()
    buttonByText(root.tree, '生成反馈包').props.onClick()
    await settle()
    assert.deepEqual(lastPost, { category: 'saving', message: '希望增加开关', contact: 'wx123', includeUsage: false })
    assert.ok(findAll(root.tree, (n) => n.props.role === 'status').some((n) => nodeText(n).includes('反馈包已生成')))
    assert.equal(findAll(root.tree, (n) => n.type === 'button' && textOf(n).includes('下载 .md')).length, 3, '生成后生成区与两条历史记录各有下载按钮')
    assert.match(textOf(root.tree), /使用情况摘要/) // 预览中的 markdown 内容
    buttonByText(root.tree, '查看反馈包内容').props.onClick()
    await settle()
    assert.equal(findAll(root.tree, (n) => n.type === 'pre' && textOf(n).includes('用户反馈包')).length, 1)
    buttonByText(root.tree, '收起预览').props.onClick()
    await settle()
    assert.equal(findAll(root.tree, (n) => n.type === 'pre').length, 0)
    buttonByText(root.tree, '清空记录').props.onClick()
    await settle()
    assert.match(textOf(root.tree), /暂无记录/)
    root.unmount()
    const detail = slot('plugins.detail.section', { id: 'smart-router-feedback' })
    const detailRoot = createRoot(detail.comp({ subject: { pkg: { name: 'dsh-smart-model-router' } } }))
    await settle()
    assert.match(textOf(detailRoot.tree), /生成反馈包/)
    detailRoot.unmount()
  } finally { feedbackHandler = null }
})

test('用户反馈包-空内容阻止提交，POST 失败显示错误', async () => {
  let cfg = defaultCfg()
  let ev = defaultEv()
  let mode = 'ok'
  handler = async (r) => {
    const u = q(r.url)
    if (u === '/smart-router/v5/config') return res(cfg)
    if (u === '/smart-router/v5/events') return res(ev)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  feedbackHandler = async (r) => {
    if (r.method === 'GET') return res({ ok: true, items: [] })
    if (r.method === 'POST') {
      if (mode === 'fail') return res({ ok: false, error: '反馈内容需为 1~2000 字符' }, 400)
      return res({ ok: true, id: 'fb-9', markdown: markdownSample, json: jsonSample })
    }
    throw new Error('unexpected ' + r.method)
  }
  try {
    const root = renderSettings()
    await settle()
    buttonByText(root.tree, '生成反馈包').props.onClick()
    await settle()
    assert.ok(findAll(root.tree, (n) => n.props.role === 'alert').some((n) => nodeText(n).includes('请填写反馈内容')))
    assert.equal(calls.filter((c) => c.method === 'POST' && q(c.url) === '/smart-router/v5/user-feedback').length, 0)
    const ta = findOne(root.tree, (n) => n.type === 'textarea' && n.props['aria-label'] === '反馈内容')
    ta.props.onChange({ target: { value: '测试反馈' } })
    mode = 'fail'
    await settle()
    buttonByText(root.tree, '生成反馈包').props.onClick()
    await settle()
    const alerts2 = findAll(root.tree, (n) => n.props.role === 'alert')
    assert.ok(alerts2.some((n) => nodeText(n).includes('反馈内容需为 1~2000 字符')),
      'alerts=' + JSON.stringify(alerts2.map(nodeText)) + ' calls=' + JSON.stringify(calls.map((c) => c.method + ' ' + q(c.url))))
    assert.equal(findAll(root.tree, (n) => n.type === 'button' && textOf(n).includes('下载 .md')).length, 0, '失败不应展示下载按钮')
    root.unmount()
  } finally { feedbackHandler = null }
})

test('用户反馈包-复制反馈包写入剪贴板，下载生成 .md / .json', async () => {
  let copied = ''
  const prevClipboard = navigator.clipboard
  const prevDocument = globalThis.document
  const prevBlob = globalThis.Blob
  const prevCreate = URL.createObjectURL
  const prevRevoke = URL.revokeObjectURL
  const downloads = []
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { copied = t } }, configurable: true })
  globalThis.document = {
    body: { appendChild() {}, removeChild() {} },
    createElement(tag) { return { tag, style: {}, select() {}, click() { if (tag === 'a') downloads.push(this.download) } } },
    execCommand: () => true,
  }
  globalThis.Blob = class { constructor(parts) { this.parts = parts } }
  URL.createObjectURL = () => 'blob:fake'
  URL.revokeObjectURL = () => {}
  let cfg = defaultCfg()
  let ev = defaultEv()
  handler = async (r) => {
    const u = q(r.url)
    if (u === '/smart-router/v5/config') return res(cfg)
    if (u === '/smart-router/v5/events') return res(ev)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  feedbackHandler = async (r) => {
    if (r.method === 'GET') return res({ ok: true, items: [feedbackItem] })
    throw new Error('unexpected ' + r.method)
  }
  try {
    const root = renderSettings()
    await settle()
    buttonByText(root.tree, '复制反馈包').props.onClick()
    await settle()
    assert.equal(copied, markdownSample)
    assert.ok(findAll(root.tree, (n) => n.props.role === 'status').some((n) => nodeText(n).includes('已复制')))
    buttonByText(root.tree, '下载 .md').props.onClick()
    buttonByText(root.tree, '下载 .json').props.onClick()
    assert.deepEqual(downloads, ['smart-router-feedback-fb-1.md', 'smart-router-feedback-fb-1.json'])
    root.unmount()
  } finally {
    feedbackHandler = null
    Object.defineProperty(navigator, 'clipboard', { value: prevClipboard, configurable: true })
    globalThis.document = prevDocument
    globalThis.Blob = prevBlob
    URL.createObjectURL = prevCreate
    URL.revokeObjectURL = prevRevoke
  }
})

// ---------- 2026-12-24：设置页布局改版 / 配置方案（火山方舟 · 智能配置）/ 全部模型清单 ----------
test('设置页：不再显示原生能力；快速配置显示方案卡与全部模型清单（含免费/未定价）', async () => {
  const cfg = defaultCfg()
  const ev = defaultEv()
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') return res(cfg)
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(ev)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  const text = textOf(root.tree)
  assert.doesNotMatch(text, /原生能力/)
  assert.doesNotMatch(text, /compact 有|compact 无|prune 有|prune 无|meter 有|meter 无/)
  assert.match(text, /已读取 2 个订阅 · 5 个模型/)
  assert.match(text, /快速配置/)
  assert.match(text, /火山方舟/)
  assert.match(text, /智能配置/)
  assert.match(text, /按价格与能力从全部模型自动挑选/)
  assert.match(text, /主模型：DeepSeek-V4.1-Flash-1214 \(Max\)/)
  assert.match(text, /只替换模型搭配，不改开关与路由模式/)
  // 全部模型清单（只读）：能力标签 / 免费 / 未定价
  assert.match(text, /全部模型（5）/)
  assert.match(text, /Hy4 flash \(FREE\)/)
  assert.match(text, /免费/)
  assert.match(text, /Ling-3\.2-flash/)
  assert.match(text, /未定价/)
  assert.match(text, /上下文 400K · 图片 · 推理 1 档/)
  // 两个应用按钮（火山方舟 / 智能配置）
  const applyBtns = findAll(root.tree, (n) => n.type === 'button' && textOf(n) === '应用')
  assert.equal(applyBtns.length, 2)
  assert.ok(applyBtns.every((b) => !b.props.disabled))
  root.unmount()
})

test('设置页：应用智能配置 POST /preset，回填模型草稿并提示读取/候选池数量', async () => {
  let cfg = defaultCfg({ presets: defaultPresets({ current: 'hsyq' }) })
  const ev = defaultEv()
  const posts = []
  const presetResp = defaultPresets()
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') return res(cfg)
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(ev)
    if (r.method === 'POST' && u === '/smart-router/v5/preset') {
      posts.push(r.body)
      const patch = presetResp.smart.patch
      cfg = { ...cfg, ...patch, presets: defaultPresets({ current: 'smart' }) }
      return res({ ok: true, applied: true, preset: 'smart', patch, summary: { ...presetResp.smart.summary, primaryName: 'DeepSeek-V4.1-Flash-1214 (Max)' } })
    }
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  assert.match(textOf(root.tree), /当前/)
  const applyBtns = findAll(root.tree, (n) => n.type === 'button' && textOf(n) === '应用')
  assert.equal(applyBtns.length, 2)
  // 第二个按钮 = 智能配置
  applyBtns[1].props.onClick()
  await settle()
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0], { preset: 'smart' })
  assert.match(textOf(root.tree), /已应用：主模型 DeepSeek-V4\.1-Flash-1214 \(Max\)；候选池 2 个；读取 5 个模型 \/ 2 个订阅/)
  // 草稿已回填：空闲主模型下拉值变成智能方案的主模型
  const offSel = findOne(root.tree, (n) => n.type === 'select' && n.props['aria-label'] === '空闲主模型')
  assert.equal(offSel.props.value, 'magpie::trae-cn/deepseek-v4.1-flash-1214-max')
  // 600ms 后重载，presets.current 更新为 smart
  await sleep(650)
  await settle()
  assert.match(textOf(root.tree), /当前/)
  root.unmount()
})

test('设置页：方案不可用时禁用对应应用按钮并显示原因', async () => {
  const cfg = defaultCfg({
    presets: defaultPresets({
      current: 'custom',
      hsyq: { ok: false, error: 'no-hsyq-models' },
      models: [],
    }),
  })
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') return res(cfg)
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(defaultEv())
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  const text = textOf(root.tree)
  assert.match(text, /未找到火山方舟（hsyq）模型/)
  const applyBtns = findAll(root.tree, (n) => n.type === 'button' && textOf(n) === '应用')
  assert.equal(applyBtns.length, 2)
  assert.equal(applyBtns[0].props.disabled, true, '火山方舟方案不可用 → 禁用')
  assert.equal(applyBtns[1].props.disabled, false, '智能方案仍可用')
  root.unmount()
})

test('设置页：应用方案失败时显示错误，不清空模型草稿', async () => {
  const cfg = defaultCfg()
  handler = async (r) => {
    const u = q(r.url)
    if (r.method === 'GET' && u === '/smart-router/v5/config') return res(cfg)
    if (r.method === 'GET' && u === '/smart-router/v5/events') return res(defaultEv())
    if (r.method === 'POST' && u === '/smart-router/v5/preset') return res({ ok: false, error: '未读取到可用模型，请先在 DSH「设置 → 模型」启用订阅' }, 400)
    throw new Error('unexpected ' + r.method + ' ' + u)
  }
  const root = renderSettings()
  await settle()
  const applyBtns = findAll(root.tree, (n) => n.type === 'button' && textOf(n) === '应用')
  applyBtns[0].props.onClick()
  await settle()
  const text = textOf(root.tree)
  assert.match(text, /未读取到可用模型/)
  const offSel = findOne(root.tree, (n) => n.type === 'select' && n.props['aria-label'] === '空闲主模型')
  assert.equal(offSel.props.value, 'hsyq::' + flash, '失败不改动草稿')
  root.unmount()
})

for (const t of tests) {
  const before = calls.length
  try {
    await t.fn()
    pass++
    console.log('PASS: ' + t.name)
  } catch (e) {
    failures.push({ name: t.name, error: e })
    console.error('FAIL: ' + t.name + '\n  ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n  ') : e))
  } finally {
    for (const r of [...roots]) r.unmount()
    intervals.clear()
    // 清掉未完成的假请求（不影响下一测试的 handler）
    calls.length = before
  }
}
globalThis.setInterval = realSetInterval
globalThis.clearInterval = realClearInterval
console.log(`\nCLIENT TOTAL=${tests.length} PASS=${pass} FAIL=${failures.length}`)
if (failures.length) {
  console.log('失败列表:')
  for (const f of failures) console.log('- ' + f.name + ': ' + (f.error && f.error.message ? f.error.message : f.error))
}
process.exitCode = failures.length ? 1 : 0
