#!/usr/bin/env node
// DSH 版本兼容声明的 CI 门禁。
// 1) 校验 smart-model-router/package.json 的 engines.dsh 是合法 SemVer 范围；
// 2) 校验它与根目录 compat.json 的 range 完全一致；
// 3) 校验 compat.json 的 verified 版本都在范围内、excluded 样本都在范围外；
// 4) 若当前环境能读到 DSH 版本（DSH_INSTALL_DIR），确认运行中的 DSH 在范围内。
//
// 用法: node scripts/check-compat.mjs [--runtime 0.3.0-rc.5]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkgFile = path.join(root, 'smart-model-router', 'package.json')
const matrixFile = path.join(root, 'compat.json')
const opts = { includePrerelease: true }
const errors = []
const lines = []

const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'))
const matrix = JSON.parse(fs.readFileSync(matrixFile, 'utf8'))
const range = pkg.engines?.dsh

if (typeof range !== 'string' || !range.trim()) {
  errors.push('smart-model-router/package.json 缺少非空的 engines.dsh')
} else if (semver.validRange(range, opts) === null) {
  errors.push(`engines.dsh 不是合法的 SemVer 范围: ${JSON.stringify(range)}`)
} else {
  lines.push(`engines.dsh = ${range}`)
}

if (range !== matrix.range) {
  errors.push(`compat.json 的 range (${JSON.stringify(matrix.range)}) 必须与 engines.dsh (${JSON.stringify(range)}) 完全一致`)
}

if (!Array.isArray(matrix.verified) || matrix.verified.length === 0) {
  errors.push('compat.json 的 verified 必须是非空数组')
} else {
  for (const v of matrix.verified) {
    if (semver.valid(v) === null) errors.push(`verified 里的 ${JSON.stringify(v)} 不是精确 SemVer 版本`)
    else if (!semver.satisfies(v, range, opts)) errors.push(`verified 版本 ${v} 不在 engines.dsh 范围内`)
    else lines.push(`PASS verified  ${v}`)
  }
}

if (!Array.isArray(matrix.excluded)) {
  errors.push('compat.json 的 excluded 必须是数组')
} else {
  for (const v of matrix.excluded) {
    if (semver.valid(v) === null) errors.push(`excluded 里的 ${JSON.stringify(v)} 不是精确 SemVer 版本`)
    else if (semver.satisfies(v, range, opts)) errors.push(`excluded 版本 ${v} 被 engines.dsh 错误接受`)
    else lines.push(`PASS excluded  ${v}`)
  }
}

// 运行中 DSH 的版本（本机可由 DSH_INSTALL_DIR 读；CI 上通常没有，会跳过）
const argv = process.argv.slice(2)
const i = argv.indexOf('--runtime')
let runtime = i >= 0 ? argv[i + 1] : undefined
if (!runtime && process.env.DSH_INSTALL_DIR) {
  try {
    runtime = JSON.parse(fs.readFileSync(path.join(process.env.DSH_INSTALL_DIR, 'package.json'), 'utf8')).version
  } catch {}
}
if (runtime) {
  if (semver.valid(runtime) === null) errors.push(`运行中的 DSH 版本不是合法 SemVer: ${runtime}`)
  else if (!semver.satisfies(runtime, range, opts)) errors.push(`运行中的 DSH ${runtime} 不在 engines.dsh 范围内`)
  else lines.push(`PASS runtime   ${runtime} (DSH 运行时)`)
}

if (errors.length) {
  console.error('DSH compatibility check FAILED:')
  for (const e of errors) console.error('  - ' + e)
  process.exit(1)
}
console.log('DSH compatibility check OK')
for (const l of lines) console.log('  ' + l)
