// 纯逻辑边界测试：isPeak / priceFor / costOf / detectImageMediaType
import { __test } from './index.js'

let pass = 0, fail = 0
function check(name, cond) { if (cond) pass++; else { fail++; console.log('FAIL: ' + name) } }
function eq(name, a, b) { check(name + ' => ' + JSON.stringify(a) + ' vs ' + JSON.stringify(b), JSON.stringify(a) === JSON.stringify(b)) }

// ---- isPeak: 北京时间工作日 9-12, 14-18 ----
const peak = __test.isPeak
const mk = (s) => new Date(s)
// 2026-12-17 is Thursday (weekday)
eq('weekday 08:59 off', peak(mk('2026-12-17T08:59:00+08:00')), false)
eq('weekday 09:00 peak', peak(mk('2026-12-17T09:00:00+08:00')), true)
eq('weekday 11:59 peak', peak(mk('2026-12-17T11:59:59+08:00')), true)
eq('weekday 12:00 off', peak(mk('2026-12-17T12:00:00+08:00')), false)
eq('weekday 13:59 off', peak(mk('2026-12-17T13:59:00+08:00')), false)
eq('weekday 14:00 peak', peak(mk('2026-12-17T14:00:00+08:00')), true)
eq('weekday 17:59 peak', peak(mk('2026-12-17T17:59:59+08:00')), true)
eq('weekday 18:00 off', peak(mk('2026-12-17T18:00:00+08:00')), false)
eq('weekday 00:30 off', peak(mk('2026-12-17T00:30:00+08:00')), false)
eq('weekday 23:59 off', peak(mk('2026-12-17T23:59:00+08:00')), false)
eq('saturday 10:00 off', peak(mk('2026-12-19T10:00:00+08:00')), false)
eq('sunday 15:00 off', peak(mk('2026-12-20T15:00:00+08:00')), false)
// UTC boundary: 01:00 UTC = 09:00 Beijing
eq('utc 01:00 = beijing 09:00 peak', peak(mk('2026-12-17T01:00:00Z')), true)
eq('utc 06:00 = beijing 14:00 peak', peak(mk('2026-12-17T06:00:00Z')), true)
eq('utc 10:00 = beijing 18:00 off', peak(mk('2026-12-17T10:00:00Z')), false)

// ---- priceFor: 更具体模型优先（economy 必须排在 flash 之前）----
eq('economy off', __test.priceFor('deepseek-v4-1-flash-economy-261214', false), [0.8, 3.2, 0.016])
eq('economy peak', __test.priceFor('deepseek-v4-1-flash-economy-261214', true), [1.6, 6.4, 0.032])
eq('flash off', __test.priceFor('deepseek-v4-1-flash-261214', false), [1, 4, 0.02])
eq('flash peak', __test.priceFor('deepseek-v4-1-flash-261214', true), [2, 8, 0.04])
eq('doubao mini', __test.priceFor('doubao-seed-2-0-mini-260428', false), [0.2, 2, 0.04])
eq('doubao 2.1 lite', __test.priceFor('doubao-seed-2-1-lite-260915', true), [0.8, 2.7, 0.16])
eq('glm flash', __test.priceFor('glm-5-3-flash-260828', false), [0.8, 2.8, 0.23])
eq('unknown null', __test.priceFor('nonexistent-model', false), null)
eq('empty null', __test.priceFor('', false), null)
eq('undefined null', __test.priceFor(undefined, false), null)
// 真实 DSH 模型 id（provider 前缀 + 点号版本）也要能命中内置价
eq('provider prefix dot flash off', __test.priceFor('workbuddy/deepseek-v4.1-flash', false), [1, 4, 0.02])
eq('provider prefix dot flash peak', __test.priceFor('workbuddy/deepseek-v4.1-flash', true), [2, 8, 0.04])
eq('magpie ref dot flash', __test.priceFor('magpie::workbuddy/deepseek-v4.1-flash', false), [1, 4, 0.02])
eq('provider prefix dot economy', __test.priceFor('workbuddy/deepseek-v4.1-flash-economy-261214', false), [0.8, 3.2, 0.016])
eq('namespace path dot flash', __test.priceFor('deepseek/deepseek-v4.1-flash', false), [1, 4, 0.02])
eq('uppercase provider dot flash', __test.priceFor('WORKBUDDY/DeepSeek-V4.1-Flash', false), [1, 4, 0.02])
eq('dot flashback still null', __test.priceFor('deepseek-v4.1-flashback', false), null)

// ---- costOf ----
const cost = __test.costOf
const u = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0 }
check('1M input workbuddy dot flash off = 1', Math.abs(cost('workbuddy/deepseek-v4.1-flash', u, false) - 1) < 1e-9)
check('1M input workbuddy dot flash peak = 2', Math.abs(cost('workbuddy/deepseek-v4.1-flash', u, true) - 2) < 1e-9)
check('1M input flash off = 1', Math.abs(cost('deepseek-v4-1-flash-261214', u, false) - 1) < 1e-9)
check('1M input economy off = 0.8', Math.abs(cost('deepseek-v4-1-flash-economy-261214', u, false) - 0.8) < 1e-9)
check('1M input economy peak = 1.6', Math.abs(cost('deepseek-v4-1-flash-economy-261214', u, true) - 1.6) < 1e-9)
check('1M output flash off = 4', Math.abs(cost('deepseek-v4-1-flash-261214', { inputTokens: 0, outputTokens: 1_000_000 }, false) - 4) < 1e-9)
// DSH TokenUsage 是 DISJOINT：inputTokens 只含未缓存输入，cacheRead 单独计。
// 1M 未缓存输入 + 1M 缓存读 = 0.8*1 + 0.016*1 = 0.816
check('1M uncached + 1M cached economy off = 0.816', Math.abs(cost('deepseek-v4-1-flash-economy-261214', { inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 0 }, false) - 0.816) < 1e-9)
check('pure 1M cached economy off = 0.016', Math.abs(cost('deepseek-v4-1-flash-economy-261214', { inputTokens: 0, cacheReadTokens: 1_000_000, outputTokens: 0 }, false) - 0.016) < 1e-9)
check('mixed: 0.5M uncached + 0.5M cached', Math.abs(cost('deepseek-v4-1-flash-economy-261214', { inputTokens: 500_000, cacheReadTokens: 500_000, outputTokens: 0 }, false) - (0.5 * 0.8 + 0.5 * 0.016)) < 1e-9)
check('cacheWrite billed at input price', Math.abs(cost('deepseek-v4-1-flash-economy-261214', { inputTokens: 0, cacheWriteTokens: 1_000_000, outputTokens: 0 }, false) - 0.8) < 1e-9)
eq('unknown model cost 0', cost('nope', u, false), 0)
eq('no usage cost 0', cost('deepseek-v4-1-flash-261214', null, false), 0)
check('negative input clamps', cost('deepseek-v4-1-flash-261214', { inputTokens: -5, outputTokens: 0 }, false) >= 0)

// ---- detectImageMediaType ----
const d = __test.detectImageMediaType
eq('png', d(Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 13, 10, 26, 10])), 'image/png')
eq('jpeg', d(Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0])), 'image/jpeg')
eq('webp', d(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])), 'image/webp')
eq('gif', d(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), 'image/gif')
eq('empty', d(new Uint8Array(0)), '')
eq('text', d(Uint8Array.from([0x68, 0x65, 0x6C, 0x6C, 0x6F])), '')
eq('tiny', d(Uint8Array.from([0x89])), '')

// ---- customPrices：自定义覆盖优先，未覆盖回落快照 ----
const custom = [{ model: 'deepseek-v4-1-flash', off: [2, 5, 0.5], peak: [3, 6, 0.6], note: '自定义' }]
eq('custom price off override', __test.priceFor('deepseek-v4-1-flash-261214', false, custom), [2, 5, 0.5])
eq('custom price peak override', __test.priceFor('deepseek-v4-1-flash-261214', true, custom), [3, 6, 0.6])
eq('custom price keeps builtin for others', __test.priceFor('doubao-seed-2-0-mini-260428', false, custom), [0.2, 2, 0.04])
check('custom price cost uses override', Math.abs(__test.costOf('deepseek-v4-1-flash-261214', { inputTokens: 1_000_000, outputTokens: 0 }, false, custom) - 2) < 1e-9)
check('custom empty falls back', __test.priceFor('deepseek-v4-1-flash-261214', false, [])[0] === 1)
// 自定义前缀不会抢走更具体的内置行（economy 仍是自己的价）
eq('custom flash does not shadow economy', __test.priceFor('deepseek-v4-1-flash-economy-261214', false, custom), [0.8, 3.2, 0.016])
eq('findPriceRow exact', __test.findPriceRow(custom, 'deepseek-v4-1-flash').off[0], 2)

// ---- bareModel ----
eq('bareModel strips provider', __test.bareModel('hsyq::deepseek-v4-1-flash-261214'), 'deepseek-v4-1-flash-261214')
eq('bareModel plain', __test.bareModel('doubao-seed-2-0-mini-260428'), 'doubao-seed-2-0-mini-260428')

// ---- difficultyScore ----
const ds = __test.difficultyScore
const msg = (text) => ({ messages: [{ role: 'user', content: [{ type: 'text', text }] }] })
const sHello = ds(msg('你好'))
const sShort = ds(msg('今天天气怎么样'))
const sCode = ds(msg('```js\nfunction add(a,b){return a+b}\n```'))
const sReason = ds(msg('请详细分析这个架构并证明其正确性'))
const sLong = ds(msg('x'.repeat(20000)))
const sImg = ds({ messages: [{ role: 'user', content: [{ type: 'image' }] }] })
check('difficulty: greeting is low', sHello <= 18)
check('difficulty: short question is low', sShort <= 18)
check('difficulty: code is higher than greeting', sCode > sHello + 10)
check('difficulty: reasoning is higher than short', sReason > sShort)
check('difficulty: long text is high', sLong >= 40)
check('difficulty: image raises score', sImg > sHello)
check('difficulty: clamped 0..100', sLong <= 100 && sHello >= 0)
eq('difficulty: empty options = 0', ds({}), 0)

// ---- ladderModels：价格阶梯，排除 embedding（输出价 0），便宜在前 ----
const pool = ['deepseek-v4-1-flash-economy-261214', 'doubao-seed-2-0-mini-260428', 'doubao-embedding-vision-251215', 'glm-5-3-flash-260828']
const ladder = __test.ladderModels(pool, [])
eq('ladder excludes embedding', ladder.some(x => x.ref.includes('embedding')), false)
eq('ladder cheapest first', ladder[0].ref, 'doubao-seed-2-0-mini-260428')
eq('ladder second', ladder[1].ref, 'deepseek-v4-1-flash-economy-261214')
eq('ladder size', ladder.length, 3)
eq('ladder empty pool', __test.ladderModels([], []).length, 0)

// ---- pickByDifficulty：低分→最便宜；高分→主模型；中间→中档 ----
const primary = 'deepseek-v4-1-flash-261214'
eq('pick low → cheapest', __test.pickByDifficulty(5, ladder, primary, 18, 45), ladder[0].ref)
eq('pick high → primary', __test.pickByDifficulty(80, ladder, primary, 18, 45), primary)
eq('pick mid → middle', __test.pickByDifficulty(30, ladder, primary, 18, 45), ladder[1].ref)
eq('pick no ladder → primary', __test.pickByDifficulty(5, [], primary, 18, 45), primary)

// ---- taskTypeOf：确定性任务分类（只看最后一条 user 文本）----
const tt = __test.taskTypeOf
const um = (text) => ({ messages: [{ role: 'user', content: text }] })
eq('taskType: translate', tt(um('把这段话翻译成英文')), 'translate')
eq('taskType: summary', tt(um('帮我总结这篇文章的要点')), 'summary')
eq('taskType: json', tt(um('请按 JSON 格式返回结果')), 'json')
eq('taskType: code', tt(um('帮我写一个排序函数')), 'code')
eq('taskType: reasoning', tt(um('请证明这个算法的复杂度为什么是 O(n log n)')), 'reasoning')
eq('taskType: chat greeting', tt(um('你好')), 'chat')
eq('taskType: chat short', tt(um('今天天气')), 'chat')
eq('taskType: general', tt(um('请帮我看看这份材料里提到了哪些城市和日期')), 'general')
eq('taskType: empty options → general', tt({}), 'general')
eq('taskType: last user wins', tt({ messages: [{ role: 'user', content: '你好' }, { role: 'assistant', content: '在的' }, { role: 'user', content: '翻译成英文' }] }), 'translate')
eq('taskType: array content', tt({ messages: [{ role: 'user', content: [{ type: 'text', text: '总结一下' }] }] }), 'summary')

// ---- verifyRouteOutput：守门员校验 ----
const vr = __test.verifyRouteOutput
eq('verify: empty text', vr('', 'general'), { ok: false, reason: 'empty-output' })
eq('verify: whitespace only', vr('   \n ', 'general'), { ok: false, reason: 'empty-output' })
eq('verify: non-string', vr(null, 'general'), { ok: false, reason: 'empty-output' })
eq('verify: json valid', vr('{"a":1}', 'json'), { ok: true, reason: '' })
eq('verify: json fenced valid', vr('```json\n{"a":1}\n```', 'json'), { ok: true, reason: '' })
eq('verify: json invalid', vr('not json', 'json'), { ok: false, reason: 'invalid-json' })
eq('verify: code requested + code present', vr('```js\nfunction a(){}\n```', 'code', um('写一个函数')), { ok: true, reason: '' })
eq('verify: code requested but prose only', vr('这是一个函数，它会排序。', 'code', um('写一个排序函数')), { ok: false, reason: 'no-code' })
eq('verify: code explain only (not asked to write)', vr('这个函数用冒泡排序实现，时间复杂度 O(n^2)。', 'code', um('这段代码是什么意思')), { ok: true, reason: '' })
eq('verify: general any non-empty ok', vr('好的', 'general'), { ok: true, reason: '' })

// ---- estimateRouteSaving：按输入价差预估节省 ----
const ers = __test.estimateRouteSaving
const s1 = ers('deepseek-v4-1-flash-261214', 'doubao-seed-2-0-mini-260428', 1_000_000, false)
check('estimate saving positive', s1 > 0)
check('estimate saving = (1 - 0.2) off', Math.abs(s1 - 0.8) < 1e-9)
check('estimate saving peak = (2 - 0.2)', Math.abs(ers('deepseek-v4-1-flash-261214', 'doubao-seed-2-0-mini-260428', 1_000_000, true) - 1.8) < 1e-9)
eq('estimate saving unknown candidate = 0', ers('deepseek-v4-1-flash-261214', 'nope-model', 1_000_000, false), 0)
eq('estimate saving unknown primary = 0', ers('nope-primary', 'doubao-seed-2-0-mini-260428', 1_000_000, false), 0)
eq('estimate saving zero tokens = 0', ers('deepseek-v4-1-flash-261214', 'doubao-seed-2-0-mini-260428', 0, false), 0)
eq('estimate saving more expensive candidate = 0', ers('doubao-seed-2-0-mini-260428', 'deepseek-v4-1-flash-261214', 1_000_000, false), 0)
check('estimate saving custom price', Math.abs(ers('deepseek-v4-1-flash-261214', 'doubao-seed-2-0-mini-260428', 1_000_000, false, [{ model: 'deepseek-v4-1-flash-261214', off: [3, 4, 0.1], peak: [4, 4, 0.1] }]) - 2.8) < 1e-9)

// ---- activeModelPenalty：模型惩罚的时间衰减 ----
const amp = __test.activeModelPenalty
const T0 = new Date('2026-12-17T20:00:00+08:00').getTime()
const H = 3600000
eq('decay: zero count → 0', amp(0, T0, T0, 24), 0)
eq('decay: negative count → 0', amp(-3, T0, T0, 24), 0)
eq('decay: non-number count → 0', amp('x', T0, T0, 24), 0)
eq('decay: at 0h stays', amp(2, T0, T0, 24), 2)
eq('decay: at 23h stays', amp(2, T0, T0 + 23 * H, 24), 2)
eq('decay: at 24h → 1', amp(2, T0, T0 + 24 * H, 24), 1)
eq('decay: at 47h → 1', amp(2, T0, T0 + 47 * H, 24), 1)
eq('decay: at 48h → 0', amp(2, T0, T0 + 48 * H, 24), 0)
eq('decay: never below 0', amp(2, T0, T0 + 500 * H, 24), 0)
eq('decay: decayHours 0 → no decay', amp(2, T0, T0 + 500 * H, 0), 2)
eq('decay: negative decayHours → no decay', amp(2, T0, T0 + 500 * H, -1), 2)
eq('decay: missing at → no decay', amp(2, 0, T0 + 500 * H, 24), 2)
eq('decay: missing now → no decay', amp(2, T0, 0, 24), 2)
eq('decay: custom period 6h', amp(3, T0, T0 + 12 * H, 6), 1)
eq('decay: fractional hours', amp(2, T0, T0 + 12 * H, 12), 1)

// ---- 配置方案（preset）：免费价 / 档位后缀价格 / 能力分 / 两套方案 ----
eq('free model price 0', __test.priceFor('workbuddy/hy4flash-free', false), [0, 0, 0])
eq('free model price peak 0', __test.priceFor('magpie::workbuddy/hy4flash-free', true), [0, 0, 0])
eq('non-free unknown model still null', __test.priceFor('workbuddy/hy4flash', false), null)
eq('tier suffix -max matches family price', __test.priceFor('trae-cn/deepseek-v4.1-flash-1214-max', false), [1, 4, 0.02])
eq('tier suffix -max peak', __test.priceFor('magpie::trae-cn/deepseek-v4.1-flash-1214-max', true), [2, 8, 0.04])
const freeLadder = __test.ladderModels(['workbuddy/hy4flash-free', 'doubao-embedding-vision-251215', 'doubao-seed-2-0-mini-260428'], [])
eq('ladder keeps free chat model, drops embedding', freeLadder.map(x => x.ref), ['workbuddy/hy4flash-free', 'doubao-seed-2-0-mini-260428'])
const capA = __test.capabilityOf({ id: 'a', contextWindow: 400000, maxTokens: 393216, modalities: ['text', 'image'], efforts: ['off', 'low', 'high', 'max'] })
eq('capability: 400K/384K/3 non-off levels incl max/image', capA.score, 11)
eq('capability breakdown', [capA.ctx, capA.out, capA.efforts, capA.image], [400000, 393216, 3, true])
eq('capability null → 0', __test.capabilityOf(null).score, 0)
eq('capability economy penalty', __test.capabilityOf({ id: 'deepseek-v4-1-flash-economy-261214', contextWindow: 400000, maxTokens: 128000, modalities: ['text', 'image'], efforts: ['high'] }).score, 6)
eq('capability mini penalty', __test.capabilityOf({ id: 'doubao-seed-2-0-mini-260428', contextWindow: 262144, maxTokens: 131072, modalities: ['text', 'image'], efforts: ['high'] }).score, 5)
eq('isChatModel excludes embedding', [__test.isChatModel({ id: 'doubao-embedding-vision-251215' }), __test.isChatModel({ id: 'deepseek-v4-1-flash' })], [false, true])
eq('isFreeModelId', [__test.isFreeModelId('workbuddy/hy4flash-free'), __test.isFreeModelId('hy4flash'), __test.isFreeModelId('免费模型')], [true, false, true])
const sModels = [
  { provider: 'hsyq', ref: 'hsyq::deepseek-v4-1-flash-261214', name: 'deepseek-v4-1-flash', contextWindow: 400000, maxTokens: 393216, modalities: ['text', 'image'], efforts: ['off', 'low', 'high', 'max'] },
  { provider: 'magpie', ref: 'magpie::workbuddy/hy4flash-free', name: 'Hy4 flash (FREE)', contextWindow: 400000, maxTokens: 393216, modalities: ['text', 'image'], efforts: ['high'] },
  { provider: 'hsyq', ref: 'hsyq::doubao-seed-2-0-mini-260428', name: 'doubao-seed-2-0-mini', contextWindow: 262144, maxTokens: 131072, modalities: ['text', 'image'], efforts: ['high'] },
  { provider: 'hsyq', ref: 'hsyq::doubao-embedding-vision-251215', name: 'doubao-embedding-vision', contextWindow: 131072 },
]
const sp = __test.buildSmartPreset(sModels, [])
eq('smart ok', sp.ok, true)
eq('smart primary = highest capability', sp.patch.primaryOffPeak, 'hsyq::deepseek-v4-1-flash-261214')
eq('smart peak = cheapest in top tier', sp.patch.primaryPeak, 'hsyq::deepseek-v4-1-flash-261214')
eq('smart candidates sorted by price, no embedding', sp.patch.candidateModels, ['magpie::workbuddy/hy4flash-free', 'hsyq::doubao-seed-2-0-mini-260428', 'hsyq::deepseek-v4-1-flash-261214'])
eq('smart subagent = cheapest', sp.patch.subagentModels[0], 'magpie::workbuddy/hy4flash-free')
eq('smart summary counts', [sp.summary.modelCount, sp.summary.providerCount, sp.summary.pricedCount], [4, 2, 3])
eq('smart no models error', __test.buildSmartPreset([], []).error, 'no-models')
const hp = __test.buildHsyqPreset(sModels)
eq('hsyq ok', hp.ok, true)
eq('hsyq primary default', hp.patch.primaryOffPeak, 'hsyq::deepseek-v4-1-flash-261214')
eq('hsyq peak falls back to primary when economy missing', hp.patch.primaryPeak, 'hsyq::deepseek-v4-1-flash-261214')
eq('hsyq candidates = enabled chat models only', hp.patch.candidateModels, ['hsyq::deepseek-v4-1-flash-261214', 'hsyq::doubao-seed-2-0-mini-260428'])
eq('hsyq vision pool fallback', hp.patch.visionModels, ['hsyq::doubao-seed-2-0-mini-260428'])
eq('hsyq no models error', __test.buildHsyqPreset([sModels[1]]).error, 'no-hsyq-models')

console.log(`\nPASS=${pass} FAIL=${fail}`)
process.exit(fail ? 1 : 0)
