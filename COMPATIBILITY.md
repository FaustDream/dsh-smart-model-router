# DSH 版本兼容

## 唯一生效的声明

**`smart-model-router/package.json` → `engines.dsh`**：

```
>=0.3.0-rc.3 <0.4.0-0
```

DSH 在安装/启用插件时读它（`@deepseek-ai/dsh-app-boot` 的 `evaluatePluginCompatibility`），用 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })` 判断。不通过时返回 `incompatible-version`，带 `runtimeVersion` 和 `requirements`。

- 有 `engines.dsh` 时**只看它**，`peerDependencies` 里的 `@deepseek-ai/dsh*` 会被忽略（没有 `engines.dsh` 才会退回去看 peer 依赖）。
- 空字符串 / 非法范围 / `workspace:` 范围 = 拒绝所有版本；非字符串 = 清单格式错误。
- 预发布版本参与匹配：写范围时**下界要带预发布后缀**（`0.3.0-rc.3`），否则 `0.3.0-rc.5` 会被静默排除。
- 上界必须写 `<0.4.0-0`：写 `<0.4.0` 会让 `0.4.0-alpha.1` 也满足（includePrerelease 下 `0.4.0-alpha.1 < 0.4.0`）。`-0` 才能把 0.4 线的预发布挡在外面。

## 当前兼容矩阵（与 `compat.json` 同步）

| DSH 版本 | 结果 | 依据 |
|---|---|---|
| 0.3.0-rc.3 | ✅ 已验证（最低支持） | `engines.dsh` 下界；原 README 的「需要 0.3.0-rc.3 及以上」 |
| 0.3.0-rc.4 | ✅ 已验证 | 原 README 记录的验证版本 |
| 0.3.0-rc.5 | ✅ 已验证（当前运行版本，2026-12-24） | 本机 DSH 0.3.0-rc.5 加载本插件；全量测试通过 |
| 0.3.0 ~ 0.3.x 之后补丁版 | ✅ 在范围内（同上界） | 范围包含，发版后可直接安装 |
| 0.4.0-alpha.1 | ❌ 不支持（范围拒绝） | 未验证 0.4 的 API；等升级指南/实测后再说 |
| 0.3.0-rc.2 及更早 | ❌ 不支持（范围拒绝） | 下界之外（0.3.0-rc.2 的升级指南有破坏性改动） |

`compat.json` 的 `verified` 是 `scripts/check-compat.mjs`（CI 每次发布必跑）逐条校验的版本；`excluded` 是必须被 range 拒绝的越界样本。

## 每次发布都会跑的兼容门禁

```sh
node scripts/check-compat.mjs                 # 校验 range 合法、与 compat.json 一致、verified 全在范围内、excluded 全在范围外
node scripts/check-compat.mjs --runtime 0.3.0-rc.5   # 再断言当前运行版本在范围内
```

有 `DSH_INSTALL_DIR` 的 DSH shell 里会自动读取运行中的 DSH 版本并额外断言一次。

## 兼容新 DSH 版本的流程

1. 读该版本装好的 DSH 的 `docs/upgrade-guide/README.md`：`v<T>` 一节描述的是**从 vT 升到下一个版本**的破坏。从当前最低支持版一格一格读到你目标的上一格。
2. 用该版本实际加载一遍本插件（`dsh plugin --profile <test> add github:FaustDream/dsh-smart-model-router`），跑
   `node --check index.js && node test-pure.mjs && node scenario-tests.mjs && node smoke-client.mjs && node stress-tests.mjs 40`
   `DSH_PROFILE_DIR` 指向有 `@deepseek-ai/schemastery` 的目录（仓库根 `npm ci` 后就是）。
3. 通过后改 `compat.json`：把版本加进 `verified`（必要时改 `range` 的上下界），保证 与 `smart-model-router/package.json` 的 `engines.dsh` 完全一致。
4. `node scripts/bump-version.mjs patch` → commit → push。共享索引（`FaustDream/dsh-local-plugins` 的 `site/index.json`）同步脚本会从 package.json 自动带出 `engines.dsh`；本地可运行 `gh workflow run sync-index.yml -R FaustDream/dsh-local-plugins` 立即同步。
5. 若要**收窄**或**放宽**范围，必须走同一遍第 1-2 步；不要只改范围不验证。同一天范围内的 DSH 版本升级（如 rc.4→rc.5）本身无破坏，按 `docs/upgrade-guide/README.md` 为准。

## 常被忽略的两条（来自 DSH `dsh-doc` 的 `dsh-version.md`）

- `^0.2.2` 会**拒绝** `0.2.2-alpha.2`；必须把运行版本原样抄进下界：`^0.2.2-alpha.2`。
- 一个「看起来够宽」的 peer range（如 `>=0.0.1-rc.1 <0.2.0`）会静默排除所有预发布：node-semver 只有范围内某个比较符与版本的 major.minor.patch 元组一致且自身带预发布标签时才放行预发布。用明确的 `||` 分支付预发布，或者直接用 `engines.dsh`。
