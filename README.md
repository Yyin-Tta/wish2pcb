# wish2pcb：许愿式硬件开发 Agent

#嘉立创EDA AI生态热身赛

wish2pcb 面向不熟悉 EDA 的创客、学生和软件工程师：把一句话硬件需求转成可检查的规格、器件候选和 BOM，并通过嘉立创 EDA 专业版 CLI 与官方编辑器 API 生成可编辑工程；对改版需求尽量在原工程上做受控增量修改。

**项目交付目标是开发 wish2pcb 独立 Agent：由 Agent 解析需求、规划并校验设计，再由 Agent 调用官方 CLI/API 完成原理图、PCB、验证和导出闭环。开发者或本对话助手直接操作 CLI 做出的工程，只能作为调试/参考材料，不能算作 Agent 的端到端能力或验收成果；端到端证据必须由仓库中的 Agent 入口发起，并记录 Agent 运行、CLI 动作和 EDA 回读。**

本项目报名 **AI Agent 赛道**，目标不是用模型直接“画电路”，而是让模型负责需求澄清、规格约束和流程编排，由经过验证的电路模板、器件规则及 EDA 工具执行设计，并以网表、DRC 和制造文件回读作为证据。

## 与通用 Agent 的差异

通用 Agent 加上 EDA CLI 也能“画板子”，但硬件开发里真正繁琐的部分它做不稳。wish2pcb 把这部分做进 Agent，用户不需要提供数据手册、引脚表或封装图：

| 硬件开发中的繁琐环节 | 通用 Agent 的做法 | wish2pcb 的做法 | 状态 |
|---|---|---|---|
| 查引脚表、典型应用电路 | 让用户提供数据手册，或模型凭记忆写（本项目实测：模型手写 53 焊盘表，被校验器以 57 条错误拒绝） | 内置带出处的器件知识（[`src/device-knowledge.js`](src/device-knowledge.js)），引脚表与外围电路由代码编译，模型只负责理解意图 | 已实现，现有 ESP32-C3-MINI-1、SHT30、TLV75533 |
| 定上拉阻值、ADDR、复位、下载口、电源预算 | 逐条向用户提工程问题 | 按数据手册给出建议值，附依据和计算，一次确认；例如 I2C 上拉按 UM10204 算出取值范围后选标准值 | 已实现 |
| 用户没说、但器件已经定下来的事 | 继续追问，例如 ESP32-C3 板的输出电压 | 由器件知识补全，不问用户 | 已实现 |
| 校验设计是否自洽 | 靠模型自述 | 确定性闸门：引脚与网络一致、引脚不冲突、每项决策都有用户原文出处 | 已实现 |
| 写入 EDA、回读、DRC 闭环、导出制造文件 | 用户自己串 CLI | Agent 执行器调用官方 lceda-pro，逐动作留证 | 案例 A、C 已实现；案例 B 执行器未实现 |
| 封装与数据手册焊盘图核对 | 用户手工量 | Agent 读取器件库封装，按覆盖规则与手册焊盘图核对：库焊盘须包住手册焊盘并保持宽度和间距，允许更长 | 已实现，现有 SHT30 |
| 遇到不认识的器件 | 让用户自己找数据手册、讲引脚 | Agent 入库：在器件库查找、下载数据手册、提取引脚和参数、与库符号交叉核对、保存条目；拿不到手册就问用户 | 已实现；学到的条目还需要对应模板才能生成设计 |
| 模板的工程审核、天线净空、热与库存 | 无 | 仍需人工签核，Agent 如实保留为审查项 | 未实现 |

## 当前状态（2026-12-10）

- 2026-12-10：Agent 新增多轮澄清和模型驱动的增量改版，下列运行均由仓库 Agent 入口发起并调用官方 lceda-pro CLI。需求缺少输出电压时，入口用 `--clarify` 提问、读取回答并在同一次运行内继续生成整板（[证据](docs/evidence/case-a-agent-clarification-2026-12-10/summary.json)）；“把 LED 换成两个”由模型解析为功能数量修改，经目标 design IR 闸门后在原工程上增量完成原理图、PCB、布线和导出（[证据](docs/evidence/case-c-agent-revision-2026-12-10/summary.json)）。注入摆位冲突后，布线前 fresh DRC 闸门拦截，Agent 做一次有界恢复并复检通过（[证据](docs/evidence/case-c-agent-recovery-2026-12-10/summary.json)）；受保护器件的冲突无法由该策略消除时返回 `failed_partial_write`、保留真实违规且不启动布线（[证据](docs/evidence/case-c-agent-unrepairable-2026-12-10/summary.json)）。
- 2026-12-10：Agent 开始自带器件知识。案例 B 规划改为“模型抽取意图、代码按数据手册条目编译计划”：用户一句话，Agent 只提一个带依据的建议问题，回复“按建议”后得到通过结构校验的 53 焊盘计划，闸门 0 条错误（改造前是 8 个工程问题、57 条错误），见 [`docs/evidence/case-b-agent-knowledge-2026-12-10.json`](docs/evidence/case-b-agent-knowledge-2026-12-10.json)。案例 B 仍没有 EDA 执行器。
- 2026-12-10：Agent 可以自己学长知识。`npm run agent:device` 在器件库查找器件、下载数据手册、提取引脚和参数、与库符号交叉核对后保存条目；手册拿不到就问用户。带 EDA 会话运行案例 B 规划时，Agent 自己核对 SHT30 封装，不再把它留作问题（[证据](docs/evidence/device-onboarding-2026-12-10/summary.json)）。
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

A/B/D 是确定性结构化输入；C/F 是合成前后快照/违规的固定策略夹具；E 使用 `docs/device-catalog-probe.md` 中现场记录的搜索形状作为固定回归夹具，不会重新查询 EDA，也不表示当前库存。B 还校验 SHT30 九个引脚映射、ADDR strap、100 nF 去耦声明和未解决项；新增 `npm run agent:case-b -- "需求"` 可调用模型进行独立规划/澄清，但目前不连接 CLI、不写入 EDA。每个命令输出 JSON 并以退出码 0 表示该离线断言通过。当前 `npm test` 共 91 项，全部通过；Agent 核心具有设计规划/计划校验闸门。Case B 已接入 SHT30 Responses API 规划适配器和独立规划命令，模型可返回计划或澄清；并已将 ESP32-C3-MINI-1-H4X 焊盘结构校验器纳入组合计划校验；确定性 SHT30 校验仍会阻止未解决的上拉/电气/布局审查项。目前 Case B 没有 CLI 执行器，规划命令不会写入 EDA，也未宣称端到端完成。离线案例不调用真实模型、不写入 EDA；现有制造文件是临时流程证据且不可投板。完整状态以验收表为准。

## 案例 C：Agent 增量改版

此入口由模型理解改版请求，再由代码规划、闸门校验并调用官方 CLI。需要 Node.js 20+、`.env` 中的模型配置、存活的官方 CLI session，以及一个由案例 A 入口生成且尚未改版的工程（须是编辑器当前工程；工程、原理图、PCB 标识取自案例 A 运行结果）。

```powershell
npm run agent:case-c:env -- --session <SESSION_ID> --project <PROJECT_UUID> --schematic <SCHEMATIC_UUID> --pcb <PCB_UUID> --board <BOARD_NAME> "把 LED 换成两个"
```

流程：模型只输出“把哪个功能改成多少个”（`set_function_count`）；代码据此生成目标 design IR，并校验它等于已验证的单 LED 基线加新增器件。执行器先回读真实工程，逐引脚确认它是单 LED 基线且原理图、PCB DRC 均为 0，否则不写入；随后写入原理图增量、导入并摆放 PCB、在独立 CLI 调用中做布线前 fresh DRC、只对受影响网络布线、最终回读并与基线做 allow-list 网表 diff，通过后导出 Gerber/BOM/坐标草稿。布线前闸门要求新增支路处于已验证坐标、Clearance Error 为 0 且只有 3 项预期 Connection Error；若仅新增支路位置冲突，Agent 会把它放回已验证坐标并复检一次，仍不通过则返回 `failed_partial_write`、保留违规明细且不启动布线。运行记录保存在被 Git 忽略的 `out/agent-runs/<run-id>/`。

2026-12-10 由该入口实际运行：10 个器件、41/41 引脚对账、schematic DRC 0、fresh PCB DRC 0，网表 diff 为 `within_scope`（只新增 R4/D2，受影响网络 `+3V3`、`GND`、`LED_B`），见 [`docs/evidence/case-c-agent-revision-2026-12-10/`](docs/evidence/case-c-agent-revision-2026-12-10/summary.json)；该目录可用 `node scripts/compare-case-c-netlists.js docs/evidence/case-c-agent-revision-2026-12-10/baseline-netlist.json docs/evidence/case-c-agent-revision-2026-12-10/netlist-evidence.json` 独立复算。超出模板（如“换成四个”）返回 `unsupported`，对已改版工程重复运行会在基线回读时被拒且不写入，见 [`docs/evidence/case-c-agent-refusals-2026-12-10/`](docs/evidence/case-c-agent-refusals-2026-12-10/summary.json)。

`--fault placement-conflict|protected-conflict` 只用于在一次性工程上验证失败路径，注入内容记入 `run.json`：前者被闸门拦截并经一次有界恢复后完成（[证据](docs/evidence/case-c-agent-recovery-2026-12-10/summary.json)），后者无法由该策略消除，Agent 如实返回失败（[证据](docs/evidence/case-c-agent-unrepairable-2026-12-10/summary.json)）。该恢复只覆盖新增 LED 支路的已知坐标，不是通用 DRC 自动修复；制造导出均为流程证据，不代表生产签核通过。2026-12-09 由开发者脚本 runner 产生的 Case C 记录（`case-c-*-2026-12-09`，未调用模型）保留为开发期参考，Agent 端到端口径以 2026-12-10 的运行为准。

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

需求缺少输出电压时返回 `needs_clarification`；加 `--clarify` 后 Agent 在终端提出澄清问题、读取一行回答并继续，最多 3 轮。案例 A 模板按 5V 输入设计：模型未给出输入电压时 Agent 会继续追问，给出其他电压则返回 `unsupported`。2026-12-10 以缺输出电压的请求实际运行：Agent 先后追问输出电压和输入电压，读到“输出 3.3V”“输入 5V”后完成整板（37/37 引脚对账、schematic DRC 0、fresh PCB DRC 0），见 [`docs/evidence/case-a-agent-clarification-2026-12-10/`](docs/evidence/case-a-agent-clarification-2026-12-10/summary.json)。回答通过管道写入 stdin；交互式终端下的按键输入尚未在该次运行中验证。每次成功运行都会在账户里新建一个 scratch 工程；编辑器登录态失效时 `createProject` 不返回工程 UUID，入口如实返回 `failed_partial_write`，重新登录后重试即可。

当前仓库 Agent 执行器只接受 USB-C/Type-C、5V 输入、3.3V 输出、一个 LED 的受限案例；只验证过 2 层板，不支持额外接口或 USB 编程要求。超出这些边界会返回 `unsupported`，且不会进入 EDA 写入。Agent 会在指定会话中新建 scratch 工程，并由 Agent 自己通过官方 CLI 写入原理图、生成 PCB 候选、布线和 Gerber/BOM/坐标草稿；已有一次 Agent 运行完成 8 个器件及 37/37 pin→net/NC 对账、schematic DRC 0、PCB fresh DRC 0。初次完整运行见 [`docs/evidence/case-a-agent-manufacturing-exported-2026-12-09.json`](docs/evidence/case-a-agent-manufacturing-exported-2026-12-09.json)；统一 Agent 的最新完整复跑、失败诊断及可核验导出文件见 [`docs/evidence/case-a-agent-integrated-rerun-2026-12-09/summary.json`](docs/evidence/case-a-agent-integrated-rerun-2026-12-09/summary.json)。当前完整需求的真实模型解析、不执行 EDA 证据见 [`docs/evidence/case-a-model-parse-2026-12-09.json`](docs/evidence/case-a-model-parse-2026-12-09.json)。开发期间若使用 CLI 做单项只读核查或 API 调试，结果只作为开发证据，不得冒充 Agent 端到端执行。

执行会切换编辑器当前工程；逐阶段记录写入 `out/agent-runs/<run-id>/`。制造输出仍是候选草稿，电气、热、机械和库存签核未完成，`productionReady=false`，不可直接投板。其他需求返回 `unsupported`，不会进入 EDA 写入。

详细边界见 [`docs/agent-contract.md`](docs/agent-contract.md)。
## 计划交付方式

CLI / API 操作脚本与 Agent 逻辑逐步补充。当前尚无可供第三方从零安装运行的正式版本；案例 A 的统一 Agent 命令处于实验阶段。案例 C 的增量改版已由 `npm run agent:case-c:env -- ... "改版请求"` 接入同一 Agent 核心：模型解析请求、代码规划并校验、执行器调用官方 CLI，涵盖基线回读、allow-list 网表对账、布线前 fresh DRC 闸门和 Gerber/BOM/坐标草稿导出；证据及哈希校验导出物见验收表。请勿把 spike 中依赖现场编辑器的脚本当作独立安装包。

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

模型只负责从原话中抽取用户的明确决定（每条附原文引用）；引脚映射、去耦、上拉、EN 复位电路等由代码按 [`src/device-knowledge.js`](src/device-knowledge.js) 里的数据手册条目编译。用户没有决定的事项，Agent 给出带依据的建议值并只问一次；回复“按建议”后计划即带上用户出处。例如：

```powershell
printf '按建议\n' | npm run agent:case-b:env -- --clarify "ESP32-C3 + SHT30 温湿度板，USB-C 5V 供电"
```

2026-12-10 实跑：Agent 没有追问输出电压（取自 ESP32-C3 的供电要求），只提出一个包含 13 项建议的问题；回答后编译出 53 焊盘计划和 8 个外围器件，确定性闸门 0 条错误（[`docs/evidence/case-b-agent-knowledge-2026-12-10.json`](docs/evidence/case-b-agent-knowledge-2026-12-10.json)）。改造前的版本让模型手写引脚表，向用户提了 8 个工程问题，计划被 57 条错误拒绝，保留为对照（[`docs/evidence/case-b-agent-clarification-2026-12-10.json`](docs/evidence/case-b-agent-clarification-2026-12-10.json)）。本命令没有 EDA 执行器，不会新建或修改工程。加上 `--session` 后，Agent 会先自己读取器件库封装并按覆盖规则核对 SHT30 焊盘图，计划里不再留封装待办（[证据](docs/evidence/case-b-agent-footprint-2026-12-10.json)）；返回的 `needs_clarification` 只表示还有审查项需要工程签核。请求里有模板不支持的器件时返回 `unsupported`，并说明可以先用 `npm run agent:device` 入库。器件知识条目尚未经过独立的工程审核。

### Case B 符号引脚与封装焊盘编号审计

候选器件编号确认后，可用官方 CLI 只读回读符号引脚和 PCB 焊盘，并按编号集合对账（不是按数量比较）。它会单独记录一个逻辑引脚映射到多个物理焊盘的情况；不能替代供应商数据手册、推荐焊盘图、库存确认或板级验证。`--output` 使用独占创建，避免覆盖已有证据。

```powershell
npm run case-b:geometry -- --session YOUR_ALIVE_SESSION_ID --output docs/evidence/case-b-library-geometry-YYYY-MM-DD.json
```

Case B 的传感器数据手册核查与生成前缺口见 [`docs/case-b-hardware-review.md`](docs/case-b-hardware-review.md)。

Case B 的非空设计决策还必须附 `confirmations` 原文引用；Agent 会确定性验证引用是本轮用户请求的连续子串，缺失时阻止进入 EDA 写入阶段。原文引用只用于可追溯性，不证明模型对该引用的语义解释正确，也不等同电气/制造签核。唯一的例外是 Agent 自己核实过的字段（目前只有 SHT30 封装）：它带核对方法和证据，不需要用户引用。

## 器件入库：Agent 自己学长知识

内置知识只覆盖少量审核过的器件。遇到不认识的器件，`npm run agent:device` 让 Agent 自己学，用户不需要读数据手册：

```powershell
# 按型号搜索；有多个候选时 Agent 会列出来让用户选
npm run agent:device:env -- --session YOUR_ALIVE_SESSION_ID --query "SHT31-DIS" --clarify
# 或直接指定 C 编号
npm run agent:device:env -- --session YOUR_ALIVE_SESSION_ID --lcsc C77361
```

- **自动获取数据手册**：Agent 先在器件库中只读查找器件，取库里的立创数据手册链接，下载其中的 PDF 并记录 SHA-256。
- **找不到就问用户**：器件库没有这个器件、型号对应多个候选，或数据手册下载不了时，Agent 说明已经尝试过的来源和原因，请用户给出 C 编号或数据手册的 PDF 链接、本地路径（也可用 `--datasheet` 预先提供）。用户给的来源优先于命令行参数。
- **如何解析**：PDF 上传到模型服务的 Files API 做服务端版面识别，再按严格 JSON Schema 提取文档标题、逐引脚的编号/名称/类型/功能、供电范围、峰值电流、接口，以及带章节出处的设计事实。提取结果与器件库符号的引脚做确定性交叉核对：编号必须一致，名称必须可对应；缺了某个引脚时，Agent 只针对它补问一次。
- **存放在哪里**：`devices.local/<C编号>.json`（已加入 `.gitignore`），格式为 `wish2pcb.device-knowledge` v1，带手册 URL、哈希、提取模型和交叉核对结果。`review.status` 为 `auto`（核对一致）或 `needs_review`（有不一致，如实标出）。审核后可以把文件移入仓库随版本发布。内置的审核条目在 [`src/device-knowledge.js`](src/device-knowledge.js)，优先于本地条目。

2026-12-10 实跑 6 个场景（[证据](docs/evidence/device-onboarding-2026-12-10/summary.json)）：SHT30 的自动提取复现了内置条目的引脚和供电范围；知识库里没有的 SHT31 在用户从 3 个候选中选定后入库；53 焊盘的 ESP32-C3 模组从 48 页手册中学到，引脚编号 53/53 与内置表一致，4 处只是命名写法不同；库里不存在的编号返回 `unsupported`。整个过程只读访问 EDA，不写入工程。

入库不等于能出板：学到的条目要用于生成设计，还需要对应的模板；提取内容未经工程审核，交叉核对只证明引脚编号和名称与器件库一致。立创托管的手册版本可能不是厂商最新版（ESP32-C3 模组为中文 v1.5）。
