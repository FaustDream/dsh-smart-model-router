# 上架、发布与更新

> 目标：**以后只改 `smart-model-router/` 的代码**。改完 bump 版本 → commit → push，其余（测试、GitHub Release、Discover 索引、dshmarket 可见的新版本）全自动。
>
> 全中文操作技能见 `.dsh/skills/dsh-smart-model-router-release/SKILL.md`（技能名 `dsh-smart-model-router-release`），在本工作区调用技能即可获得完整流程与规范。

## 1. 一次性上架（已由本仓库的配置与 PR 完成）

插件市场有两条独立的曝光通道，本仓库两边都接了：

### A. dshmarket 社区市场（12,000+ 插件的那一个）

`dshmarket` 自己的插件列表来自精选列表仓库 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)，
不来自 dshmarket 自己的仓库。上架就是在那个仓库提一个 **只加一个文件** 的 PR。

- 已提交：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26191>
- PR 文件：`data/plugins/FaustDream__dsh-smart-model-router.yml`

```yaml
url: https://github.com/FaustDream/dsh-smart-model-router
name: FaustDream/dsh-smart-model-router
category: model
description:
  en: 'Task-aware model router: routes screenshots to cheap vision models, summarizes long documents with a cheap model, runs subagents on economy models, and switches by peak and off-peak.'
  zh: '按场景自动选便宜模型：截图走低成本视觉模型、长文档交便宜模型粗加工、子智能体用经济模型，并按高峰/空闲切换。'
icon: ...（可选，仅 GitHub 图床的 png/jpg/jpeg/webp）
tarball: https://github.com/FaustDream/dsh-smart-model-router/releases/latest/download/dsh-smart-model-router.tgz
```

PR 的自动门槛：`dsh.bundle.patch` 声明、仓库创建满 1 天、`description.en` 单行、文件名 slug 与 url 一致、
`category` 合法、`icon`/`tarball` 是 GitHub 托管的对应格式。人工看：描述是否属实、分类是否贴切、代码是否真实。
另外给仓库打 `dsh-plugin` topic。**合入后 dshmarket 与 awesome-dsh-plugin.com 自动收录（约 1 天）。**
以后改版本/更新说明**不需要**再提 PR（dshmarket 会读仓库与 Release），只有改描述/截图/分类才要改这一个文件。

### B. DSH 内建「发现 / Discover」的插件索引源

`site/index.json` 就是 DSH 的 **format 1** 插件索引（和 `dsh-local-plugins` 同一套）。在
**插件 → 发现 → 索引源 → 添加索引源** 填：

```
https://cdn.jsdelivr.net/gh/FaustDream/dsh-smart-model-router@main/site/index.json
```

索引里每个版本都带 `engines.dsh`，Discover 会按运行中的 DSH 版本自动挑兼容版本；`source.type: git` 的
`commit` 会在每次发版时由 workflow 更新为当次提交，所以「有新版本」会出现。`icon` 用仓库内 SVG 内联成
base64 data URL（不依赖第三方图床）。

### C. GitHub Release tarball（所有市场也用它）

- 固定版本：`https://github.com/FaustDream/dsh-smart-model-router/releases/download/v1.4.0/dsh-smart-model-router-1.4.0.tgz`
- 永远最新：`https://github.com/FaustDream/dsh-smart-model-router/releases/latest/download/dsh-smart-model-router.tgz`
  （workflow 每次会额外复制一个**不带版本号**的资产，`latest/download/` 才不会过期 404）
- 命令行：`dsh plugin --profile <profile> add https://github.com/FaustDream/dsh-smart-model-router/releases/latest/download/dsh-smart-model-router.tgz`
  或 `dsh plugin --profile <profile> add github:FaustDream/dsh-smart-model-router`

### 不能走 npm 的原因

npm 上的 `dsh-smart-model-router` 已被别人占用（`DreamZhongJu/dsh-smart-model-router`，0.1.0）。
本仓库**不设 NPM_TOKEN，不 npm publish**。想上 npm 就走 scope，例如 `@faustdream/dsh-smart-model-router`：
要同时改 package.json 的 `name`、cordis.patch.yml 里的 `name:`、profile 里 link 的键。不改也能正常从
git / Release tarball 安装与更新（dsh-local-suite 就是这样）。

## 2. 日常发一个更新（只做这三步）

```powershell
cd 'D:\DSH插件\智能模型路由'
node scripts/bump-version.mjs patch        # 或 minor / major / 1.5.0
git add -A
git commit -m "release: v1.4.1"
git push
```

`push` 到 `main` 后 `.github/workflows/release.yml` 自动做：

1. `npm ci` + `node scripts/check-compat.mjs`（engines.dsh 与 compat.json 一致、兼容声明合法）
2. `node --check`、`test-pure.mjs`(148)、`scenario-tests.mjs`(385)、`smoke-client.mjs`(30)、`stress-tests.mjs 40` — 任一失败就不发版
3. 校验清单：`private` 必须已移除、`dsh.bundle.patch`、`engines.dsh`、必需文件都在
4. `npm pack` → GitHub Release `v<version>`（带 `dsh-smart-model-router-<version>.tgz` 和一个固定名 `dsh-smart-model-router.tgz`）
5. `node scripts/update-index.mjs` → 把新版本追加进 `site/index.json`（旧版本全保留）→ 机器人 commit 回 `main`（`[skip ci]`）
6. 同版本已存在 tag（说明版本没改）则整个发布跳过，只跑兼容门禁

检查结果：

```powershell
gh run list -R FaustDream/dsh-smart-model-router --limit 5
gh release view v1.4.1 -R FaustDream/dsh-smart-model-router
```

旧版本 DSH 用户仍可装旧版（索引保留所有历史版本）。dshmarket 的「更新」按钮会看到新 commit / 新 tarball。
**不需要**手动改 `site/index.json`，也**不需要**再给 awesome-dsh-plugin 提 PR。

## 3. 兼容（细节见 COMPATIBILITY.md）

- 声明只有一处：`smart-model-router/package.json` → `engines.dsh` = `>=0.3.0-rc.3 <0.4.0-0`
- 矩阵：`compat.json`（verified / excluded），CI 的 `scripts/check-compat.mjs` 每次发布前校验
- 新 DSH 版本出来：`.github/workflows/dsh-release-watch.yml` 每周查 npm 的 `@deepseek-ai/dsh` 版本，
  出现比 verified 新的版本就开 issue 提醒；按 `COMPATIBILITY.md` 的流程验证后改 compat.json 与范围，再 bump 发布。

## 4. 文件索引

| 文件 | 作用 |
|---|---|
| `smart-model-router/package.json` | name/version/engines.dsh/dsh.bundle/client 等唯一真源 |
| `compat.json` | 兼容矩阵（verified/excluded） |
| `scripts/check-compat.mjs` | 兼容门禁（CI + 可 `--runtime` 断言运行版本） |
| `scripts/bump-version.mjs` | 改版本号（只改 package.json 的 version） |
| `scripts/update-index.mjs` | 把当前版本写进 `site/index.json`（format 1 索引） |
| `scripts/watch-dsh-release.mjs` | 查 npm 上有没有更新的 DSH 版本 |
| `.github/workflows/release.yml` | 发版主流程 |
| `.github/workflows/dsh-release-watch.yml` | 每周 DSH 新版本提醒 |
| `site/index.json` | DSH Discover 可用的插件索引（自动维护） |
| `COMPATIBILITY.md` | 兼容范围说明与加版本流程 |
