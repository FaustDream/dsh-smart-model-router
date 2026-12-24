#!/usr/bin/env node
// 检查 npm 上是否出现了比 compat.json latest-verified 更新的 @deepseek-ai/dsh 版本。
// 由 .github/workflows/dsh-release-watch.yml 每周跑，有新华 => 开 issue 提醒人工验证兼容性。
// 只读、不改任何文件。
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const matrix = JSON.parse(fs.readFileSync(path.join(root, 'compat.json'), 'utf8'))
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const raw = execFileSync(npmCmd, ['view', '@deepseek-ai/dsh', 'versions', '--json'], { encoding: 'utf8' })
const versions = JSON.parse(raw)
const list = Array.isArray(versions) ? versions : [versions]

const verified = new Set(matrix.verified)
const highestVerified = [...matrix.verified].sort(semver.rcompare)[0]
const fresh = list.filter((v) => semver.valid(v) && !verified.has(v) && semver.gt(v, highestVerified)).sort(semver.compare)

const out = process.env.GITHUB_OUTPUT
if (out) {
  fs.appendFileSync(out, `has_new=${fresh.length > 0 ? 'true' : 'false'}\n`)
  fs.appendFileSync(out, `new_versions=${fresh.join(', ')}\n`)
}
console.log(`highest verified: ${highestVerified}`)
console.log(`newer @deepseek-ai/dsh versions (${fresh.length}): ${fresh.join(', ') || '(none)'}`)
for (const v of fresh) {
  console.log(`  ${v}  in-range=${semver.satisfies(v, matrix.range, { includePrerelease: true })}`)
}
