# Changelog

## 1.4.0 — 2026-12-24

- 设置页改版：模型搭配（火山方舟 / 智能配置两套快速方案）+ 角色行 + 路由设置（高级折叠）+ 模型价格 + 全部模型清单 + 反馈区。
- 读取全部已启用订阅模型并用 `llm.resolveModelInfo` 补能力元数据；`buildSmartPreset` 按价格 + 能力自动选型；`POST /smart-router/v5/preset` 只写 provider + 7 个模型字段。
- `priceFor` 支持 `-max` 等档位后缀与 FREE/免费=0；`DEFAULT_ROUTING_MODELS.candidateModels` 排除 embedding。
- 测试：test-pure 148、scenario 385、smoke 30、stress 40。

## 1.3.0 — 2026-12-23

- 默认路由模型配置（火山方舟 hsyq）集中到 `DEFAULT_ROUTING_MODELS`，`checkDefaultModels()` 给出缺失提醒（主模型必配、备用池有其一即可）。
- 设置页/插件详情页显示缺失提醒与通过状态；反馈包附带 defaultModels。

## 1.2.0 — 2026-12-23

- 新增「用户反馈包」：`userFeedback` 持久化（≤30 条）、脱敏使用摘要、`/smart-router/v5/user-feedback` GET/POST/DELETE、FeedbackPanel。
- 隐私边界：不联网、不含 prompt / 回答正文 / 文件内容。

## 1.1.0 及更早

见 `开发文档.md` 的版本历史（2026-12-17 起）。
