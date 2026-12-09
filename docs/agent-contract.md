# Agent 接口契约

## 当前可运行边界

终态状态从执行器传播到 Agent：`schematic_verified`、`pcb_verified`、`manufacturing_exported`、`verification_failed`、`failed_partial_write`、`failed`、`unsupported`。执行器若缺少受支持的终态 `status`，Agent 将返回 `failed` 并附契约错误，不会推断为已执行成功。`run.json` 分别记录 `writeAttempted` 与 `wroteToEda`，并保留各阶段状态，避免将部分写入误报为成功或未执行。

自然语言解析、需求校验与 EDA 执行分成三个步骤。只有 `validateRequirements` 返回 `ready` 后，Agent 才会进入 EDA 执行器。

1. `parseRequest(text)` 返回 `{ model, requirements }`。`model` 必须记录 `provider`、`name`、`version`，Responses API 也记录 `responseId`。
2. 需求进入确定性校验。缺少输出电压时返回澄清问题；结构非法时返回错误，不调用 EDA。
3. 当前 EDA 执行器只接受案例 A 的严格子集：USB-C/Type-C、5V 输入、3.3V 输出、一个 `indicator_led`。其他需求返回 `unsupported`，不会创建工程。
4. 执行器通过官方 `lceda-pro invoke` 在明确指定的存活会话中新建 scratch 工程，在任何 EDA 写入前构造并校验 `wish2pcb.design-ir` v1；将 IR 保存为 `design-ir.json` 并在 `run.json` 记录稳定 JSON SHA-256、器件数和预期连接数。放置计划与预期网表由同一 IR 编译，其中聚合符号引脚按其 `netlistPins` 展开；随后写入案例 A 原理图，并从工程回读器件集合、每个 pin→net/NC、DRC、保存和持久化状态。
5. 官方 CLI 及编辑器调用通过 typed action 合约执行：每个动作声明调用面、写入属性、超时、前置条件和输入/输出校验；前置条件不满足时动作会被阻断。写动作开始前先持久化 `writeAttempted`；动作成功后才确认 `wroteToEda`。每次执行在 `out/agent-runs/<run-id>/` 写入 `design-ir.json`、`actions/` 下的逐动作输入结果证据、阶段记录和 `run.json`；运行失败会保存结构化错误字段，写动作超时时标记副作用状态可能不确定，避免盲目重跑。运行状态最多为 `schematic_verified`；此阶段不创建 PCB、不导出制造文件，也不代表电气、机械、热或库存签核。

## 运行

需要 Node.js 20+、本机官方 JLCEDA Pro CLI 与已连接会话；模型解析还需要 `OPENAI_API_KEY` 和 `OPENAI_MODEL`。

```powershell
lceda-pro session list
$env:OPENAI_API_KEY = "..."
$env:OPENAI_MODEL = "..."
npm run agent:case-a -- --session YOUR_ALIVE_SESSION_ID "USB-C 5V 输入，输出 3.3V，驱动一个 LED"
```

运行会在指定编辑器会话中新建并切换到一个 scratch 工程。不会修改当前工程内容，但会改变编辑器当前打开的工程。不要向未确认身份的会话执行。Agent 不会自动关闭会话。

## 限制

案例 A 模板的器件与连线仍有未签核的保护、电气、热、机械和库存问题。因此该执行器用于验证“模型解析→需求闸门→官方 CLI 写入→结构回读”链路，不是可投板的设计生成器。制造输出及 PCB 生成不在此执行器范围内。IR 与执行器集成目前只有代码实现，尚无本轮语法检查之外的运行证据；真实模型和 CLI 运行证据须按实际执行结果补入验收表。离线测试不能替代现场 EDA 验收。
