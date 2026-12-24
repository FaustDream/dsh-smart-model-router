// 智能模型路由 —— 现实场景压力测试（随机种子可复现）
// 模拟：不同网络（stream/catalog 故障、超时、abort）、不同设备（多会话/子智能体）、
// 不同情况（熔断、自检失败、模型不可用、中途切模型）、不同对话（文本/图片/大文档）、
// 中途插入模型与上下文。验证「便宜模型分流」不静默失效、计费不漏、opt-in 红线守住。
//
// 运行： & $env:DSH_NODE_EXECUTABLE stress-tests.mjs [轮数，默认100] [种子，默认1000]

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROUNDS = Number(process.argv[2]) || 100
const SEED0 = Number(process.argv[3]) || 1000
const realProfileDir = process.env.DSH_PROFILE_DIR
if (!realProfileDir) throw new Error('DSH_PROFILE_DIR is required')

const tempProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-router-stress-'))
const nodeModulesLink = path.join(tempProfileDir, 'node_modules')
fs.symlinkSync(path.join(realProfileDir, 'node_modules'), nodeModulesLink, 'junction')
process.env.DSH_PROFILE_DIR = tempProfileDir
const filesDir = path.join(tempProfileDir, 'files')
fs.mkdirSync(filesDir, { recursive: true })
const stateFile = path.join(tempProfileDir, '.smart-router-state.json')

const mod = await import(pathToFileURL(path.join(__dirname, 'index.js')).href)
const { apply, Config } = mod

const OFFPEAK = 'deepseek-v4-1-flash-261214'
const PEAK = 'deepseek-v4-1-flash-economy-261214'
const VISION1 = 'doubao-seed-2-0-mini-260428'
const VISION2 = 'doubao-seed-2-1-lite-260915'
const VISION3 = 'glm-5-3-flash-260828'
const HSYQ_MODELS = [PEAK, OFFPEAK, VISION3, VISION2, 'doubao-seed-2-0-lite-260428', VISION1, 'doubao-embedding-vision-251215']
const VISION_SET = new Set([VISION1, VISION2, VISION3])
const DEFAULTS = Config(undefined)
const routeConfig = (o = {}) => ({ ...DEFAULTS, mode: 'route', ...o })
const isProbe = (o) => o?.messages?.[0]?.content?.[0]?.text === 'ping'
const isVision = (m) => VISION_SET.has(m)
const okChunks = (text = 'ok', usage = { inputTokens: 1000, outputTokens: 100 }) => [
  { type: 'text-delta', text }, { type: 'usage', usage }, { type: 'finish', reason: { kind: 'completed' } },
]
const errChunks = (code = 'BOOM', msg = 'net error') => [{ type: 'finish', reason: { kind: 'error', failure: { code, message: msg } } }]
const abortChunks = () => [{ type: 'finish', reason: { kind: 'aborted' } }]

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
async function withClock(iso, fn) {
  const RealDate = Date, fixedMs = new RealDate(iso).getTime()
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(fixedMs); else super(...a) }
    static now() { return fixedMs }
  }
  globalThis.Date = FakeDate
  try { return await fn() } finally { globalThis.Date = RealDate }
}
async function collect(stream) { const out = []; for await (const c of stream) out.push(c); return out }
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)]

function makeEnv(opts = {}) {
  fs.rmSync(stateFile, { force: true })
  const listeners = new Map(), routes = new Map(), agents = new Map()
  const calls = { listModels: [], selectModel: [], saveImage: [], toolRegister: 0 }
  const baseCalls = [], baseOptions = [], logs = []
  const streamImpl = opts.stream || ((o) => isProbe(o) ? okChunks('pong', { inputTokens: 0, outputTokens: 0 }) : okChunks('ok:' + o.model))
  const catalog = opts.catalog !== undefined ? opts.catalog : HSYQ_MODELS.map(id => ({ id, name: id }))
  const env = { toolDef: null, applyError: null, opts }

  async function listModels(provider) {
    calls.listModels.push(provider)
    if (opts.listModelsError) throw new Error(opts.listModelsError)
    return typeof catalog === 'function' ? catalog(provider) : catalog
  }
  async function* base(options) {
    baseCalls.push(options?.model); baseOptions.push(options)
    const out = streamImpl(options)
    if (out && typeof out[Symbol.asyncIterator] === 'function') yield* out
    else if (out && typeof out[Symbol.iterator] === 'function') yield* out
  }
  function llmStream(options) {
    return (async function* () {
      const hs = listeners.get('llm/stream') || []
      let idx = 0
      const next = () => idx < hs.length ? hs[idx++](options, next) : base(options)
      yield* next()
    })()
  }
  const services = {
    llm: { listModels, stream: llmStream },
    agents: { get: id => agents.get(id) || null },
    subagents: { selectModel: async (id, selection, meta, signal) => { calls.selectModel.push({ id, selection, meta, signal }); if (opts.subagentSelectError) throw new Error('subagent down') } },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
    attachments: { saveImage: async (i) => { calls.saveImage.push(i); return { id: 'att-' + calls.saveImage.length, mediaType: i.mediaType, name: i.name } } },
    tools: { register(def) { calls.toolRegister++; env.toolDef = def; return () => { if (env.toolDef === def) env.toolDef = null } } },
    workingDirectory: { get: () => filesDir },
  }
  const ctx = {
    get: name => services[name],
    on(event, fn) { if (!listeners.has(event)) listeners.set(event, []); listeners.get(event).push(fn); return () => { const a = listeners.get(event) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1) } },
    effect(fn) { return fn() },
    logger: { info: m => logs.push(['info', m]), warn: m => logs.push(['warn', m]) },
  }
  Object.assign(env, { agents, calls, baseCalls, baseOptions, routes, listeners, logs, llm: services.llm, tempProfileDir })
  env.emit = async (event, ...payload) => { for (const h of (listeners.get(event) || [])) await h(...payload) }
  env.http = (routePath, reqOpts = {}) => new Promise((resolve, reject) => {
    let pathname = routePath; try { pathname = new URL(routePath, 'http://localhost').pathname } catch {}
    const route = routes.get(pathname)
    if (!route) { reject(new Error('no route ' + routePath)); return }
    const req = new EventEmitter()
    req.method = reqOpts.method || 'GET'; req.url = reqOpts.url || routePath
    req.headers = reqOpts.headers === undefined ? { 'x-smart-router': '1' } : reqOpts.headers
    let settled = false
    const res = { statusCode: 200, headers: {}, body: '', writeHead(s, h) { this.statusCode = s; this.headers = h || {} }, end(c) { if (settled) return; settled = true; if (c != null) this.body += String(c); resolve({ status: this.statusCode, headers: this.headers, body: this.body }) } }
    try { const r = route.handler(req, res); if (r && typeof r.then === 'function') r.catch(reject) } catch (e) { reject(e); return }
    const hasBody = Object.prototype.hasOwnProperty.call(reqOpts, 'body')
    const payload = hasBody ? (typeof reqOpts.body === 'string' ? reqOpts.body : JSON.stringify(reqOpts.body)) : ''
    setImmediate(() => { if (hasBody) req.emit('data', Buffer.from(payload)); req.emit('end') })
  })
  env.snapshot = async () => JSON.parse((await env.http('/smart-router/v5/events')).body)
  env.enable = async () => JSON.parse((await env.http('/smart-router/v5/selftest', { method: 'POST' })).body)
  env.menu = async (sid, action) => JSON.parse((await env.http('/smart-router/v5/session', { method: 'POST', body: { sessionId: sid, action } })).body)
  env.addAgent = (id, init = {}) => {
    let cur = { provider: 'hsyq', model: OFFPEAK, reasoningEffort: 'medium', ...init }
    const selects = []
    const agent = { id, selects, model: { current: () => ({ ...cur }), select: sel => { selects.push({ ...sel }); cur = { ...cur, ...sel }; if (opts.emitSelectEvent) env.emit('session/event', { id }, { type: 'model/selection', data: { ...sel } }) } }, setCurrent: p => { cur = { ...cur, ...p } } }
    agents.set(id, agent); return agent
  }
  try { apply(ctx, opts.rawConfig !== undefined ? opts.rawConfig : routeConfig(opts.config)) } catch (e) { env.applyError = e }
  return env
}

function faultStream(rng, profile) {
  return (o) => {
    if (isProbe(o)) {
      if ((profile === 'probe-flaky' || profile === 'mixed') && rng() < 0.35) return errChunks('PROBE_FAIL', 'transient probe')
      return okChunks('pong', { inputTokens: 0, outputTokens: 0 })
    }
    if (profile === 'vision-timeout' && isVision(o.model) && rng() < 0.4) return errChunks('VISION_TIMEOUT', 'slow vision')
    if (profile === 'abort' && rng() < 0.25) return abortChunks()
    if (profile === 'mixed' && rng() < 0.18) return isVision(o.model) ? errChunks('VISION_NET', 'flaky') : errChunks('NET', 'flaky')
    return okChunks('ok:' + o.model)
  }
}

const PROFILES = ['healthy', 'flaky-catalog', 'vision-timeout', 'probe-flaky', 'abort', 'subagent-error', 'mixed']
const imageMessage = () => ({ role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image', attachment: { id: 'a1', mediaType: 'image/png' } }] })
const textMessage = () => ({ role: 'user', content: [{ type: 'text', text: '你好' }] })
const req = (sid, messages, extra = {}) => ({ provider: 'hsyq', model: OFFPEAK, sessionId: sid, messages, ...extra })

const smallDoc = path.join(filesDir, 'small.txt')
const bigDoc = path.join(filesDir, 'big.txt')
fs.writeFileSync(smallDoc, '这是一份用于摘要的测试文档。'.repeat(50))
fs.writeFileSync(bigDoc, '大量文档内容用于测试便宜模型读取。'.repeat(3000))

const CLOCK = '2026-12-17T20:00:00+08:00' // 固定闲时，目标主模型=OFFPEAK

let pass = 0
const failures = []
const stats = { visionRouted: 0, visionFallback: 0, smartReadCheap: 0, subagentCheap: 0, stickyRestored: 0, autoExits: 0, circuitTrips: 0, gracefulSkips: 0 }

function assert(cond, msg) { if (!cond) throw new Error(msg) }

async function runRound(round) {
  const rng = mulberry32(SEED0 + round)
  const profile = pick(rng, PROFILES)
  const scenario = {
    profile,
    maxVisionInputTokens: pick(rng, [50000, 50000, 2000, 100000]),
    visionRouting: rng() < 0.85,
    pinSubagents: rng() < 0.9,
    insertModel: rng() < 0.8,
    injectContext: rng() < 0.5,
    manualSelect: rng() < 0.3,
    nSessions: 1 + Math.floor(rng() * 3),
    tripCircuit: rng() < 0.15,
  }
  const opts = {
    config: {
      mode: 'route', visionRouting: scenario.visionRouting, pinSubagents: scenario.pinSubagents,
      maxVisionInputTokens: scenario.maxVisionInputTokens,
      maxCostGlobal: scenario.tripCircuit ? 0.0001 : 50,
    },
    stream: faultStream(rng, profile),
    emitSelectEvent: true,
    catalog: profile === 'flaky-catalog' ? (() => { throw new Error('catalog down') }) : undefined,
    subagentSelectError: profile === 'subagent-error',
  }
  const env = makeEnv(opts)
  assert(!env.applyError, 'apply threw: ' + (env.applyError && env.applyError.message))
  let selftest = await env.enable()
  if (!selftest.passed && profile !== 'probe-flaky' && profile !== 'mixed') throw new Error('selftest unexpectedly failed: ' + JSON.stringify(selftest).slice(0, 200))

  const sids = []
  for (let i = 0; i < scenario.nSessions; i++) {
    const sid = 's' + i
    env.addAgent(sid, { model: pick(rng, [OFFPEAK, PEAK, VISION3]) })
    if (selftest.passed) { const r = await env.menu(sid, 'on'); assert(r.ok, 'menu on failed: ' + JSON.stringify(r)) }
    sids.push(sid)
  }
  const sid = sids[0]
  const snap0 = await env.snapshot()
  const healthy = selftest.passed && profile === 'healthy' && !snap0.circuit.tripped

  // 2) 图片对话先行：避免后续文本对话累计费用触发熔断后再断言「必须走便宜视觉」。
  //    健康网络+未熔断+分流开+未超界限 → 必须走便宜视觉模型。
  if (healthy && scenario.visionRouting && snap0.smartSessions > 0 && scenario.maxVisionInputTokens > 5000) {
    env.baseCalls.length = 0
    await collect(env.llm.stream(req(sid, [imageMessage()])))
    const routedVision = env.baseCalls.some(m => isVision(m))
    if (routedVision) stats.visionRouted++
    if (!routedVision) throw new Error('healthy network: image not routed to cheap vision model')
  } else if (selftest.passed && snap0.smartSessions > 0) {
    // 故障/界限/熔断场景：只要求不崩溃、不误伤
    await collect(env.llm.stream(req(sid, [imageMessage()])))
    stats.gracefulSkips++
  }

  // 1) 文本对话：智能会话不应被误退出
  await collect(env.llm.stream(req(sid, [textMessage()])))
  assert((await env.snapshot()).smartSessions === snap0.smartSessions, 'text chat lost smart session')

  // 3) smart_read 大文档：健康时走便宜模型；故障时允许报错但不能静默用贵模型
  if (selftest.passed && snap0.smartSessions > 0 && env.toolDef) {
    try {
      const out = await env.toolDef.execute({ path: bigDoc }, { agent: { id: sid } })
      assert(typeof out.summary === 'string', 'smart_read no summary')
      assert(isVision(out.model) || out.model === PEAK || out.model === OFFPEAK, 'smart_read used non-cheap model: ' + out.model)
      stats.smartReadCheap++
    } catch (e) {
      // 健康网络下 smart_read 不该失败；但费用熔断后拒绝付费调用是正确行为，
      // 即使探针阶段尚未触发 circuit.tripped（recordUsage 只累计 cost）。
      const sRead = await env.snapshot()
      const costBlocked = sRead.circuit?.tripped
        || (opts.config.maxCostGlobal > 0 && sRead.totals.cost >= opts.config.maxCostGlobal)
      if (healthy && !costBlocked) throw e
      // 故障网络或费用熔断下失败是合理降级
    }
  }

  // 4) 子智能体：健康时应用便宜模型
  if (selftest.passed && scenario.pinSubagents && snap0.smartSessions > 0 && profile !== 'subagent-error') {
    const before = env.calls.selectModel.length
    env.addAgent('child-' + round)
    await env.emit('subagent/start', { id: 'child-' + round, parentSessionId: sid })
    assert(env.calls.selectModel.length > before, 'subagent not pinned to cheap model')
    const sel = env.calls.selectModel[env.calls.selectModel.length - 1].selection
    assert(sel.model === PEAK || sel.model === OFFPEAK, 'subagent used non-cheap model: ' + sel.model)
    stats.subagentCheap++
  }

  // 5) 中途插入模型 + 上下文注入：健康网络且此刻未熔断时下一轮应钉回且不自退
  const snapBeforeSticky = await env.snapshot()
  if (selftest.passed && scenario.insertModel && snap0.smartSessions > 0 && !snapBeforeSticky.circuit.tripped && profile === 'healthy') {
    const agent = env.agents.get(sid)
    agent.setCurrent({ provider: 'openai', model: 'gpt-external' })
    if (scenario.injectContext) await env.emit('agent/inbox/spliced', { agent, turn: 2, message: textMessage() })
    await env.emit('agent/inbox/claimed', { agent, turn: 3 })
    assert(agent.model.current().model === OFFPEAK, 'sticky did not pin back: ' + agent.model.current().model)
    assert((await env.snapshot()).smartSessions === snap0.smartSessions, 'self-select caused auto-exit')
    stats.stickyRestored++
  }

  // 6) 用户手动选模型：应自动退出（不可误伤）
  if (selftest.passed && scenario.manualSelect && snap0.smartSessions > 0) {
    const before = (await env.snapshot()).smartSessions
    await env.emit('session/event', { id: sid }, { type: 'model/selection', data: { provider: 'hsyq', model: VISION3 } })
    const after = (await env.snapshot()).smartSessions
    assert(after === before - 1, 'manual selection did not exit smart: ' + before + '->' + after)
    stats.autoExits++
  }

  // 7) 全局不变量：无自身 select 误触发的 auto-exit（除手动步骤）
  const sEnd = await env.snapshot()
  if (!scenario.manualSelect && selftest.passed) {
    const selfExit = sEnd.recent.filter(r => r.role === 'auto-exit')
    assert(selfExit.length === 0, 'unexpected auto-exit from plugin own select')
  }
  assert(Number.isFinite(sEnd.totals.cost) && sEnd.totals.cost >= 0, 'cost not finite')
  assert(sEnd.totals.calls >= 0 && Number.isFinite(sEnd.totals.calls), 'calls not finite')
  if (sEnd.circuit && sEnd.circuit.tripped) stats.circuitTrips++
}

for (let round = 0; round < ROUNDS; round++) {
  try {
    await withClock(CLOCK, () => runRound(round))
    pass++
  } catch (e) {
    failures.push({ round, message: String(e && e.message || e) })
    console.log(`FAIL round=${round} :: ${String(e && e.message || e)}`)
  }
}

// 清理临时目录：必须先移除 junction 本身，绝不递归删除真实 profile 的 node_modules
try { fs.rmdirSync(nodeModulesLink) } catch {}
try { fs.rmSync(tempProfileDir, { recursive: true, force: true }) } catch {}
console.log(`\nSTRESS ROUNDS=${ROUNDS} PASS=${pass} FAIL=${failures.length}`)
console.log('STATS ' + JSON.stringify(stats))
if (failures.length) {
  console.log('\n失败明细（前 20 条）:')
  for (const f of failures.slice(0, 20)) console.log(`  #${f.round} ${f.message}`)
}
process.exitCode = failures.length ? 1 : 0
