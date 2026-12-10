# 代码结构与当前接线情况

目标见 [`goals.md`](goals.md)。本文件描述仓库里实际存在的代码，以及哪些已经接通、哪些还没有。

## 目录

```
src/        Agent 程序：编排、模型适配、器件知识、需求校验、设计器、EDA 执行与反馈
scripts/    可运行入口（4 个），以及 Agent 在编辑器里执行的脚本（scripts/eda/）
test/       测试与固定夹具
docs/       目标、验收表、本文件、EDA 备注、立项书，以及仍然有效的 Agent 运行证据
devices.local/  Agent 运行时自学、尚未复核的器件条目（不入库）
out/        每次运行的完整记录（不入库）
```

## 运行入口

| 命令 | 作用 | 状态 |
|---|---|---|
| `npm test` | 离线测试，不需要 EDA 或模型 | 通过 |
| `npm run agent:design:env -- --session S "需求"` | **端到端设计入口**：解析 → 模型设计 → 校验 → 写入 EDA → 回读和 DRC → 导出；EDA 报错反馈给模型，默认最多 3 次 EDA 尝试 | 2026-12-10 在真实模型和 EDA 上跑通案例 B′，见 [`acceptance.md`](acceptance.md) |
| `npm run agent:revise:env -- --session S --of 某次运行的design-run.json "修改要求"` | **改版入口**：在一次运行交付的工程上，由模型修改设计、Agent 在原工程上改动，并用网表对比核对改动范围 | 见 [`acceptance.md`](acceptance.md) 的案例 C |
| `npm run agent:parse:env -- "需求"` | 调用模型把需求整理成结构化对象（第 2 版，可以表达接线要求）并做确定性校验 | 可运行。解析阶段不再追问输出电压 |
| `npm run agent:device:env -- --session S --lcsc C编号` 或 `--query "型号"` | 器件入库：查库、下载数据手册、提取、交叉核对、保存 | 2026-12-10 在真实 EDA 上跑通 6 个场景 |
| `npm run eda:select -- --session S --pin-count 2 --query "…"` | 在器件库里搜索并按硬约束筛选，只读 | 可运行，2026-12-10 在真实器件库上复核 |

设计入口回答 Agent 提问的三种方式，三选一：

- 不加参数：Agent 需要提问时直接返回 `needs_clarification` 和问题，退出码 3，不写入 EDA。
- `--clarify`：在终端里问真实用户。
- `--simulate-user`：由模型扮演提出需求的用户（见下面“两个角色”）。
- `--dialogue 文件`：按录下的对话重放，用于回归。

## 一次设计运行

`scripts/run-agent-design.js` 经 `src/agent.js` 的 `runRequest` 发起：

1. **解析**（`openai-responses.js`）：模型把一句话整理成第 2 版需求对象——功能（带用户点名的器件）、接线要求（如“ALERT 接 GPIO”）、用户明确说过的电压。没说的电压是 `null`，解析阶段不追问。
2. **设计**（`design-agent.js`）：模型分两步设计，每步都有校验器把错误反馈回去，各最多 5 轮。
   - 电路：每个引脚的连接、电源轨、外围电路，以及**绑定**——把每条功能和接线要求对应到具体器件和引脚。校验器检查引脚是否齐全、NC 和必须连接的引脚、供电范围、共地、每个网络至少两个引脚，并在**设计上**逐条核对需求；无源器件到真实器件库里选型。
   - 布局：用库里的真实封装检查焊盘间距、板边距离、净空区和天线朝向。
   - 模型认为缺少只有用户能定的信息时，输出问题，运行转入提问。
3. **执行**（`design-executor.js`）：新建或复用临时工程，写原理图，逐引脚回读，运行原理图 DRC，导入 PCB，摆放，建板框和净空区，自动布线，布线后 DRC，导出 Gerber、BOM、坐标文件。任何一步不通过就返回失败和明细。
4. **反馈**（`design-loop.js`、`eda-feedback.js`）：失败明细翻译成模型能处理的说法（哪个器件的哪个焊盘、间距多少、规则要求多少），交给模型修改。PCB 阶段的失败只重做布局，电路保留；写入阶段的工具故障不交给模型。达到尝试上限就如实报告失败。
5. **在回读上核对需求**：导出之后，再用 EDA 回读的网表逐条核对需求。DRC 通过、回读一致，但需求没满足的，不算成功。

## 一次改版

模型和 EDA 之间的中间产物是**设计数据**，不是脚本：模型只输出 JSON，调 `lceda-pro` 的只有 Agent 的确定性代码和固定的编辑器脚本。改版建立在这份数据上（`src/revision.js`、`src/in-place-executor.js`）：

1. **起点**：一次导出成功的运行在它的记录里留下 `delivered`——工程和文档的身份、需求、模型当时输出的电路和布局、编译后的设计文件（design IR）。`--of` 指向这份记录。
2. **解析修改要求**：模型在上一版需求对象的基础上更新，只改与修改要求有关的项。
3. **模型修改设计**：拿到上一版的电路、布局和修改要求，输出新版，并**声明**这次会动哪些器件和网络（`changes.refs`、`changes.nets`）。
4. **改动清单**：Agent 对比新旧两版，得出新增、删除、换料、改接线的器件，以及新增、删除、变化的网络。清单里有模型没声明的东西，就带着清单打回去；新版和上一版完全一样，算修改要求没落实。
5. **在原工程上收敛**：先回读一次网表，必须和交付时一致，否则什么都不动。原理图里引脚网络和器件都没变的器件原样保留，其余的删掉重放，新器件放在图纸上已有符号的上方。PCB 清掉走线、过孔、板框和净空区，按原理图同步器件后重新摆放、建板框、布线。
6. **核对范围**：再回读一次网表，它和改版前那次回读的差异必须全部落在改动清单里；之后照常做 DRC、导出、核对需求。
7. **恢复**：运行放弃而板子已经被动过时，用同一套步骤把工程收敛回上一版的设计。

三样东西都留在记录里：新旧两版设计文件（`design-ir.json`）、改动清单和模型的声明（`design-run.json` 的 `result.execution.design`）、前后两次回读网表的对比（`run.json` 的 `baseline` 和 `scopeCheck`）。改版后的板子也带着 `delivered`，可以继续改。

## src 模块

| 模块 | 职责 |
|---|---|
| `agent.js` | 编排核心。`runRequest` 依次做解析、需求校验、设计、设计校验、执行，返回终态；`withClarifications` 是通用澄清回路，最多 3 轮 |
| `requirements.js` | 需求对象（第 2 版）的结构校验；`checkRequirements` 把每条功能、接线和电压对应到网表上的器件和引脚，先对设计做一次，再对 EDA 回读做一次 |
| `openai-responses.js` | 模型适配器（Responses API，严格 JSON Schema）。可替换 schema、指令和输入 |
| `design-agent.js` | 设计器：模型设计电路和布局，校验器把错误反馈回去；器件目录由已复核条目和自学条目组成（已复核优先）；原理图符号摆放；把设计编成 design IR |
| `design-ir.js` | design IR 的结构校验与编译。IR 是校验器和执行器共同使用的数据 |
| `design-loop.js` | 设计回路：执行失败后把明细交给模型重来，直到导出或达到上限；决定复用哪个临时工程 |
| `eda-feedback.js` | 把执行器的失败结果翻译成给模型的反馈：回读不一致、原理图 DRC、PCB DRC（焊盘标成“位号.焊盘”、走线和过孔标上网络）、净空区、摆放检查；并区分“设计的问题”和“Agent、CLI 或账户的问题” |
| `design-executor.js` | 由 IR 驱动的 EDA 执行器。失败时清空自己这次建的文档，并尝试删除临时工程、回读确认 |
| `in-place-executor.js` | 改版的执行器：把交付的板子在原工程里收敛到新设计，写入前后各回读一次网表并做范围核对，放弃时恢复上一版 |
| `revision.js` | 改版的确定性部分：读取一次运行交付的设计、对比新旧两版得出改动清单、核对模型的声明、核对回读网表的差异是否都在清单里 |
| `eda-actions.js`、`eda-run.js` | EDA 动作合约（调用面、是否写入、超时、前置条件、输入输出校验）和一次运行的公共骨架（记录、逐动作证据、写入标记） |
| `passive-selection.js` | 无源器件按规则选型：由阻值或容值生成厂商料号，在库里精确查找，再逐项核对属性（含耐压和介质） |
| `placement-check.js`、`footprint-verification.js` | 写入前的摆放几何检查；封装与数据手册焊盘图的核对 |
| `simulated-user.js` | 用户角色：模型扮演提出需求的人；或按录下的对话重放 |
| `device-knowledge.js`、`device-onboarding.js` | 器件知识：已复核条目、自学条目的读取；器件入库流水线 |
| `devices.js`、`easyeda-catalog.js`、`live-selection.js` | 器件库搜索与硬约束筛选（只读） |
| `lceda-cli.js`、`cli-clarify.js` | 解析 `lceda-pro` 的 JSON 返回；终端上的一次提问与回答 |
| `entry.js`、`run-summary.js` | 设计入口和改版入口共用的部分：参数、写运行记录、给人看的摘要和退出码 |
| `netlist-diff.js` | 两份回读网表的 allow-list 对比；改版用它核对回读网表的差异是否都在改动清单里 |

## 临时工程的复用与清理

这个客户端不能通过接口删除工程（见 [`eda-notes.md`](eda-notes.md)），所以：

- 一次运行的每次 EDA 尝试都写进同一个临时工程。失败的尝试只删除**自己这次建的**原理图、PCB 和板子关联，工程回到空的状态。
- 运行放弃时仍然调用删除接口并回读确认；删不掉，就把这个空工程记在 `out/agent-runs/scratch-project.json`，下一次运行复用它。成功的运行保留工程作为交付物。
- 只有名字符合 `wish2pcb <标签> <8 位>`、并且只含编辑器自动建立的那一个空板子的工程才会被复用；名字判定写在编辑器脚本里，判定规则由测试钉住。
- 清空和删除只针对这次运行自己创建的文档，不碰账户里的其他工程。

## scripts/eda

这些脚本由动作合约引用，在编辑器里执行。每个脚本只做一件事，并自行校验工程身份和回读结果。

| 脚本 | 作用 | 写入设计 |
|---|---|---|
| `bootstrap-scratch-schematic.js` | 新建临时工程（或复用记下的空工程）和空原理图 | 是 |
| `populate-schematic.js` | 按设计放置器件、连线、标 NC；放置后按供应商数据标准化器件属性。改版时先读已有的原理图，已经对的器件不动 | 是 |
| `verify-schematic.js` | 回读网表（逐引脚），与期望对账，运行原理图 DRC，保存 | 是 |
| `create-pcb.js` | 新建 PCB 和板子，从原理图导入；记下每个焊盘的图元 ID | 是 |
| `place-pcb-components.js` | 把指定器件摆到指定坐标并回读 | 是 |
| `create-pcb-outline.js` | 创建矩形板框；检查器件在板框内、不在净空区、天线焊盘朝向；把每个净空区建成板上的规则区域 | 是 |
| `route-pcb.js` | 自动布线指定网络，布线后检查净空区内有没有铜；净空区内有铜不算通过 | 是 |
| `export-manufacturing.js` | DRC 为 0 时导出 Gerber、BOM、坐标文件 | 否，只生成文件 |
| `reset-pcb.js` | 改版前清掉交付板子上的走线、过孔、板框和净空区，回读确认 | 是 |
| `wipe-project-documents.js` | 删除一次运行自己建的文档和标签页，回读确认 | 是 |
| `delete-project.js` | 删除一个 wish2pcb 临时工程并回读确认；名字不符的工程拒绝删除 | 是 |
| `read-library-geometry.js`、`search-devices.js`、`resolve-library-device.js`、`select-passives.js` | 读器件库：封装和符号几何、搜索、按料号解析、无源器件候选 | 否 |

## 两个角色

开发和测试时同一个助手扮演两个角色，彼此隔离：

- **用户角色**只知道最初那句需求和 Agent 展示给用户的内容。`--simulate-user` 把这句话、Agent 的问题和它自己给过的回答交给模型，别的都不给：运行记录、设计、开发者掌握的事实都到不了它那里。它被要求按普通创客的方式回答，不懂的工程细节就说不懂，不主动补充数据手册、引脚或电路。
- **开发者角色**只看 `out/design-runs/<run-id>/design-run.json`（模型每一轮的原始输出和错误、对话、完整结果）和 `out/agent-runs/<run-id>/`（每个 EDA 动作的输入输出），在两次运行之间修改 Agent，运行过程中不插手，也不手工修改某次运行产出的设计。
- 开发中得知的事实只能通过 Agent 的学习流程（`agent:device`）或通用规则（代码、提示词、校验器）进入 Agent。
- 同一份需求从头重放才可比：`--dialogue` 按录下的对话重放，Agent 问了记录之外的问题时会报告不匹配，而不是临场发挥。

## 约定

- 一次 EDA 执行的记录写到不入库的 `out/agent-runs/<run-id>/`，包含 `run.json`、`design-ir.json` 和每个动作的输入输出；一次运行（含所有 EDA 尝试和模型的每一轮输出）记录在 `out/design-runs/<run-id>/design-run.json`，导出成功时还带着 `delivered`（下次改版的起点）。记录里的会话 ID 写成 `[redacted]`。写动作开始前先落盘写入标记。
- 终态：`manufacturing_exported`（导出成功）、`verification_failed`（回读、DRC、净空区或需求核对不通过）、`failed_partial_write`、`failed`、`design_failed`（模型的设计没有通过校验，没有写入 EDA）、`needs_clarification`（需要用户回答）、`unsupported`、`unavailable`（模型或 CLI 不可用）。
- 制造输出始终 `productionReady=false`，直到电气、热、机械和库存签核完成。
- 验收案例通过后，把这次运行的记录复制到 `docs/evidence/`，要求见 [`acceptance.md`](acceptance.md)。
- 编辑器脚本是 `async` 函数体，用 `eda.*` 全局和 `__CLI__.args`；`node --check` 检查语法时需要包进一层 `async function`。

## 没有做的

- 改版会把 PCB 上的走线、过孔、板框和净空区全部重做。网表对比证明的是器件和网络的改动都在改动清单里，不能证明没变的网络在板上的走线和上一版相同。
- 改版只支持 wish2pcb 自己交付的工程；在编辑器里被人工改过的工程，回读和记录对不上时 Agent 会拒绝改。
- 设计过程中遇到目录里没有的器件，设计器只能报错让模型换器件；器件入库还是单独的入口，没有接进设计回路。
- 电阻的功耗、电容的直流偏压降额之外的选型规则没有校验。电容按所在网络最高电压的 2 倍选耐压。
- 原理图只支持一张图纸，符号放不下就在写入前如实失败。
- 封装与数据手册焊盘图的核对只有 SHT30 一个器件有规则。
