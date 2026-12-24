#!/usr/bin/env node
// 改版本号的唯一入口。只改 smart-model-router/package.json 的 version。
// 用法: node scripts/bump-version.mjs patch|minor|major
//       node scripts/bump-version.mjs 1.5.0
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkgFile = path.join(root, 'smart-model-router', 'package.json')
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'))
const arg = process.argv[2]
if (!arg || arg === '--help' || arg === '-h') {
  console.log('Usage: node scripts/bump-version.mjs <patch|minor|major|x.y.z>')
  process.exit(arg ? 0 : 1)
}

const current = pkg.version
const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(current)
if (!m) throw new Error(`当前版本不是 SemVer: ${current}`)

let next
if (arg === 'patch' || arg === 'minor' || arg === 'major') {
  const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])]
  next = arg === 'major' ? `${maj + 1}.0.0` : arg === 'minor' ? `${maj}.${min + 1}.0` : `${maj}.${min}.${pat + 1}`
} else if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(arg)) {
  next = arg
} else {
  throw new Error(`不认识的版本参数: ${arg}`)
}
if (next === current) throw new Error('新版本与当前版本相同')

pkg.version = next
fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
console.log(`version: ${current} -> ${next}`)
console.log('下一步: git add -A && git commit -m "release: v' + next + '" && git push')
console.log('push 后 GitHub Actions 会自动测试、建 GitHub Release、更新 site/index.json。')
