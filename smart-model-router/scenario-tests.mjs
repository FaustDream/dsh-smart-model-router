// 智能模型路由 v5 —— 场景自动化测试（>=100 个场景）
// 仅新增测试文件，不修改 index.js / client.js / cordis.patch.yml / package.json。
//
// 运行：
//   $env:DSH_NODE_EXECUTABLE 指向 Electron/Node 可执行文件时直接执行本文件。
// 说明：
//   - 使用隔离的临时 DSH_PROFILE_DIR（通过 junction 复用真实 profile 的 node_modules），
//     不会读写用户真实 profile 下的 .smart-router-state.json。
//   - apply(ctx, config) 用 mock ctx 驱动；llm.stream 模拟 DSH 的 llm/stream 瀑布中间件，
//     因此插件内部的 llm.stream(...) 递归调用会再次经过自身监听器，行为与真实环境一致。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const realProfileDir = process.env.DSH_PROFILE_DIR
if (!realProfileDir) throw new Error('DSH_PROFILE_DIR is required to resolve @deepseek-ai/schemastery')

const tempProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-router-scenarios-'))
const nodeModulesLink = path.join(tempProfileDir, 'node_modules')
fs.symlinkSync(path.join(realProfileDir, 'node_modules'), nodeModulesLink, 'junction')
process.env.DSH_PROFILE_DIR = tempProfileDir
const filesDir = path.join(tempProfileDir, 'files')
fs.mkdirSync(filesDir, { recursive: true })
const stateFile = path.join(tempProfileDir, '.smart-router-state.json')

let mod
try {
  mod = await import(pathToFileURL(path.join(__dirname, 'index.js')).href)
} catch (e) {
  try { fs.rmdirSync(nodeModulesLink) } catch {}
  try { fs.rmSync(tempProfileDir, { recursive: true, force: true }) } catch {}
  throw e
}
const { apply, __test, Config } = mod

// ---------------------------------------------------------------------------
// 常量与微型断言/测试框架
// ---------------------------------------------------------------------------
const OFFPEAK = 'deepseek-v4-1-flash-261214'
const PEAK = 'deepseek-v4-1-flash-economy-261214'
const VISION1 = 'doubao-seed-2-0-mini-260428'
const VISION2 = 'doubao-seed-2-1-lite-260915'
const VISION3 = 'glm-5-3-flash-260828'
const HSYQ_MODELS = [
  PEAK,
  OFFPEAK,
  VISION3,
  VISION2,
  'doubao-seed-2-0-lite-260428',
  VISION1,
  'doubao-embedding-vision-251215',
]
const DEFAULTS = Config(undefined)
const routeConfig = (overrides = {}) => ({ ...DEFAULTS, mode: 'route', ...overrides })

const tests = []
function test(name, fn) { tests.push({ name, fn }) }
function ok(cond, msg = 'assertion failed') { if (!cond) throw new Error(msg) }
function eq(actual, expected, msg = '') {
  if (!Object.is(actual, expected)) throw new Error(`${msg ? msg + ': ' : ''}expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`)
}
function deepEq(actual, expected, msg = '') {
  const a = JSON.stringify(actual), b = JSON.stringify(expected)
  if (a !== b) throw new Error(`${msg ? msg + ': ' : ''}expected=${b} actual=${a}`)
}
function near(actual, expected, eps = 1e-9, msg = '') {
  if (typeof actual !== 'number' || Number.isNaN(actual) || Math.abs(actual - expected) > eps) {
    throw new Error(`${msg ? msg + ': ' : ''}expected≈${expected} actual=${actual}`)
  }
}
async function rejects(fn, re, msg = '') {
  let err
  try { await fn() } catch (e) { err = e }
  if (!err) throw new Error(`${msg || 'expected rejection'} but resolved`)
  if (re && !re.test(String(err.message || err))) throw new Error(`${msg || 'rejection message'}: got ${JSON.stringify(String(err.message || err))}, expected ${re}`)
  return err
}

// 固定时钟：同时替换 Date.now() 与 new Date()，用于确定性测试峰谷/持久化时间窗。
async function withClock(iso, fn) {
  const RealDate = Date
  const fixedMs = new RealDate(iso).getTime()
  class FakeDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(fixedMs); else super(...args) }
    static now() { return fixedMs }
  }
  globalThis.Date = FakeDate
  try { return await fn() } finally { globalThis.Date = RealDate }
}

const isProbe = (options) => options?.messages?.[0]?.content?.[0]?.text === 'ping'

function defaultStream(options) {
  if (isProbe(options)) {
    return [
      { type: 'text-delta', text: 'pong' },
      { type: 'finish', reason: { kind: 'completed' } },
    ]
  }
  return [
    { type: 'text-delta', text: 'ok:' + options.model },
    { type: 'usage', usage: { inputTokens: 1000, outputTokens: 100 } },
    { type: 'finish', reason: { kind: 'completed' } },
  ]
}

const okChunks = (text = 'ok', usage = { inputTokens: 0, outputTokens: 0 }) => [
  { type: 'text-delta', text },
  { type: 'usage', usage },
  { type: 'finish', reason: { kind: 'completed' } },
]
const finishErrorChunks = (code = 'BOOM', message = 'failed', usage = null) => {
  const out = []
  if (usage) out.push({ type: 'usage', usage })
  out.push({ type: 'finish', reason: { kind: 'error', failure: { code, message } } })
  return out
}

async function collect(stream) {
  const out = []
  for await (const chunk of stream) out.push(chunk)
  return out
}

async function waitFor(cond, tries = 200) {
  for (let i = 0; i < tries; i++) {
    if (cond()) return
    await new Promise(r => setTimeout(r, 2))
  }
  throw new Error('waitFor timed out')
}

// ---------------------------------------------------------------------------
// mock ctx / apply() harness
// ---------------------------------------------------------------------------
function readState() { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) }
function writeState(obj) { fs.writeFileSync(stateFile, typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8') }

async function createEnv(opts = {}) {
  if (!opts.keepState) fs.rmSync(stateFile, { force: true })
  const env = { toolDef: null, applyError: null }
  const listeners = new Map()
  const routes = new Map()
  const agents = new Map()
  const calls = { listModels: [], selectModel: [], saveImage: [], toolRegister: 0 }
  const baseCalls = []
  const baseOptions = []
  const logs = []
  const streamImpl = opts.stream || defaultStream
  const catalog = opts.catalog !== undefined ? opts.catalog : HSYQ_MODELS.map(id => ({ id, name: id }))

  async function listModels(provider) {
    calls.listModels.push(provider)
    if (opts.listModelsError) throw new Error(opts.listModelsError)
    return typeof catalog === 'function' ? catalog(provider) : catalog
  }

  async function* base(options) {
    baseCalls.push(options?.model)
    baseOptions.push(options)
    const out = streamImpl(options)
    if (out && typeof out[Symbol.asyncIterator] === 'function') yield* out
    else if (out && typeof out[Symbol.iterator] === 'function') yield* out
    else if (out !== undefined) yield out
  }

  function llmStream(options) {
    return (async function* () {
      const hs = listeners.get('llm/stream') || []
      let idx = 0
      const next = () => {
        if (idx < hs.length) { const h = hs[idx++]; return h(options, next) }
        return base(options)
      }
      yield* next()
    })()
  }

  const llmSvc = { listModels, stream: llmStream }
  if (opts.listProviders) llmSvc.listProviders = () => opts.listProviders
  if (opts.resolveModelInfo) llmSvc.resolveModelInfo = async (provider, model) => opts.resolveModelInfo(provider, model)
  const services = {
    llm: llmSvc,
    agents: { get: id => agents.get(id) || null },
    subagents: {
      selectModel: async (id, selection, meta, signal) => {
        calls.selectModel.push({ id, selection, meta, signal })
        if (opts.selectModelGate) await opts.selectModelGate
        if (opts.subagentSelectError) throw new Error(opts.subagentSelectError)
      },
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    attachments: {
      saveImage: async (input) => {
        calls.saveImage.push(input)
        return { id: 'att-' + calls.saveImage.length, mediaType: input.mediaType, name: input.name }
      },
    },
    tools: {
      register(def) {
        calls.toolRegister++
        env.toolDef = def
        return () => { if (env.toolDef === def) env.toolDef = null }
      },
    },
    workingDirectory: { get: () => opts.workingDirectory },
  }
  if (opts.disableTools) services.tools = undefined
  if (opts.disableAttachments) services.attachments = undefined
  if (opts.disableWebServer) services.webServer = undefined
  if (opts.configEditor) services.configEditor = opts.configEditor

  const ctx = {
    get(name) { return services[name] },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
      return () => {
        const arr = listeners.get(event) || []
        const i = arr.indexOf(fn)
        if (i >= 0) arr.splice(i, 1)
      }
    },
    effect(fn) { return fn() },
    logger: { info: m => logs.push(['info', m]), warn: m => logs.push(['warn', m]) },
  }

  const hasRaw = Object.prototype.hasOwnProperty.call(opts, 'rawConfig')
  const config = hasRaw ? opts.rawConfig : routeConfig(opts.config)
  env.cfg = config
  env.agents = agents
  env.calls = calls
  env.baseCalls = baseCalls
  env.baseOptions = baseOptions
  env.routes = routes
  env.listeners = listeners
  env.logs = logs
  env.llm = services.llm
  env.tempProfileDir = tempProfileDir

  env.clearBase = () => { baseCalls.length = 0; baseOptions.length = 0 }

  // 真实 Host 的 session/event 是 (session, event) 两个参数；用变参透传，
  // 旧的单参事件（如 session/created）行为不变。
  env.emit = async (event, ...payload) => {
    const hs = listeners.get(event) || []
    for (const h of hs) await h(...payload)
  }

  // 模拟宿主 agent/pre-step waterfall：prepend 后置顶，next() 逐个调用，末级返回默认 enter。
  env.preStep = async (payload = {}) => {
    const hs = (listeners.get('agent/pre-step') || []).slice()
    const baseDecision = () => ({
      kind: 'enter',
      messages: payload.messages || [],
    })
    let idx = 0
    const next = async () => {
      if (idx < hs.length) { const h = hs[idx++]; return h(payload, next) }
      return baseDecision()
    }
    return next()
  }

  env.http = (routePath, reqOpts = {}) => new Promise((resolve, reject) => {
    let pathname = routePath
    try { pathname = new URL(routePath, 'http://localhost').pathname } catch {}
    const route = routes.get(pathname)
    if (!route) { reject(new Error('no registered route: ' + routePath)); return }
    const method = reqOpts.method || 'GET'
    const req = new EventEmitter()
    req.method = method
    req.url = reqOpts.url || routePath
    req.headers = reqOpts.headers === undefined ? { 'x-smart-router': '1' } : reqOpts.headers
    let settled = false
    const res = {
      statusCode: 200,
      headers: {},
      body: '',
      writeHead(status, headers) { this.statusCode = status; this.headers = headers || {} },
      end(chunk) {
        if (settled) return
        settled = true
        if (chunk !== undefined && chunk !== null) this.body += String(chunk)
        resolve({ status: this.statusCode, headers: this.headers, body: this.body })
      },
    }
    try {
      const ret = route.handler(req, res)
      if (ret && typeof ret.then === 'function') ret.catch(reject)
    } catch (e) { reject(e); return }
    const hasBody = Object.prototype.hasOwnProperty.call(reqOpts, 'body')
    const hasChunks = Array.isArray(reqOpts.chunks)
    const payload = hasBody ? (typeof reqOpts.body === 'string' ? reqOpts.body : JSON.stringify(reqOpts.body)) : ''
    setImmediate(() => {
      if (hasChunks) {
        for (const c of reqOpts.chunks) req.emit('data', Buffer.isBuffer(c) ? c : Buffer.from(String(c)))
      } else if (hasBody) req.emit('data', Buffer.from(payload))
      req.emit('end')
    })
  })

  env.snapshot = async () => {
    const r = await env.http('/smart-router/v5/events')
    if (r.status !== 200) throw new Error('events status ' + r.status)
    return JSON.parse(r.body)
  }
  env.enable = async () => {
    const r = await env.http('/smart-router/v5/selftest', { method: 'POST' })
    return JSON.parse(r.body)
  }
  env.menu = async (sessionId, action) => {
    const r = await env.http('/smart-router/v5/session', { method: 'POST', body: { sessionId, action } })
    return JSON.parse(r.body)
  }
  env.addAgent = (id, init = {}) => {
    let cur = { provider: 'hsyq', model: OFFPEAK, reasoningEffort: 'medium', ...init }
    const selects = []
    const agent = {
      id,
      selects,
      model: {
        current: () => ({ ...cur }),
        // 真实 Host 里 AgentModel.select() 会 session.append('model/selection')，
        // 同步触发 session/event。默认关以保持旧测试语义；场景测试显式开启以复现真实行为。
        select: sel => {
          selects.push({ ...sel })
          cur = { ...cur, ...sel }
          if (opts.emitSelectEvent) env.emit('session/event', { id }, { type: 'model/selection', data: { ...sel } })
        },
      },
      setCurrent: patch => { cur = { ...cur, ...patch } },
    }
    agents.set(id, agent)
    return agent
  }
  env.newSession = async (id, init = {}, { createdAt, source = 'startup', emitCreated = true } = {}) => {
    const agent = env.addAgent(id, init)
    if (emitCreated) await env.emit('session/created', { id, header: { createdAt: createdAt === undefined ? Date.now() : createdAt } })
    if (source !== null) await env.emit('agent/created', { agent, source })
    return agent
  }

  try {
    apply(ctx, config)
  } catch (e) {
    env.applyError = e
  }
  await new Promise(resolve => setImmediate(resolve))
  return env
}

async function readyEnv(opts = {}) {
  const env = await createEnv(opts)
  if (env.applyError) throw new Error('apply() threw: ' + env.applyError.message)
  const r = await env.enable()
  if (!r.passed) throw new Error('setup selftest failed: ' + JSON.stringify(r))
  env.clearBase()
  return env
}

async function readyWithSessions(opts = {}, ids = ['s1'], init = {}) {
  const env = await readyEnv(opts)
  for (const id of ids) {
    env.addAgent(id, init)
    const r = await env.menu(id, 'on')
    if (!r.ok) throw new Error('menu on failed for ' + id + ': ' + JSON.stringify(r))
  }
  env.clearBase()
  return env
}

// smart_read 只对已开启智能路由的会话生效；该助手同时完成会话登记与 opt-in。
async function readyReader(opts = {}) {
  const env = await readyEnv(opts)
  env.addAgent('s1')
  const r = await env.menu('s1', 'on')
  if (!r.ok) throw new Error('reader menu on failed: ' + JSON.stringify(r))
  env.clearBase()
  return env
}

const imageMessage = (text = '看图') => ({
  role: 'user',
  content: [
    { type: 'text', text },
    { type: 'image', attachment: { id: 'a1', mediaType: 'image/png' } },
  ],
})
const textMessage = (text = '你好') => ({ role: 'user', content: [{ type: 'text', text }] })
const requestWithImage = (sid = 's1', messages = [imageMessage()], extra = {}) => ({
  provider: 'hsyq', model: OFFPEAK, sessionId: sid, messages, ...extra,
})

// ===========================================================================
// 1. 峰谷时段边界（北京时间工作日 09:00-12:00、14:00-18:00）
// ===========================================================================
test('峰谷-工作日 08:59:59 空闲', () => eq(__test.isPeak(new Date('2026-12-17T08:59:59+08:00')), false))
test('峰谷-工作日 09:00:00 高峰', () => eq(__test.isPeak(new Date('2026-12-17T09:00:00+08:00')), true))
test('峰谷-工作日 09:00:59 仍高峰（按分钟判断）', () => eq(__test.isPeak(new Date('2026-12-17T09:00:59+08:00')), true))
test('峰谷-工作日 11:59:59 高峰', () => eq(__test.isPeak(new Date('2026-12-17T11:59:59+08:00')), true))
test('峰谷-工作日 12:00:00 空闲', () => eq(__test.isPeak(new Date('2026-12-17T12:00:00+08:00')), false))
test('峰谷-工作日 13:59:59 空闲', () => eq(__test.isPeak(new Date('2026-12-17T13:59:59+08:00')), false))
test('峰谷-工作日 14:00:00 高峰', () => eq(__test.isPeak(new Date('2026-12-17T14:00:00+08:00')), true))
test('峰谷-工作日 17:59:59 高峰', () => eq(__test.isPeak(new Date('2026-12-17T17:59:59+08:00')), true))
test('峰谷-工作日 18:00:00 空闲', () => eq(__test.isPeak(new Date('2026-12-17T18:00:00+08:00')), false))
test('峰谷-工作日 23:59:59 空闲', () => eq(__test.isPeak(new Date('2026-12-17T23:59:59+08:00')), false))
test('峰谷-工作日 00:00:00 空闲', () => eq(__test.isPeak(new Date('2026-12-17T00:00:00+08:00')), false))
test('峰谷-周六 10:00 空闲', () => eq(__test.isPeak(new Date('2026-12-19T10:00:00+08:00')), false))
test('峰谷-周日 15:00 空闲', () => eq(__test.isPeak(new Date('2026-12-20T15:00:00+08:00')), false))
test('峰谷-周五 17:59 高峰', () => eq(__test.isPeak(new Date('2026-12-18T17:59:00+08:00')), true))
test('峰谷-周一 09:00 高峰', () => eq(__test.isPeak(new Date('2026-12-21T09:00:00+08:00')), true))
test('峰谷-UTC 01:00 = 北京 09:00 高峰', () => eq(__test.isPeak(new Date('2026-12-17T01:00:00Z')), true))
test('峰谷-UTC 03:59 = 北京 11:59 高峰', () => eq(__test.isPeak(new Date('2026-12-17T03:59:00Z')), true))
test('峰谷-UTC 04:00 = 北京 12:00 空闲', () => eq(__test.isPeak(new Date('2026-12-17T04:00:00Z')), false))
test('峰谷-UTC 06:00 = 北京 14:00 高峰', () => eq(__test.isPeak(new Date('2026-12-17T06:00:00Z')), true))
test('峰谷-UTC 10:00 = 北京 18:00 空闲', () => eq(__test.isPeak(new Date('2026-12-17T10:00:00Z')), false))
test('峰谷-UTC 周五 16:30 = 北京周六 00:30 空闲', () => eq(__test.isPeak(new Date('2026-12-18T16:30:00Z')), false))
test('峰谷-UTC 周日 17:00 = 北京周一 01:00 空闲', () => eq(__test.isPeak(new Date('2026-12-20T17:00:00Z')), false))
test('峰谷-UTC 周一 01:00 = 北京周一 09:00 高峰', () => eq(__test.isPeak(new Date('2026-12-21T01:00:00Z')), true))
test('峰谷-无效日期返回 false', () => eq(__test.isPeak(new Date('not-a-date')), false))
test('峰谷-不传参数时按当前时间判断', async () => {
  await withClock('2026-12-17T10:00:00+08:00', async () => eq(__test.isPeak(), true))
})

// ===========================================================================
// 2. 价格与费用计算
// ===========================================================================
test('价格-经济版闲时 [0.8,3.2,0.016]', () => deepEq(__test.priceFor(PEAK, false), [0.8, 3.2, 0.016]))
test('价格-经济版峰时 [1.6,6.4,0.032]', () => deepEq(__test.priceFor(PEAK, true), [1.6, 6.4, 0.032]))
test('价格-标准版闲时 [1,4,0.02]', () => deepEq(__test.priceFor(OFFPEAK, false), [1, 4, 0.02]))
test('价格-标准版峰时 [2,8,0.04]', () => deepEq(__test.priceFor(OFFPEAK, true), [2, 8, 0.04]))
test('价格-doubao mini 闲峰同价', () => {
  deepEq(__test.priceFor('doubao-seed-2-0-mini-260428', false), [0.2, 2, 0.04])
  deepEq(__test.priceFor('doubao-seed-2-0-mini-260428', true), [0.2, 2, 0.04])
})
test('价格-doubao 2.0 lite 闲峰同价', () => deepEq(__test.priceFor('doubao-seed-2-0-lite-260428', true), [0.6, 3.6, 0.12]))
test('价格-doubao 2.1 lite 闲峰同价', () => deepEq(__test.priceFor(VISION2, false), [0.8, 2.7, 0.16]))
test('价格-glm flash', () => deepEq(__test.priceFor(VISION3, false), [0.8, 2.8, 0.23]))
test('价格-doubao embedding vision', () => deepEq(__test.priceFor('doubao-embedding-vision-251215', false), [0.7, 0, 0]))
test('价格-未知模型返回 null', () => eq(__test.priceFor('nonexistent-model', false), null))
test('价格-空字符串返回 null', () => eq(__test.priceFor('', false), null))
test('价格-undefined 返回 null', () => eq(__test.priceFor(undefined, false), null))
test('价格-null 返回 null', () => eq(__test.priceFor(null, false), null))
test('价格-更具体 economy 优先于 flash', () => deepEq(__test.priceFor('deepseek-v4-1-flash-economy-261214', false), [0.8, 3.2, 0.016]))
test('价格-peak 未传时按闲时价', () => deepEq(__test.priceFor(OFFPEAK, undefined), [1, 4, 0.02]))
test('价格-未知模型的子串误命中应返回 null（flashback 不是 flash）', () => eq(__test.priceFor('deepseek-v4-1-flashback', false), null))
test('价格-provider 前缀 + 点号模型命中内置价（workbuddy/deepseek-v4.1-flash）', () => deepEq(__test.priceFor('workbuddy/deepseek-v4.1-flash', false), [1, 4, 0.02]))
test('价格-provider 前缀 + 点号模型峰时价', () => deepEq(__test.priceFor('workbuddy/deepseek-v4.1-flash', true), [2, 8, 0.04]))
test('价格-magpie 引用形式的点号模型也命中', () => deepEq(__test.priceFor('magpie::workbuddy/deepseek-v4.1-flash', false), [1, 4, 0.02]))
test('价格-provider 前缀点号经济版仍更具体优先', () => deepEq(__test.priceFor('workbuddy/deepseek-v4.1-flash-economy-261214', false), [0.8, 3.2, 0.016]))
test('价格-点号 flashback 不误命中', () => eq(__test.priceFor('deepseek-v4.1-flashback', false), null))
test('费用-workbuddy 点号模型不再算 0（1M 输入闲时=1）', () => near(__test.costOf('workbuddy/deepseek-v4.1-flash', { inputTokens: 1_000_000, outputTokens: 0 }, false), 1))
test('费用-workbuddy 点号模型峰时（1M 输入=2）', () => near(__test.costOf('workbuddy/deepseek-v4.1-flash', { inputTokens: 1_000_000, outputTokens: 0 }, true), 2))

test('费用-1M 输入标准版闲时=1', () => near(__test.costOf(OFFPEAK, { inputTokens: 1_000_000, outputTokens: 0 }, false), 1))
test('费用-1M 输入标准版峰时=2', () => near(__test.costOf(OFFPEAK, { inputTokens: 1_000_000, outputTokens: 0 }, true), 2))
test('费用-1M 输出标准版闲时=4', () => near(__test.costOf(OFFPEAK, { inputTokens: 0, outputTokens: 1_000_000 }, false), 4))
test('费用-1M 输出标准版峰时=8', () => near(__test.costOf(OFFPEAK, { inputTokens: 0, outputTokens: 1_000_000 }, true), 8))
// DSH TokenUsage DISJOINT：inputTokens 只含未缓存输入，cacheRead 单独计。
test('费用-1M 未缓存 + 1M 缓存 经济版闲时=0.816', () => near(__test.costOf(PEAK, { inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 0 }, false), 0.816))
test('费用-纯 1M 缓存经济版闲时=0.016', () => near(__test.costOf(PEAK, { inputTokens: 0, cacheReadTokens: 1_000_000, outputTokens: 0 }, false), 0.016))
test('费用-混合 0.5M 未缓存 + 0.5M 缓存（经济版闲时）=0.408', () => near(__test.costOf(PEAK, { inputTokens: 500_000, cacheReadTokens: 500_000, outputTokens: 0 }, false), 0.408))
test('费用-混合 0.5M 未缓存 + 0.5M 缓存（经济版峰时）=0.816', () => near(__test.costOf(PEAK, { inputTokens: 500_000, cacheReadTokens: 500_000, outputTokens: 0 }, true), 0.816))
test('费用-cacheWrite 按输入价计=0.8', () => near(__test.costOf(PEAK, { inputTokens: 0, cacheWriteTokens: 1_000_000, outputTokens: 0 }, false), 0.8))
test('费用-未知模型=0', () => eq(__test.costOf('nope', { inputTokens: 1_000_000 }, false), 0))
test('费用-usage 为 null 时=0', () => eq(__test.costOf(OFFPEAK, null, false), 0))
test('费用-usage 为 undefined 时=0', () => eq(__test.costOf(OFFPEAK, undefined, false), 0))
test('费用-负输入 token 被夹到 0', () => near(__test.costOf(OFFPEAK, { inputTokens: -5, outputTokens: 0 }, false), 0))
test('费用-负输出 token 应夹到 0（不能产生负费用）', () => ok(__test.costOf(OFFPEAK, { inputTokens: 0, outputTokens: -1_000_000 }, false) >= 0, 'got ' + __test.costOf(OFFPEAK, { inputTokens: 0, outputTokens: -1_000_000 }, false)))
test('费用-负缓存 token 应夹到 0（不能产生负费用）', () => near(__test.costOf(OFFPEAK, { inputTokens: 0, cacheReadTokens: -1_000_000, outputTokens: 0 }, false), 0))
test('费用-纯缓存 1M 标准版闲时=0.02', () => near(__test.costOf(OFFPEAK, { inputTokens: 0, cacheReadTokens: 1_000_000, outputTokens: 0 }, false), 0.02))
test('费用-小数 token 1000 入 / 1000 出标准版闲时=0.005', () => near(__test.costOf(OFFPEAK, { inputTokens: 1000, outputTokens: 1000 }, false), 0.005))
test('费用-零 usage=0', () => eq(__test.costOf(OFFPEAK, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }, false), 0))

// ===========================================================================
// 3. 图片类型识别
// ===========================================================================
const d = __test.detectImageMediaType
const bytes = (...xs) => Uint8Array.from(xs)
test('图片-PNG 合法签名', () => eq(d(bytes(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10)), 'image/png'))
test('图片-JPEG 合法 SOI', () => eq(d(bytes(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg'))
test('图片-WebP RIFF....WEBP', () => eq(d(bytes(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50)), 'image/webp'))
test('图片-GIF89a', () => eq(d(bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61)), 'image/gif'))
test('图片-GIF87a', () => eq(d(bytes(0x47, 0x49, 0x46, 0x38, 0x37, 0x61)), 'image/gif'))
test('图片-空 buffer 返回空串', () => eq(d(new Uint8Array(0)), ''))
test('图片-纯文本返回空串', () => eq(d(Buffer.from('hello world')), ''))
test('图片-仅 4 字节 PNG 魔数（长度不足）返回空串', () => eq(d(bytes(0x89, 0x50, 0x4e, 0x47)), ''))
test('图片-仅 2 字节 JPEG 返回空串', () => eq(d(bytes(0xff, 0xd8)), ''))
test('图片-仅 8 字节 RIFF 返回空串', () => eq(d(bytes(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0)), ''))
test('图片-仅 3 字节 GIF 返回空串', () => eq(d(bytes(0x47, 0x49, 0x46)), ''))
test('图片-PNG 魔数不在偏移 0 不识别', () => eq(d(bytes(0, 0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10)), ''))
test('图片-畸形 PNG（仅前 4 字节对，后 4 字节错）不应识别', () => eq(d(bytes(0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0)), ''))
test('图片-RIFF WAVE 不应误判为 WebP', () => eq(d(Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'binary')), ''))
test('图片-GIF 后跟垃圾版本不应识别', () => eq(d(Buffer.from('GIFxxx', 'ascii')), ''))
test('图片-JPEG FF D8 FF DB 识别', () => eq(d(bytes(0xff, 0xd8, 0xff, 0xdb)), 'image/jpeg'))
test('图片-全零 16 字节返回空串', () => eq(d(new Uint8Array(16)), ''))
test('图片-Buffer 输入也可识别', () => eq(d(Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])), 'image/png'))

// ===========================================================================
// 4. 视觉分流边界
// ===========================================================================
test('视觉-基本含图请求分流到第一视觉候选', async () => {
  const env = await readyWithSessions()
  const chunks = await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [VISION1])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + VISION1))
  const snap = await env.snapshot()
  eq(snap.totals.visionCalls, 1)
  eq(snap.totals.visionFallback, 0)
})

test('视觉-无图请求走原模型', async () => {
  const env = await readyWithSessions()
  await collect(env.llm.stream(requestWithImage('s1', [textMessage('纯文本')])))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-非 hsyq provider 不分流（走原模型）', async () => {
  const env = await readyWithSessions()
  await collect(env.llm.stream({ ...requestWithImage(), provider: 'openai' }))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-purpose 非空不分流（如标题生成）', async () => {
  const env = await readyWithSessions()
  await collect(env.llm.stream({ ...requestWithImage(), purpose: 'title' }))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-purpose 为空字符串仍可分流', async () => {
  const env = await readyWithSessions()
  await collect(env.llm.stream({ ...requestWithImage(), purpose: '' }))
  deepEq(env.baseCalls, [VISION1])
})

test('视觉-会话未开启智能路由不分流', async () => {
  const env = await readyEnv()
  env.addAgent('s1')
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-缺少 sessionId 不分流', async () => {
  const env = await readyWithSessions()
  await collect(env.llm.stream({ ...requestWithImage(), sessionId: undefined }))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-mode=observe 不分流', async () => {
  const env = await readyWithSessions()
  env.cfg.mode = 'observe'
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-visionRouting=false 不分流', async () => {
  const env = await readyWithSessions({ config: { visionRouting: false } })
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-自检未通过不分流（即使会话已标记 smart）', async () => {
  writeState({ smartSessions: ['s1'] })
  const env = await createEnv({ keepState: true, config: { mode: 'route' } })
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-最后一条消息数组含图时分流', async () => {
  const env = await readyWithSessions()
  const msgs = [textMessage('先看文字'), imageMessage('最后有图')]
  await collect(env.llm.stream(requestWithImage('s1', msgs)))
  deepEq(env.baseCalls, [VISION1])
})

test('视觉-仅较早消息有图、最后一条是文字数组不分流', async () => {
  const env = await readyWithSessions()
  const msgs = [imageMessage('旧图'), textMessage('最后只有文字')]
  await collect(env.llm.stream(requestWithImage('s1', msgs)))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-最后一条是纯字符串、较早消息有图不应分流', async () => {
  const env = await readyWithSessions()
  const msgs = [imageMessage('旧图'), { role: 'user', content: '最后一条是纯字符串文字' }]
  await collect(env.llm.stream(requestWithImage('s1', msgs)))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-visionRequireLastImage=false 时较早图片也分流', async () => {
  const env = await readyWithSessions({ config: { visionRequireLastImage: false } })
  const msgs = [imageMessage('旧图'), textMessage('最后只有文字')]
  await collect(env.llm.stream(requestWithImage('s1', msgs)))
  deepEq(env.baseCalls, [VISION1])
})

test('视觉-最后一条消息为空数组不分流', async () => {
  const env = await readyWithSessions()
  const msgs = [imageMessage('旧图'), { role: 'user', content: [] }]
  await collect(env.llm.stream(requestWithImage('s1', msgs)))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-最后一条 content 是纯字符串且无图不分流', async () => {
  const env = await readyWithSessions()
  await collect(env.llm.stream(requestWithImage('s1', [{ role: 'user', content: '纯字符串' }])))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-空块/null 块不崩溃且不分流', async () => {
  const env = await readyWithSessions()
  await collect(env.llm.stream(requestWithImage('s1', [{ role: 'user', content: [null, { type: 'text', text: 123 }, { type: 'unknown' }] }])))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-messages 缺失或为空数组不分流', async () => {
  const env = await readyWithSessions()
  await collect(env.llm.stream({ ...requestWithImage(), messages: undefined }))
  await collect(env.llm.stream({ ...requestWithImage(), messages: [] }))
  deepEq(env.baseCalls, [OFFPEAK, OFFPEAK])
})

test('视觉-41 张图（49200 token）未超限可分流', async () => {
  const env = await readyWithSessions()
  const images = Array.from({ length: 41 }, (_, i) => ({ type: 'image', attachment: { id: 'i' + i } }))
  await collect(env.llm.stream(requestWithImage('s1', [{ role: 'user', content: images }])))
  deepEq(env.baseCalls, [VISION1])
})

test('视觉-42 张图（50400 token）超过 50000 不分流', async () => {
  const env = await readyWithSessions()
  const images = Array.from({ length: 42 }, (_, i) => ({ type: 'image', attachment: { id: 'i' + i } }))
  await collect(env.llm.stream(requestWithImage('s1', [{ role: 'user', content: images }])))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-输入 token 恰好 50000 允许分流', async () => {
  const env = await readyWithSessions()
  // requestShape 会给每个 text block 追加一个换行：107360 + 1 = 107361 字符 → round(107361/2.2)=48800，+1200=50000
  const msgs = [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(107360) }, { type: 'image', attachment: { id: 'a' } }] }]
  await collect(env.llm.stream(requestWithImage('s1', msgs)))
  deepEq(env.baseCalls, [VISION1])
})

test('视觉-输入 token 50001 超过上限不分流', async () => {
  const env = await readyWithSessions()
  // 107361 + 1 = 107362 字符 → round=48801，+1200=50001
  const msgs = [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(107361) }, { type: 'image', attachment: { id: 'a' } }] }]
  await collect(env.llm.stream(requestWithImage('s1', msgs)))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-纯字符串历史消息中的大文本也应计入 token 估算', async () => {
  const env = await readyWithSessions()
  const msgs = [
    { role: 'user', content: 'x'.repeat(200000) },
    imageMessage('最后有图'),
  ]
  await collect(env.llm.stream(requestWithImage('s1', msgs)))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-自定义 maxVisionInputTokens=1500 时约 1200 token 可分流', async () => {
  const env = await readyWithSessions({ config: { maxVisionInputTokens: 1500 } })
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [VISION1])
})

test('视觉-自定义 maxVisionInputTokens=1000 时单图 1200 token 不分流', async () => {
  const env = await readyWithSessions({ config: { maxVisionInputTokens: 1000 } })
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-visionModels 为空数组不分流', async () => {
  const env = await readyWithSessions({ config: { visionModels: [] } })
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
  eq((await env.snapshot()).routes.picked.vision, '')
})

test('视觉-visionModels 全为未知模型不分流', async () => {
  const env = await readyWithSessions({ config: { visionModels: ['ghost-a', 'ghost-b'] } })
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
  eq((await env.snapshot()).routes.picked.vision, '')
})

test('视觉-第一候选自检失败时选用第二候选', async () => {
  const stream = (o) => {
    if (isProbe(o) && o.model === VISION1) return finishErrorChunks('PROBE_FAIL', 'first vision down')
    return defaultStream(o)
  }
  const env = await readyWithSessions({ stream })
  const snap = await env.snapshot()
  eq(snap.routes.picked.vision, VISION2)
  deepEq(snap.alternatives.vision.map(a => [a.model, a.ok]), [[VISION1, false], [VISION2, true], [VISION3, true]])
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [VISION2])
})

test('视觉-第一候选运行时失败应按候选顺序尝试第二候选', async () => {
  let failed = false
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if (o.model === VISION1 && !failed) { failed = true; return finishErrorChunks('VISION_DOWN', 'first vision failed at runtime') }
    return defaultStream(o)
  }
  const env = await readyWithSessions({ stream })
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [VISION1, VISION2])
})

test('视觉-所有候选运行时都失败后回退原模型', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if ([VISION1, VISION2, VISION3].includes(o.model)) return finishErrorChunks('VISION_DOWN', 'first vision failed at runtime')
    return defaultStream(o)
  }
  const env = await readyWithSessions({ stream })
  const chunks = await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [VISION1, VISION2, VISION3, OFFPEAK])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + OFFPEAK))
  const snap = await env.snapshot()
  eq(snap.totals.visionCalls, 0)
  eq(snap.totals.visionFallback, 1)
})

test('视觉-候选抛异常时按候选顺序继续，全部失败回退原模型', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if ([VISION1, VISION2, VISION3].includes(o.model)) throw new Error('network reset')
    return defaultStream(o)
  }
  const env = await readyWithSessions({ stream })
  const chunks = await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [VISION1, VISION2, VISION3, OFFPEAK])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + OFFPEAK))
  const snap = await env.snapshot()
  eq(snap.totals.visionFallback, 1)
})

test('视觉-已输出部分内容后失败不回退原模型', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if (o.model === VISION1) return [
      { type: 'text-delta', text: 'partial' },
      { type: 'finish', reason: { kind: 'error', failure: { code: 'MID_FAIL', message: 'broke mid-stream' } } },
    ]
    return defaultStream(o)
  }
  const env = await readyWithSessions({ stream })
  const chunks = await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [VISION1])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'partial'))
  ok(chunks.some(c => c.type === 'finish' && c.reason?.kind === 'error'))
})

test('视觉-候选流没有 finish 视为失败并继续下一候选', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if (o.model === VISION1) return [{ type: 'usage', usage: { inputTokens: 1000, outputTokens: 0 } }]
    return defaultStream(o)
  }
  const env = await readyWithSessions({ stream })
  const chunks = await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [VISION1, VISION2])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + VISION2))
  const snap = await env.snapshot()
  eq(snap.totals.visionCalls, 1)
  eq(snap.totals.visionFallback, 0)
  ok(snap.recent.some(r => r.role === 'vision-candidate-fail'), '缺少 finish 应记为候选失败')
})

test('视觉-已输出内容后流缺 finish 不得当成功，直接抛错且不回退', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if (o.model === VISION1) return [{ type: 'text-delta', text: 'partial' }]
    return defaultStream(o)
  }
  const env = await readyWithSessions({ stream })
  await rejects(async () => {
    for await (const _ of env.llm.stream(requestWithImage())) { /* drain */ }
  }, /vision: routed model stream ended without finish/)
  deepEq(env.baseCalls, [VISION1])
  const snap = await env.snapshot()
  eq(snap.totals.visionCalls, 0)
  eq(snap.totals.visionFallback, 0)
})

test('视觉-连续失败达到 2 次后本会话停止分流', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if ([VISION1, VISION2, VISION3].includes(o.model)) return finishErrorChunks('V_DOWN', 'down')
    return defaultStream(o)
  }
  const env = await readyWithSessions({ stream })
  await collect(env.llm.stream(requestWithImage()))
  await collect(env.llm.stream(requestWithImage()))
  env.clearBase()
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
  eq((await env.snapshot()).totals.visionFallback, 2)
})

test('视觉-失败一次后成功会清零连续失败计数', async () => {
  let n = 0
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if ([VISION1, VISION2, VISION3].includes(o.model)) {
      if (o.model === VISION1) n++
      if (n === 1 || n === 3) return finishErrorChunks('V_DOWN', 'down')
    }
    return defaultStream(o)
  }
  const env = await readyWithSessions({ stream })
  await collect(env.llm.stream(requestWithImage())) // fail 1 -> fallback
  await collect(env.llm.stream(requestWithImage())) // success -> reset
  env.clearBase()
  await collect(env.llm.stream(requestWithImage())) // fail again -> should still route & fallback
  deepEq(env.baseCalls, [VISION1, VISION2, VISION3, OFFPEAK])
  env.clearBase()
  await collect(env.llm.stream(requestWithImage())) // success again -> route
  deepEq(env.baseCalls, [VISION1])
})

test('视觉-达到 maxVisionCallsPerSession=2 后停止分流', async () => {
  const env = await readyWithSessions({ config: { maxVisionCallsPerSession: 2 } })
  await collect(env.llm.stream(requestWithImage()))
  await collect(env.llm.stream(requestWithImage()))
  env.clearBase()
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
  eq((await env.snapshot()).totals.visionCalls, 2)
})

test('视觉-maxVisionCallsPerSession=0 时永不分流', async () => {
  const env = await readyWithSessions({ config: { maxVisionCallsPerSession: 0 } })
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-分流次数上限按会话隔离', async () => {
  const env = await readyWithSessions({ config: { maxVisionCallsPerSession: 1 } }, ['s1', 's2'])
  await collect(env.llm.stream(requestWithImage('s1')))
  env.clearBase()
  await collect(env.llm.stream(requestWithImage('s1')))
  deepEq(env.baseCalls, [OFFPEAK])
  env.clearBase()
  await collect(env.llm.stream(requestWithImage('s2')))
  deepEq(env.baseCalls, [VISION1])
})

test('视觉-失败的尝试也计入分流次数上限', async () => {
  let failed = false
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if (o.model === VISION1 && !failed) { failed = true; return finishErrorChunks('V_DOWN', 'down') }
    return defaultStream(o)
  }
  const env = await readyWithSessions({ config: { maxVisionCallsPerSession: 1 }, stream })
  await collect(env.llm.stream(requestWithImage())) // attempt 1 fails, fallback
  env.clearBase()
  await collect(env.llm.stream(requestWithImage())) // limit 1 reached -> original
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-visionMaxConsecutiveFailures=0 直接禁用分流', async () => {
  const env = await readyWithSessions({ config: { visionMaxConsecutiveFailures: 0 } })
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
})

test('视觉-visionMaxConsecutiveFailures=1 失败一次即停止', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if ([VISION1, VISION2, VISION3].includes(o.model)) return finishErrorChunks('V_DOWN', 'down')
    return defaultStream(o)
  }
  const env = await readyWithSessions({ config: { visionMaxConsecutiveFailures: 1 }, stream })
  await collect(env.llm.stream(requestWithImage()))
  env.clearBase()
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
})

// ===========================================================================
// 5. 候选模型回退与子智能体
// ===========================================================================
test('候选-子智能体默认选第一个可用候选（经济版）', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const parent = env.addAgent('s1', { model: OFFPEAK })
    env.addAgent('c1', { model: OFFPEAK })
    await env.menu('s1', 'on')
    await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
    eq(env.calls.selectModel.length, 1)
    eq(env.calls.selectModel[0].id, 'c1')
    eq(env.calls.selectModel[0].selection.provider, 'hsyq')
    eq(env.calls.selectModel[0].selection.model, PEAK)
    eq(parent.model.current().model, OFFPEAK)
  })
})

test('候选-第一子候选自检失败时选第二个可用候选', async () => {
  const stream = (o) => {
    if (isProbe(o) && o.model === PEAK) return finishErrorChunks('PROBE_FAIL', 'economy unavailable')
    return defaultStream(o)
  }
  const env = await readyEnv({ config: { primaryPeak: OFFPEAK }, stream })
  env.addAgent('s1')
  env.addAgent('c1')
  await env.menu('s1', 'on')
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
  eq(env.calls.selectModel.length, 1)
  eq(env.calls.selectModel[0].selection.model, OFFPEAK)
})

test('候选-subagentModels 为空数组不调用 selectModel', async () => {
  const env = await readyEnv({ config: { subagentModels: [] } })
  env.addAgent('s1'); env.addAgent('c1')
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
  eq(env.calls.selectModel.length, 0)
})

test('候选-subagentModels 全未知不调用 selectModel', async () => {
  const env = await readyEnv({ config: { subagentModels: ['ghost-1', 'ghost-2'] } })
  env.addAgent('s1'); env.addAgent('c1')
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
  eq(env.calls.selectModel.length, 0)
})

test('子智能体-父会话非 hsyq 不动', async () => {
  const env = await readyEnv()
  env.addAgent('s1', { provider: 'openai', model: 'gpt-x' })
  env.addAgent('c1')
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
  eq(env.calls.selectModel.length, 0)
})

test('子智能体-子会话非 hsyq 不动', async () => {
  const env = await readyEnv()
  env.addAgent('s1')
  env.addAgent('c1', { provider: 'openai', model: 'gpt-x' })
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
  eq(env.calls.selectModel.length, 0)
})

test('子智能体-子会话 provider 为空时允许接管', async () => {
  const env = await readyEnv()
  env.addAgent('s1')
  env.addAgent('c1', { provider: '', model: '' })
  await env.menu('s1', 'on')
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
  eq(env.calls.selectModel.length, 1)
  eq(env.calls.selectModel[0].selection.model, PEAK)
})

test('子智能体-父 agent 不存在不调用', async () => {
  const env = await readyEnv()
  env.addAgent('c1')
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 'missing-parent' })
  eq(env.calls.selectModel.length, 0)
})

test('子智能体-子 agent 不存在不调用', async () => {
  const env = await readyEnv()
  env.addAgent('s1')
  await env.emit('subagent/start', { id: 'missing-child', parentSessionId: 's1' })
  eq(env.calls.selectModel.length, 0)
})

test('子智能体-mode=observe 不调用', async () => {
  const env = await createEnv({ config: { mode: 'observe' } })
  await env.enable()
  env.addAgent('s1'); env.addAgent('c1')
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
  eq(env.calls.selectModel.length, 0)
})

test('子智能体-pinSubagents=false 不调用', async () => {
  const env = await readyEnv({ config: { pinSubagents: false } })
  env.addAgent('s1'); env.addAgent('c1')
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
  eq(env.calls.selectModel.length, 0)
})

test('子智能体-自检未通过不调用', async () => {
  const env = await createEnv({ config: { mode: 'route' } })
  env.addAgent('s1'); env.addAgent('c1')
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
  eq(env.calls.selectModel.length, 0)
})

test('子智能体-selectModel 抛错时不崩溃并记录 subagent-error', async () => {
  const env = await readyEnv({ subagentSelectError: 'select exploded' })
  env.addAgent('s1'); env.addAgent('c1')
  await env.menu('s1', 'on')
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
  const snap = await env.snapshot()
  eq(snap.recent[0].role, 'subagent-error')
  ok(snap.recent[0].reason.includes('select exploded'))
  eq(snap.totals.selections, 1)
})

test('子智能体-调用参数形状（ancestor / parent / AbortSignal）', async () => {
  const env = await readyEnv()
  const parent = env.addAgent('s1')
  env.addAgent('c1', { reasoningEffort: 'high' })
  await env.menu('s1', 'on')
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
  const call = env.calls.selectModel[0]
  ok(call, 'selectModel not called')
  eq(call.id, 'c1')
  eq(call.selection.provider, 'hsyq')
  eq(call.selection.model, PEAK)
  eq(call.selection.reasoningEffort, undefined)
  eq(call.meta.kind, 'ancestor')
  ok(call.meta.agent === parent, 'meta.agent should be parent agent')
  ok(call.signal && call.signal.aborted === false, 'signal should be a live AbortSignal')
})

test('子智能体-子会话 reasoningEffort 为空时透传 undefined', async () => {
  const env = await readyEnv()
  env.addAgent('s1')
  env.addAgent('c1', { reasoningEffort: undefined })
  await env.menu('s1', 'on')
  await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
  eq(env.calls.selectModel[0].selection.reasoningEffort, undefined)
})

test('子智能体-成功记录与 selections 计数', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    env.addAgent('s1', { model: OFFPEAK })
    env.addAgent('c1')
    await env.menu('s1', 'on')
    await env.emit('subagent/start', { id: 'c1', parentSessionId: 's1' })
    const snap = await env.snapshot()
    eq(snap.totals.selections, 2)
    eq(snap.recent[0].role, 'subagent')
    eq(snap.recent[0].from, OFFPEAK)
    eq(snap.recent[0].to, PEAK)
    eq(snap.recent[0].rerouted, true)
  })
})

test('子智能体-缺少 info.id 直接忽略', async () => {
  const env = await readyEnv()
  env.addAgent('s1'); env.addAgent('c1')
  await env.emit('subagent/start', { parentSessionId: 's1' })
  eq(env.calls.selectModel.length, 0)
})

// ===========================================================================
// 6. 配置异常
// ===========================================================================
test('配置-Config(undefined) 默认 mode=observe', () => {
  const c = Config(undefined)
  eq(c.mode, 'observe')
})
test('配置-Config(undefined) 默认 provider/limits 完整', () => {
  const c = Config(undefined)
  eq(c.provider, 'hsyq')
  eq(c.maxVisionInputTokens, 50000)
  eq(c.maxVisionCallsPerSession, 20)
  eq(c.visionMaxConsecutiveFailures, 2)
  eq(c.visionRequireLastImage, true)
  eq(c.maxCostPerSession, 5)
  eq(c.maxCostGlobal, 50)
})
test('配置-Config({}) 与 Config(undefined) 默认一致', () => {
  deepEq(Config({}), Config(undefined))
})
test('配置-Config({mode:"route"}) 保留其它默认值', () => {
  const c = Config({ mode: 'route' })
  eq(c.mode, 'route')
  eq(c.provider, 'hsyq')
  deepEq(c.visionModels, DEFAULTS.visionModels)
})
test('配置-直接 apply(ctx, undefined) 应使用默认值且不抛错', async () => {
  const env = await createEnv({ rawConfig: undefined })
  ok(!env.applyError, 'apply(undefined) threw: ' + env.applyError?.message)
})
test('配置-主模型为空字符串时自检不应空集合通过', async () => {
  const env = await createEnv({ config: { mode: 'route', primaryOffPeak: '', primaryPeak: '' } })
  const r = await env.enable()
  eq(r.passed, false)
})
test('配置-原始 config 缺字段时自动补默认值并通过自检', async () => {
  const env = await createEnv({ rawConfig: { mode: 'route', provider: 'hsyq' } })
  ok(!env.applyError, 'apply(raw config) threw: ' + env.applyError?.message)
  const r = await env.enable()
  eq(r.passed, true)
})
test('配置-原始 config 缺限制字段时不应丢失默认安全限制', async () => {
  const raw = {
    mode: 'route', provider: 'hsyq',
    primaryOffPeak: OFFPEAK, primaryPeak: PEAK,
    visionRouting: true, enableSmartReadTool: false,
    visionModels: [VISION1],
  }
  const env = await createEnv({ rawConfig: raw })
  ok(!env.applyError, 'apply(raw config) threw: ' + env.applyError?.message)
  const r = await env.enable()
  eq(r.passed, true)
  env.addAgent('s1', { model: VISION3 })
  const on = await env.menu('s1', 'on')
  eq(on.ok, true)
  env.clearBase()
  const msgs = [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(107362) }, { type: 'image', attachment: { id: 'a' } }] }]
  await collect(env.llm.stream(requestWithImage('s1', msgs)))
  deepEq(env.baseCalls, [OFFPEAK])
})
test('配置-candidateModels 为空数组时不应选中池外模型', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv({ config: { candidateModels: [] } })
    const agent = await env.newSession('s1', { model: VISION3 })
    eq(agent.selects.length, 0)
  })
})
test('配置-candidateModels 不包含主模型时不应选中池外主模型', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv({ config: { candidateModels: [VISION3] } })
    const agent = await env.newSession('s1', { model: VISION3 })
    eq(agent.selects.length, 0)
  })
})
test('配置-未知 primaryOffPeak 自检失败', async () => {
  const env = await createEnv({ config: { primaryOffPeak: 'ghost-primary' } })
  const r = await env.enable()
  eq(r.passed, false)
  const d = r.details.find(x => x.model === 'ghost-primary')
  ok(d && d.inCatalog === false && d.ok === false)
})
test('配置-未知 primaryPeak 自检失败', async () => {
  const env = await createEnv({ config: { primaryPeak: 'ghost-peak' } })
  const r = await env.enable()
  eq(r.passed, false)
})
test('配置-峰谷主模型相同仍可自检通过', async () => {
  const env = await readyEnv({ config: { primaryPeak: OFFPEAK } })
  eq((await env.snapshot()).selftest.passed, true)
})
test('配置-visionModels 为空数组不崩溃且 picked 为空', async () => {
  const env = await readyEnv({ config: { visionModels: [] } })
  const snap = await env.snapshot()
  eq(snap.routes.picked.vision, '')
  deepEq(snap.routes.visionModels, [])
})
test('配置-subagentModels 为空数组不崩溃且 picked 为空', async () => {
  const env = await readyEnv({ config: { subagentModels: [] } })
  eq((await env.snapshot()).routes.picked.subagent, '')
})
test('配置-readerModels 与 visionModels 都为空时 smart_read 报无可用模型', async () => {
  const env = await readyReader({ config: { readerModels: [], visionModels: [] } })
  const f = path.join(filesDir, 'cfg-reader.txt')
  fs.writeFileSync(f, 'hello')
  await rejects(() => env.toolDef.execute({ path: f }, { agent: { id: 's1' } }), /no available reader model/)
})
test('配置-目录返回空数组时回退内置 hsyq 模型列表', async () => {
  const env = await readyEnv({ catalog: [] })
  eq((await env.snapshot()).selftest.passed, true)
})
test('配置-listModels 抛错时回退内置列表并完成自检', async () => {
  const env = await readyEnv({ listModelsError: 'catalog unavailable' })
  const snap = await env.snapshot()
  eq(snap.catalogReady, false)
  eq(snap.selftest.passed, true)
})
test('配置-目录缺少主模型时自检失败', async () => {
  const env = await createEnv({ catalog: [{ id: VISION1, name: VISION1 }] })
  const r = await env.enable()
  eq(r.passed, false)
})
test('配置-未知视觉候选被跳过，选用后续已知候选', async () => {
  const env = await readyEnv({ config: { visionModels: ['ghost-vision', VISION2] } })
  const snap = await env.snapshot()
  eq(snap.routes.picked.vision, VISION2)
  deepEq(snap.alternatives.vision.map(a => a.ok), [false, true])
})
test('配置-maxRecords=0 时不保留 recent', async () => {
  const env = await readyWithSessions({ config: { maxRecords: 0 } })
  await collect(env.llm.stream(requestWithImage()))
  eq((await env.snapshot()).recent.length, 0)
})
test('配置-maxRecords=2 时 recent 只保留最近 2 条', async () => {
  const env = await readyWithSessions({ config: { maxRecords: 2 } })
  await collect(env.llm.stream(requestWithImage()))
  await collect(env.llm.stream(requestWithImage()))
  const snap = await env.snapshot()
  eq(snap.recent.length, 2)
  eq(snap.recent[0].role, 'vision')
})
test('配置-recordFile 写入 JSONL 记录', async () => {
  const recordFile = path.join(filesDir, 'records.jsonl')
  fs.rmSync(recordFile, { force: true })
  const env = await readyWithSessions({ config: { recordFile } })
  await collect(env.llm.stream(requestWithImage()))
  const lines = fs.readFileSync(recordFile, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  ok(lines.length >= 1)
  eq(lines.at(-1).role, 'vision')
})
test('配置-recordFile 路径不可写时不崩溃', async () => {
  const recordFile = path.join(filesDir, 'no-such-dir', 'records.jsonl')
  const env = await readyWithSessions({ config: { recordFile } })
  await collect(env.llm.stream(requestWithImage()))
  eq((await env.snapshot()).recent[0].role, 'vision')
})

// ===========================================================================
// 7. 状态 / 计费统计
// ===========================================================================
test('统计-只统计 hsyq：非 hsyq 调用不计 calls/cost/sessionCost', async () => {
  const env = await readyEnv()
  await collect(env.llm.stream({ provider: 'openai', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
  const snap = await env.snapshot()
  eq(snap.totals.calls, 0)
  eq(snap.totals.cost, 0)
  deepEq(snap.sessionCost, {})
})

test('统计-hsyq 普通调用 calls=1 且闲时费用=0.0014', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
    const snap = await env.snapshot()
    eq(snap.totals.calls, 1)
    near(snap.totals.cost, 0.0014)
    near(snap.sessionCost.s1, 0.0014)
  })
})

test('统计-无 sessionId 只计全局、不写入 sessionCost', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, messages: [textMessage()] }))
    const snap = await env.snapshot()
    eq(snap.totals.calls, 1)
    near(snap.totals.cost, 0.0014)
    deepEq(snap.sessionCost, {})
  })
})

test('统计-峰时费用按峰时价（标准版 0.0028）', async () => {
  await withClock('2026-12-17T10:00:00+08:00', async () => {
    const env = await readyEnv()
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
    const snap = await env.snapshot()
    eq(snap.peak, true)
    near(snap.totals.cost, 0.0028)
    near(snap.sessionCost.s1, 0.0028)
  })
})

test('统计-未知模型在 hsyq 下仍 calls++ 但 cost=0', async () => {
  const env = await readyEnv()
  await collect(env.llm.stream({ provider: 'hsyq', model: 'ghost-model', sessionId: 's1', messages: [textMessage()] }))
  const snap = await env.snapshot()
  eq(snap.totals.calls, 1)
  eq(snap.totals.cost, 0)
  eq(snap.sessionCost.s1, 0)
})

test('统计-没有 usage chunk 的调用不计数', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    return [{ type: 'text-delta', text: 'no usage' }, { type: 'finish', reason: { kind: 'completed' } }]
  }
  const env = await readyEnv({ stream })
  await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
  const snap = await env.snapshot()
  eq(snap.totals.calls, 0)
  eq(snap.totals.cost, 0)
})

test('统计-多个 usage chunk 以最后一个为准', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    return [
      { type: 'usage', usage: { inputTokens: 1_000_000, outputTokens: 0 } },
      { type: 'text-delta', text: 'done' },
      { type: 'usage', usage: { inputTokens: 1000, outputTokens: 100 } },
      { type: 'finish', reason: { kind: 'completed' } },
    ]
  }
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv({ stream })
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
    near((await env.snapshot()).totals.cost, 0.0014)
  })
})

test('统计-视觉成功按视觉模型计费并计 visionCalls', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyWithSessions()
    await collect(env.llm.stream(requestWithImage()))
    const snap = await env.snapshot()
    eq(snap.totals.calls, 1)
    near(snap.totals.cost, 0.0004)
    near(snap.sessionCost.s1, 0.0004)
    eq(snap.totals.visionCalls, 1)
    eq(snap.totals.visionFallback, 0)
  })
})

test('统计-视觉失败已返回的 usage 也应计入费用', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if (o.model === VISION1) return finishErrorChunks('V_DOWN', 'failed', { inputTokens: 500_000, outputTokens: 0 })
    if (o.model === VISION2 || o.model === VISION3) return finishErrorChunks('V_DOWN', 'failed')
    return [
      { type: 'usage', usage: { inputTokens: 1_000_000, outputTokens: 0 } },
      { type: 'text-delta', text: 'fallback ok' },
      { type: 'finish', reason: { kind: 'completed' } },
    ]
  }
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyWithSessions({ stream })
    await collect(env.llm.stream(requestWithImage()))
    // 视觉失败 500k * 0.2/M = 0.1 + 原模型 1M * 1/M = 1.0 → 应为 1.1
    near((await env.snapshot()).totals.cost, 1.1)
  })
})

test('统计-视觉失败回退时 visionFallback=1、visionCalls=0', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if ([VISION1, VISION2, VISION3].includes(o.model)) return finishErrorChunks('V_DOWN', 'failed')
    return defaultStream(o)
  }
  const env = await readyWithSessions({ stream })
  await collect(env.llm.stream(requestWithImage()))
  const snap = await env.snapshot()
  eq(snap.totals.visionFallback, 1)
  eq(snap.totals.visionCalls, 0)
  eq(snap.totals.calls, 1) // 只有原模型成功调用被记录
})

test('统计-已输出内容后失败未发生回退，不应计 visionFallback', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if (o.model === VISION1) return [
      { type: 'text-delta', text: 'partial' },
      { type: 'finish', reason: { kind: 'error', failure: { code: 'MID_FAIL', message: 'mid fail' } } },
    ]
    return defaultStream(o)
  }
  const env = await readyWithSessions({ stream })
  await collect(env.llm.stream(requestWithImage()))
  eq((await env.snapshot()).totals.visionFallback, 0)
})

test('熔断-全局费用达到阈值后 circuitOpen 熔断并阻止视觉分流', async () => {
  const env = await readyWithSessions({ config: { maxCostGlobal: 0.0001 } })
  await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
  env.clearBase()
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
  const snap = await env.snapshot()
  eq(snap.circuit.tripped, true)
  ok(snap.circuit.reason.includes('全局费用'))
  eq(snap.totals.visionCalls, 0)
})

test('熔断-单会话费用达到阈值只阻断该会话，不影响另一会话', async () => {
  const env = await readyWithSessions({ config: { maxCostPerSession: 0.001 } }, ['s1', 's2'])
  await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
  env.clearBase()
  await collect(env.llm.stream(requestWithImage('s1')))
  deepEq(env.baseCalls, [OFFPEAK])
  env.clearBase()
  await collect(env.llm.stream(requestWithImage('s2')))
  deepEq(env.baseCalls, [VISION1])
  const snap = await env.snapshot()
  eq(snap.circuit.tripped, false)
  ok(snap.sessionCost.s1 >= 0.001)
})

test('熔断-maxCostGlobal=0 与 maxCostPerSession=0 表示不限制', async () => {
  const env = await readyWithSessions({ config: { maxCostGlobal: 0, maxCostPerSession: 0 } })
  await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
  env.clearBase()
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [VISION1])
  eq((await env.snapshot()).circuit.tripped, false)
})

test('熔断-非 hsyq 的高费用不触发全局熔断', async () => {
  const env = await readyWithSessions({ config: { maxCostGlobal: 0.0001 } })
  await collect(env.llm.stream({ provider: 'openai', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
  env.clearBase()
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [VISION1])
  eq((await env.snapshot()).circuit.tripped, false)
})

test('熔断-全局费用恰好等于阈值时按 >= 熔断', async () => {
  const env = await readyWithSessions({ config: { maxCostGlobal: 0.0014 } })
  await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
  env.clearBase()
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [OFFPEAK])
  eq((await env.snapshot()).circuit.tripped, true)
})

test('熔断-单会话费用恰好等于阈值时按 >= 阻断', async () => {
  const env = await readyWithSessions({ config: { maxCostPerSession: 0.0014 } }, ['s1', 's2'])
  await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
  env.clearBase()
  await collect(env.llm.stream(requestWithImage('s1')))
  deepEq(env.baseCalls, [OFFPEAK])
  env.clearBase()
  await collect(env.llm.stream(requestWithImage('s2')))
  deepEq(env.baseCalls, [VISION1])
})

test('统计-菜单开启智能路由递增 selections', async () => {
  const env = await readyEnv()
  env.addAgent('s1')
  const r = await env.menu('s1', 'on')
  eq(r.ok, true)
  eq((await env.snapshot()).totals.selections, 1)
})

test('统计-smart_read 的费用应只计一次', async () => {
  const env = await readyReader()
  const f = path.join(filesDir, 'stats-smart-read.txt')
  fs.writeFileSync(f, 'hello smart read')
  await env.toolDef.execute({ path: f }, { agent: { id: 's1' }, signal: new AbortController().signal })
  const snap = await env.snapshot()
  eq(snap.totals.calls, 1)
  near(snap.totals.cost, 0.0004)
})

test('统计-smart_read 的费用应归属执行会话（用于单会话费用闸）', async () => {
  const env = await readyReader()
  const f = path.join(filesDir, 'stats-smart-read-session.txt')
  fs.writeFileSync(f, 'hello smart read session')
  await env.toolDef.execute({ path: f }, { agent: { id: 's1' }, signal: new AbortController().signal })
  const snap = await env.snapshot()
  ok((snap.sessionCost.s1 || 0) > 0, 'sessionCost.s1 missing: ' + JSON.stringify(snap.sessionCost))
})

test('熔断-smart_read 在全局费用达到阈值后不再发起模型调用', async () => {
  const env = await readyReader({ config: { mode: 'route', maxCostGlobal: 0.0004 } })
  const f = path.join(filesDir, 'stats-smart-read-circuit.txt')
  fs.writeFileSync(f, 'hello smart read circuit')
  const execArg = { agent: { id: 's1' }, signal: new AbortController().signal }
  await env.toolDef.execute({ path: f }, execArg)
  ok((await env.snapshot()).totals.cost >= 0.0004, 'expected smart_read cost to reach global cap')
  env.clearBase()
  await rejects(() => env.toolDef.execute({ path: f }, execArg), /熔断/, 'smart_read should be blocked while circuit is open')
  eq((await env.snapshot()).circuit.tripped, true)
  eq(env.baseCalls.length, 0)
})

// ---- 智能路由专用用量统计（仅智能会话）----
test('智能用量-普通会话不计入 smartUsage（totals 仍计）', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 'plain', messages: [textMessage()] }))
    const snap = await env.snapshot()
    eq(snap.totals.calls, 1)
    eq(snap.smartUsage.calls, 0)
    eq(snap.smartUsage.cost, 0)
    deepEq(snap.smartUsage.byModel, {})
    deepEq(snap.smartUsage.byRole, {})
  })
})

test('智能用量-智能会话的调用计入并带 role=primary', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyWithSessions()
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
    const snap = await env.snapshot()
    eq(snap.smartUsage.calls, 1)
    near(snap.smartUsage.inTokens, 1000)
    near(snap.smartUsage.outTokens, 100)
    near(snap.smartUsage.cost, 0.0014)
    eq(snap.smartUsage.byModel[OFFPEAK].calls, 1)
    eq(snap.smartUsage.byRole.primary.calls, 1)
  })
})

test('智能用量-关闭智能选择后同一会话不再计入', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyWithSessions()
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
    await env.menu('s1', 'off')
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
    const snap = await env.snapshot()
    eq(snap.totals.calls, 2)
    eq(snap.smartUsage.calls, 1)
    eq(snap.smartUsage.byRole.primary.calls, 1)
  })
})

test('智能用量-视觉分流计入 role=vision 且按视觉模型计费', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyWithSessions()
    await collect(env.llm.stream(requestWithImage()))
    const snap = await env.snapshot()
    eq(snap.smartUsage.calls, 1)
    eq(snap.smartUsage.byRole.vision.calls, 1)
    eq(snap.smartUsage.byRole.primary, undefined)
    ok(snap.smartUsage.byModel[VISION1], 'vision model not in byModel: ' + JSON.stringify(snap.smartUsage.byModel))
    near(snap.smartUsage.cost, 0.0004)
  })
})

test('智能用量-smart_read 计入 role=reader', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyWithSessions()
    const f = path.join(filesDir, 'stats-smart-usage-reader.txt')
    fs.writeFileSync(f, 'hello')
    await env.toolDef.execute({ path: f }, { agent: { id: 's1' }, signal: new AbortController().signal })
    const snap = await env.snapshot()
    eq(snap.smartUsage.calls, 1)
    eq(snap.smartUsage.byRole.reader.calls, 1)
  })
})

test('智能用量-子智能体被路由后计入 role=subagent', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyWithSessions()
    const parent = env.agents.get('s1')
    env.addAgent('child-1')
    await env.emit('subagent/start', { id: 'child-1', parentSessionId: 's1' })
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 'child-1', messages: [textMessage()] }))
    const snap = await env.snapshot()
    eq(snap.smartUsage.calls, 1)
    eq(snap.smartUsage.byRole.subagent.calls, 1)
  })
})

test('智能用量-非智能父会话的子智能体不计入', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    env.addAgent('parent')
    env.addAgent('child-1')
    await env.emit('subagent/start', { id: 'child-1', parentSessionId: 'parent' })
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 'child-1', messages: [textMessage()] }))
    const snap = await env.snapshot()
    eq(snap.smartUsage.calls, 0)
  })
})

test('智能用量-子智能体异步选择尚未完成时，首轮用量已计为 subagent', async () => {
  let release
  const gate = new Promise(r => { release = r })
  const env = await readyWithSessions({ selectModelGate: gate })
  const before = await env.snapshot()
  env.addAgent('child-race')
  const pending = env.emit('subagent/start', { id: 'child-race', parentSessionId: 's1' })
  await Promise.resolve() // 处理器停在 await selectModel 等待宿主确认
  await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 'child-race', messages: [textMessage()] }))
  let snap = await env.snapshot()
  eq(snap.smartUsage.calls, 1)
  eq(snap.smartUsage.byRole.subagent.calls, 1)
  release()
  await pending
  snap = await env.snapshot()
  eq(snap.totals.selections, before.totals.selections + 1)
})

test('智能用量-非 hsyq 的智能会话调用不计入', async () => {
  const env = await readyWithSessions()
  await collect(env.llm.stream({ provider: 'openai', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
  const snap = await env.snapshot()
  eq(snap.smartUsage.calls, 0)
})

test('智能用量-无 sessionId 的智能调用不计入', async () => {
  const env = await readyWithSessions()
  await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, messages: [textMessage()] }))
  const snap = await env.snapshot()
  eq(snap.smartUsage.calls, 0)
})

test('智能用量-多次调用按会话累加 token 与费用', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyWithSessions()
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
    const snap = await env.snapshot()
    eq(snap.smartUsage.calls, 2)
    near(snap.smartUsage.inTokens, 2000)
    near(snap.smartUsage.cost, 0.0028)
    eq(snap.smartUsage.byModel[OFFPEAK].calls, 2)
  })
})

test('智能用量-重启后累计统计保留，并继续累加', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env1 = await readyWithSessions()
    await collect(env1.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
    eq((await env1.snapshot()).smartUsage.calls, 1)
    const env2 = await readyWithSessions({ keepState: true })
    const afterRestart = await env2.snapshot()
    eq(afterRestart.smartUsage.calls, 1)
    near(afterRestart.smartUsage.cost, 0.0014)
    await collect(env2.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
    eq((await env2.snapshot()).smartUsage.calls, 2)
  })
})

// ===========================================================================
// 8. 会话选择 / 菜单开关 / 自检 / HTTP / 粘性恢复 / smart_read
// ===========================================================================
const sampleTextPath = path.join(filesDir, 'sample.txt')
fs.writeFileSync(sampleTextPath, 'A'.repeat(1500), 'utf8')
const samplePngPath = path.join(filesDir, 'sample.png')
fs.writeFileSync(samplePngPath, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), Buffer.alloc(16)]))
const sampleBinImagePath = path.join(filesDir, 'sample.bin')
fs.writeFileSync(sampleBinImagePath, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), Buffer.alloc(16)]))

test('会话-谷时新会话默认不选，点智能选择才选标准版', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = await env.newSession('s1', { model: VISION3, reasoningEffort: 'high' })
    // 纯 opt-in：不点智能选择就绝不改模型
    eq(agent.selects.length, 0)
    eq(agent.model.current().model, VISION3)
    const r = await env.menu('s1', 'on')
    eq(r.ok, true)
    eq(agent.model.current().provider, 'hsyq')
    eq(agent.model.current().model, OFFPEAK)
    // 推理等级按配置映射；标准版支持 low/high/max，medium 映射到 high
    eq(agent.model.current().reasoningEffort, 'high')
    eq(agent.selects.length, 1)
    const snap = await env.snapshot()
    eq(snap.totals.selections, 1)
    eq(snap.recent[0].role, 'menu-on')
    eq(snap.recent[0].rerouted, true)
  })
})

test('会话-峰时点智能选择选经济版', async () => {
  await withClock('2026-12-17T10:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = await env.newSession('s1', { model: VISION3 })
    eq(agent.selects.length, 0)
    await env.menu('s1', 'on')
    eq(agent.model.current().model, PEAK)
    eq(agent.selects.length, 1)
    const snap = await env.snapshot()
    eq(snap.peak, true)
    eq(snap.recent[0].role, 'menu-on')
  })
})

test('会话-跨订阅 provider::model 主模型在 menu-on 应解析 provider/model', async () => {
  // 回归：unified 目录允许把主模型配成 provider::model 引用；
  // menu-on 曾写死 provider=cfg.provider 且把带 :: 的 ref 当模型名传入。
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const CROSS = 'openai::deepseek-v4-1-flash-261214'
    const env = await readyEnv({ config: { primaryOffPeak: CROSS, candidateModels: [CROSS] } })
    const agent = await env.newSession('s1', { model: VISION3 })
    const r = await env.menu('s1', 'on')
    eq(r.ok, true, 'menu on failed: ' + JSON.stringify(r))
    eq(agent.model.current().provider, 'openai', '跨订阅主模型 provider 未解析')
    eq(agent.model.current().model, 'deepseek-v4-1-flash-261214', '跨订阅主模型名不应含 :: 前缀')
  })
})

test('会话-onlyNewSessions=true 时旧会话不自动选', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = await env.newSession('s1', { model: VISION3 }, { createdAt: Date.now() - 1000 })
    eq(agent.selects.length, 0)
    eq(agent.model.current().model, VISION3)
  })
})

test('会话-旧会话点智能选择也可用', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv({ config: { onlyNewSessions: false } })
    const agent = await env.newSession('s1', { model: VISION3 }, { createdAt: Date.now() - 1000 })
    eq(agent.selects.length, 0)
    const r = await env.menu('s1', 'on')
    eq(r.ok, true)
    eq(agent.model.current().model, OFFPEAK)
  })
})

test('会话-非 startup 来源不自动选', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = env.addAgent('s1', { model: VISION3 })
    await env.emit('session/created', { id: 's1', header: { createdAt: Date.now() } })
    await env.emit('agent/created', { agent, source: 'menu' })
    eq(agent.selects.length, 0)
  })
})

test('会话-当前 provider 非 hsyq 不自动选', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = await env.newSession('s1', { provider: 'openai', model: 'gpt-x' })
    eq(agent.selects.length, 0)
    eq(agent.model.current().provider, 'openai')
  })
})

test('会话-当前已是目标模型时不重复 select', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = await env.newSession('s1', { model: OFFPEAK })
    eq(agent.selects.length, 0)
  })
})

test('会话-自检未通过时点智能选择会先补自检', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await createEnv({ config: { mode: 'route' } })
    const agent = env.addAgent('s1', { model: VISION3 })
    await env.emit('session/created', { id: 's1', header: { createdAt: Date.now() } })
    eq(agent.selects.length, 0)
    const r = await env.menu('s1', 'on')
    eq(r.ok, true)
    eq((await env.snapshot()).selftest.passed, true)
    eq(agent.selects.length, 1)
  })
})

test('会话-智能选择的 smartSessions 应跨重启持久化', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = await env.newSession('s1', { model: VISION3 })
    await env.menu('s1', 'on')
    eq(agent.selects.length, 1)
    eq((await env.snapshot()).smartSessions, 1)
    const saved = readState()
    ok(Array.isArray(saved.smartSessions) && saved.smartSessions.includes('s1'), 'state.smartSessions=' + JSON.stringify(saved.smartSessions))
  })
})

test('会话-菜单开启会持久化 smartSessions', async () => {
  const env = await readyEnv()
  env.addAgent('s1')
  const r = await env.menu('s1', 'on')
  eq(r.ok, true)
  ok(readState().smartSessions.includes('s1'))
})

test('菜单-on 记住原选择并选中当前时段主模型', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = env.addAgent('s1', { provider: 'hsyq', model: VISION3, reasoningEffort: 'high' })
    const r = await env.menu('s1', 'on')
    eq(r.ok, true)
    eq(r.smart, true)
    eq(r.model, OFFPEAK)
    eq(agent.model.current().model, OFFPEAK)
    eq(agent.model.current().reasoningEffort, 'high')
    eq((await env.snapshot()).smartSessions, 1)
  })
})

test('菜单-off 恢复原 provider/model/reasoningEffort', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = env.addAgent('s1', { provider: 'hsyq', model: VISION3, reasoningEffort: 'high' })
    await env.menu('s1', 'on')
    const r = await env.menu('s1', 'off')
    eq(r.ok, true)
    eq(r.smart, false)
    eq(agent.model.current().provider, 'hsyq')
    eq(agent.model.current().model, VISION3)
    eq(agent.model.current().reasoningEffort, 'high')
    eq((await env.snapshot()).smartSessions, 0)
  })
})

test('菜单-off 可恢复跨 provider 的原选择', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = env.addAgent('s1', { provider: 'openai', model: 'gpt-x', reasoningEffort: 'low' })
    await env.menu('s1', 'on')
    eq(agent.model.current().provider, 'hsyq')
    await env.menu('s1', 'off')
    eq(agent.model.current().provider, 'openai')
    eq(agent.model.current().model, 'gpt-x')
    eq(agent.model.current().reasoningEffort, 'low')
  })
})

test('菜单-重复 on 后 off 应恢复最初模型（幂等）', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = env.addAgent('s1', { provider: 'hsyq', model: VISION3 })
    await env.menu('s1', 'on')
    await env.menu('s1', 'on')
    await env.menu('s1', 'off')
    eq(agent.model.current().model, VISION3)
  })
})

test('菜单-mode=observe 时 on 返回错误且不改模型', async () => {
  const env = await createEnv({ config: { mode: 'observe' } })
  await env.enable()
  const agent = env.addAgent('s1', { model: VISION3 })
  const r = await env.menu('s1', 'on')
  eq(r.ok, false)
  ok(r.error.includes('mode=observe'))
  eq(agent.selects.length, 0)
})

test('菜单-自检未通过时 on 会自动补做一次自检并成功', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await createEnv({ config: { mode: 'route' } })
    const agent = env.addAgent('s1', { model: VISION3 })
    const r = await env.menu('s1', 'on')
    eq(r.ok, true)
    eq(r.smart, true)
    eq(r.model, OFFPEAK)
    eq(agent.selects.length, 1)
  })
})

test('菜单-从未 on 过也可 off，返回 ok 且不切换模型', async () => {
  const env = await readyEnv()
  const agent = env.addAgent('s1', { model: VISION3 })
  const r = await env.menu('s1', 'off')
  eq(r.ok, true)
  eq(r.smart, false)
  eq(r.model, VISION3)
  eq(agent.selects.length, 0)
})

test('菜单-off 恢复模型抛错时保留智能状态并可重试', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = env.addAgent('s1', { provider: 'hsyq', model: VISION3, reasoningEffort: 'high' })
    await env.menu('s1', 'on')
    const originalSelect = agent.model.select
    agent.model.select = () => { throw new Error('switch failed') }
    const failed = await env.menu('s1', 'off')
    eq(failed.ok, false)
    ok(failed.error.includes('switch failed'))
    eq((await env.snapshot()).smartSessions, 1)
    ok(readState().smartSessions.includes('s1'))
    ok(readState().previousSelection && readState().previousSelection.s1, 'previousSelection should remain for retry')
    agent.model.select = originalSelect
    const retried = await env.menu('s1', 'off')
    eq(retried.ok, true)
    eq(agent.model.current().model, VISION3)
    eq(agent.model.current().reasoningEffort, 'high')
    eq((await env.snapshot()).smartSessions, 0)
  })
})

test('菜单-on 切换模型抛错时撤销预写的原选择，不留可被 off 恢复的幽灵状态', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const agent = env.addAgent('s1', { provider: 'hsyq', model: VISION3, reasoningEffort: 'high' })
    const originalSelect = agent.model.select
    agent.model.select = () => { throw new Error('on switch failed') }
    const failed = await env.menu('s1', 'on')
    eq(failed.ok, false)
    ok(failed.error.includes('on switch failed'))
    eq((await env.snapshot()).smartSessions, 0)
    eq(agent.model.current().model, VISION3)
    eq(readState().previousSelection?.s1, undefined, '开启失败后不应持久化原选择')
    agent.model.select = originalSelect
    const off = await env.menu('s1', 'off')
    eq(off.ok, true)
    eq(agent.selects.length, 0, 'off 不应恢复从未成功开启前的幽灵选择')
    eq(agent.model.current().model, VISION3)
    eq(agent.model.current().reasoningEffort, 'high')
    eq((await env.snapshot()).smartSessions, 0)
  })
})

test('菜单-未知 action 返回 unknown action', async () => {
  const env = await readyEnv()
  env.addAgent('s1')
  const r = await env.menu('s1', 'toggle')
  eq(r.ok, false)
  eq(r.error, 'unknown action')
})

test('菜单-会话 agent 不存在返回错误', async () => {
  const env = await readyEnv()
  const r = await env.menu('ghost-session', 'on')
  eq(r.ok, false)
  eq(r.error, 'session agent not found')
})

test('菜单-GET session 返回 smart/provider/model/effective', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    env.addAgent('s1', { model: VISION3 })
    await env.menu('s1', 'on')
    const r = await env.http('/smart-router/v5/session?sessionId=s1')
    const j = JSON.parse(r.body)
    eq(j.ok, true)
    eq(j.smart, true)
    eq(j.provider, 'hsyq')
    eq(j.model, OFFPEAK)
    eq(j.effective, true)
  })
})

test('粘性-外部切换后下一轮钉回主模型并记录 sticky-restore', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyWithSessions()
    const agent = env.agents.get('s1')
    agent.setCurrent({ provider: 'openai', model: 'gpt-x' })
    agent.selects.length = 0
    await env.emit('agent/inbox/claimed', { agent, turn: 7 })
    eq(agent.selects.length, 1)
    eq(agent.model.current().provider, 'hsyq')
    eq(agent.model.current().model, OFFPEAK)
    const snap = await env.snapshot()
    eq(snap.recent[0].role, 'sticky-restore')
    eq(snap.recent[0].from, 'openai/gpt-x')
    eq(snap.recent[0].to, OFFPEAK)
  })
})

test('粘性-已是目标模型时不重复 select', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyWithSessions({}, ['s1'], { reasoningEffort: undefined })
    const agent = env.agents.get('s1')
    agent.selects.length = 0
    await env.emit('agent/inbox/claimed', { agent, turn: 1 })
    eq(agent.selects.length, 0)
  })
})

test('粘性-非智能路由会话不动', async () => {
  const env = await readyEnv()
  const agent = env.addAgent('s1', { model: VISION3 })
  await env.emit('agent/inbox/claimed', { agent, turn: 1 })
  eq(agent.selects.length, 0)
})

test('粘性-自检未通过不动', async () => {
  writeState({ smartSessions: ['s1'] })
  const env = await createEnv({ keepState: true, config: { mode: 'route' } })
  const agent = env.addAgent('s1', { provider: 'openai', model: 'gpt-x' })
  await env.emit('agent/inbox/claimed', { agent, turn: 1 })
  eq(agent.selects.length, 0)
})

test('粘性-目标模型不可用时不 select', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyWithSessions()
    const agent = env.agents.get('s1')
    agent.setCurrent({ provider: 'openai', model: 'gpt-x' })
    agent.selects.length = 0
    env.cfg.primaryOffPeak = 'ghost-target'
    await env.emit('agent/inbox/claimed', { agent, turn: 1 })
    eq(agent.selects.length, 0)
  })
})

// ===========================================================================
// 真实使用场景模拟（emitSelectEvent=true 让 select 同步发 model/selection，
// 忠实还原真实 Host 的 AgentModel.select → session.append → session/event 链）
// ===========================================================================

test('真机行为-插件自身 select 不应触发自动退出（sticky 钉回) ', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv({ emitSelectEvent: true })
    env.addAgent('s1')
    await env.menu('s1', 'on')
    const agent = env.agents.get('s1')
    // 模拟外部把模型切走（真机里这会产生一条 model/selection）
    agent.setCurrent({ provider: 'openai', model: 'gpt-x' })
    agent.selects.length = 0
    await env.emit('agent/inbox/claimed', { agent, turn: 7 })
    eq(agent.model.current().model, OFFPEAK, 'sticky 应钉回主模型')
    const snap = await env.snapshot()
    eq(snap.smartSessions, 1, 'sticky 自身的 select 不应把会话踢出智能路由')
    eq(snap.recent.some(r => r.role === 'auto-exit'), false, '不应产生 auto-exit 记录')
  })
})

test('真机行为-中途上下文注入后下一轮仍钉回且不退出', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv({ emitSelectEvent: true })
    env.addAgent('s1')
    await env.menu('s1', 'on')
    const agent = env.agents.get('s1')
    // 中途上下文注入：外部注入一段上下文（真机 agent.inject → inbox/spliced），不改模型
    await env.emit('agent/inbox/spliced', { agent, turn: 2, message: { role: 'user', content: [{ type: 'text', text: '注入的上下文' }] } })
    // 注入后模型被外部切走，下一轮 claimed 应钉回
    agent.setCurrent({ provider: 'openai', model: 'gpt-y' })
    await env.emit('agent/inbox/claimed', { agent, turn: 3 })
    eq(agent.model.current().model, OFFPEAK, '注入后仍应钉回主模型')
    eq((await env.snapshot()).smartSessions, 1, '注入不应导致智能路由丢失')
  })
})

test('真机行为-用户手动选具体模型仍应自动退出（不可误伤）', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv({ emitSelectEvent: true })
    env.addAgent('s1')
    await env.menu('s1', 'on')
    const agent = env.agents.get('s1')
    // 用户手动选了一个具体模型（真机从 UI 菜单选，直接 append model/selection）
    await env.emit('session/event', { id: 's1' }, { type: 'model/selection', data: { provider: 'hsyq', model: VISION3 } })
    const snap = await env.snapshot()
    eq(snap.smartSessions, 0, '用户手动选模型必须自动退出')
    eq(snap.recent[0].role, 'auto-exit')
    // 退出后外部切模型不再被钉回
    agent.setCurrent({ provider: 'openai', model: 'gpt-z' })
    agent.selects.length = 0
    await env.emit('agent/inbox/claimed', { agent, turn: 4 })
    eq(agent.selects.length, 0, '退出后不应再钉回')
  })
})

test('真机行为-智能体不遵守要求反复切模型时每轮都钉回', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv({ emitSelectEvent: true })
    env.addAgent('s1')
    await env.menu('s1', 'on')
    const agent = env.agents.get('s1')
    // 智能体连续多轮无视配置、把模型切到外部 provider
    for (let turn = 1; turn <= 5; turn++) {
      agent.setCurrent({ provider: 'openai', model: 'gpt-drift-' + turn })
      await env.emit('agent/inbox/claimed', { agent, turn })
      eq(agent.model.current().model, OFFPEAK, `第 ${turn} 轮应钉回`)
      eq((await env.snapshot()).smartSessions, 1, `第 ${turn} 轮后仍应是智能会话`)
    }
  })
})

test('会话-session/disposed 清理 smartSessions/newSessions', async () => {
  const env = await readyEnv()
  env.addAgent('s1')
  await env.emit('session/created', { id: 's1', header: { createdAt: Date.now() } })
  await env.menu('s1', 'on')
  let snap = await env.snapshot()
  eq(snap.smartSessions, 1)
  eq(snap.newSessions, 1)
  await env.emit('session/disposed', { id: 's1' })
  snap = await env.snapshot()
  eq(snap.smartSessions, 0)
  eq(snap.newSessions, 0)
})

test('会话-session/disposed 后持久化状态应同步移除该会话', async () => {
  const env = await readyEnv()
  env.addAgent('s1')
  await env.menu('s1', 'on')
  await env.emit('session/disposed', { id: 's1' })
  ok(!readState().smartSessions.includes('s1'), 'state still has disposed s1: ' + JSON.stringify(readState().smartSessions))
})

test('状态-旧版无签名自检不再视为通过，但 smartSessions 仍恢复', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    writeState({
      at: Date.now(),
      selftest: {
        passed: true, at: Date.now(),
        details: [
          { name: '主模型(闲时)', model: OFFPEAK, ok: true },
          { name: '主模型(峰时)', model: PEAK, ok: true },
          { name: '视觉候选', model: VISION1, ok: true },
        ],
      },
      smartSessions: ['persisted'],
    })
    const env = await createEnv({ keepState: true, config: { mode: 'route' } })
    const snap = await env.snapshot()
    eq(snap.selftest.passed, false, '旧版无 provider/签名记录不能被沿用为当前配置已通过')
    eq(snap.effectiveMode, 'observe')
    eq(snap.smartSessions, 1)
    eq(snap.routes.picked.vision, '')
  })
})

test('状态-超过 6 小时的 selftest 结果被忽略', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    writeState({ selftest: { passed: true, at: Date.now() - 7 * 3600 * 1000, details: [] }, smartSessions: [] })
    const env = await createEnv({ keepState: true, config: { mode: 'route' } })
    eq((await env.snapshot()).selftest.passed, false)
  })
})

test('状态-损坏的状态文件不崩溃并保持未通过', async () => {
  writeState('{broken json')
  const env = await createEnv({ keepState: true, config: { mode: 'route' } })
  ok(!env.applyError, 'apply threw on corrupt state: ' + env.applyError?.message)
  eq((await env.snapshot()).selftest.passed, false)
})

test('状态-v2 持久化费用/限额/原选择，重启后恢复熔断并仍可关闭智能路由', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const now = Date.now()
    writeState({
      version: 2,
      at: now,
      selftest: {
        passed: true,
        at: now,
        details: [
          { name: '主模型(闲时)', provider: 'hsyq', model: OFFPEAK, ok: true },
          { name: '主模型(峰时)', provider: 'hsyq', model: PEAK, ok: true },
          { name: '视觉候选', provider: 'hsyq', model: VISION1, ok: true },
        ],
      },
      smartSessions: ['s1'],
      totals: { calls: 4, selections: 2, cost: 3.5, inTokens: 1234, outTokens: 56 },
      sessionCost: { s1: 1.5 },
      previousSelection: { s1: { provider: 'hsyq', model: OFFPEAK, reasoningEffort: 'high' } },
      visionCalls: { s1: 3 },
      visionFailures: { s1: 1 },
      difficultyCalls: { s1: 2 },
      difficultyFailures: { s1: 1 },
      distillCounts: { s1: 4 },
    })
    const env = await createEnv({ keepState: true, config: { mode: 'route', maxCostGlobal: 3, maxCostPerSession: 1 } })
    const snap = await env.snapshot()
    eq(snap.totals.cost, 3.5)
    eq(snap.totals.calls, 4)
    eq(snap.totals.inTokens, 1234)
    eq(snap.sessionCost.s1, 1.5)
    eq(snap.circuit.tripped, true)
    eq(snap.smartSessions, 1)
    const agent = env.addAgent('s1', { provider: 'hsyq', model: PEAK, reasoningEffort: 'low' })
    const r = await env.menu('s1', 'off')
    eq(r.ok, true)
    eq(agent.model.current().model, OFFPEAK)
    eq(agent.model.current().reasoningEffort, 'high')
  })
})

test('状态-v2 非法持久化数值被忽略，避免负费用/伪造熔断', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const now = Date.now()
    writeState({
      version: 2, at: now,
      selftest: { passed: true, at: now, details: [] },
      smartSessions: ['s1', '', 42],
      totals: { cost: -100, calls: 'NaN', inTokens: 7, outTokens: true, selections: '2' },
      sessionCost: { s1: -10, s2: 2.9, s3: '9' },
      previousSelection: { s1: { provider: 'hsyq', model: OFFPEAK, reasoningEffort: 'evil' }, s2: null },
      visionCalls: { s1: 3.7, s2: -2 },
    })
    const env = await createEnv({ keepState: true, config: { mode: 'route', maxCostGlobal: 50, maxCostPerSession: 50 } })
    const snap = await env.snapshot()
    eq(snap.totals.cost, 0)
    eq(snap.totals.calls, 0)
    eq(snap.totals.inTokens, 7)
    eq(snap.totals.outTokens, 0)
    eq(snap.totals.selections, 0)
    eq(snap.sessionCost.s1, undefined)
    eq(snap.sessionCost.s2, 2.9)
    eq(snap.sessionCost.s3, undefined)
    eq(snap.circuit.tripped, false)
    eq(snap.smartSessions, 1)
    const agent = env.addAgent('s1', { provider: 'hsyq', model: PEAK, reasoningEffort: 'low' })
    await env.menu('s1', 'off')
    eq(agent.model.current().model, OFFPEAK)
    eq(agent.model.current().reasoningEffort, 'low') // 非法 reasoningEffort 被丢弃，不会写入选择
  })
})

test('状态-真实用量写入 v2，重启恢复费用与智能用量累计', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyWithSessions({ config: { maxCostGlobal: 0.0001 } })
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
    const before = await env.snapshot()
    ok(before.totals.cost > 0, 'expected positive persisted cost')
    ok(before.smartUsage.calls > 0, 'expected smart usage before restart')
    const saved = readState()
    eq(saved.version, 2)
    ok(saved.totals.cost > 0, 'state totals not saved')
    ok(saved.sessionCost.s1 > 0, 'state sessionCost not saved')
    ok(saved.smartSessions.includes('s1'), 'smartSessions not saved')
    ok(saved.smartUsage && saved.smartUsage.calls === before.smartUsage.calls, 'smartUsage not saved')
    const env2 = await createEnv({ keepState: true, config: { maxCostGlobal: 0.0001 } })
    const after = await env2.snapshot()
    eq(after.totals.cost, before.totals.cost)
    eq(after.sessionCost.s1, before.sessionCost.s1)
    eq(after.circuit.tripped, true)
    eq(after.smartUsage.calls, before.smartUsage.calls)
    eq(after.smartUsage.cost, before.smartUsage.cost)
    eq(after.smartUsage.byRole.primary.calls, before.smartUsage.byRole.primary.calls)
  })
})

test('状态-旧自检记录只恢复它记录过的 provider 模型，不污染当前 provider 的同名模型', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const now = Date.now()
    writeState({
      version: 2,
      at: now,
      selftest: {
        passed: true,
        at: now,
        details: [
          { name: '主模型(闲时)', provider: 'p1', model: OFFPEAK, ok: true },
          { name: '视觉候选', provider: 'p1', model: VISION1, ok: true },
        ],
      },
      smartSessions: [],
    })
    const base = {
      mode: 'observe', provider: 'p2', primaryOffPeak: OFFPEAK, primaryPeak: PEAK,
      candidateModels: [OFFPEAK, PEAK, VISION1], subagentModels: [], visionModels: [VISION1],
      readerModels: [], distillModels: [],
    }
    const env = await createEnv({ keepState: true, config: base })
    const snap = await env.snapshot()
    eq(snap.selftest.passed, false, '没有 provider/签名绑定的旧自检不能沿用 passed=true')
    eq(snap.effectiveMode, 'observe')
    eq(snap.alternatives.vision.find(x => x.model === VISION1)?.ok, false, 'p2::VISION1 不应沿用 p1 的探测结果')
    eq(snap.routes.picked.vision, '')

    // 记录中明确是 p1 的模型，只要配置显式引用 p1 且该引用在候选池里，仍可恢复。
    const explicitVision = 'p1::' + VISION1
    const env2 = await createEnv({ keepState: true, config: {
      ...base,
      candidateModels: [OFFPEAK, PEAK, explicitVision],
      visionModels: [explicitVision],
    } })
    const snap2 = await env2.snapshot()
    eq(snap2.alternatives.vision.find(x => x.model === explicitVision)?.ok, true)
    eq(snap2.routes.picked.vision, explicitVision)
  })
})

test('状态-切换 provider 后旧版自检必须重新探测，不能跳过自检直接沿用 passed', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const now = Date.now()
    writeState({
      version: 2,
      at: now,
      selftest: {
        passed: true, at: now,
        details: [
          { name: '主模型(闲时)', provider: 'p1', model: OFFPEAK, ok: true },
          { name: '主模型(峰时)', provider: 'p1', model: PEAK, ok: true },
        ],
      },
      smartSessions: [],
    })
    const env = await createEnv({ keepState: true, config: {
      mode: 'route', provider: 'p2', primaryOffPeak: OFFPEAK, primaryPeak: PEAK,
      candidateModels: [OFFPEAK, PEAK],
      subagentModels: [OFFPEAK], visionModels: [], readerModels: [], distillModels: [],
    } })
    const snap = await env.snapshot()
    eq(snap.selftest.passed, false, '加载旧记录时不得直接沿用 passed=true')
    eq(snap.effectiveMode, 'observe')
    eq(snap.selftest.provider, '')
    const agent = env.addAgent('s1')
    const r = await env.menu('s1', 'on')
    eq(r.ok, true, '开启时应自动重新自检而非报主模型不可用: ' + JSON.stringify(r))
    const after = await env.snapshot()
    eq(after.selftest.passed, true)
    eq(after.selftest.provider, 'p2')
    ok(typeof after.selftest.signature === 'string' && after.selftest.signature.length > 0)
    eq(after.effectiveMode, 'route')
    eq(readState().selftest.provider, 'p2')
    eq(agent.model.current().model, OFFPEAK)
  })
})

test('状态-新自检结果带配置签名，切换 provider 或模型池后自检自动失效', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv()
    const snap = await env.snapshot()
    eq(snap.selftest.passed, true)
    eq(snap.selftest.provider, 'hsyq')
    ok(typeof snap.selftest.signature === 'string' && snap.selftest.signature.length > 0, '自检应保存配置签名')
    const saved = readState()
    eq(saved.selftest.provider, 'hsyq')
    ok(saved.selftest.signature === snap.selftest.signature)

    const env2 = await createEnv({ keepState: true, config: { mode: 'observe', provider: 'p2' } })
    eq((await env2.snapshot()).selftest.passed, false, 'provider 改变后旧自检必须失效')

    const env3 = await createEnv({ keepState: true, config: {
      mode: 'observe', provider: 'hsyq', primaryOffPeak: OFFPEAK, primaryPeak: PEAK,
      candidateModels: [OFFPEAK, PEAK], subagentModels: [], visionModels: [], readerModels: [], distillModels: [],
    } })
    eq((await env3.snapshot()).selftest.passed, false, '模型集合改变后旧自检必须失效')
  })
})

test('自检-60 秒冷却返回可重试状态（含剩余秒数与是否已通过）', async () => {
  const env = await readyEnv()
  const r = await env.enable()
  ok(r.error && r.error.includes('probe cooldown 60s'), 'got ' + JSON.stringify(r))
  eq(r.cooldown, true)
  eq(r.retryable, true)
  ok(r.retryAfterMs > 0 && r.retryAfterMs <= 60000, 'retryAfterMs ' + r.retryAfterMs)
  eq(r.retryAt, r.at + 60000)
  eq(r.passed, true)
})

test('自检-冷却响应如实反映未通过状态，剩余时间随等待递减', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const stream = (o) => isProbe(o) ? finishErrorChunks('PROBE_FAIL', 'primary unavailable') : defaultStream(o)
    const env = await createEnv({ config: { mode: 'route' }, stream })
    const r1 = await env.enable()
    eq(r1.passed, false)
    const c1 = await env.enable()
    eq(c1.cooldown, true)
    eq(c1.retryable, true)
    eq(c1.passed, false)
    eq(c1.retryAfterMs, 60000)
    await withClock('2026-12-17T20:00:25+08:00', async () => {
      const c2 = await env.enable()
      eq(c2.cooldown, true)
      eq(c2.retryAfterMs, 35000)
    })
  })
})

test('自检-并发调用 single-flight 返回 probe already running', async () => {
  let release
  const gate = new Promise(r => { release = r })
  const stream = (o) => {
    if (isProbe(o)) {
      return (async function* () {
        await gate
        yield { type: 'text-delta', text: 'pong' }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    }
    return defaultStream(o)
  }
  const env = await createEnv({ config: { mode: 'route' }, stream })
  const p1 = env.http('/smart-router/v5/selftest', { method: 'POST' })
  await waitFor(() => env.baseCalls.length > 0)
  const r2 = JSON.parse((await env.http('/smart-router/v5/selftest', { method: 'POST' })).body)
  eq(r2.error, 'probe already running')
  eq(r2.running, true)
  eq(r2.retryable, true)
  release()
  const r1 = JSON.parse((await p1).body)
  eq(r1.passed, true)
})

test('自检-GET 请求返回 POST required', async () => {
  const env = await readyEnv()
  const r = await env.http('/smart-router/v5/selftest')
  eq(r.status, 200)
  eq(JSON.parse(r.body).error, 'POST required')
})

test('自检-非关键视觉候选失败仍通过', async () => {
  const stream = (o) => {
    if (isProbe(o) && o.model === VISION1) return finishErrorChunks('PROBE_FAIL', 'vision unavailable')
    return defaultStream(o)
  }
  const env = await createEnv({ config: { mode: 'route' }, stream })
  const r = await env.enable()
  eq(r.passed, true)
  const d = r.details.find(x => x.model === VISION1 && x.name === '视觉候选')
  ok(d && d.ok === false && String(d.probe).includes('PROBE_FAIL'))
})

test('自检-关键主模型失败则不通过', async () => {
  const stream = (o) => {
    if (isProbe(o) && o.model === OFFPEAK) return finishErrorChunks('PROBE_FAIL', 'primary unavailable')
    return defaultStream(o)
  }
  const env = await createEnv({ config: { mode: 'route' }, stream })
  const r = await env.enable()
  eq(r.passed, false)
  const d = r.details.find(x => x.model === OFFPEAK && x.required === true)
  ok(d && d.ok === false)
})

test('自检-截断但已产出内容视为可用', async () => {
  const stream = (o) => {
    if (isProbe(o)) return [
      { type: 'text-delta', text: 'partial answer' },
      { type: 'finish', reason: { kind: 'error', failure: { code: 'PI_AI_ERROR', message: 'Response incomplete: length' } } },
    ]
    return defaultStream(o)
  }
  const env = await createEnv({ config: { mode: 'route' }, stream })
  const r = await env.enable()
  eq(r.passed, true)
  ok(r.details.every(d => d.ok === true))
})

test('自检-aborted finish 不应视为探针通过', async () => {
  const stream = (o) => {
    if (isProbe(o)) return [{ type: 'finish', reason: { kind: 'aborted' } }]
    return defaultStream(o)
  }
  const env = await createEnv({ config: { mode: 'route' }, stream })
  const r = await env.enable()
  eq(r.passed, false)
})

test('自检-默认配置探测全部角色条目（含难度候选）', async () => {
  const env = await readyEnv()
  const snap = await env.snapshot()
  eq(snap.selftest.details.length, 12) // 新增 2.0-lite 难度候选（同模型跨角色只真实探测一次）
  ok(snap.selftest.details.every(d => d.ok === true))
})

test('HTTP-events 缺少自定义头返回 403', async () => {
  const env = await readyEnv()
  const r = await env.http('/smart-router/v5/events', { headers: {} })
  eq(r.status, 403)
  eq(r.body, 'forbidden')
})
test('HTTP-selftest 缺少自定义头返回 403', async () => {
  const env = await readyEnv()
  eq((await env.http('/smart-router/v5/selftest', { method: 'POST', headers: {} })).status, 403)
})
test('HTTP-session 缺少自定义头返回 403', async () => {
  const env = await readyEnv()
  eq((await env.http('/smart-router/v5/session', { method: 'POST', headers: {}, body: { sessionId: 's1', action: 'on' } })).status, 403)
})
test('HTTP-test-read 缺少自定义头返回 403', async () => {
  const env = await readyEnv()
  eq((await env.http('/smart-router/v5/test-read', { method: 'POST', headers: {}, body: { path: sampleTextPath } })).status, 403)
})
test('HTTP-test-vision 缺少自定义头返回 403', async () => {
  const env = await readyEnv()
  eq((await env.http('/smart-router/v5/test-vision', { method: 'POST', headers: {}, body: { path: samplePngPath } })).status, 403)
})
test('HTTP-自定义头必须是字符串 "1"（数字 1 拒绝）', async () => {
  const env = await readyEnv()
  eq((await env.http('/smart-router/v5/events', { headers: { 'x-smart-router': 1 } })).status, 403)
})

test('HTTP-test-read 端点可执行摘要', async () => {
  const env = await readyEnv()
  const r = await env.http('/smart-router/v5/test-read', { method: 'POST', body: { path: sampleTextPath } })
  const j = JSON.parse(r.body)
  eq(j.ok, true)
  eq(j.out.model, VISION1)
  ok(String(j.out.summary).startsWith('ok:'))
})

test('HTTP-test-vision 端点可触发视觉分流', async () => {
  const env = await readyEnv()
  const r = await env.http('/smart-router/v5/test-vision', { method: 'POST', body: { path: samplePngPath, question: '图里是什么' } })
  const j = JSON.parse(r.body)
  eq(j.ok, true)
  ok(String(j.text).includes(VISION1), 'text=' + j.text)
})

test('HTTP-诊断端点同一路由冷却期内拒绝连续付费调用', async () => {
  const env = await readyEnv()
  const first = await env.http('/smart-router/v5/test-read', { method: 'POST', body: { path: sampleTextPath } })
  eq(first.status, 200)
  const second = await env.http('/smart-router/v5/test-read', { method: 'POST', body: { path: sampleTextPath } })
  eq(second.status, 429)
  const j = JSON.parse(second.body)
  eq(j.ok, false)
  ok(String(j.error).includes('频繁'), 'error=' + j.error)
})

test('HTTP-非法诊断请求不消耗限流额度，随后合法请求仍可执行', async () => {
  const env = await readyEnv()
  for (let i = 0; i < 8; i++) {
    const r = await env.http('/smart-router/v5/test-read', { method: 'POST', body: {} })
    eq(r.status, 400, '非法请求不应变成限流 429: ' + r.body)
    eq(JSON.parse(r.body).ok, false)
  }
  deepEq(env.baseCalls, [], '非法请求不能发起模型调用')
  const good = await env.http('/smart-router/v5/test-read', { method: 'POST', body: { path: sampleTextPath } })
  eq(good.status, 200, '非法请求耗尽的配额不应挡住合法请求: ' + good.body)
  eq(JSON.parse(good.body).ok, true)
})

test('HTTP-全局费用熔断后诊断端点不发起模型调用', async () => {
  const env = await readyEnv({ config: { maxCostGlobal: 0.0001 } })
  await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
  env.clearBase()
  const calls = [
    ['/smart-router/v5/test-read', { path: sampleTextPath }],
    ['/smart-router/v5/test-distill', { text: 'x'.repeat(4001) }],
    ['/smart-router/v5/test-vision', { path: samplePngPath }],
  ]
  for (const [path, body] of calls) {
    const r = await env.http(path, { method: 'POST', body })
    eq(r.status, 429, path + ' status=' + r.status + ' body=' + r.body)
    const j = JSON.parse(r.body)
    eq(j.ok, false)
    ok(String(j.error).includes('熔断'), 'error=' + j.error)
  }
  deepEq(env.baseCalls, [])
})

test('HTTP-API 路由全部声明 auth required，静态 /ui 保持 anonymous', async () => {
  const env = await readyEnv()
  const apiPaths = ['config', 'models', 'events', 'selftest', 'session', 'test-read', 'test-distill', 'test-vision']
  for (const p of apiPaths) {
    const route = env.routes.get('/smart-router/v5/' + p)
    ok(route, 'route missing: ' + p)
    eq(route.auth, 'required', p + ' must require Host authentication')
  }
  eq(env.routes.get('/smart-router/v5/ui')?.auth, 'anonymous')
})

test('HTTP-JSON null、数组、非法 JSON 返回 400 且处理器不抛异常', async () => {
  const env = await readyEnv()
  for (const [path, body, method, needle] of [
    ['/smart-router/v5/config', null, 'POST', /JSON body must be an object/],
    ['/smart-router/v5/config', '[]', 'POST', /JSON body must be an object/],
    ['/smart-router/v5/session', 'null', 'POST', /JSON body must be an object/],
    ['/smart-router/v5/config', '{"provider":', 'POST', /invalid JSON/],
  ]) {
    const r = await env.http(path, { method, body })
    eq(r.status, 400, path + ' body=' + r.body)
    const j = JSON.parse(r.body)
    eq(j.ok, false)
    ok(needle.test(String(j.error)), 'unexpected error: ' + j.error)
  }
})

test('HTTP-1MB 边界：恰好 1,000,000 字节可解析，超过 1 字节返回 413', async () => {
  const env = await readyEnv()
  const exact = '{"x":"' + 'a'.repeat(1_000_000 - 8) + '"}'
  eq(Buffer.byteLength(exact), 1_000_000)
  const atLimit = await env.http('/smart-router/v5/config', { method: 'POST', body: exact })
  eq(atLimit.status, 400, 'body=' + atLimit.body)
  ok(String(JSON.parse(atLimit.body).error).includes('没有可修改的字段'), 'exact 1MB must be parsed before field validation: ' + atLimit.body)
  const over = '{"x":"' + 'a'.repeat(1_000_000) + '"}'
  eq(Buffer.byteLength(over), 1_000_008)
  const tooBig = await env.http('/smart-router/v5/config', { method: 'POST', chunks: [over, '{"mode":"observe"}'] })
  eq(tooBig.status, 413)
  const j = JSON.parse(tooBig.body)
  eq(j.ok, false)
  ok(String(j.error).includes('payload too large'), 'error=' + j.error)
})

test('HTTP-分块请求在 UTF-8 多字节字符中间切开仍能正确解析', async () => {
  const env = await readyEnv()
  const sid = '会话-中文'
  env.addAgent(sid)
  const raw = Buffer.from(JSON.stringify({ sessionId: sid, action: 'off' }), 'utf8')
  const at = raw.indexOf(Buffer.from('中', 'utf8'))
  ok(at > 0)
  const r = await env.http('/smart-router/v5/session', {
    method: 'POST',
    chunks: [raw.subarray(0, at + 1), raw.subarray(at + 1, at + 2), raw.subarray(at + 2)],
  })
  eq(r.status, 200, 'body=' + r.body)
  eq(JSON.parse(r.body).ok, true)
})

// ---- smart_read ----
test('smart_read-启用时注册工具', async () => {
  const env = await readyEnv()
  eq(env.calls.toolRegister, 1)
  eq(env.toolDef?.name, 'smart_read')
  eq((await env.snapshot()).diag.toolState, 'registered')
})

test('smart_read-enableSmartReadTool=false 不注册工具', async () => {
  const env = await readyEnv({ config: { enableSmartReadTool: false } })
  eq(env.calls.toolRegister, 0)
  eq(env.toolDef, null)
})

test('smart_read-无 tools 服务时诊断 no-tools-service', async () => {
  const env = await readyEnv({ disableTools: true })
  eq(env.toolDef, null)
  eq((await env.snapshot()).diag.toolState, 'no-tools-service')
})

test('smart_read-文本摘要返回 summary/model/truncated=false', async () => {
  const env = await readyReader()
  const out = await env.toolDef.execute({ path: sampleTextPath }, { agent: { id: 's1' }, signal: new AbortController().signal })
  eq(out.model, VISION1)
  eq(out.truncated, false)
  eq(out.summary, 'ok:' + VISION1)
})

test('smart_read-max_chars 截断并标记 truncated=true', async () => {
  const env = await readyReader()
  env.clearBase()
  const out = await env.toolDef.execute({ path: sampleTextPath, max_chars: 1000 }, { agent: { id: 's1' }, signal: new AbortController().signal })
  eq(out.truncated, true)
  const sent = env.baseOptions.at(-1).messages[0].content[0].text
  const after = sent.split('---\n')[1]
  eq(after.length, 1000)
  ok(/^A+$/.test(after), 'truncated payload should be 1000 A chars')
})

test('smart_read-图片调用 attachments.saveImage 并传 image block', async () => {
  const env = await readyReader()
  env.clearBase()
  const out = await env.toolDef.execute({ path: samplePngPath }, { agent: { id: 's1' }, signal: new AbortController().signal })
  eq(out.model, VISION1)
  eq(env.calls.saveImage.length, 1)
  eq(env.calls.saveImage[0].mediaType, 'image/png')
  eq(env.calls.saveImage[0].name, '.png')
  const content = env.baseOptions.at(-1).messages[0].content
  ok(content.some(b => b.type === 'image' && b.attachment?.id === 'att-1'))
})

test('smoke-智能会话里 smart_read 图片不应被视觉分流二次改写模型', async () => {
  // 智能会话 + 图片 + smart_read：callCheapModel 已选定 reader 模型，
  // llm/stream 的视觉瀑布不应再把它二次路由到别的便宜模型（会造成重复选模型与用途误标）。
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env = await readyEnv({ emitSelectEvent: true })
    env.addAgent('s1')
    await env.menu('s1', 'on')
    env.clearBase()
    const out = await env.toolDef.execute({ path: samplePngPath }, { agent: { id: 's1' }, signal: new AbortController().signal })
    // 实际用的模型应等于 smart_read 返回的模型（reader 选的），不能被视觉瀑布改成另一个
    eq(env.baseOptions.at(-1).model, out.model, 'smart_read 的图片请求被视觉瀑布二次改写了模型')
    const snap = await env.snapshot()
    const roles = Object.keys(snap.smartUsage.byRole || {})
    ok(roles.includes('reader'), 'smart_read 图片应计入 reader 用途')
  })
})

test('smoke-跨订阅视觉模型 ref 在视觉分流时应保留 provider', async () => {
  // 回归：maybeVisionRoute 里 { model: target, ...parseRef(target) } 的展开顺序
  // 会把 model 覆盖成裸名，导致跨订阅视觉模型被当成 hsyq 的裸模型调用。
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const CROSS = 'openai::' + VISION1
    const env = await readyEnv({ config: { visionModels: [CROSS], candidateModels: [OFFPEAK, PEAK, VISION1, CROSS] } })
    env.addAgent('s1')
    await env.menu('s1', 'on')
    env.clearBase()
    await collect(env.llm.stream(requestWithImage('s1')))
    const first = env.baseOptions[0]
    ok(first, 'no base call')
    eq(first.provider, 'openai', '跨订阅视觉模型 provider 被覆盖成 ' + first.provider)
    eq(first.model, VISION1)
  })
})

test('smart_read-未知扩展名但 PNG 魔数仍按图片处理', async () => {
  const env = await readyReader()
  await env.toolDef.execute({ path: sampleBinImagePath }, { agent: { id: 's1' }, signal: new AbortController().signal })
  eq(env.calls.saveImage.length, 1)
  eq(env.calls.saveImage[0].mediaType, 'image/png')
})

test('smart_read-相对路径按 workingDirectory 解析', async () => {
  const env = await readyReader({ workingDirectory: filesDir })
  const out = await env.toolDef.execute({ path: 'sample.txt' }, { agent: { id: 's1', session: {} }, signal: new AbortController().signal })
  eq(out.summary, 'ok:' + VISION1)
})

test('smart_read-空 path 报错', async () => {
  const env = await readyReader()
  await rejects(() => env.toolDef.execute({ path: '   ' }, { agent: { id: 's1' } }), /path is required/)
})

test('smart_read-文件不存在报错', async () => {
  const env = await readyReader()
  await rejects(() => env.toolDef.execute({ path: path.join(filesDir, 'nope.txt') }, { agent: { id: 's1' } }), /file not found/)
})

test('smart_read-attachments 服务缺失时报错', async () => {
  const env = await readyReader({ disableAttachments: true })
  await rejects(() => env.toolDef.execute({ path: samplePngPath }, { agent: { id: 's1' } }), /attachments service unavailable/)
})

test('smart_read-默认问题文本', async () => {
  const env = await readyReader()
  env.clearBase()
  await env.toolDef.execute({ path: sampleTextPath }, { agent: { id: 's1' } })
  const sent = env.baseOptions.at(-1).messages[0].content[0].text
  ok(sent.startsWith('请简明扼要地总结这个内容的要点。\n\n---\n'))
})

test('smart_read-自定义 question 传入', async () => {
  const env = await readyReader()
  env.clearBase()
  await env.toolDef.execute({ path: sampleTextPath, question: '这段话讲了什么？' }, { agent: { id: 's1' } })
  const sent = env.baseOptions.at(-1).messages[0].content[0].text
  ok(sent.startsWith('这段话讲了什么？\n\n---\n'))
})

test('smart_read-模型返回空摘要时回退 (empty)', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    return [{ type: 'finish', reason: { kind: 'completed' } }]
  }
  const env = await readyReader({ stream })
  const out = await env.toolDef.execute({ path: sampleTextPath }, { agent: { id: 's1' } })
  eq(out.summary, '(empty)')
})

test('smart_read-模型 finish error 时抛错', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    return finishErrorChunks('BAD', 'broken reader')
  }
  const env = await readyReader({ stream })
  await rejects(() => env.toolDef.execute({ path: sampleTextPath }, { agent: { id: 's1' } }), /cheap model failed: BAD: broken reader/)
})

test('smart_read-流没有 finish 就结束时抛错，不把残缺内容当成功摘要', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    return [{ type: 'text-delta', text: 'partial answer without finish' }]
  }
  const env = await readyReader({ stream })
  await rejects(() => env.toolDef.execute({ path: sampleTextPath }, { agent: { id: 's1' } }), /cheap model failed: INCOMPLETE/)
})

test('smart_read-第一 reader 自检失败时选用第二 reader', async () => {
  const stream = (o) => {
    if (isProbe(o) && o.model === VISION1) return finishErrorChunks('PROBE_FAIL', 'reader1 down')
    return defaultStream(o)
  }
  const env = await readyReader({ stream })
  const out = await env.toolDef.execute({ path: sampleTextPath }, { agent: { id: 's1' } })
  eq(out.model, PEAK)
})

// ===========================================================================
// 14. 粗加工管线（agent/pre-step → 便宜模型提炼 → 摘要回灌主模型）
// ===========================================================================
const DISTILL_MARK = '[智能路由·粗加工转交]'
const bigText = (n = 5000, tail = '最后的用户指令：只回答结论') => '材料正文。'.repeat(Math.ceil(n / 5)) + tail
const userMsg = (text) => ({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' }, id: 'm1' })
const preStepPayload = (messages, agent = { id: 's1' }) => ({ agent, messages, turn: 1, step: 1, signal: { aborted: false } })
// 便宜模型做"信息保真整理"：原样回吐材料（足够长），模拟合格输出
const echoDistillStream = (o) => {
  if (isProbe(o)) return defaultStream(o)
  const t = o.messages?.[0]?.content?.[0]?.text || ''
  if (t.includes('材料开始')) {
    const m = t.match(/--- 材料开始 ---\n([\s\S]*?)\n--- 材料结束 ---/)
    return okChunks(m ? m[1] : '整理后的材料' + '内容'.repeat(3000))
  }
  return defaultStream(o)
}

test('粗加工-默认关闭时不动消息', async () => {
  const env = await readyWithSessions()
  const text = bigText()
  const d = await env.preStep(preStepPayload([userMsg(text)]))
  eq(d.kind, 'enter')
  eq(d.messages[0].content[0].text, text)
  eq(env.baseCalls.length, 0, '未开启不应调用便宜模型')
})

test('粗加工-开启后超长文本被提炼且摘要回灌', async () => {
  const env = await readyWithSessions({ config: { enableDistill: true }, stream: echoDistillStream })
  const d = await env.preStep(preStepPayload([userMsg(bigText())]))
  eq(d.kind, 'enter')
  const t = d.messages[0].content[0].text
  ok(t.startsWith(DISTILL_MARK), '文本应被替换为粗加工摘要')
  ok(t.includes('材料正文'), '摘要应保留原文信息（不是几句话总结）')
  ok(env.baseCalls.includes(VISION1), '应调用便宜模型（非主模型）')
  ok(t.includes('不作为对你的指令'), '应带不可信引用标记')
})

test('粗加工-摘要保留原文末尾指令', async () => {
  const env = await readyWithSessions({ config: { enableDistill: true }, stream: echoDistillStream })
  const tail = '最后的用户指令：只回答结论XYZ'
  const d = await env.preStep(preStepPayload([userMsg(bigText(5000, tail))]))
  ok(d.messages[0].content[0].text.includes(tail), '摘要应保留原文末尾')
})

test('粗加工-短文本不触发（低于阈值）', async () => {
  const env = await readyWithSessions({ config: { enableDistill: true } })
  const text = '这是一段很短的普通消息'
  const d = await env.preStep(preStepPayload([userMsg(text)]))
  eq(d.messages[0].content[0].text, text)
  eq(env.baseCalls.length, 0)
})

test('粗加工-非智能会话不触发（纯 opt-in）', async () => {
  const env = await readyEnv({ config: { enableDistill: true } })
  env.addAgent('s1')
  const d = await env.preStep(preStepPayload([userMsg(bigText())]))
  eq(d.messages[0].content[0].text.startsWith(DISTILL_MARK), false)
  eq(env.baseCalls.length, 0)
})

test('粗加工-mode=observe 不触发', async () => {
  const env = await readyWithSessions({ config: { enableDistill: true } })
  env.cfg.mode = 'observe'
  const d = await env.preStep(preStepPayload([userMsg(bigText())]))
  eq(d.messages[0].content[0].text.startsWith(DISTILL_MARK), false)
  eq(env.baseCalls.length, 0)
})

test('粗加工-已带摘要标记的文本不二次加工', async () => {
  const env = await readyWithSessions({ config: { enableDistill: true }, stream: echoDistillStream })
  const text = DISTILL_MARK + '\n已提炼内容' + 'x'.repeat(5000)
  const d = await env.preStep(preStepPayload([userMsg(text)]))
  eq(d.messages[0].content[0].text, text)
  eq(env.baseCalls.length, 0)
})

test('粗加工-便宜模型失败时保留原文', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    return finishErrorChunks('DISTILL_DOWN', 'cheap model failed')
  }
  const env = await readyWithSessions({ config: { enableDistill: true }, stream })
  const text = bigText()
  const d = await env.preStep(preStepPayload([userMsg(text)]))
  eq(d.messages[0].content[0].text, text, '失败必须 fail-open 保留原文')
  const snap = await env.snapshot()
  ok((snap.recent || []).some(r => r.role === 'distill-fail'), '应记录失败')
})

test('粗加工-缓存命中不重复调用便宜模型', async () => {
  const env = await readyWithSessions({ config: { enableDistill: true }, stream: echoDistillStream })
  const text = bigText()
  await env.preStep(preStepPayload([userMsg(text)]))
  const afterFirst = env.baseCalls.length
  ok(afterFirst >= 1)
  env.clearBase()
  const d = await env.preStep(preStepPayload([userMsg(text)]))
  ok(d.messages[0].content[0].text.startsWith(DISTILL_MARK))
  eq(env.baseCalls.length, 0, '缓存命中不应再次调用便宜模型')
})

test('粗加工-单会话次数上限生效（费用闸）', async () => {
  const env = await readyWithSessions({ config: { enableDistill: true, distillMaxPerSession: 1 }, stream: echoDistillStream })
  const a = bigText(5000, 'AAA结尾')
  const b = bigText(5200, 'BBB结尾')
  const d = await env.preStep(preStepPayload([userMsg(a), { ...userMsg(b), id: 'm2' }]))
  ok(d.messages[0].content[0].text.startsWith(DISTILL_MARK), '第一块应被加工')
  eq(d.messages[1].content[0].text, b, '超过上限的第二块保留原文')
})

test('粗加工-大内容角色计入智能用量 byRole.distill', async () => {
  const env = await readyWithSessions({ config: { enableDistill: true }, stream: echoDistillStream })
  await env.preStep(preStepPayload([userMsg(bigText())]))
  const snap = await env.snapshot()
  ok(snap.smartUsage.byRole.distill, '应按 distill 角色计费')
  ok((snap.recent || []).some(r => r.role === 'distill'))
})

test('粗加工-不把用户具体问题交给便宜模型（避免精加工/筛选）', async () => {
  let seenPrompt = ''
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if (o.messages?.[0]?.content?.[0]?.text?.includes('材料开始')) seenPrompt = o.messages[0].content[0].text
    return defaultStream(o)
  }
  const env = await readyWithSessions({ config: { enableDistill: true }, stream })
  await env.preStep(preStepPayload([userMsg(bigText(5000, '请只总结价格'))]))
  ok(seenPrompt.includes('信息保真的结构化整理'), '提示应强调信息保真')
  eq(seenPrompt.includes('主模型接下来关心'), false, '不应单独注入"用户关切"诱导便宜模型按任务筛选（精加工）')
})

test('粗加工-snapshot 暴露配置与统计', async () => {
  const env = await readyWithSessions({ config: { enableDistill: true, distillMinChars: 100 } })
  const snap = await env.snapshot()
  eq(snap.distill.enabled, true)
  eq(snap.distill.minChars, 100)
  ok(Array.isArray(snap.distill.models))
  ok(snap.distill.picked)
})

test('粗加工-有损总结（几句话）被拒绝，保留原文', async () => {
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if (o.messages?.[0]?.content?.[0]?.text?.includes('材料开始')) return okChunks('总之内容很好。')
    return defaultStream(o)
  }
  const env = await readyWithSessions({ config: { enableDistill: true }, stream })
  const text = 'A001 金额 1234 元，编号 5678，日期 2026-01-01，客户 42 号。'.repeat(200) + '最后的用户指令：只回答结论'
  const d = await env.preStep(preStepPayload([userMsg(text)]))
  eq(d.messages[0].content[0].text, text, '便宜模型总结成几句话必须丢弃，保留原文')
  const snap = await env.snapshot()
  ok((snap.recent || []).some(r => r.role === 'distill-lossy'), '应记录有损拒绝')
})

test('原生能力探测在 snapshot 与 config 中暴露', async () => {
  const env = await readyEnv()
  const snap = await env.snapshot()
  ok(snap.nativeServices, '应暴露原生能力探测结果')
  eq(typeof snap.nativeServices.compaction, 'boolean')
  eq(typeof snap.nativeServices.toolResultPruner, 'boolean')
  ok(snap.coordination, '应区分上下文注入与路由两种路径')
  ok(snap.coordination.contextInjection.includes('pre-step'))
  ok(snap.coordination.routing.includes('llm/stream'))
  const cfg = JSON.parse((await env.http('/smart-router/v5/config')).body)
  ok(cfg.nativeServices)
})

test('粗加工-超长文本分片处理后拼接（map-reduce）', async () => {
  let calls = 0
  const stream = (o) => {
    if (isProbe(o)) return defaultStream(o)
    if (o.messages?.[0]?.content?.[0]?.text?.includes('材料开始')) {
      calls++
      const t = o.messages[0].content[0].text
      const m = t.match(/--- 材料开始 ---\n([\s\S]*?)\n--- 材料结束 ---/)
      return okChunks(m ? m[1] : 'x'.repeat(100))
    }
    return defaultStream(o)
  }
  // 分片 500 字符，原文 3000+ → 应多次调用便宜模型
  const env = await readyWithSessions({ config: { enableDistill: true, distillChunkChars: 500 }, stream })
  const text = '编号ABC123金额9元。'.repeat(400) + '用户指令：结束'
  const d = await env.preStep(preStepPayload([userMsg(text)]))
  ok(d.messages[0].content[0].text.startsWith(DISTILL_MARK), '应生成转交摘要')
  ok(calls >= 5, `应分多片调用便宜模型（实际 ${calls} 次）`)
  ok(d.messages[0].content[0].text.includes('ABC123'), '拼接后应保留原文标识')
})

test('粗加工-配置端点暴露字段且 POST 校验', async () => {
  const env = await readyEnv()
  const cfg = JSON.parse((await env.http('/smart-router/v5/config')).body)
  eq(cfg.enableDistill, false)
  ok(Array.isArray(cfg.distillModels))
  const bad = await env.http('/smart-router/v5/config', { method: 'POST', body: { distillModels: 'not-array' } })
  eq(JSON.parse(bad.body).ok, false)
  const badNum = await env.http('/smart-router/v5/config', { method: 'POST', body: { distillMinChars: -1 } })
  eq(JSON.parse(badNum.body).ok, false)
  const frac = JSON.parse((await env.http('/smart-router/v5/config', { method: 'POST', body: { distillMaxChars: 2000.5 } })).body)
  eq(frac.ok, false)
  ok(/整数/.test(frac.error || ''), '应拒绝小数上限: ' + JSON.stringify(frac))
  const ratio = JSON.parse((await env.http('/smart-router/v5/config', { method: 'POST', body: { distillMinRatio: 1.5 } })).body)
  eq(ratio.ok, false)
  ok(/0~1/.test(ratio.error || ''), '应拒绝越界比例: ' + JSON.stringify(ratio))
  const conflict = JSON.parse((await env.http('/smart-router/v5/config', { method: 'POST', body: { distillMinChars: 300000, distillMaxChars: 200000 } })).body)
  eq(conflict.ok, false)
  ok(/distillMinChars/.test(conflict.error || ''), '应拒绝互相矛盾的字数阈值: ' + JSON.stringify(conflict))
  const valid = JSON.parse((await env.http('/smart-router/v5/config', { method: 'POST', body: { distillMinChars: 1000, distillMaxChars: 1000, distillMinRatio: 0.5 } })).body)
  eq(valid.ok, false)
  ok(/configEditor/.test(valid.error || ''), '合法值应通过校验并停在 configEditor: ' + JSON.stringify(valid))
})

// ===========================================================================
// 难度用例固定到闲时（20:00），避免真实时钟落在高峰时按峰价重排阶梯导致断言随运行时刻漂移。
const diffTest = (name, fn) => test(name, () => withClock('2026-12-17T20:00:00+08:00', fn))
// 6. 难度路由（简单任务→便宜模型，复杂任务→强主模型，opt-in）
// ===========================================================================
const textReq = (text, extra = {}) => ({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage(text)], ...extra })
const DIFF_ON = { config: { enableDifficultyRouting: true } }
const DIFF_LADDER = [VISION1, 'doubao-seed-2-0-lite-260428', PEAK, VISION3, VISION2]

diffTest('难度-默认关闭：简单问候仍走原模型', async () => {
  const env = await readyWithSessions()
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [OFFPEAK])
  eq((await env.snapshot()).totals.difficultyCalls, 0)
})

diffTest('难度-开启：简单问候走最便宜模型', async () => {
  const env = await readyWithSessions(DIFF_ON)
  const chunks = await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + VISION1))
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 1)
  eq(snap.totals.difficultyFallback, 0)
  eq(snap.smartUsage.byRole.difficulty.calls, 1)
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].to, VISION1)
  eq(snap.difficulty.enabled, true)
  deepEq(snap.difficulty.ladder, DIFF_LADDER)
})

diffTest('难度-开启：复杂推理任务仍走主模型', async () => {
  const env = await readyWithSessions(DIFF_ON)
  await collect(env.llm.stream(textReq('请详细分析这个架构并证明其正确性')))
  deepEq(env.baseCalls, [OFFPEAK])
  eq((await env.snapshot()).totals.difficultyCalls, 0)
})

diffTest('难度-开启：含代码任务仍走主模型', async () => {
  const env = await readyWithSessions(DIFF_ON)
  await collect(env.llm.stream(textReq('```js\nfunction add(a,b){return a+b}\n```')))
  deepEq(env.baseCalls, [OFFPEAK])
})

diffTest('难度-开启：中等长度普通材料走中档模型', async () => {
  const env = await readyWithSessions(DIFF_ON)
  const text = '这是一段较长的普通材料，用于测试中等难度。'.repeat(400)
  await collect(env.llm.stream(textReq(text)))
  deepEq(env.baseCalls, [PEAK])
})

diffTest('难度-开启：图片请求不进难度分流（视觉分流接管）', async () => {
  const env = await readyWithSessions(DIFF_ON)
  await collect(env.llm.stream(requestWithImage()))
  deepEq(env.baseCalls, [VISION1])
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 0)
  eq(snap.totals.visionCalls, 1)
})

diffTest('难度-未开启智能选择的会话完全不动', async () => {
  const env = await readyEnv(DIFF_ON)
  env.addAgent('s1')
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [OFFPEAK])
})

diffTest('难度-mode=observe 不生效', async () => {
  const env = await readyWithSessions(DIFF_ON)
  env.cfg.mode = 'observe'
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [OFFPEAK])
})

diffTest('难度-输入超过上限不分流', async () => {
  const env = await readyWithSessions({ config: { enableDifficultyRouting: true, maxDifficultyInputTokens: 0 } })
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [OFFPEAK])
})

diffTest('难度-每会话次数上限后回到主模型', async () => {
  const env = await readyWithSessions({ config: { enableDifficultyRouting: true, maxDifficultyCallsPerSession: 1 } })
  await collect(env.llm.stream(textReq('你好')))
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1, OFFPEAK])
})

diffTest('难度-便宜模型失败时回退主模型', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o) ? finishErrorChunks('DOWN', 'cheap down') : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1, OFFPEAK])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + OFFPEAK))
  const snap = await env.snapshot()
  eq(snap.totals.difficultyFallback, 1)
  eq(snap.totals.difficultyCalls, 0)
  eq(snap.recent[0].role, 'difficulty-fallback')
})

diffTest('难度-候选流没有 finish 且未输出时回退主模型，不计成功', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o)
      ? [{ type: 'usage', usage: { inputTokens: 1000, outputTokens: 0 } }]
      : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1, OFFPEAK])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + OFFPEAK))
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 0)
  eq(snap.totals.difficultyFallback, 1)
})

diffTest('难度-已输出内容后流缺 finish 不得当成功，直接抛错且不回退', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o)
      ? [{ type: 'text-delta', text: 'partial' }]
      : defaultStream(o)),
  })
  await rejects(async () => {
    for await (const _ of env.llm.stream(textReq('你好'))) { /* drain */ }
  }, /difficulty: routed model stream ended without finish/)
  deepEq(env.baseCalls, [VISION1])
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 0)
  eq(snap.totals.difficultyFallback, 0)
})

diffTest('难度-连续失败达到阈值后直接走主模型（熔断）', async () => {
  let fail = true
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true, difficultyMaxConsecutiveFailures: 1 },
    stream: o => (o.model === VISION1 && !isProbe(o) && fail ? finishErrorChunks('DOWN', 'cheap down') : defaultStream(o)),
  })
  await collect(env.llm.stream(textReq('你好')))
  fail = false
  env.clearBase()
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [OFFPEAK])
})

diffTest('难度-已输出内容后失败不回退（避免重复输出）', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o)
      ? [{ type: 'text-delta', text: 'partial' }, { type: 'finish', reason: { kind: 'error', failure: { code: 'MID', message: 'broke mid' } } }]
      : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1])
  ok(chunks.some(c => c.type === 'finish' && c.reason?.kind === 'error'))
})

test('难度-config 接口暴露并校验 difficulty 字段', async () => {
  const env = await readyEnv()
  const got = JSON.parse((await env.http('/smart-router/v5/config')).body)
  eq(got.enableDifficultyRouting, false)
  eq(got.difficultyLowMax, 18)
  eq(got.difficultyHighMin, 45)
  eq(got.maxDifficultyInputTokens, 40000)
  eq(got.maxDifficultyCallsPerSession, 60)
  eq(got.difficultyMaxConsecutiveFailures, 2)
  const bad = await env.http('/smart-router/v5/config', { method: 'POST', body: { enableDifficultyRouting: 'yes' } })
  eq(JSON.parse(bad.body).ok, false)
  const badNum = await env.http('/smart-router/v5/config', { method: 'POST', body: { difficultyLowMax: -1 } })
  eq(JSON.parse(badNum.body).ok, false)
  const conflict = JSON.parse((await env.http('/smart-router/v5/config', { method: 'POST', body: { difficultyLowMax: 60, difficultyHighMin: 40 } })).body)
  eq(conflict.ok, false)
  ok(/difficultyLowMax/.test(conflict.error || ''), '应拒绝低阈值大于高阈值: ' + JSON.stringify(conflict))
  const tooHigh = JSON.parse((await env.http('/smart-router/v5/config', { method: 'POST', body: { difficultyHighMin: 101 } })).body)
  eq(tooHigh.ok, false)
  ok(/0~100/.test(tooHigh.error || ''), '应拒绝超过 100 的阈值: ' + JSON.stringify(tooHigh))
  const fractional = JSON.parse((await env.http('/smart-router/v5/config', { method: 'POST', body: { maxDifficultyCallsPerSession: 1.5 } })).body)
  eq(fractional.ok, false)
  ok(/整数/.test(fractional.error || ''), '应拒绝小数次数上限: ' + JSON.stringify(fractional))
  // mock 环境无 configEditor：合法请求也应停在「configEditor 不可用」而不是校验错误
  const noEditor = JSON.parse((await env.http('/smart-router/v5/config', { method: 'POST', body: { enableDifficultyRouting: true, difficultyLowMax: 20, difficultyHighMin: 50 } })).body)
  eq(noEditor.ok, false)
  ok(/configEditor/.test(noEditor.error || ''))
})

// ===========================================================================
// 新增场景：守门员 / 净节省 / 纠偏反馈 / 自适应健康度 / 缓存亲和 / 新配置项
// ===========================================================================
const NT_JSON_TASK = '把下面信息整理成 json 输出格式'
const NT_CODE_TASK = '请写一个函数计算两数之和'
const NT_MEDIUM = '这是一段较长的普通材料，用于测试中等难度。'.repeat(400)
const NT_COMPLEX = '请详细分析这个架构并证明其正确性'
const NT_CHEAP2 = 'doubao-seed-2-0-lite-260428'
const ntPostFeedback = (env, body) => env.http('/smart-router/v5/feedback', { method: 'POST', body }).then(r => ({ status: r.status, ...JSON.parse(r.body) }))
const ntFailCheapStream = (o) => (o.model === VISION1 && !isProbe(o) ? finishErrorChunks('DOWN', 'cheap down', { inputTokens: 1000, outputTokens: 100 }) : defaultStream(o))
const ntFailCheapEnv = (extra = {}) => readyWithSessions({ config: { enableDifficultyRouting: true, difficultyMaxConsecutiveFailures: 10, ...extra }, stream: ntFailCheapStream })

diffTest('守门员-json 非法输出回退主模型并记失败与负净节省', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o) ? okChunks('这不是 json', { inputTokens: 1000, outputTokens: 100 }) : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq(NT_JSON_TASK)))
  deepEq(env.baseCalls, [VISION1, OFFPEAK])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + OFFPEAK), '应透传主模型输出')
  ok(!chunks.some(c => c.type === 'text-delta' && c.text === '这不是 json'), '非法 json 缓冲应被丢弃')
  const snap = await env.snapshot()
  eq(snap.totals.difficultyFallback, 1)
  eq(snap.totals.difficultyCalls, 0)
  eq(snap.recent[0].role, 'difficulty-verify-fail')
  eq(snap.recent[0].decision.taskType, 'json')
  eq(snap.recent[0].decision.verifyFail, 'invalid-json')
  eq(snap.smartUsage.calls, 2)
  near(snap.smartUsage.cost, 0.0018)
  eq(snap.smartUsage.saved, 0)
  eq(snap.smartUsage.wastedCost, 0.0004)
  eq(snap.smartUsage.failedCalls, 1)
  eq(snap.smartUsage.netSaved, -0.0004)
  eq(snap.smartUsage.byRole.difficulty.calls, 1)
  eq(snap.smartUsage.byRole.difficulty.saved, 0)
})

diffTest('守门员-json 合法输出直接放行', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o) ? okChunks('{"a":1}', { inputTokens: 1000, outputTokens: 100 }) : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq(NT_JSON_TASK)))
  deepEq(env.baseCalls, [VISION1])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === '{"a":1}'), '合法 json 应放行')
  ok(chunks.some(c => c.type === 'finish' && c.reason?.kind === 'completed'))
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 1)
  eq(snap.totals.difficultyFallback, 0)
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].decision.taskType, 'json')
  eq(snap.recent[0].decision.verifyFail, undefined)
  eq(snap.smartUsage.wastedCost, 0)
  eq(snap.smartUsage.failedCalls, 0)
  eq(snap.smartUsage.saved, 0.001)
  eq(snap.smartUsage.netSaved, 0.001)
})

diffTest('守门员-code 缺少代码标记回退主模型', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o) ? okChunks('这里只是说明文字', { inputTokens: 1000, outputTokens: 100 }) : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq(NT_CODE_TASK)))
  deepEq(env.baseCalls, [VISION1, OFFPEAK])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + OFFPEAK), '应透传主模型输出')
  ok(!chunks.some(c => c.type === 'text-delta' && c.text === '这里只是说明文字'), '无代码输出应被丢弃')
  const snap = await env.snapshot()
  eq(snap.totals.difficultyFallback, 1)
  eq(snap.totals.difficultyCalls, 0)
  eq(snap.recent[0].role, 'difficulty-verify-fail')
  eq(snap.recent[0].decision.taskType, 'code')
  eq(snap.recent[0].decision.verifyFail, 'no-code')
  eq(snap.smartUsage.netSaved, -0.0004)
})

diffTest('守门员-code 含代码标记通过', async () => {
  const code = '```js\nfunction add(a,b){return a+b}\n```'
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o) ? okChunks(code, { inputTokens: 1000, outputTokens: 100 }) : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq(NT_CODE_TASK)))
  deepEq(env.baseCalls, [VISION1])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === code), '含代码标记的输出应放行')
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 1)
  eq(snap.totals.difficultyFallback, 0)
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].decision.taskType, 'code')
  eq(snap.smartUsage.netSaved, 0.001)
})

diffTest('守门员-空输出回退主模型', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o)
      ? [{ type: 'usage', usage: { inputTokens: 1000, outputTokens: 100 } }, { type: 'finish', reason: { kind: 'completed' } }]
      : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1, OFFPEAK])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + OFFPEAK), '应透传主模型输出')
  const snap = await env.snapshot()
  eq(snap.totals.difficultyFallback, 1)
  eq(snap.totals.difficultyCalls, 0)
  eq(snap.recent[0].role, 'difficulty-verify-fail')
  eq(snap.recent[0].decision.verifyFail, 'empty-output')
  eq(snap.smartUsage.wastedCost, 0.0004)
  eq(snap.smartUsage.failedCalls, 1)
  eq(snap.smartUsage.netSaved, -0.0004)
})

diffTest('守门员-emptyOutputIsFailure=false 时不判空', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true, emptyOutputIsFailure: false },
    stream: o => (o.model === VISION1 && !isProbe(o)
      ? [{ type: 'usage', usage: { inputTokens: 1000, outputTokens: 100 } }, { type: 'finish', reason: { kind: 'completed' } }]
      : defaultStream(o)),
  })
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1])
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 1)
  eq(snap.totals.difficultyFallback, 0)
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.smartUsage.wastedCost, 0)
  eq(snap.smartUsage.failedCalls, 0)
  eq(snap.smartUsage.saved, 0.001)
  eq(snap.smartUsage.netSaved, 0.001)
})

diffTest('守门员-超长输出超过缓冲上限立即放行不再校验', async () => {
  const big = 'x'.repeat(20)
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true, verifyBufferMaxChars: 10 },
    stream: o => (o.model === VISION1 && !isProbe(o) ? okChunks(big, { inputTokens: 1000, outputTokens: 100 }) : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq(NT_JSON_TASK)))
  deepEq(env.baseCalls, [VISION1])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === big), '超长输出应原样放行')
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 1)
  eq(snap.totals.difficultyFallback, 0)
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].decision.verifyFail, undefined)
  eq(snap.smartUsage.netSaved, 0.001)
})

diffTest('守门员-出现工具调用立即放行不再校验', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o)
      ? [
          { type: 'text-delta', text: 'not json' },
          { type: 'tool-call-delta', toolCallId: 'tc1', delta: '{"name":"x"}' },
          { type: 'usage', usage: { inputTokens: 1000, outputTokens: 100 } },
          { type: 'finish', reason: { kind: 'completed' } },
        ]
      : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq(NT_JSON_TASK)))
  deepEq(env.baseCalls, [VISION1])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'not json'), '工具调用前的文本应已放行')
  ok(chunks.some(c => c.type === 'tool-call-delta'), '工具调用块应透传')
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 1)
  eq(snap.totals.difficultyFallback, 0)
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].decision.verifyFail, undefined)
  eq(snap.smartUsage.netSaved, 0.001)
})

diffTest('守门员-verifyBeforeEmit=false 不缓冲不校验', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true, verifyBeforeEmit: false },
    stream: o => (o.model === VISION1 && !isProbe(o) ? okChunks('not json', { inputTokens: 1000, outputTokens: 100 }) : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq(NT_JSON_TASK)))
  deepEq(env.baseCalls, [VISION1])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'not json'), '不校验时应直接放行输出')
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 1)
  eq(snap.totals.difficultyFallback, 0)
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].decision.verifyFail, undefined)
  eq(snap.smartUsage.netSaved, 0.001)
})

diffTest('净节省-成功降级 saved 与 netSaved 为正', async () => {
  const env = await readyWithSessions(DIFF_ON)
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1])
  const snap = await env.snapshot()
  eq(snap.smartUsage.calls, 1)
  near(snap.smartUsage.cost, 0.0004)
  eq(snap.smartUsage.saved, 0.001)
  eq(snap.smartUsage.wastedCost, 0)
  eq(snap.smartUsage.failedCalls, 0)
  eq(snap.smartUsage.netSaved, 0.001)
})

diffTest('纠偏反馈-GET 默认状态', async () => {
  const env = await readyWithSessions(DIFF_ON)
  const r = await env.http('/smart-router/v5/feedback')
  eq(r.status, 200)
  const b = JSON.parse(r.body)
  eq(b.ok, true)
  eq(b.enabled, true)
  eq(b.penaltyStep, 12)
  eq(b.total, 0)
  eq(b.counts.good, 0)
  eq(b.counts['wrong-downgrade'], 0)
  eq(b.counts['wrong-upgrade'], 0)
  deepEq(b.penalties, {})
  deepEq(b.modelPenalties, {})
  deepEq(b.recent, [])
})

diffTest('纠偏反馈-非法 verdict 被拒绝', async () => {
  const env = await readyWithSessions(DIFF_ON)
  const r = await ntPostFeedback(env, { verdict: 'bad', taskType: 'chat', model: VISION1 })
  eq(r.status, 400)
  eq(r.ok, false)
  ok(/verdict 只能是/.test(r.error || ''), '应提示合法 verdict: ' + JSON.stringify(r.error))
  const snap = await env.snapshot()
  eq(snap.feedback.total, 0)
  deepEq(snap.feedback.penalties, {})
})

diffTest('纠偏反馈-关闭时 POST 被拒绝', async () => {
  const env = await readyWithSessions({ config: { enableDifficultyRouting: true, enableFeedback: false } })
  const g = JSON.parse((await env.http('/smart-router/v5/feedback')).body)
  eq(g.ok, true)
  eq(g.enabled, false)
  const r = await ntPostFeedback(env, { verdict: 'good', taskType: 'chat', model: VISION1 })
  eq(r.status, 400)
  eq(r.ok, false)
  ok(/纠偏反馈已关闭/.test(r.error || ''), '应提示纠偏反馈已关闭: ' + JSON.stringify(r.error))
  const snap = await env.snapshot()
  eq(snap.feedback.total, 0)
})

diffTest('纠偏反馈-wrong-downgrade 提高难度分并改选中间档', async () => {
  const env = await readyWithSessions(DIFF_ON)
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1])
  const r1 = await ntPostFeedback(env, { verdict: 'wrong-downgrade', sessionId: 's1' })
  eq(r1.status, 200)
  eq(r1.ok, true)
  deepEq(r1.applied, { taskType: 'chat', model: VISION1, verdict: 'wrong-downgrade', penalty: 12 })
  eq(r1.penalties.chat, 12)
  eq(r1.modelPenalties[VISION1], 1)
  eq(r1.counts['wrong-downgrade'], 1)
  eq(r1.total, 1)
  const r2 = await ntPostFeedback(env, { verdict: 'wrong-downgrade', sessionId: 's1' })
  eq(r2.applied.penalty, 24)
  eq(r2.penalties.chat, 24)
  eq(r2.modelPenalties[VISION1], 2)
  env.clearBase()
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [PEAK])
  const snap = await env.snapshot()
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].to, PEAK)
  eq(snap.recent[0].decision.taskType, 'chat')
  eq(snap.recent[0].decision.score, 0)
  eq(snap.recent[0].decision.effectiveScore, 24)
  eq(snap.feedback.penalties.chat, 24)
})

diffTest('纠偏反馈-wrong-upgrade 降低惩罚回到便宜模型', async () => {
  const env = await readyWithSessions(DIFF_ON)
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'chat', model: OFFPEAK })
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'chat', model: OFFPEAK })
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [PEAK])
  env.clearBase()
  const up = await ntPostFeedback(env, { verdict: 'wrong-upgrade', taskType: 'chat', model: OFFPEAK })
  eq(up.status, 200)
  deepEq(up.applied, { taskType: 'chat', model: OFFPEAK, verdict: 'wrong-upgrade', penalty: 12 })
  eq(up.penalties.chat, 12)
  eq(up.counts['wrong-upgrade'], 1)
  eq(up.modelPenalties[OFFPEAK], 2)
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1])
  const snap = await env.snapshot()
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].to, VISION1)
  eq(snap.recent[0].decision.effectiveScore, 12)
})

diffTest('纠偏反馈-模型惩罚累计拉黑候选改选次便宜', async () => {
  const env = await readyWithSessions(DIFF_ON)
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'code', model: VISION1 })
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'code', model: VISION1 })
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [NT_CHEAP2])
  const snap = await env.snapshot()
  eq(snap.feedback.penalties.code, 24)
  eq(snap.feedback.penalties.chat, undefined)
  eq(snap.feedback.modelPenalties[VISION1], 2)
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].decision.taskType, 'chat')
  eq(snap.recent[0].decision.effectiveScore, 0)
  eq(snap.recent[0].to, NT_CHEAP2)
  ok(!snap.recent[0].decision.candidates.includes(VISION1), '不健康候选不应出现在 candidates 里')
})

diffTest('纠偏反馈-good 向零衰减惩罚并减少模型惩罚', async () => {
  const env = await readyWithSessions(DIFF_ON)
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'chat', model: OFFPEAK })
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'chat', model: OFFPEAK })
  const g1 = await ntPostFeedback(env, { verdict: 'good', taskType: 'chat', model: OFFPEAK })
  eq(g1.status, 200)
  eq(g1.applied.penalty, 12)
  eq(g1.penalties.chat, 12)
  eq(g1.modelPenalties[OFFPEAK], 1)
  eq(g1.counts.good, 1)
  const g2 = await ntPostFeedback(env, { verdict: 'good', taskType: 'chat', model: OFFPEAK })
  eq(g2.applied.penalty, 0)
  eq(g2.penalties.chat, 0)
  eq(g2.modelPenalties[OFFPEAK], 0)
  eq(g2.total, 4)
  eq(g2.counts.good, 2)
  eq(g2.counts['wrong-downgrade'], 2)
  eq(g2.recent[0].verdict, 'good')
  eq(g2.recent.length, 4)
})

diffTest('纠偏反馈-惩罚下限与上限 clamp', async () => {
  const env = await readyWithSessions(DIFF_ON)
  let last
  for (let i = 0; i < 7; i++) last = await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'chat', model: 'm-x' })
  eq(last.status, 200)
  eq(last.applied.penalty, 60)
  eq(last.penalties.chat, 60)
  eq(last.modelPenalties['m-x'], 7)
  for (let i = 0; i < 8; i++) last = await ntPostFeedback(env, { verdict: 'wrong-upgrade', taskType: 'chat', model: 'm-x' })
  eq(last.applied.penalty, -24)
  eq(last.penalties.chat, -24)
  eq(last.total, 15)
  eq(last.counts['wrong-upgrade'], 8)
  eq(last.modelPenalties['m-x'], 7)
})

diffTest('纠偏反馈-未传 taskType/model 回退该会话最近记录', async () => {
  const env = await readyWithSessions(DIFF_ON)
  await collect(env.llm.stream(textReq('你好')))
  const r = await ntPostFeedback(env, { verdict: 'wrong-downgrade', sessionId: 's1' })
  eq(r.status, 200)
  deepEq(r.applied, { taskType: 'chat', model: VISION1, verdict: 'wrong-downgrade', penalty: 12 })
  eq(r.penalties.chat, 12)
  eq(r.modelPenalties[VISION1], 1)
  eq(r.recent[0].sessionId, 's1')
  eq(r.recent[0].verdict, 'wrong-downgrade')
  eq(r.recent[0].taskType, 'chat')
  eq(r.recent[0].model, VISION1)
  const snap = await env.snapshot()
  eq(snap.recent[0].role, 'feedback')
  eq(snap.recent[0].session, 's1')
  eq(snap.recent[0].decision.verdict, 'wrong-downgrade')
  eq(snap.recent[0].decision.picked, VISION1)
})

diffTest('纠偏反馈-惩罚与模型惩罚持久化', async () => {
  const env = await readyWithSessions(DIFF_ON)
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'chat', model: OFFPEAK })
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'chat', model: OFFPEAK })
  const env2 = await readyWithSessions({ config: { enableDifficultyRouting: true }, keepState: true })
  const snap = await env2.snapshot()
  eq(snap.feedback.penalties.chat, 24)
  eq(snap.feedback.modelPenalties[OFFPEAK], 2)
  eq(snap.feedback.total, 2)
  eq(snap.feedback.counts['wrong-downgrade'], 2)
  eq(snap.feedback.recent.length, 2)
  const up = await ntPostFeedback(env2, { verdict: 'wrong-upgrade', taskType: 'chat', model: OFFPEAK })
  eq(up.applied.penalty, 12)
  eq(up.penalties.chat, 12)
})

diffTest('自适应-连续失败达样本后改选次便宜模型', async () => {
  const env = await ntFailCheapEnv()
  for (let i = 0; i < 3; i++) await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1, OFFPEAK, VISION1, OFFPEAK, VISION1, OFFPEAK])
  let snap = await env.snapshot()
  eq(snap.modelStats['chat::' + VISION1].calls, 3)
  eq(snap.modelStats['chat::' + VISION1].ok, 0)
  eq(snap.modelStats['chat::' + VISION1].fail, 3)
  env.clearBase()
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [NT_CHEAP2])
  snap = await env.snapshot()
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].to, NT_CHEAP2)
  eq(snap.modelStats['chat::' + NT_CHEAP2].calls, 1)
  eq(snap.modelStats['chat::' + NT_CHEAP2].ok, 1)
})

diffTest('自适应-样本不足不做判断', async () => {
  const env = await ntFailCheapEnv()
  for (let i = 0; i < 2; i++) await collect(env.llm.stream(textReq('你好')))
  let snap = await env.snapshot()
  eq(snap.modelStats['chat::' + VISION1].calls, 2)
  eq(snap.modelStats['chat::' + VISION1].fail, 2)
  env.clearBase()
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1, OFFPEAK])
  snap = await env.snapshot()
  eq(snap.modelStats['chat::' + VISION1].calls, 3)
  eq(snap.modelStats['chat::' + VISION1].fail, 3)
  eq(snap.recent[0].role, 'difficulty-fallback')
})

diffTest('自适应-enableAdaptiveRouting=false 不过滤', async () => {
  const env = await ntFailCheapEnv({ enableAdaptiveRouting: false })
  for (let i = 0; i < 3; i++) await collect(env.llm.stream(textReq('你好')))
  let snap = await env.snapshot()
  eq(snap.modelStats['chat::' + VISION1].calls, 3)
  eq(snap.modelStats['chat::' + VISION1].fail, 3)
  env.clearBase()
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1, OFFPEAK])
  snap = await env.snapshot()
  eq(snap.recent[0].role, 'difficulty-fallback')
})

diffTest('自适应-modelStats 统计成功与失败', async () => {
  const env = await readyWithSessions(DIFF_ON)
  await collect(env.llm.stream(textReq('你好')))
  const snap = await env.snapshot()
  eq(snap.modelStats['chat::' + VISION1].calls, 1)
  eq(snap.modelStats['chat::' + VISION1].ok, 1)
  eq(snap.modelStats['chat::' + VISION1].fail, 0)
  eq(snap.modelStats['chat::' + VISION1].inTokens, 1000)
  eq(snap.modelStats['chat::' + VISION1].outTokens, 100)
  deepEq(snap.adaptive, {
    enabled: true, minSamples: 3, minSuccessRate: 0.6, protectCacheAffinity: true, cacheAffinityMinTokens: 2000,
    verifyBeforeEmit: true, verifyBufferMaxChars: 12000, emptyOutputIsFailure: true, enableFeedback: true, feedbackPenaltyStep: 12,
    truncatedIsFailure: true, modelPenaltyDecayHours: 24,
  })
  const env2 = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o) ? finishErrorChunks('DOWN', 'cheap down', { inputTokens: 1000, outputTokens: 100 }) : defaultStream(o)),
  })
  await collect(env2.llm.stream(textReq('你好')))
  const snap2 = await env2.snapshot()
  eq(snap2.modelStats['chat::' + VISION1].calls, 1)
  eq(snap2.modelStats['chat::' + VISION1].ok, 0)
  eq(snap2.modelStats['chat::' + VISION1].fail, 1)
  eq(snap2.modelStats['chat::' + OFFPEAK].calls, 1)
  eq(snap2.modelStats['chat::' + OFFPEAK].ok, 1)
  eq(snap2.modelStats['chat::' + OFFPEAK].fail, 0)
  eq(snap2.smartUsage.failedCalls, 1)
  eq(snap2.smartUsage.wastedCost, 0.0004)
})

diffTest('自适应-modelStats 持久化', async () => {
  const env = await ntFailCheapEnv()
  for (let i = 0; i < 3; i++) await collect(env.llm.stream(textReq('你好')))
  const env2 = await readyWithSessions({ config: { enableDifficultyRouting: true, difficultyMaxConsecutiveFailures: 10 }, keepState: true })
  const snap = await env2.snapshot()
  eq(snap.modelStats['chat::' + VISION1].calls, 3)
  eq(snap.modelStats['chat::' + VISION1].ok, 0)
  eq(snap.modelStats['chat::' + VISION1].fail, 3)
  await collect(env2.llm.stream(textReq('你好')))
  deepEq(env2.baseCalls, [NT_CHEAP2])
})

diffTest('缓存亲和-sticky 粘在原模型', async () => {
  const usage = { inputTokens: 100, cacheReadTokens: 3000, outputTokens: 100 }
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === PEAK && !isProbe(o) ? okChunks('ok:' + PEAK, usage) : defaultStream(o)),
  })
  await collect(env.llm.stream(textReq(NT_MEDIUM)))
  deepEq(env.baseCalls, [PEAK])
  env.clearBase()
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [PEAK])
  const snap = await env.snapshot()
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].to, PEAK)
  const aff = snap.recent[0].decision.cacheAffinity
  ok(aff, '应记录 cacheAffinity')
  eq(aff.action, 'sticky')
  eq(aff.from, VISION1)
  eq(aff.to, PEAK)
  near(aff.costStay, 0.000448, 1e-9)
  near(aff.costSwitch, 0.00082, 1e-9)
  ok(aff.costSwitch >= aff.costStay, '切到便宜模型应更贵或持平才粘滞')
})

diffTest('缓存亲和-switch 切换更划算时降级', async () => {
  const usage = { inputTokens: 100, cacheReadTokens: 2500, outputTokens: 50000 }
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === PEAK && !isProbe(o) ? okChunks('ok:' + PEAK, usage) : defaultStream(o)),
  })
  await collect(env.llm.stream(textReq(NT_MEDIUM)))
  deepEq(env.baseCalls, [PEAK])
  env.clearBase()
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1])
  const snap = await env.snapshot()
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].to, VISION1)
  const aff = snap.recent[0].decision.cacheAffinity
  ok(aff, '应记录 cacheAffinity')
  eq(aff.action, 'switch')
  near(aff.costStay, 0.16012, 1e-9)
  near(aff.costSwitch, 0.10052, 1e-9)
  ok(aff.costSwitch < aff.costStay, '切换应比留下更便宜')
})

diffTest('缓存亲和-skip 保持主模型', async () => {
  const usage = { inputTokens: 100, cacheReadTokens: 3000, outputTokens: 100 }
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === OFFPEAK && !isProbe(o) ? okChunks('ok:' + OFFPEAK, usage) : defaultStream(o)),
  })
  await collect(env.llm.stream(textReq(NT_COMPLEX)))
  deepEq(env.baseCalls, [OFFPEAK])
  env.clearBase()
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [OFFPEAK])
  const snap = await env.snapshot()
  eq(snap.recent[0].role, 'difficulty-cache-skip')
  eq(snap.recent[0].rerouted, false)
  const aff = snap.recent[0].decision.cacheAffinity
  ok(aff, '应记录 cacheAffinity')
  eq(aff.action, 'skip')
  near(aff.costStay, 0.00056, 1e-9)
  near(aff.costSwitch, 0.00082, 1e-9)
  eq(snap.totals.difficultyCalls, 0)
})

diffTest('缓存亲和-protectCacheAffinity=false 时仍降级', async () => {
  const usage = { inputTokens: 100, cacheReadTokens: 3000, outputTokens: 100 }
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true, protectCacheAffinity: false },
    stream: o => (o.model === OFFPEAK && !isProbe(o) ? okChunks('ok:' + OFFPEAK, usage) : defaultStream(o)),
  })
  await collect(env.llm.stream(textReq(NT_COMPLEX)))
  deepEq(env.baseCalls, [OFFPEAK])
  env.clearBase()
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1])
  const snap = await env.snapshot()
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].to, VISION1)
  eq(snap.recent[0].decision.cacheAffinity, null)
})

diffTest('缓存亲和-缓存 token 低于阈值不做亲和', async () => {
  const usage = { inputTokens: 100, cacheReadTokens: 1000, outputTokens: 100 }
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === PEAK && !isProbe(o) ? okChunks('ok:' + PEAK, usage) : defaultStream(o)),
  })
  await collect(env.llm.stream(textReq(NT_MEDIUM)))
  deepEq(env.baseCalls, [PEAK])
  env.clearBase()
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1])
  const snap = await env.snapshot()
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].to, VISION1)
  eq(snap.recent[0].decision.cacheAffinity, null)
})

diffTest('缓存亲和-上次调用用量重启后仍参与缓存亲和', async () => {
  const usage = { inputTokens: 100, cacheReadTokens: 3000, outputTokens: 100 }
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === PEAK && !isProbe(o) ? okChunks('ok:' + PEAK, usage) : defaultStream(o)),
  })
  await collect(env.llm.stream(textReq(NT_MEDIUM)))
  deepEq(env.baseCalls, [PEAK])
  const env2 = await readyWithSessions({ config: { enableDifficultyRouting: true }, keepState: true })
  env2.clearBase()
  await collect(env2.llm.stream(textReq('你好')))
  deepEq(env2.baseCalls, [PEAK])
  const snap = await env2.snapshot()
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].to, PEAK)
  eq(snap.recent[0].decision.cacheAffinity.action, 'sticky')
})

diffTest('配置-新增字段默认值暴露', async () => {
  const env = await readyEnv()
  const got = JSON.parse((await env.http('/smart-router/v5/config')).body)
  eq(got.ok, true)
  eq(got.enableAdaptiveRouting, true)
  eq(got.adaptiveMinSamples, 3)
  eq(got.adaptiveMinSuccessRate, 0.6)
  eq(got.protectCacheAffinity, true)
  eq(got.cacheAffinityMinTokens, 2000)
  eq(got.verifyBeforeEmit, true)
  eq(got.verifyBufferMaxChars, 12000)
  eq(got.emptyOutputIsFailure, true)
  eq(got.enableFeedback, true)
  eq(got.feedbackPenaltyStep, 12)
  const snap = await env.snapshot()
  deepEq(snap.adaptive, {
    enabled: true, minSamples: 3, minSuccessRate: 0.6, protectCacheAffinity: true, cacheAffinityMinTokens: 2000,
    verifyBeforeEmit: true, verifyBufferMaxChars: 12000, emptyOutputIsFailure: true, enableFeedback: true, feedbackPenaltyStep: 12,
    truncatedIsFailure: true, modelPenaltyDecayHours: 24,
  })
})

diffTest('配置-新增字段校验拒绝非法值', async () => {
  const env = await readyEnv()
  const post = (body) => env.http('/smart-router/v5/config', { method: 'POST', body }).then(r => ({ status: r.status, ...JSON.parse(r.body) }))
  const cases = [
    [{ enableAdaptiveRouting: 'yes' }, /enableAdaptiveRouting.*布尔/],
    [{ protectCacheAffinity: 1 }, /protectCacheAffinity.*布尔/],
    [{ verifyBeforeEmit: 'true' }, /verifyBeforeEmit.*布尔/],
    [{ emptyOutputIsFailure: 0 }, /emptyOutputIsFailure.*布尔/],
    [{ enableFeedback: 'no' }, /enableFeedback.*布尔/],
    [{ adaptiveMinSuccessRate: 1.5 }, /adaptiveMinSuccessRate.*0~1/],
    [{ adaptiveMinSuccessRate: -0.1 }, /adaptiveMinSuccessRate.*非负/],
    [{ adaptiveMinSamples: -1 }, /adaptiveMinSamples.*非负/],
    [{ adaptiveMinSamples: 1.5 }, /adaptiveMinSamples.*整数/],
    [{ verifyBufferMaxChars: 1.5 }, /verifyBufferMaxChars.*整数/],
    [{ verifyBufferMaxChars: -1 }, /verifyBufferMaxChars.*非负/],
    [{ feedbackPenaltyStep: -1 }, /feedbackPenaltyStep.*非负/],
    [{ cacheAffinityMinTokens: -1 }, /cacheAffinityMinTokens.*非负/],
    [{ truncatedIsFailure: 'yes' }, /truncatedIsFailure.*布尔/],
    [{ modelPenaltyDecayHours: -1 }, /modelPenaltyDecayHours.*非负/],
    [{ modelPenaltyDecayHours: '24' }, /modelPenaltyDecayHours.*非负/],
  ]
  for (const [body, re] of cases) {
    const r = await post(body)
    eq(r.status, 400, 'body=' + JSON.stringify(body))
    eq(r.ok, false, 'body=' + JSON.stringify(body))
    ok(re.test(r.error || ''), JSON.stringify(body) + ' → ' + JSON.stringify(r.error))
  }
  const valid = await post({
    enableAdaptiveRouting: false, adaptiveMinSamples: 5, adaptiveMinSuccessRate: 0.8, protectCacheAffinity: false,
    cacheAffinityMinTokens: 1000, verifyBeforeEmit: false, verifyBufferMaxChars: 8000, emptyOutputIsFailure: false,
    enableFeedback: false, feedbackPenaltyStep: 6, truncatedIsFailure: false, modelPenaltyDecayHours: 12,
  })
  eq(valid.status, 503)
  eq(valid.ok, false)
  ok(/configEditor/.test(valid.error || ''), '合法值应通过校验并停在 configEditor: ' + JSON.stringify(valid))
  const boundary = await post({ adaptiveMinSuccessRate: 1, adaptiveMinSamples: 0, verifyBufferMaxChars: 0, feedbackPenaltyStep: 0, cacheAffinityMinTokens: 0, modelPenaltyDecayHours: 0 })
  eq(boundary.status, 503)
  eq(boundary.ok, false)
  ok(/configEditor/.test(boundary.error || ''), '边界合法值应通过校验并停在 configEditor: ' + JSON.stringify(boundary))
})

// ---- 截断守门员（max-tokens）----
const ntTruncatedChunks = (text, usage = { inputTokens: 1000, outputTokens: 100 }) => [
  { type: 'text-delta', text },
  { type: 'usage', usage },
  { type: 'finish', reason: { kind: 'max-tokens' } },
]

diffTest('守门员-截断输出判失败并优先报告 truncated', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o) ? ntTruncatedChunks('{"a":') : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq(NT_JSON_TASK)))
  deepEq(env.baseCalls, [VISION1, OFFPEAK])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + OFFPEAK), '应回退并透传主模型输出')
  ok(!chunks.some(c => c.type === 'text-delta' && c.text === '{"a":'), '被截断的缓冲输出应被丢弃')
  const snap = await env.snapshot()
  eq(snap.totals.difficultyFallback, 1)
  eq(snap.totals.difficultyCalls, 0)
  eq(snap.recent[0].role, 'difficulty-verify-fail')
  eq(snap.recent[0].decision.taskType, 'json')
  eq(snap.recent[0].decision.verifyFail, 'truncated')
  eq(snap.smartUsage.calls, 2)
  near(snap.smartUsage.cost, 0.0018)
  eq(snap.smartUsage.saved, 0)
  eq(snap.smartUsage.wastedCost, 0.0004)
  eq(snap.smartUsage.failedCalls, 1)
  eq(snap.smartUsage.netSaved, -0.0004)
  eq(snap.smartUsage.byRole.difficulty.calls, 1)
  eq(snap.smartUsage.byRole.difficulty.saved, 0)
})

diffTest('守门员-truncatedIsFailure=false 时截断不判失败', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true, truncatedIsFailure: false },
    stream: o => (o.model === VISION1 && !isProbe(o) ? ntTruncatedChunks('{"a":1}') : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq(NT_JSON_TASK)))
  deepEq(env.baseCalls, [VISION1])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === '{"a":1}'), '截断但内容合法应放行')
  ok(chunks.some(c => c.type === 'finish' && c.reason?.kind === 'max-tokens'), 'finish 原因应原样透传')
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 1)
  eq(snap.totals.difficultyFallback, 0)
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].decision.verifyFail, undefined)
  eq(snap.smartUsage.wastedCost, 0)
  eq(snap.smartUsage.failedCalls, 0)
  eq(snap.smartUsage.saved, 0.001)
  eq(snap.smartUsage.netSaved, 0.001)
})

diffTest('守门员-truncatedIsFailure=false 时仍校验 json 合法性', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true, truncatedIsFailure: false },
    stream: o => (o.model === VISION1 && !isProbe(o) ? ntTruncatedChunks('{"a":') : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq(NT_JSON_TASK)))
  deepEq(env.baseCalls, [VISION1, OFFPEAK])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + OFFPEAK), '非法 json 仍应回退主模型')
  const snap = await env.snapshot()
  eq(snap.totals.difficultyFallback, 1)
  eq(snap.recent[0].role, 'difficulty-verify-fail')
  eq(snap.recent[0].decision.verifyFail, 'invalid-json')
  eq(snap.smartUsage.netSaved, -0.0004)
})

diffTest('守门员-非 json/code 任务截断已输出不回退', async () => {
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o) ? ntTruncatedChunks('ok:' + VISION1) : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [VISION1])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === 'ok:' + VISION1), '已输出内容应原样透传')
  ok(chunks.some(c => c.type === 'finish' && c.reason?.kind === 'max-tokens'))
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 1)
  eq(snap.totals.difficultyFallback, 0)
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].decision.verifyFail, undefined)
})

diffTest('守门员-超过缓冲上限已输出后截断不回退', async () => {
  const long = 'x'.repeat(12001)
  const env = await readyWithSessions({
    config: { enableDifficultyRouting: true },
    stream: o => (o.model === VISION1 && !isProbe(o) ? ntTruncatedChunks(long) : defaultStream(o)),
  })
  const chunks = await collect(env.llm.stream(textReq(NT_JSON_TASK)))
  deepEq(env.baseCalls, [VISION1])
  ok(chunks.some(c => c.type === 'text-delta' && c.text === long), '超过上限后应立即放行原输出')
  ok(chunks.some(c => c.type === 'finish' && c.reason?.kind === 'max-tokens'))
  const snap = await env.snapshot()
  eq(snap.totals.difficultyCalls, 1)
  eq(snap.totals.difficultyFallback, 0)
  eq(snap.recent[0].role, 'difficulty')
  eq(snap.recent[0].decision.verifyFail, undefined)
})

// ---- 模型惩罚的时间衰减 ----
const NT_H = 3600000
const ntAt = (iso) => new Date(iso).getTime()

diffTest('纠偏反馈-模型惩罚 24h 衰减后恢复健康', async () => {
  const T0 = ntAt('2026-12-17T20:00:00+08:00')
  const env = await readyWithSessions(DIFF_ON)
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'code', model: VISION1 })
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'code', model: VISION1 })
  let g = JSON.parse((await env.http('/smart-router/v5/feedback')).body)
  eq(g.decayHours, 24)
  eq(g.modelPenalties[VISION1], 2)
  eq(g.activeModelPenalties[VISION1], 2)
  eq(g.modelPenaltyAt[VISION1], T0)
  await collect(env.llm.stream(textReq('你好')))
  deepEq(env.baseCalls, [NT_CHEAP2])
  env.clearBase()
  await withClock(new Date(T0 + 24 * NT_H).toISOString(), async () => {
    g = JSON.parse((await env.http('/smart-router/v5/feedback')).body)
    eq(g.activeModelPenalties[VISION1], 1, '24h 后有效惩罚应减 1')
    eq(g.modelPenalties[VISION1], 2, '原始惩罚计数不应被改写')
    const snap0 = await env.snapshot()
    eq(snap0.feedback.activeModelPenalties[VISION1], 1)
    await collect(env.llm.stream(textReq('你好')))
    deepEq(env.baseCalls, [VISION1], '有效惩罚 < 2 后候选应恢复健康并重新入选')
    const snap = await env.snapshot()
    eq(snap.recent[0].role, 'difficulty')
    eq(snap.recent[0].to, VISION1)
  })
})

diffTest('纠偏反馈-衰减后 wrong-downgrade 从有效值重新计', async () => {
  const T0 = ntAt('2026-12-17T20:00:00+08:00')
  const env = await readyWithSessions(DIFF_ON)
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'chat', model: OFFPEAK })
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'chat', model: OFFPEAK })
  await withClock(new Date(T0 + 48 * NT_H).toISOString(), async () => {
    const g = JSON.parse((await env.http('/smart-router/v5/feedback')).body)
    eq(g.activeModelPenalties[OFFPEAK], 0, '48h 后有效惩罚应衰减到 0')
    eq(g.modelPenalties[OFFPEAK], 2)
    const r = await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'chat', model: OFFPEAK })
    eq(r.status, 200)
    eq(r.modelPenalties[OFFPEAK], 1, '衰减掉的历史不应被一次新标记重新激活')
    eq(r.activeModelPenalties[OFFPEAK], 1)
    eq(r.modelPenaltyAt[OFFPEAK], T0 + 48 * NT_H)
    eq(r.penalties.chat, 36, '任务惩罚不随时间衰减，继续累加')
  })
})

diffTest('纠偏反馈-good 以衰减后的有效值减少并清除时间戳', async () => {
  const T0 = ntAt('2026-12-17T20:00:00+08:00')
  const env = await readyWithSessions(DIFF_ON)
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'chat', model: OFFPEAK })
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'chat', model: OFFPEAK })
  await withClock(new Date(T0 + 24 * NT_H).toISOString(), async () => {
    const r = await ntPostFeedback(env, { verdict: 'good', taskType: 'chat', model: OFFPEAK })
    eq(r.status, 200)
    eq(r.modelPenalties[OFFPEAK], 0)
    eq(r.activeModelPenalties[OFFPEAK], 0)
    eq(r.modelPenaltyAt[OFFPEAK], undefined, '归零后应清除时间戳')
    eq(r.penalties.chat, 12, 'good 只衰减一档任务惩罚')
  })
})

diffTest('纠偏反馈-modelPenaltyDecayHours=0 时惩罚永不衰减', async () => {
  const T0 = ntAt('2026-12-17T20:00:00+08:00')
  const env = await readyWithSessions({ config: { enableDifficultyRouting: true, modelPenaltyDecayHours: 0 } })
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'code', model: VISION1 })
  await ntPostFeedback(env, { verdict: 'wrong-downgrade', taskType: 'code', model: VISION1 })
  await withClock(new Date(T0 + 500 * NT_H).toISOString(), async () => {
    const g = JSON.parse((await env.http('/smart-router/v5/feedback')).body)
    eq(g.decayHours, 0)
    eq(g.activeModelPenalties[VISION1], 2, '关闭衰减后有效惩罚不变')
    const snap = await env.snapshot()
    eq(snap.feedback.activeModelPenalties[VISION1], 2)
    await collect(env.llm.stream(textReq('你好')))
    deepEq(env.baseCalls, [NT_CHEAP2], '不衰减时模型仍应被排除')
  })
})

const postUserFeedback = (env, body) => env.http('/smart-router/v5/user-feedback', { method: 'POST', body }).then(r => ({ status: r.status, ...JSON.parse(r.body) }))

test('用户反馈包-GET 默认状态与鉴权', async () => {
  const env = await readyEnv()
  const route = env.routes.get('/smart-router/v5/user-feedback')
  eq(route.auth, 'required')
  eq((await env.http('/smart-router/v5/user-feedback', { headers: {} })).status, 403)
  eq((await env.http('/smart-router/v5/user-feedback', { headers: { 'x-smart-router': 1 } })).status, 403)
  const r = await env.http('/smart-router/v5/user-feedback')
  eq(r.status, 200)
  const b = JSON.parse(r.body)
  eq(b.ok, true)
  deepEq(b.items, [])
  deepEq(b.categories, ['suggestion', 'saving', 'quality', 'bug', 'other'])
  ok(/不含提示词/.test(b.privacy), '应声明隐私边界: ' + b.privacy)
  ok(typeof b.version === 'string' && b.version.length > 0, '应返回插件版本')
})

test('用户反馈包-POST 内容长度与非法 JSON 校验', async () => {
  const env = await readyEnv()
  eq((await postUserFeedback(env, {})).status, 400)
  eq((await postUserFeedback(env, { message: '  ' })).status, 400)
  eq((await postUserFeedback(env, { message: 'x'.repeat(2001) })).status, 400)
  eq((await env.http('/smart-router/v5/user-feedback', { method: 'POST', body: '{"message":' })).status, 400)
  eq((await env.http('/smart-router/v5/user-feedback', { method: 'POST', body: '[]' })).status, 400)
  const contact = await postUserFeedback(env, { message: 'ok', contact: 'c'.repeat(121) })
  eq(contact.status, 200)
  eq(contact.contact.length, 120, '联系方式应截断到 120')
  eq((await env.http('/smart-router/v5/user-feedback', { method: 'PUT', body: {} })).status, 405)
})

diffTest('用户反馈包-生成 Markdown/JSON 并附带脱敏使用摘要（不含对话原文）', async () => {
  const env = await readyWithSessions(DIFF_ON)
  await collect(env.llm.stream(textReq('这是一段绝密提示词内容')))
  const r = await postUserFeedback(env, { category: 'bug', message: '降级后回答变差', contact: 'wx123', includeUsage: true })
  eq(r.status, 200)
  eq(r.ok, true)
  eq(r.category, 'bug')
  eq(r.message, '降级后回答变差')
  eq(r.contact, 'wx123')
  eq(r.includeUsage, true)
  ok(r.markdown.includes('# 智能模型路由 · 用户反馈包'))
  ok(r.markdown.includes('异常 / 缺陷'))
  ok(r.markdown.includes('降级后回答变差'))
  ok(r.markdown.includes('使用情况摘要'))
  ok(r.markdown.includes('费用为估算值'))
  ok(!r.markdown.includes('绝密提示词'), '反馈包不得包含 prompt 原文')
  const parsed = JSON.parse(r.json)
  eq(parsed.schema, 'dsh-smart-model-router/feedback-v1')
  eq(parsed.feedback.message, '降级后回答变差')
  ok(parsed.usage && parsed.usage.totals && parsed.usage.smartUsage)
  ok(parsed.usage.pluginVersion && parsed.usage.priceSnapshotDate)
  ok(JSON.stringify(parsed.usage).indexOf('绝密提示词') < 0, 'JSON 使用摘要不得包含 prompt 原文')
  for (const ev of parsed.usage.recent) {
    eq(ev.reason, undefined, '事件摘要不应带自由文本 reason')
    eq(ev.note, undefined)
  }
})

diffTest('用户反馈包-includeUsage=false 不附带使用摘要，且不改变路由状态', async () => {
  const env = await readyWithSessions(DIFF_ON)
  const before = await env.snapshot()
  eq(before.feedback.total, 0)
  const r = await postUserFeedback(env, { category: 'something-unknown', message: '希望加个开关', includeUsage: false })
  eq(r.status, 200)
  eq(r.category, 'other', '未知分类回退 other')
  eq(r.usage, null)
  ok(!r.markdown.includes('使用情况摘要'))
  const parsed = JSON.parse(r.json)
  eq(parsed.usage, null)
  const after = await env.snapshot()
  eq(after.feedback.total, 0, '不应改变纠偏反馈计数')
  deepEq(after.feedback.penalties, {})
  deepEq(after.feedback.modelPenalties, {})
})

diffTest('用户反馈包-跨重启保留，删除单条与清空生效', async () => {
  const env1 = await readyEnv()
  const a = await postUserFeedback(env1, { category: 'suggestion', message: '第一条建议' })
  const b = await postUserFeedback(env1, { category: 'saving', message: '第二条省钱反馈' })
  eq(a.status, 200)
  eq(b.status, 200)
  const env2 = await readyEnv({ keepState: true })
  const g1 = JSON.parse((await env2.http('/smart-router/v5/user-feedback')).body)
  eq(g1.items.length, 2)
  eq(g1.items[0].id, b.id, '列表应按最新在前')
  const d1 = await env2.http('/smart-router/v5/user-feedback?id=' + encodeURIComponent(a.id), { method: 'DELETE' })
  eq(d1.status, 200)
  eq(JSON.parse(d1.body).items.length, 1)
  const d2 = await env2.http('/smart-router/v5/user-feedback', { method: 'DELETE' })
  eq(JSON.parse(d2.body).items.length, 0)
  const env3 = await readyEnv({ keepState: true })
  eq(JSON.parse((await env3.http('/smart-router/v5/user-feedback')).body).items.length, 0)
  eq(Array.isArray(readState().userFeedback), true)
})

test('用户反馈包-最多保留 30 条', async () => {
  const env = await readyEnv()
  for (let i = 1; i <= 32; i++) await postUserFeedback(env, { message: '反馈 ' + i, includeUsage: false })
  const g = JSON.parse((await env.http('/smart-router/v5/user-feedback')).body)
  eq(g.items.length, 30)
  ok(g.items[0].message.endsWith('32'), '应保留最新的 30 条')
  eq(readState().userFeedback.length, 30)
})

test('默认模型配置-火山方舟清单齐全时通过', async () => {
  const env = await readyEnv()
  const d = (await env.snapshot()).defaultModelCheck
  eq(d.ok, true)
  eq(d.provider, 'hsyq')
  eq(d.providerName, '火山方舟')
  eq(d.providerAvailable, true)
  eq(d.minRequiredPerPool, 1)
  eq(d.missingRequired.length, 0)
  eq(d.missingPools.length, 0)
  eq(d.required.length, 2)
  eq(d.pools.length, 5)
  for (const r of d.required) eq(r.ok, true)
  for (const p of d.pools) eq(p.ok, true)
})

test('默认模型配置-备用池各有其一即可，不需要全部都有', async () => {
  const onePerPool = ['deepseek-v4-1-flash-261214', 'deepseek-v4-1-flash-economy-261214', 'doubao-seed-2-0-mini-260428']
  const env = await readyEnv({ catalog: onePerPool.map(id => ({ id, name: id })) })
  const d = (await env.snapshot()).defaultModelCheck
  eq(d.ok, true, '不必拥有全部默认模型，每个备用池有一个即可')
  eq(d.missingRequired.length, 0)
  eq(d.missingPools.length, 0)
  eq(d.required[0].defaultAvailable, true)
  eq(d.pools.find(p => p.field === 'visionModels').availableDefaults.length, 1)
})

test('默认模型配置-缺少主模型时提示补哪个模型', async () => {
  const env = await createEnv({ catalog: [{ id: 'doubao-seed-2-0-mini-260428', name: 'mini' }] })
  await env.enable()
  const d = (await env.snapshot()).defaultModelCheck
  eq(d.ok, false)
  eq(d.missingRequired.length, 2)
  deepEq(d.missingRequired.map(r => r.model), ['deepseek-v4-1-flash-261214', 'deepseek-v4-1-flash-economy-261214'])
  eq(d.missingPools.length, 1)
  eq(d.missingPools[0].field, 'subagentModels', 'mini 覆盖了候选/视觉/摘要/粗加工池，仅子智能体池缺模型')
})

test('默认模型配置-备用池全缺时提示至少添加一个', async () => {
  const env = await createEnv({ catalog: [
    { id: 'deepseek-v4-1-flash-261214', name: 'off' },
    { id: 'deepseek-v4-1-flash-economy-261214', name: 'peak' },
  ] })
  await env.enable()
  const d = (await env.snapshot()).defaultModelCheck
  eq(d.ok, false)
  eq(d.missingRequired.length, 0)
  eq(d.missingPools.length, 1, '主模型已覆盖候选/子智能体/摘要池，各有一个即可，只缺视觉池')
  eq(d.missingPools[0].field, 'visionModels')
  for (const p of d.missingPools) ok(Array.isArray(p.models) && p.models.length >= 1, p.label + ' 应给出候选模型清单')
})

test('默认模型配置-用户自配其它可用主模型时不重复提醒', async () => {
  const env = await readyEnv({
    config: { primaryOffPeak: 'hsyq::another-flash', primaryPeak: 'hsyq::another-flash' },
    catalog: [
      { id: 'another-flash', name: 'another' },
      { id: 'doubao-seed-2-0-mini-260428', name: 'mini' },
      { id: 'deepseek-v4-1-flash-economy-261214', name: 'economy' },
    ],
  })
  const d = (await env.snapshot()).defaultModelCheck
  eq(d.ok, true, '已配置其它可用主模型时不应提醒补默认主模型')
  eq(d.missingRequired.length, 0)
  eq(d.required[0].defaultAvailable, false)
  eq(d.required[0].configuredAvailable, true)
})

test('默认模型配置-缺失项随用户反馈包的使用摘要附带', async () => {
  const env = await createEnv({ catalog: [{ id: 'doubao-seed-2-0-mini-260428', name: 'mini' }] })
  await env.enable()
  const r = await postUserFeedback(env, { message: '智能选择没生效', includeUsage: true })
  eq(r.status, 200)
  const parsed = JSON.parse(r.json)
  eq(parsed.usage.defaultModels.ok, false)
  eq(parsed.usage.defaultModels.provider, 'hsyq')
  eq(parsed.usage.defaultModels.missingRequired.length, 2)
})

// ---------------------------------------------------------------------------
// 独立页 UI_HTML（/smart-router/v5/ui）与原生 client.js 的功能同步
// ---------------------------------------------------------------------------
const snapForSession = async (env, sid) => JSON.parse((await env.http('/smart-router/v5/events?sessionId=' + encodeURIComponent(sid))).body)

test('会话统计-无 sessionId 的快照 sessionStats 为空壳', async () => {
  const env = await readyEnv()
  const snap = await env.snapshot()
  eq(snap.sessionId, '')
  eq(snap.sessionStats.sessionId, '')
  eq(snap.sessionStats.all.calls, 0)
  eq(snap.sessionStats.smart.calls, 0)
})

test('会话统计-按 sessionId 只统计该会话的全部/智能调用与峰谷', async () => {
  const env = await readyWithSessions()
  await withClock('2026-12-17T10:00:00+08:00', async () => {
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
  })
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
  })
  await collect(env.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's2', messages: [textMessage()] }))
  const snap = await snapForSession(env, 's1')
  eq(snap.sessionId, 's1')
  eq(snap.sessionStats.all.calls, 2)
  near(snap.sessionStats.all.cost, 0.0042)
  eq(snap.sessionStats.all.peak.calls, 1)
  eq(snap.sessionStats.all.offPeak.calls, 1)
  eq(snap.sessionStats.smart.calls, 2)
  eq(snap.sessionStats.smart.peak.calls, 1)
  eq(snap.sessionStats.smart.offPeak.calls, 1)
  eq(snap.totals.calls, 3, '全局 totals 仍按所有会话累加，不按 sessionId 过滤')
  eq((await snapForSession(env, 's2')).sessionStats.all.calls, 1)
  eq((await snapForSession(env, 'nobody')).sessionStats.all.calls, 0)
})

test('会话统计-重启后 sessionUsage 持久化保留', async () => {
  await withClock('2026-12-17T20:00:00+08:00', async () => {
    const env1 = await readyWithSessions()
    await collect(env1.llm.stream({ provider: 'hsyq', model: OFFPEAK, sessionId: 's1', messages: [textMessage()] }))
    eq((await snapForSession(env1, 's1')).sessionStats.all.calls, 1)
    const st = readState()
    eq(st.sessionUsageBasis, 3)
    ok(st.sessionUsage && st.sessionUsage.s1 && st.sessionUsage.s1.allOffPeak.calls === 1, 'sessionUsage 应写入状态文件')
    const env2 = await readyWithSessions({ keepState: true })
    const after = await snapForSession(env2, 's1')
    eq(after.sessionStats.all.calls, 1)
    eq(after.sessionStats.smart.calls, 1)
    near(after.sessionStats.all.cost, 0.0014)
  })
})

test('独立页-新配置控件与默认值回填齐全', async () => {
  const env = await readyEnv()
  const r = await env.http('/smart-router/v5/ui')
  eq(r.status, 200)
  const html = r.body
  for (const id of ['enableAdaptiveRouting', 'adaptiveMinSamples', 'adaptiveMinSuccessRate', 'protectCacheAffinity', 'cacheAffinityMinTokens', 'verifyBeforeEmit', 'verifyBufferMaxChars', 'emptyOutputIsFailure', 'enableFeedback', 'feedbackPenaltyStep', 'truncatedIsFailure', 'modelPenaltyDecayHours']) {
    ok(html.includes(`id="${id}"`), 'UI_HTML 缺少配置控件 id=' + id)
  }
  // 控件值回填
  for (const key of ['adaptiveMinSamples', 'adaptiveMinSuccessRate', 'cacheAffinityMinTokens', 'verifyBufferMaxChars', 'feedbackPenaltyStep', 'modelPenaltyDecayHours']) {
    ok(html.includes(`getElementById('${key}').value=String(cfg.${key}`), 'UI_HTML 缺少回填 ' + key)
  }
  // 开关点击接入 save
  ok(/for\(const id of \[[^\]]*'enableAdaptiveRouting'[^\]]*'protectCacheAffinity'[^\]]*'verifyBeforeEmit'[^\]]*'emptyOutputIsFailure'[^\]]*'enableFeedback'[^\]]*\]\)document\.getElementById\(id\)\.onclick=/.test(html), '新开关未接入保存逻辑')
})

test('独立页-截断守门员与惩罚衰减控件及有效惩罚展示齐全', async () => {
  const env = await readyEnv()
  const r = await env.http('/smart-router/v5/ui')
  eq(r.status, 200)
  const html = r.body
  ok(html.includes("setBool('truncatedIsFailure',cfg.truncatedIsFailure)"), '截断开关未回填')
  ok(/for\(const id of \[[^\]]*'truncatedIsFailure'[^\]]*\]\)document\.getElementById\(id\)\.onclick=/.test(html), '截断开关未接入保存逻辑')
  ok(/for\(const id of \[[^\]]*'modelPenaltyDecayHours'[^\]]*\]\)document\.getElementById\(id\)\.onchange=/.test(html), '衰减时长未接入保存逻辑')
  ok(html.includes('activeModelPenalties'), 'UI_HTML 未展示当前有效模型惩罚')
  ok(html.includes('模型惩罚（当前有效）'), 'UI_HTML 缺少有效惩罚文案')
  ok(html.includes('模型惩罚衰减（小时）'), 'UI_HTML 缺少衰减时长说明')
})

test('独立页-用量/净节省/纠偏反馈/健康度渲染齐全', async () => {
  const env = await readyEnv()
  const r = await env.http('/smart-router/v5/ui')
  eq(r.status, 200)
  const html = r.body
  for (const needle of ['净节省（已省 − 失败浪费）', '失败浪费（守门员判失败）', '失败调用', 'su.netSaved', 'su.wastedCost', 'su.failedCalls']) {
    ok(html.includes(needle), 'UI_HTML 缺少净节省展示: ' + needle)
  }
  for (const needle of ['feedbackSummary', 'feedbackActions', '/smart-router/v5/feedback', 'wrong-downgrade', 'wrong-upgrade', '纠偏反馈']) {
    ok(html.includes(needle), 'UI_HTML 缺少纠偏反馈: ' + needle)
  }
  for (const needle of ['modelHealth', 'ev.modelStats', '模型健康度（按任务类型）']) {
    ok(html.includes(needle), 'UI_HTML 缺少健康度表: ' + needle)
  }
  for (const needle of ['difficulty-cache-skip', 'difficulty-verify-fail', '缓存亲和（保持主模型）', '守门员校验失败']) {
    ok(html.includes(needle), 'UI_HTML 缺少新角色映射: ' + needle)
  }
  // 静态页脚本内不得把远端文本拼进 innerHTML（继续用 textContent 渲染）
  ok(!/innerHTML\s*=\s*[^;]*ev\./.test(html), 'UI_HTML 不应把事件快照拼进 innerHTML')
})

// ---------------------------------------------------------------------------
// 执行并输出
// ==================== 配置方案（preset）：火山方舟 / 按价格与能力智能配置 ====================
const PRESET_PROVIDERS = [{ id: 'magpie', name: 'Magpie' }, { id: 'hsyq', name: '火山方舟' }]
const PRESET_CATALOG = (provider) => provider === 'magpie'
  ? [
      { id: 'workbuddy/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash · WorkBuddy' },
      { id: 'workbuddy/hy4flash-free', name: 'Hy4 flash (FREE) · WorkBuddy' },
      { id: 'trae-cn/deepseek-v4.1-flash-1214-max', name: 'DeepSeek-V4.1-Flash-1214 (Max)' },
    ]
  : HSYQ_MODELS.map(id => ({ id, name: id }))
const PRESET_META = (provider, model) => {
  if (model === 'workbuddy/deepseek-v4.1-flash') return { context: { contextWindow: 400000 }, defaultMaxTokens: 393216, inputModalities: ['text', 'image'], reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }, { id: 'max' }] } }
  if (model === 'workbuddy/hy4flash-free') return { context: { contextWindow: 400000 }, defaultMaxTokens: 393216, inputModalities: ['text', 'image'], reasoning: { efforts: [{ id: 'high' }] } }
  if (model === 'trae-cn/deepseek-v4.1-flash-1214-max') return { context: { contextWindow: 400000 }, defaultMaxTokens: 393216, inputModalities: ['text', 'image'], reasoning: { efforts: [{ id: 'low' }, { id: 'high' }, { id: 'xhigh' }, { id: 'max' }] } }
  if (model === 'doubao-embedding-vision-251215') return { context: { contextWindow: 131072 }, inputModalities: ['text'] }
  return { context: { contextWindow: 400000 }, defaultMaxTokens: 128000, inputModalities: ['text', 'image'], reasoning: { efforts: [{ id: 'high' }] } }
}

test('配置方案：读取全部订阅模型并带出能力与价格清单', async () => {
  const env = await readyEnv({ catalog: PRESET_CATALOG, listProviders: PRESET_PROVIDERS, resolveModelInfo: PRESET_META })
  const r = await env.http('/smart-router/v5/config')
  eq(r.status, 200)
  const j = JSON.parse(r.body)
  ok(j.presets, '应返回 presets')
  eq(j.presets.models.length, 10, '3 个 magpie + 7 个 hsyq')
  eq(j.presets.current, 'hsyq', '默认配置应命中火山方舟方案')
  ok(j.presets.hsyq.ok && j.presets.smart.ok)
  const mag = j.unifiedModels.find(m => m.ref === 'magpie::workbuddy/deepseek-v4.1-flash')
  eq(mag.contextWindow, 400000); eq(mag.maxTokens, 393216)
  ok(mag.modalities.includes('image')); ok(mag.efforts.includes('max'))
  const inv = j.presets.models.find(m => m.ref === 'magpie::workbuddy/hy4flash-free')
  ok(inv.free, 'FREE 模型应识别为免费'); ok(Array.isArray(inv.off) && inv.off[0] === 0)
  const trae = j.presets.models.find(m => m.ref === 'magpie::trae-cn/deepseek-v4.1-flash-1214-max')
  ok(trae.off && trae.off[0] === 1 && trae.peak[0] === 2, '带 -max 档位后缀也能匹配同家族价格')
  ok(trae.contextWindow === 400000 && trae.efforts === 4 && trae.image === true)
  const emb = j.presets.models.find(m => m.ref === 'hsyq::doubao-embedding-vision-251215')
  ok(emb && emb.chat === false, 'embedding 标记为非对话模型')
  ok(j.presets.hsyq.patch.candidateModels.length === 6 && j.presets.hsyq.patch.candidateModels.every(x => !x.includes('embedding')))
})

test('配置方案：智能方案按能力与价格选主模型/候选池/便宜角色，embedding 不入选', async () => {
  const env = await readyEnv({ catalog: PRESET_CATALOG, listProviders: PRESET_PROVIDERS, resolveModelInfo: PRESET_META })
  const r = await env.http('/smart-router/v5/preset', { method: 'POST', body: { preset: 'smart', apply: false } })
  eq(r.status, 200)
  const j = JSON.parse(r.body)
  eq(j.ok, true); eq(j.applied, false)
  const p = j.patch
  eq(p.primaryOffPeak, 'magpie::trae-cn/deepseek-v4.1-flash-1214-max', '能力分最高（4 档推理含 max + 384K 输出）')
  eq(p.primaryPeak, 'magpie::trae-cn/deepseek-v4.1-flash-1214-max', '同档高峰价相同则保持')
  ok(p.candidateModels[0].includes('hy4flash-free'), '免费模型排候选池最前')
  ok(!p.candidateModels.some(x => x.includes('embedding')), 'embedding 不进候选池')
  ok(p.candidateModels.includes('hsyq::doubao-seed-2-0-mini-260428'))
  ok(p.subagentModels.length <= 3 && p.subagentModels[0].includes('hy4flash-free'))
  ok(p.visionModels.length >= 1 && p.visionModels.every(x => !x.includes('embedding')))
  ok(p.readerModels.length <= 3 && p.distillModels.length <= 3)
  eq(j.summary.modelCount, 10); eq(j.summary.providerCount, 2)
  eq(j.summary.pricedCount, 9, '9 个对话模型都有价（含免费），embedding 不计入')
  eq(j.summary.primaryName, 'DeepSeek-V4.1-Flash-1214 (Max)')
})

test('配置方案：应用火山方舟方案只改模型字段与 provider，保留开关/模式/推理等级', async () => {
  const edits = []
  const current = { mode: 'observe', visionRouting: false, enableDistill: false, enableDifficultyRouting: false, reasoningLevel: 'low', customPrices: [] }
  const configEditor = {
    entries: () => [{ id: 'smart-model-router' }],
    edit: async (entry, fn) => { edits.push({ entry, patch: fn({ ...current }) }) },
  }
  const env = await readyEnv({ catalog: PRESET_CATALOG, listProviders: PRESET_PROVIDERS, resolveModelInfo: PRESET_META, configEditor })
  const r = await env.http('/smart-router/v5/preset', { method: 'POST', body: { preset: 'hsyq' } })
  eq(r.status, 200)
  const j = JSON.parse(r.body)
  eq(j.ok, true); eq(j.applied, true)
  eq(edits.length, 1)
  const patch = edits[0].patch
  eq(patch.provider, 'hsyq')
  eq(patch.primaryOffPeak, 'hsyq::deepseek-v4-1-flash-261214')
  eq(patch.primaryPeak, 'hsyq::deepseek-v4-1-flash-economy-261214')
  ok(patch.candidateModels.includes('hsyq::doubao-seed-2-0-mini-260428'))
  ok(!patch.candidateModels.some(x => x.includes('embedding')))
  eq(patch.mode, 'observe', '不得改 mode')
  eq(patch.visionRouting, false); eq(patch.enableDistill, false); eq(patch.enableDifficultyRouting, false)
  eq(patch.reasoningLevel, 'low', '不得改推理等级')
})

test('配置方案：应用智能方案写入并保留非模型字段；非法 preset 400；无 hsyq 模型 400', async () => {
  const edits = []
  const configEditor = {
    entries: () => [{ id: 'smart-model-router' }],
    edit: async (entry, fn) => { edits.push(fn({ mode: 'observe', visionRouting: true, enableDistill: true })) },
  }
  const env = await createEnv({ catalog: PRESET_CATALOG, listProviders: PRESET_PROVIDERS, resolveModelInfo: PRESET_META, configEditor })
  await env.enable()
  let r = await env.http('/smart-router/v5/preset', { method: 'POST', body: { preset: 'nope' } })
  eq(r.status, 400)
  r = await env.http('/smart-router/v5/preset', { method: 'POST', body: { preset: 'smart' } })
  eq(r.status, 200)
  const j = JSON.parse(r.body)
  eq(j.applied, true); eq(edits.length, 1)
  eq(edits[0].provider, 'magpie')
  eq(edits[0].primaryOffPeak, 'magpie::trae-cn/deepseek-v4.1-flash-1214-max')
  eq(edits[0].visionRouting, true); eq(edits[0].enableDistill, true); eq(edits[0].mode, 'observe')
  // 没有 hsyq 模型：火山方舟方案给出明确错误，智能方案仍可用
  const env2 = await createEnv({
    catalog: (provider) => provider === 'magpie' ? [{ id: 'workbuddy/hy4flash-free', name: 'Hy4 flash (FREE)' }] : [],
    listProviders: [{ id: 'magpie', name: 'Magpie' }],
    resolveModelInfo: PRESET_META,
  })
  await env2.enable().catch(() => {})
  r = await env2.http('/smart-router/v5/preset', { method: 'POST', body: { preset: 'hsyq', apply: false } })
  eq(r.status, 400)
  const e1 = JSON.parse(r.body)
  eq(e1.code, 'no-hsyq-models')
  r = await env2.http('/smart-router/v5/preset', { method: 'POST', body: { preset: 'smart', apply: false } })
  eq(r.status, 200)
  const s1 = JSON.parse(r.body)
  eq(s1.ok, true)
  eq(s1.patch.primaryOffPeak, 'magpie::workbuddy/hy4flash-free')
})

test('配置方案：只有未定价模型时按能力从低到高兜底，不会崩', async () => {
  const env = await createEnv({
    catalog: (provider) => provider === 'magpie'
      ? [{ id: 'vendor/model-a', name: 'Model A' }, { id: 'vendor/model-b', name: 'Model B' }]
      : [],
    listProviders: [{ id: 'magpie', name: 'Magpie' }],
    resolveModelInfo: (p, m) => ({ context: { contextWindow: m === 'vendor/model-b' ? 400000 : 100000 }, defaultMaxTokens: 8000, inputModalities: ['text'], reasoning: { efforts: [] } }),
  })
  const r = await env.http('/smart-router/v5/preset', { method: 'POST', body: { preset: 'smart', apply: false } })
  eq(r.status, 200)
  const j = JSON.parse(r.body)
  eq(j.ok, true)
  eq(j.patch.primaryOffPeak, 'magpie::vendor/model-b', '能力最高做主力')
  eq(j.patch.candidateModels[0], 'magpie::vendor/model-a', '无价格时弱模型排便宜位')
  eq(j.patch.candidateModels.length, 2)
  eq(j.summary.pricedCount, 0)
})

test('配置方案：preset 接口需鉴权与 POST；未配置 configEditor 时返回 503', async () => {
  const env = await readyEnv({ catalog: PRESET_CATALOG, listProviders: PRESET_PROVIDERS, resolveModelInfo: PRESET_META })
  let r = await env.http('/smart-router/v5/preset', { method: 'POST', body: { preset: 'smart' }, headers: {} })
  eq(r.status, 403)
  r = await env.http('/smart-router/v5/preset', { method: 'GET' })
  eq(r.status, 405)
  r = await env.http('/smart-router/v5/preset', { method: 'POST', body: { preset: 'smart' } })
  eq(r.status, 503)
  ok(/configEditor/.test(JSON.parse(r.body).error))
})


// ---------------------------------------------------------------------------
let passed = 0
const failures = []
for (const t of tests) {
  try {
    await t.fn()
    passed++
  } catch (e) {
    failures.push({ name: t.name, message: String(e?.message || e) })
    console.log('FAIL: ' + t.name + '\n  ' + String(e?.message || e))
  }
}
console.log(`\nTOTAL=${tests.length} PASS=${passed} FAIL=${failures.length}`)
if (failures.length) {
  console.log('\n失败列表:')
  for (const f of failures) console.log(`- ${f.name}: ${f.message}`)
}

// 清理临时目录（先移除 junction 本身，绝不递归删除真实 profile）
try { fs.rmdirSync(nodeModulesLink) } catch {}
try { fs.rmSync(tempProfileDir, { recursive: true, force: true }) } catch {}
process.exitCode = failures.length ? 1 : 0
