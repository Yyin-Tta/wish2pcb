# Agent 接口契约

## 项目边界：必须由 wish2pcb Agent 驱动端到端流程

本项目要交付的是能独立运行的 wish2pcb Agent：Agent 负责需求解析、约束/设计计划、工具选择、阶段编排、CLI 调用、结果回读与成功/失败判定。开发者或对话助手不得通过手工串联 CLI 命令来替代该流程，并将结果记作 Agent 能力。开发期的 CLI 只读探测、接口试验和人工工程核查仅用于建立事实与调试适配器，必须明确标注为开发证据。

一项端到端验收只有在仓库 Agent 可运行入口发起，并由运行记录证明“Agent 输入 → 解析/计划 → 确定性闸门 → Agent 调用 CLI/API → EDA 回读 → Agent 终态”的完整链路时才成立。仅有 CLI 命令成功、工程产物或单独规则单测，不足以证明 Agent 完成该任务。

## 当前可运行边界

终态状态从执行器传播到 Agent：`schematic_verified`、`pcb_verified`、`manufacturing_exported`、`verification_failed`、`failed_partial_write`、`failed`、`unsupported`。执行器若缺少受支持的终态 `status`，Agent 将返回 `failed` 并附契约错误，不会推断为已执行成功。`run.json` 分别记录 `writeAttempted` 与 `wroteToEda`，并保留各阶段状态，避免将部分写入误报为成功或未执行。

自然语言解析、需求校验、设计规划/计划校验与 EDA 执行分成阶段。只有需求校验返回 `ready`，且在启用计划闸门时 `planDesign(requirements, context)` 返回 `planned` 并通过 `validateDesignPlan(plan, requirements)` 返回 `ready`/`structurally_valid`，Agent 才会调用执行器。规划器可以返回 `needs_clarification`；无计划、无效计划或仍有 reviewItems 时一律不调用 EDA。Case B 的 SHT30 闸门已接入该通用 orchestration contract 并有无写入单测，但 Case B 的真实模型规划器和 CLI 执行器尚未接线，不能称为端到端能力。

1. `parseRequest(text)` 返回 `{ model, requirements }`。`model` 必须记录 `provider`、`name`、`version`，Responses API 也记录 `responseId`。
2. 需求进入确定性校验。缺少输出电压时返回澄清问题；结构非法时返回错误，不调用 EDA。
3. 当前 EDA 执行器只接受案例 A 的严格子集：USB-C/Type-C、5V 输入、3.3V 输出、一个 `indicator_led`；显式层数只能为已现场验证的 2 层，接口不能包含 USB-C/Type-C 之外的要求，且不能要求 USB 编程。超出边界返回 `unsupported`，不会创建工程。
4. 案例 A 入口中的 Agent 规划阶段先按需求匹配经审核模板，构造并校验 `wish2pcb.design-ir` v1；只有计划通过后才调用执行器。执行器必须收到 Agent 传入的同一 IR；缺少计划时在 CLI/EDA 动作启动前失败，并且不再自行构造计划（避免绕过 Agent 规划闸门），通过官方 `lceda-pro invoke` 在明确指定的存活会话中新建 scratch 工程，并将 IR 保存为 `design-ir.json`，在 `run.json` 记录稳定 JSON SHA-256、器件数和预期连接数。放置计划与预期网表由该 IR 编译，其中聚合符号引脚按其 `netlistPins` 展开；随后写入案例 A 原理图，并从工程回读器件集合、每个 pin→net/NC、DRC、保存和持久化状态。
5. 官方 CLI 及编辑器调用通过 typed action 合约执行：每个动作声明调用面、写入属性、超时、前置条件和输入/输出校验；前置条件不满足时动作会被阻断。写动作开始前先持久化 `writeAttempted`；动作成功后才确认 `wroteToEda`。每次执行在 `out/agent-runs/<run-id>/` 写入 `design-ir.json`、`actions/` 下的逐动作输入结果证据、阶段记录和 `run.json`；运行失败会保存结构化错误字段，写动作超时时标记副作用状态可能不确定，避免盲目重跑。当前受限案例 A 执行器代码覆盖原理图、PCB 导入/摆放/布线、fresh DRC 和制造草稿导出；2026-12-09 最新规划路径的现场 Agent 结果为 `manufacturing_exported`。可复查本次脱敏执行证据见 `docs/evidence/case-a-agent-plan-reuse-2026-12-09/summary.json`，较早运行证据见 `docs/evidence/case-a-agent-manufacturing-exported-2026-12-09.json` 及 `docs/evidence/case-a-agent-integrated-rerun-2026-12-09/`。

## 运行

需要 Node.js 20+、本机官方 JLCEDA Pro CLI 与已连接会话；模型解析还需要 `OPENAI_API_KEY` 和 `OPENAI_MODEL`。

```powershell
lceda-pro session list
npm run agent:case-a:env -- --session YOUR_ALIVE_SESSION_ID "USB-C 5V 输入，输出 3.3V，驱动一个 LED"
```

运行会在指定编辑器会话中新建并切换到一个 scratch 工程，不会修改当前工程内容，但会改变编辑器当前打开的工程。不要向未确认身份的会话执行。Agent 不会自动关闭会话。成功的 `schematic_verified`、`pcb_verified`、`manufacturing_exported` 和 `needs_clarification` 返回退出码 0；验证失败、部分写入或执行失败返回非零退出码。

## 限制

案例 A 执行会生成 PCB 和制造格式草稿，但这些结果尚未完成器件库存、整板电气、热与机械签核；`productionReady` 保持 `false`，不得直接投板。当前验证范围是固定案例 A 流程，不代表任意自然语言需求都能生成合格工程。案例 D 的真实模型澄清证据见 `docs/evidence/case-d-model-clarification-2026-12-09.json`。离线规则验证、单次模型运行和现场 EDA 证据分别记录，不能相互替代。
