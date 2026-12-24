---
name: 智能模型路由插件发布与更新
description: 智能模型路由插件的上架、发版、日常更新与 DSH 版本兼容维护全流程规范：版本号递增、测试与兼容门禁、发行包与发布页、发现页索引、社区精选列表投稿、故障排查。凡涉及本插件的发布、更新、兼容声明与上架条目，都必须使用本技能。
---

# 智能模型路由插件 · 上架、发版与兼容维护规范

本技能是「智能模型路由」插件发布与更新的**唯一操作手册**。目标：用户只做插件功能开发，上架、发版、索引、兼容声明与后续更新全部按本技能自动完成，且所有说明与产出全中文。

## 0. 红线（不可违反）

1. **不走 npm publish**：npm 上的 `dsh-smart-model-router` 已被他人占用（`DreamZhongJu/dsh-smart-model-router` 0.1.0）。本插件只通过 GitHub Release 压缩包与 Git 安装，仓库**不设 `NPM_TOKEN`**。
2. **不手工编辑 `site/index.json`**：它由 `scripts/update-index.mjs` 在发版时自动生成并由机器人提交回 `main`。手工改会与 workflow 冲突、丢失历史版本或写错 commit。
3. **不手工编辑 awesome-dsh-plugin 的 README**：那边只提一个 `data/plugins/<owner>__<repo>.yml` 文件，README 由上游脚本生成。
4. **不绕过兼容门禁**：`scripts/check-compat.mjs` 失败时不得发版、不得申请版本豁免；先修 `engines.dsh` 与 `compat.json`。
5. **不在没有实测的情况下放宽兼容范围**：`engines.dsh` 的范围改变必须经过「读升级指南 → 用目标 DSH 实装 → 跑全量测试」，再改声明。
6. **不泄露凭据**：不得把 `gh` token、npm token、用户 API Key 写进仓库、技能或提交信息。

## 1. 固定事实（不要猜，直接用）

| 项 | 值 |
|---|---|
| 工作目录 | `D:\DSH插件\智能模型路由` |
| 插件目录 | `D:\DSH插件\智能模型路由\smart-model-router` |
| 包名 / 当前版本 | `dsh-smart-model-router` / `1.4.0`（以 `smart-model-router/package.json` 为准） |
| GitHub 仓库 | `https://github.com/FaustDream/dsh-smart-model-router`（公开，默认分支 `main`，已打 `dsh-plugin` topic） |
| 本机安装方式 | `~/.dsh/profiles/desktop/package.json` 里 `dsh-smart-model-router: link:D:\DSH插件\智能模型路由\smart-model-router`，改文件即生效，需重载插件 |
| 当前运行 DSH | `0.3.0-rc.5`（用 `cordis_inspect` 的 `host/Runtime/getVersion` 确认） |
| 兼容范围 | `>=0.3.0-rc.3 <0.4.0-0`，已验证 `0.3.0-rc.3`、`0.3.0-rc.4`、`0.3.0-rc.5` |
| dshmarket 上架 PR | `https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26191`（PR check 已通过；仓库满 1 天后由维护者合并，合并后约 1 天生效） |
| Discover 索引源 | `https://cdn.jsdelivr.net/gh/FaustDream/dsh-smart-model-router@main/site/index.json` |
| 固定名 Release 压缩包 | `https://github.com/FaustDream/dsh-smart-model-router/releases/latest/download/dsh-smart-model-router.tgz` |
| 带版本 Release 压缩包 | `https://github.com/FaustDream/dsh-smart-model-router/releases/download/v<版本>/dsh-smart-model-router-<版本>.tgz` |
| 命令行安装 | `dsh plugin --profile <profile> add github:FaustDream/dsh-smart-model-router` |
| Git 身份 / CLI | `git` 已配 `凌致 <935411629@qq.com>`，`gh` 已登录 `FaustDream`（具备 repo / workflow 权限） |
| 发布主流程 | `.github/workflows/release.yml`（由 push 到 `main` 或手动 dispatch 触发） |
| 新 DSH 提醒 | `.github/workflows/dsh-release-watch.yml`（每周一 02:17 UTC 查 npm 上 `@deepseek-ai/dsh` 新版本） |
| 详细文档 | `RELEASING.md`（上架/发布）、`COMPATIBILITY.md`（兼容）、`CHANGELOG.md`（版本记录）、`开发文档.md`（功能与接手） |

## 2. 文件职责与唯一真源

| 文件 | 谁维护 | 说明 |
|---|---|---|
| `smart-model-router/package.json` | 人工 / `scripts/bump-version.mjs` | **唯一真源**：`version`、`engines.dsh`、`dsh.bundle.patch`、`dsh.client`、`exports`、`files`、展示元数据。发布前必须去掉 `"private": true` |
| `smart-model-router/cordis.patch.yml` | 人工 | 插件配置行 `smart-model-router` 与默认运行值，内含火山方舟默认模型配置 |
| `smart-model-router/index.js` / `client.js` | 人工 | Host 端与客户端实现 |
| `smart-model-router/locale/zh.json`、`en.json` | 人工 | 插件标题/描述，也是 Discover 索引的 `title`/`description` 来源 |
| `smart-model-router/icon.svg` | 人工 | 插件图标，Discover 索引内联为 base64 SVG |
| `assets/icon-180.png` | 人工 | 180px 位图，专供 awesome-dsh-plugin 条目的 `icon:` 字段（该列表不收 SVG） |
| `compat.json` | 人工（加验证版本时） | DSH 兼容矩阵：`range` 必须与 `engines.dsh` 完全一致；`verified` 已验证版本；`excluded` 必须被拒绝的越界样本 |
| `scripts/check-compat.mjs` | 稳定 | 兼容门禁：校验范围合法、与 `compat.json` 一致、verified 全在内、excluded 全在外，有 `DSH_INSTALL_DIR` 时再断言当前运行版本 |
| `scripts/bump-version.mjs` | 稳定 | 只改 `smart-model-router/package.json` 的 `version`，并打印下一步命令 |
| `scripts/update-index.mjs` | 稳定 | 由当前 `package.json` + locale + icon + `GITHUB_SHA` 生成 `site/index.json`，保留所有历史版本 |
| `scripts/watch-dsh-release.mjs` | 稳定 | 查 npm 是否有比 `compat.json` 已验证版本更新的 `@deepseek-ai/dsh`，供每周提醒 workflow 使用 |
| `site/index.json` | **自动生成** | DSH Discover 的 format 1 插件索引，含每个版本的 `engines.dsh` 与 commit 固定的 git 安装源 |
| `.github/workflows/release.yml` | 稳定 | 测试 → 校验 → `npm pack` → GitHub Release → 更新并回提 `site/index.json` |
| `.github/workflows/dsh-release-watch.yml` | 稳定 | 每周检查新 DSH 版本并开 issue |
| `RELEASING.md` / `COMPATIBILITY.md` / `CHANGELOG.md` | 人工 | 发布说明、兼容说明、版本变更说明；与本技能同步维护 |

## 3. 日常发一个更新（最常用，三步）

用户改完 `smart-model-router/` 的功能后，执行：

```powershell
cd 'D:\DSH插件\智能模型路由'
node scripts/bump-version.mjs patch        # 修复用 patch，新功能用 minor，破坏性用 major，也可直接给 1.5.0
git add -A
git commit -m "release: v<新版本>"
git push
```

`push` 后 `.github/workflows/release.yml` 自动完成：

1. `npm ci` + `node scripts/check-compat.mjs`
2. 全量测试（`node --check`、`test-pure.mjs`、`scenario-tests.mjs`、`smoke-client.mjs`、`stress-tests.mjs 40`），任一失败即停止发版
3. 清单校验（非 `private`、有 `dsh.bundle.patch`、`engines.dsh`、必需文件齐全）
4. `npm pack` → 创建 GitHub Release `v<版本>`，附 `dsh-smart-model-router-<版本>.tgz` 与固定名 `dsh-smart-model-router.tgz`
5. 运行 `scripts/update-index.mjs` → 把新版本（含当前 commit 与 `engines.dsh`）追加到 `site/index.json`，历史版本全部保留 → 机器人以 `[skip ci]` 提交回 `main`

**幂等保障**：若该版本的 tag 已存在（例如只改了文档未 bump 版本），workflow 只跑兼容门禁，跳过测试、打包、Release 与索引更新。

### 验证发布结果

```powershell
# 查看 workflow 结果
gh run list -R FaustDream/dsh-smart-model-router --limit 5
gh run view <run-id> -R FaustDream/dsh-smart-model-router

# 查看 Release 与附件
gh release list -R FaustDream/dsh-smart-model-router
gh release view v<版本> -R FaustDream/dsh-smart-model-router --json assets,url

# 本地同步机器人提交的索引
cd 'D:\DSH插件\智能模型路由'
git pull --ff-only
node -e "const i=require('./site/index.json'); console.log(i.plugins[0].versions.map(v=>v.version+' '+v.engines.dsh))"
```

### 本机热重载（link 包不会自动替换运行中的 Host）

本机 profile 是 link 安装，改文件后需要重载插件才能生效：

1. 先确认 `smartSessions=0`（避免影响正在进行的智能会话）。
2. 用 `plugin_manager` 的 `set_plugin` 把 `include:smart-model-router` 先 `enabled: false` 再 `enabled: true`（或在 DSH 插件页关开一次）。
3. 前端页面可能需刷新一次。

### 用户侧如何拿到更新

- **dshmarket**：已安装插件的「更新」按钮会看到新 commit / 新 tarball（仓库合并进精选列表后）。
- **Discover 索引源**：索引里同插件出现新版本条目，且 `engines.dsh` 与当前 DSH 兼容时显示「有新版本」；旧版 DSH 仍可安装索引中保留的历史兼容版本。
- **手动**：下载固定名 Release tarball 重新添加，或 `dsh plugin --profile <profile> add github:FaustDream/dsh-smart-model-router`。

## 4. DSH 版本兼容规范

### 4.1 唯一生效的声明

`smart-model-router/package.json` 的 `engines.dsh`，当前为：

```
>=0.3.0-rc.3 <0.4.0-0
```

DSH 读它（`@deepseek-ai/dsh-app-boot` 的 `evaluatePluginCompatibility`），用 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })` 判断。不通过返回 `incompatible-version` 并附 `runtimeVersion`、`requirements`。

必须牢记的规则：

- 有 `engines.dsh` 时**只看它**，`peerDependencies` 里的 `@deepseek-ai/dsh*` 会被忽略；没有 `engines.dsh` 才退回检查 peer。
- 空字符串 / 非法范围 / `workspace:` 范围 = 拒绝所有版本；非字符串 = 清单格式错误。
- **预发布参与匹配**：下界必须原样带预发布后缀。写 `^0.3.0` 会拒绝 `0.3.0-rc.5`；`>=0.3.0-rc.3` 才会接受。
- **上界必须写 `<0.4.0-0`**：在 `includePrerelease: true` 下 `<0.4.0` 会放行 `0.4.0-alpha.1`；`<0.4.0-0` 才会把 0.4 线的预发布挡在外面。
- node-semver 只有范围内某个比较符与版本的 `major.minor.patch` 元组一致且自身带预发布标签时才放行预发布；宽泛的 peer range 如 `>=0.0.1-rc.1 <0.2.0` 会静默排除所有预发布，不要用这种写法。

### 4.2 兼容矩阵与门禁

`compat.json` 示例（当前值）：

```json
{
  "range": ">=0.3.0-rc.3 <0.4.0-0",
  "verified": ["0.3.0-rc.3", "0.3.0-rc.4", "0.3.0-rc.5"],
  "excluded": ["0.3.0-rc.2", "0.4.0-alpha.1"]
}
```

| DSH 版本 | 结论 |
|---|---|
| 0.3.0-rc.3 | 已验证（最低支持） |
| 0.3.0-rc.4 | 已验证 |
| 0.3.0-rc.5 | 已验证（当前运行版本） |
| 0.3.0 ~ 0.3.x | 在范围内 |
| 0.3.0-rc.2 及更早 | 范围拒绝 |
| 0.4.0-alpha.1 | 范围拒绝（0.4 未验证） |

本地随时可跑：

```powershell
cd 'D:\DSH插件\智能模型路由'
node scripts/check-compat.mjs                          # 声明与矩阵一致性
node scripts/check-compat.mjs --runtime 0.3.0-rc.5     # 再断言指定运行版本
```

### 4.3 支持一个新 DSH 版本（标准五步）

1. **读升级指南**：读目标 DSH 安装目录的 `docs/upgrade-guide/README.md`。`v<T>` 一节描述「从 vT 升到下一个版本」的破坏，从当前最低支持版一格一格读到目标前一格，只挑与本插件用到的 API 相关的条目（`ctx.get`、`ctx.on`、`ctx.effect`、`webServer.register`、`tools.register`、`ctx.slots.*`、`dsh.client` 注入包）。可用 DSH 运行时读 ASAR 内文件：
   ```powershell
   $env:ELECTRON_RUN_AS_NODE='1'
   & $env:DSH_NODE_EXECUTABLE -e "console.log(require('node:fs').readFileSync(process.argv[1],'utf8'))" -- "$env:DSH_INSTALL_DIR\docs\upgrade-guide\README.md"
   ```
2. **实装与实测**：用目标 DSH 版本加载本插件（如在干净 profile 里 `dsh plugin --profile <test> add github:FaustDream/dsh-smart-model-router`），并跑全套本地测试（见第 6 节）；检查 `mode/effectiveMode/selftest.passed` 与界面入口。
3. **改声明**：把新版本加入 `compat.json` 的 `verified`；若需要调整上下界，同时改 `smart-model-router/package.json` 的 `engines.dsh` 和 `compat.json` 的 `range`，两者必须逐字一致；必要时把不应支持的版本加入 `excluded`。
4. **跑门禁并发布**：`node scripts/check-compat.mjs` → `node scripts/bump-version.mjs patch` → commit → push。发布出的 `site/index.json` 的 `engines.dsh` 自动跟随 package.json。
5. **同步文档**：更新 `COMPATIBILITY.md` 的表格与 `CHANGELOG.md`。

### 4.4 每周新版本提醒

`dsh-release-watch.yml` 每周一查 npm `@deepseek-ai/dsh` 版本，出现比 `compat.json` 已验证版本更新的版本就开 issue。看到该 issue 时按第 4.3 节处理；验证完成后关闭 issue。当前已知 `0.4.0-alpha.1` 在范围外，等 0.4 稳定且实测后再决定是否扩展。

## 5. 首次上架 / 条目修复（当 PR 未合并或被拒时）

市场曝光有两条独立通道，都已配置好，通常**不需要重复上架**；只有条目丢失、被拒或需要改展示信息时才按本节处理。

### 5.1 dshmarket 社区市场（12,000+ 插件）

列表来自 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)，**不是** dshmarket 自己的仓库。提交方式：在 `FaustDream/awesome-dsh-plugin` 的分支上只新增一个文件 `data/plugins/FaustDream__dsh-smart-model-router.yml`，再向上游提 PR。

当前条目内容（已提交为 PR #26191）：

```yaml
url: https://github.com/FaustDream/dsh-smart-model-router
name: FaustDream/dsh-smart-model-router
category: model
description:
  en: 'Task-aware model router: routes screenshots to low-cost vision models, summarizes long documents with a cheap model, runs subagents on economy models, and switches by peak and off-peak time.'
  zh: '按场景自动选便宜模型：截图走低价视觉模型、长文档经便宜模型摘要、子智能体用经济模型，并按高峰/空闲时段切换。'
icon: https://raw.githubusercontent.com/FaustDream/dsh-smart-model-router/main/assets/icon-180.png
tarball: https://github.com/FaustDream/dsh-smart-model-router/releases/latest/download/dsh-smart-model-router.tgz
```

规则要点：

- 文件名必须与 `url` 推出的 slug 一致：`owner__repo.yml` 或 `owner__repo--subpath.yml`。
- `category` 取合法值之一（本插件为 `model`）；`description.en` 必填、单行、以句号结尾，含 `: ` 要加引号；描述必须属实（维护者会读代码核对）。
- `icon` 必须是 GitHub 托管的位图（png/jpg/jpeg/webp），不收 SVG；`assets/icon-180.png` 由 `smart-model-router/icon.svg` 渲染而来。
- `tarball` 必须指向 GitHub Release 的 `.tgz`；用 `latest/download/dsh-smart-model-router.tgz` 这种**不带版本号**的固定名资产，避免下个版本 404。
- `dsh.bundle.patch` 必须在 `package.json` 中声明（仅 `dsh.client` 会被拒）；仓库建满 1 天；仓库有 `dsh-plugin` topic。
- 一个 PR 最多 3 条；不要改 README、不要碰别人的条目。
- 合并后站点与 dshmarket 自动重建收录（约 1 天）；以后改版本不需要重新提 PR，只有改描述/图标/分类才更新这个 yml。

查看状态：

```powershell
gh pr view 26191 --repo awesome-dsh-plugin/awesome-dsh-plugin --json state,labels,comments,statusCheckRollup
gh run list --repo awesome-dsh-plugin/awesome-dsh-plugin --limit 5
```

若被维护者打 `held: author`：在同一分支推送修改，再留**一条**评论说明改了什么，不要反复推送或催问。

### 5.2 DSH 内建「发现 / Discover」索引源

用户在 **插件 → 发现 → 索引源** 添加：

```
https://cdn.jsdelivr.net/gh/FaustDream/dsh-smart-model-router@main/site/index.json
```

`site/index.json` 是 format 1 索引：`versions[]` 含 `version`、`publishTimestamp`、`source`（commit 固定的 git URL + `path: smart-model-router`）、`engines.dsh`；`icon` 是仓库内 SVG 的 base64 data URL。用 DSH 自带校验器验证：

```powershell
$env:ELECTRON_RUN_AS_NODE='1'
$script = @'
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
const pkg=path.join(process.env.DSH_INSTALL_DIR,'..','dsh-plugin-market-index','package.json');
import(pathToFileURL(path.resolve(path.dirname(pkg),JSON.parse(fs.readFileSync(pkg,'utf8')).main||'index.js')).href).then(m=>{
  const idx=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));
  const out=m.parseMarketIndex(idx,'https://cdn.jsdelivr.net/gh/FaustDream/dsh-smart-model-router@main/site/index.json');
  console.log('INDEX VALID', out.plugins.length, out.plugins[0].versions.length);
  console.log(m.marketInstallTarget(out.plugins[0].name,out.plugins[0].versions[0]));
}).catch(e=>{console.error(e);process.exit(1)});
'@
& $env:DSH_NODE_EXECUTABLE -e $script -- 'D:/DSH插件/智能模型路由/site/index.json'
```

## 6. 本地测试与质量门禁

在插件目录执行（CI 用仓库根 `npm ci` 提供的 `@deepseek-ai/schemastery` 与 `semver`；本机也可把 `DSH_PROFILE_DIR` 指向仓库根）：

```powershell
cd 'D:\DSH插件\智能模型路由'
npm ci --no-audit --no-fund
node scripts/check-compat.mjs

cd 'smart-model-router'
$env:DSH_PROFILE_DIR='D:\DSH插件\智能模型路由'
node --check index.js
node --check client.js
node test-pure.mjs              # 基线 148/148
node scenario-tests.mjs         # 基线 385/385
node smoke-client.mjs           # 基线 30/30
node stress-tests.mjs 40 20261224   # 基线 40 轮全过
```

测试基线随功能迭代增长，只增不减；若数值下降先查是不是用例被误删。`scenario-tests.mjs` 会建隔离临时 profile（junction 复用 `node_modules`），不要并发跑两个会建 junction 的脚本。

## 7. 故障排查（按现象）

| 现象 | 原因与处理 |
|---|---|
| workflow 没跑 / 跑了但跳过 Release | 检查是否 push 到 `main`；若 tag `v<版本>` 已存在说明版本没 bump，workflow 幂等跳过。用 `node scripts/bump-version.mjs patch` 升版本再推 |
| `Check DSH compatibility declaration` 失败 | `engines.dsh` 与 `compat.json` 不一致或范围非法；按第 4 节修，不要用豁免绕过 |
| 测试步骤失败 | 本地按第 6 节复跑定位；测试未全绿不得发版 |
| `site/index.json` 没更新 | 看 workflow 的 `Update Discover market index` 与 `Commit updated Discover market index` 步骤；机器人提交带 `[skip ci]` 属正常；本地 `git pull --ff-only` 同步 |
| 上架 PR check 红 | 逐项看 `gh run view --job <id>`：仓库年龄不足 1 天（等，不要空提交）、`dsh.bundle.patch` 缺失、文件名 slug 不对、`icon` 不是 GitHub 位图、`tarball` 不是 GitHub `.tgz`、描述含 `: ` 未加引号 |
| dshmarket 搜不到 | PR 尚未合并或合并后站点尚未重建（约 1 天）；也可先让用户通过 Discover 索引源或 Release tarball 安装 |
| jsDelivr 索引还是旧版本 | CDN 缓存延迟，稍后重试；或临时用 `https://raw.githubusercontent.com/FaustDream/dsh-smart-model-router/main/site/index.json` 验证源文件内容 |
| 安装报 `incompatible-version` | 对照 `runtimeVersion` 与 `requirements` 与 `compat.json`；旧版 DSH 可从索引里安装兼容的历史版本；不要给插件加版本豁免 |
| 本机改了代码但界面没变 | 本插件是 link 安装，按第 3 节「本机热重载」关开一次 `include:smart-model-router`，并刷新前端页面 |

## 8. 维护本技能

- 技能文件：`D:\DSH插件\智能模型路由\.dsh\skills\智能模型路由插件发布与更新\SKILL.md`（项目级，名称与描述均为中文）。
- 每次改动关键流程（workflow、脚本、兼容范围、仓库地址、上架 PR 号）时，同步更新本技能与 `RELEASING.md`、`COMPATIBILITY.md`，并把版本号/日期更新到 `CHANGELOG.md`。
- 修改后用 `local_suite_skills` 的 `list` 检查技能是否出现在项目级列表且名称、描述为中文。注意 DSH 的 frontmatter 校验器要求 `name` 为 ASCII 短横线格式，所以中文名会显示 `invalid-frontmatter` 警告（与本机已有的「技能体检与减负规划」等中文名技能一致），不影响目录展示与自动匹配；若需消除该警告，可把 `name` 与目录名改为英文标识，描述继续保留中文。
- 本技能文件在仓库内，随普通 commit 一起提交推送即可（`.gitignore` 未排除 `.dsh/skills`）。
