# wish2pcb：许愿式硬件开发 Agent

#嘉立创EDA AI生态热身赛

wish2pcb 面向不熟悉 EDA 的创客、学生和软件工程师：把一句话硬件需求转成可检查的规格、器件候选和 BOM，并通过嘉立创 EDA 专业版 CLI 与官方编辑器 API 生成可编辑工程；对改版需求尽量在原工程上做受控增量修改。

**项目交付目标是开发 wish2pcb 独立 Agent：由 Agent 解析需求、规划并校验设计，再由 Agent 调用官方 CLI/API 完成原理图、PCB、验证和导出闭环。开发者或本对话助手直接操作 CLI 做出的工程，只能作为调试/参考材料，不能算作 Agent 的端到端能力或验收成果；端到端证据必须由仓库中的 Agent 入口发起，并记录 Agent 运行、CLI 动作和 EDA 回读。**

本项目报名 **AI Agent 赛道**，目标不是用模型直接“画电路”，而是让模型负责需求澄清、规格约束和流程编排，由经过验证的电路模板、器件规则及 EDA 工具执行设计，并以网表、DRC 和制造文件回读作为证据。

## 当前状态（2026-12-09）

- 通用 CLI/API 工程处理链曾由 [`spike/README.md`](spike/README.md) 验证，但它不是案例 A 的电气设计。
- 开发期人工 CLI/API 验证（非 wish2pcb Agent 执行）：2026-12-08 通过真实 JLCEDA Pro 创建 A 的独立 scratch 原理图：8 个器件，37 项引脚网络/NC 对账全通过，原理图 DRC 0 违规。结构化证据见 [`docs/evidence/case-a-schematic-2026-12-08.json`](docs/evidence/case-a-schematic-2026-12-08.json)，审查记录见 [`docs/case-a-design-review.md`](docs/case-a-design-review.md)。同日由开发者直接调用官方 `lceda-pro` CLI 完成 PCB 候选布局、临时矩形板框、自动布线及 fresh readback：8 个器件、68 段走线、1 个过孔，PCB DRC 0 项；Gerber、BOM、坐标文件也已实际导出。板框和 Type-C 插口板边/插合机械关系仍属候选，电气/热设计与库存尚未签核，因此制造文件仅用于流程验证，**不可直接投板**。连接器封装与莱联推荐焊盘尺寸核对 30/30 通过；保护器件候选 TPD6S300 的实时库封装则发现与 TI land pattern 尺寸不一致，未放行。保护筛选及官方 CLI 回读见 `docs/case-a-protection-screening.md`。
- 当前 spike 是工程接入与链路可行性证据，**不等于**一句话需求到制造文件的 Agent 成品。已实现离线需求校验、器件硬约束筛选、Responses API 解析适配器，以及案例 A 的受限 EDA 执行器。2026-12-09 已真实调用 DeepSeek 解析需求，并将该结构化结果交给受限 Agent 执行器；Agent 规划阶段构造并校验案例 A design IR，再将同一份计划交给执行器；执行器通过官方 lceda-pro CLI 完成 scratch 原理图、关联 PCB、候选布局、自动布线和 Gerber/BOM/坐标导出：8 个器件，37/37 个 pin→net/NC 对账，原理图与 PCB fresh DRC 均为 0。Gerber、BOM、坐标文件及运行证据见 [`docs/evidence/case-a-agent-manufacturing-exported-2026-12-09.json`](docs/evidence/case-a-agent-manufacturing-exported-2026-12-09.json)。 本次完成 Agent 规划阶段先生成/校验 design IR、执行器复用同一 IR 的改造后，再次只通过 `npm run agent:case-a:env` Agent 入口实跑成功；完整运行、动作和导出物见 [`docs/evidence/case-a-agent-plan-reuse-2026-12-09/summary.json`](docs/evidence/case-a-agent-plan-reuse-2026-12-09/summary.json)。本轮规划前置闸门与 IR 复用路径已由 Agent 入口重新对接现场 EDA 集成复跑，新增的脱敏证据见验收文档。板框和整板尚未完成生产签核，输出不可直接投板。
- 项目开发窗口：2026-12-03 至 2027-02-12。按约 9 周推进；每个功能以可重复运行的案例和可留存的 EDA 回读证据验收。

## 立项目标与验收

验收案例、当前状态、证据要求和阶段优先级见 [`docs/acceptance.md`](docs/acceptance.md)；立项背景与范围见 [`docs/proposal.md`](docs/proposal.md)，同类 EDA Agent 调研与架构取舍见 [`docs/eda-agent-landscape-2026-12-09.md`](docs/eda-agent-landscape-2026-12-09.md)。人工实板验证工程的收录边界见 [`docs/reference-case-library.md`](docs/reference-case-library.md)，当前案例注册表为空；本地 EDA 实测器件搜索字段及误命中记录见 [`docs/device-catalog-probe.md`](docs/device-catalog-probe.md)。未运行或未回读验证的能力标为“未实现/未验证”，不以计划、截图或预设结果冒充通过。

## 本地运行当前测试

需要 Node.js 20 或更高版本；无需安装第三方依赖。

```powershell
npm test
```

项目包含 6 个可单独运行的离线案例入口（Node.js 20+，无需依赖或 EDA）：

```powershell
npm run case -- A  # ready：结构化需求校验，不代表电路通过
npm run case -- B  # 需求结构通过；SHT30 pin-to-net 声明通过但仍需审查
npm run case -- C  # within_scope：固定网表增量 allow-list 夹具
npm run case -- D  # needs_clarification：缺输出电压
npm run case -- E  # no_match：4 针候选不满足 2 针约束
npm run case -- F  # failed_unresolved：保留不可修复 DRC 违规
```

A/B/D 是确定性结构化输入；C/F 是合成前后快照/违规的固定策略夹具；E 使用 `docs/device-catalog-probe.md` 中现场记录的搜索形状作为固定回归夹具，不会重新查询 EDA，也不表示当前库存。B 还校验 SHT30 九个引脚映射、ADDR strap、100 nF 去耦声明和未解决项；新增 `npm run agent:case-b -- "需求"` 可调用模型进行独立规划/澄清，但目前不连接 CLI、不写入 EDA。每个命令输出 JSON 并以退出码 0 表示该离线断言通过。当前 `npm test` 共 60 项，全部通过；Agent 核心具有设计规划/计划校验闸门。Case B 已接入 SHT30 Responses API 规划适配器和独立规划命令，模型可返回计划或澄清；并已将 ESP32-C3-MINI-1-H4X 焊盘结构校验器纳入组合计划校验；确定性 SHT30 校验仍会阻止未解决的上拉/电气/布局审查项。目前 Case B 没有 CLI 执行器，规划命令不会写入 EDA，也未宣称端到端完成。离线案例不调用真实模型、不写入 EDA；现有制造文件是临时流程证据且不可投板。完整状态以验收表为准。

## 案例 C：真实工程增量改版

此入口需要 Node.js 20+、已打开的嘉立创 EDA 工程和存活的官方 CLI session。目标工程必须与案例 A 基线网表一致；脚本会先回读器件/网络并确认原理图、PCB DRC 均为 0，再执行改版。基线不匹配时会在任何写入前退出。

```powershell
npm run agent:case-c -- --session <SESSION_ID> --project <PROJECT_UUID> --schematic <SCHEMATIC_UUID> --pcb <PCB_UUID> --board <BOARD_NAME>
```

入口按阶段运行原理图增量修改、PCB 导入与摆放、布线前 DRC 闸门、受影响网络布线、最终回读、allow-list 网表 diff 和制造草稿导出。布线前要求 3 项预期 Connection Error（新增焊盘尚未布线），其他 DRC 分组为 0；若只有 Clearance Error 与该预期连接数，则 runner 会把 R4/D2 回退到已验证坐标，保存后另起 CLI 阶段重新检查，仍不满足条件就停止并保留违规明细。布线后要求 fresh DRC 全部为 0。每阶段结果、证据及 Gerber/BOM/坐标文件保存在被 Git 忽略的 `out/case-c-runs/<run-id>/` 目录。首次运行前确认使用未改成双 LED 的案例 A 基线工程；本仓库留存的演示工程已经完成改版，重复运行会被前置网表检查拒绝。真实冲突注入、摆位恢复和后续布线证据见 `docs/evidence/case-c-drc-placement-recovery-2026-12-09/`。另以全新 Case A 工程验证普通分支：恢复阶段未执行，fresh pre-route DRC 为 Clearance Error 0/预期 Connection Error 3，布线后最终 fresh DRC 0，归档及原始 CLI 阶段记录见 `docs/evidence/case-c-normal-path-2026-12-09/`。该恢复策略只覆盖 Case C 已知 LED 摆位，不是通用 DRC 自动修复；两类制造导出均为流程证据，不代表生产签核通过。

## 现场只读器件筛选（需要已连接的 EDA）

先从 `lceda-pro session list` 获取 `status=alive` 的用户会话 ID（PowerShell 可用 `lceda-pro session list | Out-String`），再执行：

```powershell
npm run eda:select -- --session YOUR_SESSION_ID --pin-count 2 --query "排针 2.54mm 1x2P 直插"
```

该命令只查询器件库，不写工程。退出码 `0` 表示所有指定硬约束及必需数据均满足；`2` 表示没有匹配项；`3` 表示存在候选但库存/规格数据尚待核实；`1` 表示参数或 CLI/连接错误。器件搜索 API 当前未返回库存，所以仅有结构匹配仍会返回 `needs_verification`，不会选中。

## 案例 A Agent 执行入口（实验阶段）

需要 Node.js 20+、已连接的官方 JLCEDA Pro CLI 用户会话，以及 `.env` 中的 `OPENAI_API_KEY`、`OPENAI_MODEL`。模板可用 DeepSeek `deepseek-flash`；先从 `lceda-pro session list` 确认存活会话，再运行：

```powershell
npm run agent:case-a:env -- --session YOUR_ALIVE_SESSION_ID "USB-C 5V 输入，输出 3.3V，驱动一个 LED"
```

当前仓库 Agent 执行器只接受 USB-C/Type-C、5V 输入、3.3V 输出、一个 LED 的受限案例；只验证过 2 层板，不支持额外接口或 USB 编程要求。超出这些边界会返回 `unsupported`，且不会进入 EDA 写入。Agent 会在指定会话中新建 scratch 工程，并由 Agent 自己通过官方 CLI 写入原理图、生成 PCB 候选、布线和 Gerber/BOM/坐标草稿；已有一次 Agent 运行完成 8 个器件及 37/37 pin→net/NC 对账、schematic DRC 0、PCB fresh DRC 0。初次完整运行见 [`docs/evidence/case-a-agent-manufacturing-exported-2026-12-09.json`](docs/evidence/case-a-agent-manufacturing-exported-2026-12-09.json)；统一 Agent 的最新完整复跑、失败诊断及可核验导出文件见 [`docs/evidence/case-a-agent-integrated-rerun-2026-12-09/summary.json`](docs/evidence/case-a-agent-integrated-rerun-2026-12-09/summary.json)。当前完整需求的真实模型解析、不执行 EDA 证据见 [`docs/evidence/case-a-model-parse-2026-12-09.json`](docs/evidence/case-a-model-parse-2026-12-09.json)。开发期间若使用 CLI 做单项只读核查或 API 调试，结果只作为开发证据，不得冒充 Agent 端到端执行。

执行会切换编辑器当前工程；逐阶段记录写入 `out/agent-runs/<run-id>/`。制造输出仍是候选草稿，电气、热、机械和库存签核未完成，`productionReady=false`，不可直接投板。其他需求返回 `unsupported`，不会进入 EDA 写入。

详细边界见 [`docs/agent-contract.md`](docs/agent-contract.md)。
## 计划交付方式

CLI / API 操作脚本与 Agent 逻辑逐步补充。当前尚无可供第三方从零安装运行的正式版本；案例 A 的统一 Agent 命令处于实验阶段。案例 C 的真实 EDA 改版脚本已由 `npm run agent:case-c -- ...` 整合为单入口；一键入口已在独立干净工程完整复跑，涵盖 allow-list 对账、fresh DRC 和 Gerber/BOM/坐标草稿导出；证据及哈希校验导出物见验收表。请勿把 spike 中依赖现场编辑器的脚本当作独立安装包。

欢迎关注开发记录、试用并提交可复现的问题。README 与演示视频简介按赛事要求保留话题：#嘉立创EDA AI生态热身赛
## 可配置模型解析（真实 API，需自行配置密钥）

当前提供 OpenAI Responses API 适配器。Node.js 20+ 环境变量：`OPENAI_API_KEY`、`OPENAI_MODEL`；可选 `OPENAI_BASE_URL`（默认 `https://api.openai.com/v1`，自定义地址须兼容 Responses API 的 JSON Schema 输出格式）。复制 `.env.example` 为根目录 `.env` 并填写密钥（`.env` 已加入 Git 忽略规则）。模板预设 DeepSeek `deepseek-flash`；运行：

```powershell
Copy-Item .env.example .env
# 在 .env 中填写 OPENAI_API_KEY，模型和地址可按需调整
npm run agent:parse:env -- "USB-C 输入 5V，驱动一个 LED"
```

也可以继续通过 shell 环境变量运行 `npm run agent:parse`。DeepSeek 的 `https://api.deepseek.com` 地址使用其 Responses API；密钥不会由脚本打印或写入运行证据。

命令只调用模型并对结构化需求做本地确定性校验，当前不执行 EDA 写入。响应会记录 API 返回的 model ID 与 response ID；没有密钥、模型错误、JSON 解析失败均 fail closed。仓库测试使用 mock HTTP 响应，不会访问模型服务。不要提交密钥或把模型解析结果当作电气签核。

## 案例入口边界

`npm run case -- A|B|C|D|E|F` 可运行六个离线回归夹具。B 验需求和 SHT30 pin-to-net 结构闸门；C 对固定前后网表数据检查器件和网络 allow-list；F 确认固定 DRC 违规会以失败返回。B/C/F 不是实时器件搜索、真实工程增量修改或现场 DRC；真实 EDA 端到端验收状态仍以 `docs/acceptance.md` 为准。

## Case B 器件候选只读探测

需要官方 JLCEDA Pro 在线会话。脚本查询 ESP32-C3-MINI-1-H4X 与 SHT30-DIS-B2.5KS，并对可观测接口、供电、温度范围、精度和数据手册字段做硬约束筛选；缺失或库存未确认时不选型；目录中的温度容差不自动视为跨全温区精度指标。输出包含候选属性、过滤理由、CLI 版本与 `writesAttempted=false`。如需归档，追加 `--output` 并指定一个尚不存在的新文件名。

```powershell
npm run case-b:probe -- --session YOUR_ALIVE_SESSION_ID
```

### Case B Agent 规划（只规划，不写入 EDA）

```powershell
npm run agent:case-b:env -- "ESP32-C3 + SHT30 温湿度板，输入 5V 输出 3.3V"
```

命令调用模型解析需求和生成 SHT30 计划，再由确定性校验器检查。缺少信息或存在未关闭审查项时返回 `needs_clarification`；本命令没有 EDA 执行器，因此不会新建/修改工程。2026-12-09 已用配置模型完成真实 API 规划复跑，模型如实提出澄清并停止；脱敏记录见 `docs/evidence/case-b-agent-planning-2026-12-09.json`。

### Case B 符号引脚与封装焊盘编号审计

候选器件编号确认后，可用官方 CLI 只读回读符号引脚和 PCB 焊盘，并按编号集合对账（不是按数量比较）。它会单独记录一个逻辑引脚映射到多个物理焊盘的情况；不能替代供应商数据手册、推荐焊盘图、库存确认或板级验证。`--output` 使用独占创建，避免覆盖已有证据。

```powershell
npm run case-b:geometry -- --session YOUR_ALIVE_SESSION_ID --output docs/evidence/case-b-library-geometry-YYYY-MM-DD.json
```

Case B 的传感器数据手册核查与生成前缺口见 [`docs/case-b-hardware-review.md`](docs/case-b-hardware-review.md)。

Case B 的非空设计决策还必须附 `confirmations` 原文引用；Agent 会确定性验证引用是本轮用户请求的连续子串，缺失时阻止进入 EDA 写入阶段。原文引用只用于可追溯性，不证明模型对该引用的语义解释正确，也不等同电气/制造签核。
