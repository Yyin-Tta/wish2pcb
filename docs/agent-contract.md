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
6. 任一阶段返回 `needs_clarification` 且带有具体缺失字段（`missing`）时，入口可传入 `askClarification`（命令行 `--clarify`）：Agent 把问题输出到终端、读取一行回答，并把回答追加到请求文本后从解析重新开始，最多 3 轮；结果中的 `clarifications` 记录每轮的问题与回答。只剩审查项（没有缺失字段）时不再追问。回答原文进入 `requestText`，因此后续校验（例如案例 B 的 `confirmations` 原文引用）可以引用它；Agent 自己的提问不写入请求文本，避免被当作用户确认。
7. 增量改版（`npm run agent:case-c:env`）：模型只输出操作列表（`set_function_count`），其余需求字段由代码从已验证的单 LED 基线继承。`validateRevisionPlan` 要求目标 design IR 等于基线加新增器件，并给出 allow-list（新增器件、受影响网络）。执行器在任何写入前回读目标工程，逐引脚确认它是单 LED 基线且原理图、PCB DRC 均为 0，否则以 `failed`（`writeAttempted=false`）停止；写入后用目标 IR 编译的期望网表逐引脚对账，并把真实的前后网表按 allow-list 比较。布线前在独立 CLI 调用中做 fresh DRC；仅新增支路位置冲突时允许恢复一次（放回已验证坐标后另起调用复检），否则返回 `failed_partial_write` 并保留违规明细、不启动布线。`--fault` 只用于在一次性工程上显式注入冲突，注入内容记入 `run.json` 的 `revision.faultInjection`。2026-12-10 的运行证据见 `docs/evidence/case-c-agent-revision-2026-12-10/`、`case-c-agent-recovery-2026-12-10/`、`case-c-agent-unrepairable-2026-12-10/` 和 `case-c-agent-refusals-2026-12-10/`；澄清回路的证据见 `docs/evidence/case-a-agent-clarification-2026-12-10/`。
8. 器件知识由仓库自带（`src/device-knowledge.js`），每条注明出处（数据手册版本与章节、器件库回读证据）。案例 B 规划中，模型只输出“用户明确决定的事实 + 原文引用”；代码按知识条目编译引脚表和外围电路，对用户没有决定的事项给出带依据的建议值并只问一次。用户回复接受后，这些默认值以该回复为出处进入 `confirmations`；引用不是用户原文的事实一律视为未陈述。需求解析指令会列出已定义的规范功能 ID，避免模型自造 ID；ESP32-C3 主控的 3.3 V 电源轨由知识补全，不再追问。需要 Agent 自行核实的字段（目前是 `pcb.sht30FootprintVerified`）不会变成向用户提出的问题。证据：`docs/evidence/case-b-agent-knowledge-2026-12-10.json`。这些知识条目尚未经过独立的工程审核，不构成电气签核。
9. 器件入库（`npm run agent:device`）：Agent 在器件库中只读查找器件，取库中的数据手册链接并下载 PDF，上传到模型服务的 Files API 做版面识别后按严格 Schema 提取，再与库符号引脚做确定性交叉核对。终态：`learned`（编号一致、名称可对应）、`learned_needs_review`（条目已保存并如实标出不一致）、`needs_clarification`（型号对应多个候选，或数据手册拿不到——此时说明已尝试的来源并请用户给出 C 编号或 PDF 链接/路径；用户的回答优先于命令行参数）、`unsupported`（器件库没有该器件）、`failed`。提取缺了引脚时只针对缺失项补问一次；散热或中心焊盘的额外条目按封装中重复出现的焊盘号或同名引脚作别名。条目写入 `devices.local/`（不入库、未经审核），内置审核条目优先；入库不写入 EDA，也不代表该器件已能用于生成设计（还需要对应模板）。证据：`docs/evidence/device-onboarding-2026-12-10/`。
10. Agent 自行核实的决策（白名单目前只有 `pcb.sht30FootprintVerified`）通过 `designPlan.agentVerifications` 携带方法和证据，不需要用户原文引用；其他决策仍必须有引用。案例 B 规划带 `--session` 运行时，Agent 读取器件库封装并按覆盖规则核对 SHT30 焊盘图。证据：`docs/evidence/case-b-agent-footprint-2026-12-10.json`。

## 运行

需要 Node.js 20+、本机官方 JLCEDA Pro CLI 与已连接会话；模型解析还需要 `OPENAI_API_KEY` 和 `OPENAI_MODEL`。

```powershell
lceda-pro session list
npm run agent:case-a:env -- --session YOUR_ALIVE_SESSION_ID "USB-C 5V 输入，输出 3.3V，驱动一个 LED"
```

需求不完整时加 `--clarify`，Agent 会在终端提问并读取一行回答后继续。在案例 A 入口生成的工程上做增量改版（工程须是编辑器当前工程）：

```powershell
npm run agent:case-c:env -- --session YOUR_ALIVE_SESSION_ID --project PROJECT_UUID --schematic SCHEMATIC_UUID --pcb PCB_UUID --board BOARD_NAME "把 LED 换成两个"
```

让 Agent 学习一个它不认识的器件（只读访问 EDA）：

```powershell
npm run agent:device:env -- --session YOUR_ALIVE_SESSION_ID --query "SHT31-DIS" --clarify
```

运行会在指定编辑器会话中新建并切换到一个 scratch 工程，不会修改当前工程内容，但会改变编辑器当前打开的工程。不要向未确认身份的会话执行。Agent 不会自动关闭会话。成功的 `schematic_verified`、`pcb_verified`、`manufacturing_exported` 和 `needs_clarification` 返回退出码 0；验证失败、部分写入或执行失败返回非零退出码。

## 限制

案例 A 执行会生成 PCB 和制造格式草稿，但这些结果尚未完成器件库存、整板电气、热与机械签核；`productionReady` 保持 `false`，不得直接投板。当前验证范围是固定案例 A 流程，不代表任意自然语言需求都能生成合格工程。案例 D 的真实模型澄清证据见 `docs/evidence/case-d-model-clarification-2026-12-09.json`。离线规则验证、单次模型运行和现场 EDA 证据分别记录，不能相互替代。

增量模板目前只支持在单 LED 基线上增加第二个 LED 支路；有界恢复只把新增支路放回已验证坐标，不是通用 DRC 自动修复。澄清回答经管道写入 stdin 已实测，交互式终端下的按键输入尚未实测。模型偶尔会把“USB-C 供电”推断为 5V 输入；这一推断目前没有要求用户确认。
