# 仍然有效的 Agent 运行证据

本目录只收由仓库里的 Agent 入口发起、在真实模型或真实 EDA 上运行、并且按 [`goals.md`](../goals.md) 的口径仍然成立的记录。

| 条目 | 内容 |
|---|---|
| [`parse-entry-2026-12-10.json`](parse-entry-2026-12-10.json) | 整理仓库后复核解析入口：缺输出电压时提问，完整需求通过校验，模板外的请求不被拒绝。只调用模型 |
| [`case-d-model-clarification-2026-12-09.json`](case-d-model-clarification-2026-12-09.json) | 解析入口在真实模型上对缺少输出电压的需求提问，没有写入 EDA |
| [`device-onboarding-2026-12-10/`](device-onboarding-2026-12-10/) | 器件入库的 6 个场景，含学到的条目副本 |

开发者直接调用 CLI 的结果和模板期的运行不算 Agent 的能力，已于 2026-12-10 从仓库移除，见此前的历史提交。

新证据从 `out/agent-runs/<run-id>/` 复制过来，要求见 [`acceptance.md`](../acceptance.md) 的“证据规则”。
