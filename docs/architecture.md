# 代码结构与当前接线情况

目标见 [`goals.md`](goals.md)。本文件描述仓库里实际存在的代码，以及哪些已经接通、哪些还没有。

## 目录

```
src/        Agent 程序：编排、模型适配、器件知识、校验、EDA 执行
scripts/    可运行入口（3 个），以及 Agent 在编辑器里执行的脚本（scripts/eda/）
test/       测试与固定夹具
docs/       目标、验收表、本文件、EDA 备注、立项书，以及仍然有效的 Agent 运行证据
devices.local/  Agent 运行时自学、尚未复核的器件条目（不入库）
out/        每次 EDA 运行的完整记录（不入库）
```

## 运行入口

| 命令 | 作用 | 状态 |
|---|---|---|
| `npm test` | 52 项离线测试，不需要 EDA 或模型 | 通过 |
| `npm run agent:parse:env -- "需求"` | 调用模型把需求整理成结构化对象并做确定性校验；缺关键信息时提问 | 可运行，2026-12-10 在真实模型上复核 |
| `npm run agent:device:env -- --session S --lcsc C编号` 或 `--query "型号"` | 器件入库：查库、下载数据手册、提取、交叉核对、保存 | 2026-12-10 在真实 EDA 上跑通 6 个场景 |
| `npm run eda:select -- --session S --pin-count 2 --query "…"` | 在器件库里搜索并按硬约束筛选，只读 | 可运行，2026-12-10 在真实器件库上复核 |

**目前没有端到端的设计入口。** 从一句话需求到制造文件的回路正在按 [`goals.md`](goals.md) 重做，见下面“进行中”。

## src 模块

| 模块 | 职责 |
|---|---|
| `agent.js` | 编排核心。`runRequest` 依次做解析、需求校验、规划、计划校验、执行，返回终态。`withClarifications` 是通用澄清回路：把问题交给用户、把回答带回下一轮，最多 3 轮，且只在有具体缺失字段时提问 |
| `requirements.js` | 需求对象的确定性校验，缺输出电压时提问 |
| `openai-responses.js` | 模型适配器（Responses API，严格 JSON Schema）。可替换 schema、指令和输入；带澄清回答时告知模型哪些行是回答 |
| `lceda-cli.js` | 解析 `lceda-pro` 的 JSON 返回，处理 GBK 与 UTF-8 |
| `cli-clarify.js` | 终端上的一次提问与回答 |
| `device-knowledge.js` | 器件知识：人工复核过的条目（ESP32-C3 模组、SHT30、TLV75533 稳压器）、本地自学条目的读取、I2C 上拉取值规则、封装覆盖规则 |
| `device-onboarding.js` | 器件入库流水线：库内查找、下载数据手册、交给模型提取、与库符号引脚交叉核对、保存 |
| `devices.js`、`easyeda-catalog.js`、`live-selection.js` | 器件库搜索与硬约束筛选（针数、封装、耐压、供电、温度）。搜索排名不作为依据，未知字段不放行 |
| `passive-selection.js` | 无源器件按规则选型：由阻值或容值生成厂商料号，在库里精确查找，再逐项核对属性 |
| `design-ir.js` | design IR 的结构校验与编译。IR 是规划器、校验器和执行器共同使用的数据：功能块、电源轨、网络、带引脚连接的器件，以及 PCB 部分（板框、摆放、要布线的网络、净空区、天线） |
| `placement-check.js` | 写入 EDA 之前，用库里的真实封装几何检查器件摆放的焊盘间距和板边距离 |
| `footprint-verification.js` | 读取库封装，按覆盖规则与数据手册焊盘图核对 |
| `eda-actions.js` | EDA 动作合约：每个动作声明调用面、是否写入、超时、前置条件、输入输出校验 |
| `eda-run.js` | 一次 EDA 运行的公共骨架：运行记录、逐动作证据、写入标记、预检 |
| `design-executor.js` | 由 IR 驱动的 EDA 执行器：新建工程、写原理图、逐引脚回读、导入 PCB、摆放、板框与天线朝向检查、布线、净空区检查、导出。任何一步不通过就如实返回失败。由模板期的案例 A、C 执行器抽取合并而来，还没有接上入口 |
| `netlist-diff.js` | 两份回读网表的 allow-list 对比，供改版使用；目前没有入口调用 |
| `design-agent.js` | 进行中：由模型设计电路和布局、校验器把错误反馈回去的设计器 |

## 进行中

### 设计器

`design-agent.js` 已经写出一版，但**没有接上入口，也没有在真实模型和 EDA 上运行过**，只有针对其中器件目录和电路规则的单元测试。它包含：

- 器件目录：把人工复核条目和自学条目整理成模型可用的形式（引脚编号、名称、类型、数据手册要点）。
- 电路规则：每个器件的引脚必须且只声明一次；NC 引脚不能接；标注不能悬空的引脚必须接；电源引脚必须接在声明过电压且在该器件供电范围内的电源轨上；所有接地引脚同一个地；每个网络至少两个引脚。
- 摆放规则：用库封装几何检查焊盘间距、板边距离、净空区和天线朝向。
- 两个反馈回路：电路设计被规则拒绝时把错误交给模型重做；布局被几何检查拒绝时同样如此。

还没有做的：EDA 运行失败后把回读和 DRC 的错误反馈给模型的回路、把设计器接上入口、在真实模型和 EDA 上验证、失败临时工程的清理。

### 真实 EDA 上的运行情况

设计器、执行器和解析入口都还没有接成一条入口。

执行器和编辑器脚本在真实 EDA 上跑通过：2026-12-10 用开发者手写模板编译出的两份设计跑到了导出，案例 A 是 8 个器件，案例 B 是 15 个器件（109/109 引脚对账、原理图 DRC 0、布线后 PCB DRC 0、天线朝向和净空区检查通过）。那两次运行的设计内容出自开发者，不算 Agent 的能力；运行记录只留在开发机不入库的 `out/agent-runs/` 里，模板代码已从仓库移除。此后脚本又有过小改动（临时工程名、导出文件名等），没有再在真实 EDA 上运行过。

整理仓库时脚本换了目录，动作合约一度错位，修复后只在模拟的 EDA 上复核过：`test/design-executor.test.js` 用一个按脚本名作答的假 `lceda-pro` 跑通完整流程和“原理图回读不通过就停下”的分支，它说明编排顺序和终态，不说明真实编辑器的行为。

### 旧做法的残留

解析入口还带着一份手写的功能清单（`indicator_led`、`mcu_esp32c3`、`i2c_temperature_sensor`），用来让同一个功能每次得到相同的 ID；清单之外的功能由模型自己起名。设计回路接上后不再需要它。需求校验一律要求输出电压，连 ESP32-C3 这类器件自己已经定了供电电压的板子也会被问到，设计回路要改成由器件知识确定。I2C 上拉取值规则（`sizeI2cPullup`）和封装核对目前也没有入口调用，留给设计回路使用。

## scripts/eda

这些脚本由各模块里的动作合约引用（`eda-actions.js`、`device-onboarding.js`、`passive-selection.js`、`live-selection.js`），在编辑器里执行。每个脚本只做一件事，并自行校验工程身份和回读结果。

| 脚本 | 作用 | 写入设计 |
|---|---|---|
| `bootstrap-scratch-schematic.js` | 新建临时工程和空原理图 | 是 |
| `populate-schematic.js` | 按设计放置器件、连线和 NC 标记；放置后按供应商数据标准化器件属性 | 是 |
| `verify-schematic.js` | 回读网表与期望逐引脚对账，运行原理图 DRC，保存 | 是 |
| `create-pcb.js` | 新建 PCB 和板子，从原理图导入 | 是 |
| `place-pcb-components.js` | 把指定器件摆到指定坐标并回读 | 是 |
| `create-pcb-outline.js` | 创建矩形板框；检查器件在板框内、不在净空区、天线焊盘朝向净空区所在的板边 | 是 |
| `route-pcb.js` | 自动布线指定网络，布线后检查净空区内有没有铜 | 是 |
| `export-manufacturing.js` | DRC 为 0 时导出 Gerber、BOM、坐标文件 | 否，只生成文件 |
| `read-library-geometry.js` | 读取器件的符号引脚和封装焊盘 | 否 |
| `search-devices.js` | 在器件库里搜索 | 否 |
| `resolve-library-device.js` | 按料号或型号解析器件及其引脚、封装 | 否 |
| `select-passives.js` | 查无源器件的候选及属性 | 否 |

其中 `verify-schematic.js`、`read-library-geometry.js`、`search-devices.js`、`resolve-library-device.js` 与此前提交里在真实 EDA 上运行过的版本逐字节相同。另外 7 个为支持通用设计做过改动，改后的主体逻辑在上面提到的两次真实运行里执行过，之后又有过小改动。`select-passives.js` 是后来新增的，2026-12-10 在真实器件库上运行过。

## 约定

- 一次 EDA 运行的记录写到不入库的 `out/agent-runs/<run-id>/`，包含 `run.json`、`design-ir.json` 和每个动作的输入输出。写动作开始前先落盘写入标记，避免把部分写入报告成成功或未执行。
- 终态只有这几种：`schematic_verified`、`pcb_verified`、`manufacturing_exported`、`verification_failed`、`failed_partial_write`、`failed`、`unsupported`。执行器返回其他状态时编排核心按失败处理。
- 制造输出始终 `productionReady=false`，直到电气、热、机械和库存签核完成。
- 验收案例通过后，把这次运行的记录复制到 `docs/evidence/`，要求见 [`acceptance.md`](acceptance.md)。
- 编辑器脚本是 `async` 函数体，用 `eda.*` 全局和 `__CLI__.args`；`node --check` 检查语法时需要包进一层 `async function`。
