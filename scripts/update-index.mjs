// Generates site/index.json (DSH plugin market index, format 1) from the
// package manifest, locale metadata, and the current Git commit.
// Used by .github/workflows/release.yml on every version release.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = path.join(root, 'smart-model-router')
const pkgFile = path.join(pkgDir, 'package.json')
const iconFile = path.join(pkgDir, 'icon.svg')
const indexPath = path.join(root, 'site', 'index.json')
const repoUrl = 'https://github.com/FaustDream/dsh-smart-model-router'
const repoPath = 'smart-model-router'

const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'))
const en = JSON.parse(fs.readFileSync(path.join(pkgDir, 'locale', 'en.json'), 'utf8')).meta
const zh = JSON.parse(fs.readFileSync(path.join(pkgDir, 'locale', 'zh.json'), 'utf8')).meta

const dshRange = pkg.engines?.dsh
if (typeof dshRange !== 'string' || !dshRange.trim()) {
  throw new Error('smart-model-router/package.json must declare a non-empty engines.dsh range')
}
if (pkg.private) {
  throw new Error('smart-model-router/package.json must not be private for a public index')
}

const commit = (process.env.GITHUB_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim())
if (!/^[0-9a-f]{40}$/.test(commit)) {
  throw new Error(`Expected a 40-hex Git commit SHA, got: ${commit}`)
}

const icon = `data:image/svg+xml;base64,${fs.readFileSync(iconFile).toString('base64')}`
const timestamp = Number(process.env.PUBLISH_TIMESTAMP) || Math.floor(Date.now() / 1000)

const versionEntry = {
  version: pkg.version,
  publishTimestamp: timestamp,
  source: {
    type: 'git',
    url: repoUrl,
    commit,
    path: repoPath,
  },
  engines: { dsh: dshRange },
}

let index
try {
  index = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
} catch {
  index = {
    format: 1,
    title: { en: 'FaustDream DSH plugins', zh: 'FaustDream 的 DSH 插件' },
    description: {
      en: 'DSH bundles maintained by FaustDream, installable from Discover.',
      zh: 'FaustDream 维护的 DSH 插件合集，可在「发现 / Discover」中直接安装。',
    },
    plugins: [],
  }
}

if (index.format !== 1 || !Array.isArray(index.plugins)) {
  throw new Error('Invalid existing site/index.json: format must be 1 and plugins an array')
}

let plugin = index.plugins.find((p) => p.name === pkg.name)
if (!plugin) {
  plugin = { name: pkg.name, versions: [] }
  index.plugins.push(plugin)
}

plugin.title = { en: en.title, zh: zh.title }
plugin.description = { en: en.description, zh: zh.description }
plugin.icon = icon
plugin.author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name
plugin.homepage = pkg.homepage
plugin.repository = { url: repoUrl, directory: repoPath }

const others = plugin.versions.filter((v) => v.version !== pkg.version)
plugin.versions = [versionEntry, ...others].sort((a, b) => b.publishTimestamp - a.publishTimestamp)

fs.mkdirSync(path.dirname(indexPath), { recursive: true })
fs.writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
console.log(`Updated ${path.relative(root, indexPath)} with ${pkg.name}@${pkg.version} (git, dsh ${dshRange})`)
