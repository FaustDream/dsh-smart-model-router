# dsh-smart-model-router（智能模型路由）

DeepSeek Harness（DSH）的智能模型路由插件：按场景自动把便宜模型用在便宜处，贵的主模型留给复杂推理。
纯 opt-in——只在会话模型菜单里点「智能选择」后才生效。

- 截图 → 便宜视觉模型
- 长文档 → 便宜模型粗加工，再回灌主模型
- 子智能体 / 摘要 → 经济模型
- 高峰 / 空闲时段切不同主模型
- 结果守门员、自适应健康度、缓存亲和、纠偏反馈、费用熔断
- 配置主入口：**设置 → 智能模型路由**；用量与反馈：插件详情页；会话顶部「智能路由」标签页

完整使用说明见 [smart-model-router/README.md](smart-model-router/README.md)；开发/接手文档见 [开发文档.md](开发文档.md)。

## 安装

- **dshmarket 插件市场**：搜索 `dsh-smart-model-router` / 「智能模型路由」，点安装。
- **DSH 内建「发现」统一索引源**：插件 → 发现 → 索引源 →
  `https://cdn.jsdelivr.net/gh/FaustDream/dsh-local-plugins@main/site/index.json`
- **GitHub Release 压缩包**：
  `https://github.com/FaustDream/dsh-smart-model-router/releases/latest/download/dsh-smart-model-router.tgz`
- **Git**：`dsh plugin --profile <profile> add github:FaustDream/dsh-smart-model-router`

需要 DSH `>=0.3.0-rc.3 <0.4.0-0`（见 [COMPATIBILITY.md](COMPATIBILITY.md)）。

## 发布与更新

改代码 → `node scripts/bump-version.mjs patch|minor|major` → commit → push `main`。
GitHub Actions 自动测试、建 GitHub Release（含 tarball）；Discover 索引统一由 `FaustDream/dsh-local-plugins` 的 `site/index.json` 维护与自动同步。
详见 [RELEASING.md](RELEASING.md)。兼容声明与矩阵见 [COMPATIBILITY.md](COMPATIBILITY.md) 与 [compat.json](compat.json)。
