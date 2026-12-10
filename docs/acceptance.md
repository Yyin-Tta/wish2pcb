# 目标验收表

本表是项目自身的可验证验收基线，不代表主办方尚未公布的评分权重。只有满足“通过条件”且保留列出的证据，才计为完成。当前状态以事实记录；没有运行结果时不作通过声明。

## 验收口径：Agent 必须驱动 CLI

本项目要开发 wish2pcb Agent 调用官方 CLI/API 端到端生成和验证，而不是由开发者或本对话助手手工操作 CLI 生成工程。只有仓库 Agent 入口发起，且运行记录覆盖“需求输入 → 解析/计划 → 确定性校验 → Agent 调用 CLI/API → EDA 回读 → Agent 终态”的执行，才计为 Agent 端到端证据。开发期人工 CLI 调研、单项验证和离线规则测试只能作为局部证据，不能替代 Agent 能力验收。
## 核心目标

| ID | 目标 | 优先级 | 通过条件 | 最低证据 | 当前状态 |
|---|---|---:|---|---|---|
| G1 | 需求到可制造工程的端到端生成 | 高 | 从自然语言输入生成约束与器件清单；在真实 EDA 工程中生成原理图和 PCB；原理图/PCB 检查结果符合该案例阈值；成功导出 BOM、坐标及 Gerber | 输入、解析规格、器件/BOM、工程 UUID、网表、DRC 明细、导出文件及运行日志 | 通用 CLI/API 处理链由 spike 验证；案例 A Agent 的真实受限执行现已到 `manufacturing_exported`：通过 lceda-pro CLI 新建 scratch 工程和原理图，8 个器件集合一致、37/37 个 pin→net/NC 对账通过、schematic DRC 0；关联 PCB 并导入 8 个器件，候选布局和临时 25.4×25.4mm 板框通过读回，自动布线完成（61 段线、1 个过孔），fresh PCB DRC 0，Gerber/BOM/坐标文件已生成并留存。初次完整运行的脱敏证据与实际文件见 `docs/evidence/case-a-agent-manufacturing-exported-2026-12-09.json` 和 `docs/evidence/case-a-agent-exports-2026-12-09/`。2026-12-09 再次用统一 Agent 命令真实调用模型并完整跑通至 `manufacturing_exported`：原理图 37/37 连接、原理图 DRC 0，PCB 自动布线 60 段线/2 个过孔、布线后 DRC 0，Gerber/BOM/坐标草稿均归档。第一次同日复跑在 PCB 创建后遭遇即时读回不一致，Agent 诚实返回 `failed_partial_write`；按精确 schematic/PCB UUID 对项目板列表做回读补偿后复跑通过。完整脱敏运行记录、失败诊断及带 SHA-256 的真实导出文件见 `docs/evidence/case-a-agent-integrated-rerun-2026-12-09/`。USB-C C55111723 有既有封装与焊盘证据，但本次候选板框的插合净空、外壳/板边关系、整板电气/热签核及库存仍未验证；`productionReady=false`，文件不可直接投板。调试过程见 `docs/evidence/case-a-agent-run-2026-12-09.json` |
| G2 | DRC 闭环复验及诚实失败 | 高 | 读取真实违规明细；只执行有依据的修复；重新检查。修不掉时返回违规和失败状态，不报告成功 | 修复前后 DRC 明细、具体修改、保存/回读记录；失败用例输出 | 2026-12-10 由 Agent 增量入口（`npm run agent:case-c:env`，模型解析改版请求）验证 DRC 闭环：用 `--fault placement-conflict` 把新增 R4 移到 U1 中心后，独立 CLI 调用中的 fresh 布线前 DRC 检出 2 项 Clearance Error，Agent 将 R4/D2 恢复到已验证坐标并另起调用复检为 Clearance Error 0、预期 Connection Error 3，随后布线且最终 fresh DRC 0（`docs/evidence/case-c-agent-recovery-2026-12-10/`）。同一入口注入受保护 R1 的冲突时，有界恢复无法消除违规，Agent 返回 `failed_partial_write`、保留真实违规明细且未启动布线（`docs/evidence/case-c-agent-unrepairable-2026-12-10/`）。冲突均由入口选项显式注入并记入 `run.json`。以下 2026-12-09 记录由开发者脚本 runner（未调用模型）产生，保留为开发期参考：已验证 Case C 有界摆位恢复和真实失败拦截：一次性工程故意令新增 R4 与 U1 重叠，布线前 EDA 检出 2 项 Clearance Error；runner 另起 CLI 阶段将 R4/D2 恢复到此前已验证的安全坐标，保存并回读，再由后续独立 CLI 检查确认 Clearance Error 0、预期 Connection Error 3，随后布线完成且最终 fresh DRC 0。完整阶段及原始明细见 `docs/evidence/case-c-drc-placement-recovery-2026-12-09/`。另以全新 Case A 工程实测正常分支：恢复未触发，fresh pre-route Clearance Error 0/预期 Connection Error 3，布线后最终 fresh DRC 0，原始各阶段 CLI 动作及制造草稿哈希见 `docs/evidence/case-c-normal-path-2026-12-09/`。无法满足闸门时返回 `failed`、携带真实 DRC 违规且不启动路由的负向证据见 `docs/evidence/case-c-drc-pre-route-rejection-2026-12-09/`；历史间距定位记录见 `docs/evidence/case-c-drc-clearance-closure-2026-12-09/`。恢复仅适用于 Case C 新增 R4/D2 的已验证位置策略，不是通用布局修复；其他 DRC 类别维持 fail-closed，生产签核仍未完成。G2 部分验证。 |
| G3 | 原工程增量改版并保护锁定约束 | 高 | 指定约束锁定后改动目标功能；网表差异仅包含预期变化，锁定约束及其他网络保持不变 | 改版前后工程标识、约束快照、网表 diff、受影响器件/网络说明 | 2026-12-10 由 Agent 入口完成增量改版：模型把“把 LED 换成两个”解析为 `set_function_count(indicator_led, 2)`，代码生成目标 design IR 并校验为单 LED 基线加新增；执行器先回读真实基线（37/37 引脚一致），再写入增量。最终 41/41 引脚对账、schematic DRC 0、fresh PCB DRC 0，网表 diff 为 `within_scope`（仅新增 R4/D2，受影响网络 `+3V3`、`GND`、`LED_B`），受保护器件的 PCB 位姿保持不变，见 `docs/evidence/case-c-agent-revision-2026-12-10/`；可用 `node scripts/compare-case-c-netlists.js docs/evidence/case-c-agent-revision-2026-12-10/baseline-netlist.json docs/evidence/case-c-agent-revision-2026-12-10/netlist-evidence.json` 独立复算。超出模板的请求返回 `unsupported`，对已改版工程重复改版在基线回读时被拒且未写入，见 `docs/evidence/case-c-agent-refusals-2026-12-10/`。以下 2026-12-09 记录由未调用模型的脚本 runner 产生，保留为开发期参考：已验证：案例 C 在案例 A 同一工程真实增加 R4/D2 并完成 PCB 增量布线。由原始版本化设计 IR 和 37/37 引脚回读建立完整基线，逐 pin 复算结果为 `within_scope`：变化只有 R4/D2 及 GND、+3V3、LED_B；VBUS、CC1、CC2、LED_A 与原器件引脚映射保持不变。独立复算命令为 `node scripts/compare-case-c-netlists.js`。证据见 `docs/evidence/case-a-baseline-netlist-2026-12-09.json`、`docs/evidence/case-c-incremental-led-2026-12-09.json` 和 `docs/evidence/case-c-agent-manufacturing-exported-2026-12-09.json`。真实工程目标及独立复跑均已验收：在新建 Case A 工程上重放已记录的结构化需求（未再次调用模型），随后执行 `npm run agent:case-c -- ...`；基线检查、原理图增量改版、PCB 导入/布线、回读、网表 allow-list diff 和制造草稿导出全部通过。完整证据、独立工程基线、复算命令和导出物见 `docs/evidence/case-c-incremental-led-clean-run-2026-12-09.json`、`docs/evidence/case-c-clean-run-baseline-netlist-2026-12-09.json`、`node scripts/compare-case-c-netlists.js docs/evidence/case-c-clean-run-baseline-netlist-2026-12-09.json docs/evidence/case-c-incremental-led-clean-run-2026-12-09.json` 和 `docs/evidence/case-c-agent-exports-rerun-2026-12-09/` |
| G4 | 器件候选按规格筛选，不盲选首项 | 中 | 候选按针数、封装、电气参数和可采购信息校验；无满足项时明确拒绝并提供可解释替代候选 | 原始候选、规格过滤/评分结果、最终选型理由、库存查询结果 | 离线筛选、实测字段映射与真实 CLI 端到端只读筛选均已验证；本机搜索证实 1x2P 误命中 1x4P 并拒绝；库存来源未验证。2026-12-10：Agent 可对器件库中的器件自动入库，从数据手册提取引脚和参数并与库符号交叉核对，每条带手册出处，见 `docs/evidence/device-onboarding-2026-12-10/summary.json`；提取内容未经工程审核 |
| G5 | 成本、结构约束及多模型兼容（加分） | 低 | 先确定具体范围、可运行案例及模型版本，再单独验收；不影响 G1-G4 | 同一版本/同一用例结果、约束输入和差异报告 | 暂不纳入首阶段承诺 |

## 2026-12-09 Agent 计划贯通复跑

仅由 `npm run agent:case-a:env` 仓库 Agent 入口触发模型与官方 CLI；规划阶段生成并校验的 design IR 原样传给执行器。运行结果 `manufacturing_exported`：8 器件、37/37 pin→net/NC、原理图 DRC 0、PCB fresh DRC 0、56 段走线/1 过孔。脱敏 run/action/design IR/制造文件及文件哈希见 `docs/evidence/case-a-agent-plan-reuse-2026-12-09/summary.json`。

本次仍使用临时板框和制造草稿，`productionReady=false`、不可投板。该证据证明 Case A 新规划路径的 Agent 集成复跑，不证明 Case B 能力。
## 2026-12-10 Agent 澄清回路与模型驱动的增量改版

以下运行全部由仓库 Agent 入口发起：入口调用模型，经确定性闸门后由 Agent 调用官方 lceda-pro CLI（4.1.126.e878aa07，ONLINE），模型为 DeepSeek `deepseek-flash`。冲突由入口的 `--fault` 选项显式注入并记入 `run.json`，只用于一次性工程。

| 场景 | 命令要点 | 结果 | 证据 |
|---|---|---|---|
| 需求缺少输出电压，Agent 提问后继续 | `printf '输出 3.3V\n输入 5V\n' \| npm run agent:case-a:env -- --session … --clarify "USB-C 供电，驱动一个 LED"` | 提问 2 轮（输出电压、输入电压）后 `manufacturing_exported`，退出码 0；37/37 引脚对账、schematic DRC 0、fresh PCB DRC 0 | `docs/evidence/case-a-agent-clarification-2026-12-10/` |
| 在该工程上“把 LED 换成两个” | `npm run agent:case-c:env -- --session … --project … --schematic … --pcb … --board … "把 LED 换成两个"` | `manufacturing_exported`，退出码 0；10 器件、41/41 引脚对账、网表 diff `within_scope` | `docs/evidence/case-c-agent-revision-2026-12-10/` |
| “把 LED 换成四个”（超出模板） | 同上，请求文本替换 | `unsupported`，退出码 3，未调用 CLI | `docs/evidence/case-c-agent-refusals-2026-12-10/` |
| 对已改版工程重复改版 | 同上 | 基线回读发现 R4/D2 已存在，`failed`，退出码 3，`writeAttempted=false` | 同上 |
| 注入新增 R4 与 U1 重叠 | 加 `--fault placement-conflict` | fresh 布线前 DRC 检出 2 项 Clearance Error，恢复后复检通过并完成布线，`manufacturing_exported` | `docs/evidence/case-c-agent-recovery-2026-12-10/` |
| 注入受保护 R1 与 U1 重叠 | 加 `--fault protected-conflict` | 有界恢复后仍有 2 项 Clearance Error，`failed_partial_write`，退出码 3，未启动布线 | `docs/evidence/case-c-agent-unrepairable-2026-12-10/` |

增量模板目前只支持在单 LED 基线上增加第二个 LED 支路；有界恢复只把新增支路放回已验证坐标，不是通用 DRC 自动修复；制造导出均为流程证据，`productionReady=false`。交互式终端下的澄清输入尚未实测（本次回答经管道写入 stdin）。案例 B 规划入口改为 Agent 自带器件知识后（`printf '按建议\n' | npm run agent:case-b:env -- --clarify "ESP32-C3 + SHT30 温湿度板，USB-C 5V 供电"`）：Agent 不再追问输出电压，只提出一个含 13 项建议及依据的问题；回答后由代码编译出 53 焊盘计划与 8 个外围器件，确定性闸门 0 条错误，见 `docs/evidence/case-b-agent-knowledge-2026-12-10.json`。改造前让模型手写引脚表的版本（8 个工程问题、57 条错误）保留为对照：`docs/evidence/case-b-agent-clarification-2026-12-10.json`。两次都未调用 EDA。2026-12-09 的 Case C 记录由开发者脚本 runner 产生（未调用模型），保留为开发期参考，不计入 Agent 端到端口径。

器件入库流水线（`npm run agent:device:env`）同样只由 Agent 入口发起，只读访问 EDA、不写入工程。6 个场景的结果如下，证据见 `docs/evidence/device-onboarding-2026-12-10/summary.json`：

| 场景 | 结果 |
|---|---|
| 已有审核条目的 SHT30（`--lcsc C77361`） | `learned`；自动提取的 9 个引脚和供电范围与内置条目一致 |
| 知识库里没有的 SHT31（`--query "SHT31-DIS"`） | 3 个候选，`needs_clarification`；用户回复 C 编号后 `learned` |
| 53 焊盘的 ESP32-C3 模组（48 页手册，引脚表含范围写法） | `learned`；引脚编号 53/53 与内置表一致，散热焊盘作为 49 号的别名处理 |
| 库里不存在的 C 编号 | `unsupported`，退出码 3 |
| 数据手册下载失败 | Agent 说明已尝试的来源并询问，采用用户给的 PDF 链接后 `learned` |

学到的条目保存为 `devices.local/<C编号>.json`，标记为未经审核；交叉核对只证明引脚编号和名称与器件库符号一致。条目要用于生成设计还需要对应的模板。

## 可运行验收案例（A-F）

“预期结果”是目标行为；只有标记为已实现并附运行证据后才是实际结果。案例应在公开仓库形成固定输入与可重复运行入口；涉及真实 EDA 的测试须注明 EasyEDA Pro 版本、CLI 版本/命令、工程和文档标识以及运行日期。

| ID | 类型 | 固定输入/条件 | 预期结果 | 必留证据 | 状态 |
|---|---|---|---|---|---|
| A | 正常 | “USB-C 供电，3.3V，一个 LED” | 澄清/规格确认后选择匹配模板与器件；生成真实原理图、PCB 和制造文件；PCB DRC 0 违规 | 完整日志、选型规格、网表、DRC、Gerber/BOM/坐标文件 | 结构化需求单测通过；既有真实 EDA 工程已完成 PCB 候选布局和制造文件流程验证。Agent 真实运行达到 `manufacturing_exported`：8 个器件、37/37 pin→net/NC、schematic DRC 0；本轮最新规划贯通复跑见下方新增记录。PCB 导入 8 个器件、布线 61 段线/1 过孔、fresh DRC 0，并输出 Gerber/BOM/坐标文件（工程 `3e7a761b8b7a4e8a98b4f506309b2ad3`；详见 Agent 证据）。Agent 输出仍是临时板框/布线候选，生产签核未完成、不可投板。官方 lceda-pro CLI 已新建关联 PCB 并导入/回读 8 个器件及焊盘网络；C55111723 官方封装与供应商推荐焊盘图 30/30 几何检查通过；8 个器件布局已写入/回读；官方 CLI 创建候选 25.4×25.4mm 板框并自动布线（68 段线、1 个过孔）；保存后 fresh PCB DRC 0 项；Gerber/BOM/坐标文件已导出并保存。J1 插合轴已由 live footprint 判定沿局部 Y，但正负方向、板边 setback、插合净空、全板电气保护/热签核和库存仍未验证；候选筛选发现 TPD6S300 的实时库封装与 TI 推荐焊盘图有尺寸差异，详见 `docs/case-a-protection-screening.md`，保护器件未写入工程；上述制造输出仅为流程验证草稿，不可投板，案例 A 尚非完整验收。2026-12-10：以缺少输出电压的请求经 `--clarify` 由同一 Agent 入口运行，Agent 提问并读取回答后在同一次运行内到 `manufacturing_exported`（37/37 引脚对账、schematic DRC 0、fresh PCB DRC 0），见 `docs/evidence/case-a-agent-clarification-2026-12-10/` |
| B | 正常 | “ESP32-C3 最小系统加 I2C 温度传感器” | 生成满足接口和供电约束的工程；BOM 中器件可采购，逐项核对 C 编号 | 规格、器件候选与库存回读、网表、DRC、导出 BOM | 离线需求结构夹具通过；已实现官方器件库字段规范化、接口/供电/温度/精度/数据手册硬约束筛选及只读现场探测入口。2026-12-09 使用 JLCEDA Pro 4.1.126.e878aa07 对 GUI 用户会话做只读复查：ESP32-C3-MINI-1-H4X（C41349510）返回 3.0–3.6V、I2C；SHT30-DIS-B2.5KS（C77361）返回 I2C、2.15–5.5V、-40–125°C、±0.2°C。两者均因库查询未提供库存而 `needs_verification`、未自动选中。证据：`docs/evidence/case-b-device-probe-corrected-tolerance-2026-12-09.json`；旧字段映射记录 `docs/evidence/case-b-device-probe-field-map-rerun-2026-12-09.json` 将目录 `Temperature Tolerance` 误当成已验证精度，现由更正记录取代，详见 `docs/case-b-hardware-review.md` 与 `docs/evidence/case-b-datasheet-review-2026-12-09.json`。另以官方 CLI 只读回读两个器件的符号/封装几何，按编号集合对账均一致：ESP32-C3 为 53 个逻辑引脚、61 个物理焊盘记录（49 号焊盘重复 9 次），SHT30 为 9 对 9。该检查仅证明库内编号映射一致，不证明焊盘尺寸符合供应商推荐或器件功能正确；证据 `docs/evidence/case-b-library-geometry-2026-12-09.json`。官方 API 文档未发现库存/价格查询接口。新增离线 SHT30 pin-to-net 声明检查：缺 pin、ADDR 浮空、R/EPAD 错接、去耦缺失及不合规 nRESET 上拉均会拒绝；正常结构仅返回 `structurally_valid_needs_review`，因为 I2C 上拉数值、实际布局几何和真实 EDA 工程仍未验收。见 `docs/case-b-hardware-review.md` 与 `test/case-b-sht30-pin-plan.test.js`。真实工程、库存/可采购 BOM、网表和 DRC 仍未验收。2026-12-10：规划改为代码按内置器件知识编译，模型只抽取用户意图；一句话加一次“按建议”得到通过结构校验的 53 焊盘计划（0 条错误；7 条审查项仍开放，SHT30 封装核对待做），未调用 EDA，见 `docs/evidence/case-b-agent-knowledge-2026-12-10.json`。同日新增：带 EDA 会话运行时，Agent 自己按覆盖规则核对 SHT30 库封装（33 项检查通过），计划不再有缺失项；模板不支持的器件返回 `unsupported` 并指引入库命令，见 `docs/evidence/case-b-agent-footprint-2026-12-10.json`。
| C | 增量改版 | 在 A 已生成的工程上“把 LED 换成两个” | 在原工程增量修改；网表差异限于相关器件/网络，其他锁定设计保持不变 | 同一工程标识、改版前后网表 diff、约束快照、DRC | 2026-12-10 由 Agent 入口完成：`npm run agent:case-c:env -- ... "把 LED 换成两个"`，模型解析请求、代码规划并校验、Agent 调用官方 CLI，证据 `docs/evidence/case-c-agent-revision-2026-12-10/`；DRC 闭环与不可修复失败见 G2。以下为 2026-12-09 未调用模型的脚本 runner 记录，保留为开发期参考：已验证：真实改版及 PCB 增量布线已执行；改动器件 R4（C21190）/D2（C2286），新增 LED_B，当前 schematic DRC 0、PCB 10 器件/76 段线/1 过孔/fresh DRC 0。`node scripts/compare-case-c-netlists.js` 可独立重算并确认 `within_scope`，没有受保护器件或网络变化。基线、diff、当前 DRC 和双 LED 制造草稿见 `docs/evidence/case-a-baseline-netlist-2026-12-09.json`、`docs/evidence/case-c-incremental-led-2026-12-09.json`、`docs/evidence/case-c-agent-manufacturing-exported-2026-12-09.json`。另有独立干净工程的一键复跑证据及哈希校验导出物：`docs/evidence/case-c-incremental-led-clean-run-2026-12-09.json`、`docs/evidence/case-c-clean-run-baseline-netlist-2026-12-09.json`、`docs/evidence/case-c-agent-exports-rerun-2026-12-09/`；本轮再次以新工程复跑并通过布线前 DRC 闸门，证据见 `docs/evidence/case-c-incremental-led-clean-run-2026-12-09-0503.json`、`docs/evidence/case-c-clean-run-baseline-netlist-2026-12-09-0503.json`、`docs/evidence/case-c-agent-exports-rerun-2026-12-09-0503/`。该干净运行只证明安全状态可放行，不等同于违规修复验收。 |
| D | 异常输入 | 需求未说明输出电压 | 暂停生成并提出有针对性的澄清问题；不猜测电压 | 原始输入、缺失字段判定、澄清问题、无写入证明/工程状态 | 已用真实 DeepSeek `deepseek-flash` API 验证；随后在存活的用户 GUI 会话运行完整 Agent 入口，均返回 `needs_clarification`，缺失字段为 `power.outputVoltageV`。完整入口在确定性校验阶段结束，未调用 EDA 执行器、未尝试写入。证据见 `docs/evidence/case-d-model-clarification-2026-12-09.json`。模型服务未返回不可变快照版本；单案例验证不代表跨模型兼容性。2026-12-10：加 `--clarify` 后同一入口提出澄清问题、读取回答并继续生成整板，见 `docs/evidence/case-a-agent-clarification-2026-12-10/`；案例 A 模板还要求 5V 输入，模型未给出输入电压时 Agent 继续追问而不是拒绝。 |
| E | 器件不可得 | 指定规格无满足候选，或库存不满足项目定义 | 明确说明未找到匹配器件；给出带规格差异的替代建议，未经确认不静默替换 | 搜索候选、过滤理由、库存状态、替代差异与最终状态 | 离线硬约束过滤单测通过；真实器件库/库存与替代流程未验收 |
| F | 无法修复 | DRC 违规不能通过已支持的修复策略消除 | 返回失败状态和真实违规明细，不声称生成成功 | 修复尝试、前后 DRC、终止状态、未解决项 | 离线固定违规策略夹具通过；2026-12-10 由 Agent 增量入口在真实 EDA 验证“有界恢复无法消除的违规”：用 `--fault protected-conflict` 注入受保护 R1 的摆位冲突后，布线前闸门复检仍有 2 项 Clearance Error，Agent 返回 `failed_partial_write`、保留真实违规明细且未启动布线（`docs/evidence/case-c-agent-unrepairable-2026-12-10/`）。只覆盖该恢复策略的范围，其他 DRC 类别未验证 |

2026-12-09 已用真实 DeepSeek `deepseek-flash` 对完整案例 A 输入验证需求解析，结果准确提取 5V 输入、3.3V 输出和一个 `indicator_led`；独立解析证据见 `docs/evidence/case-a-model-parse-2026-12-09.json`，统一 Agent 的完整成功运行见上述集成复跑证据。Case D 缺项澄清与完整 Agent 无写入闸门也已通过真实模型验证，见对应证据。

仓库当前有 91 项自动化测试，覆盖离线 A-F 规则子集、模型元数据、执行前校验闸门、器件字段映射、案例 A USB-C 封装尺寸对账及临时制造文件结构。本轮将版本化设计 IR 接入案例 A 受限执行器：运行目录保存 IR JSON 和稳定 SHA-256，放置与网表期望共用同一数据源，并把器件集合、全部连接数、DRC、保存及持久化作为成功条件。官方 CLI 和编辑器操作均经动作合约记录输入、输出、前置条件、阶段结果与写入尝试。本轮新增 Case B 器件字段映射/筛选（含精度适用温区闸门）及符号-焊盘编号审计回归测试，完整 `npm test`：91 项通过、0 失败；Agent 核心新增设计规划与计划校验闸门；Case A 入口在 EDA 写入前生成并校验 design IR，执行器复用 Agent 传入的同一份计划。自动化测试确认缺少/无效/仍需审查的 pin-to-net 计划时不会调用 EDA 执行器；SHT30 pin-to-net 离线闸门覆盖缺 pin、ADDR 浮空、R/EPAD 错接、去耦和 nRESET 电阻策略。Case B 已实现 SHT30 Responses API 模型规划适配器及 `npm run agent:case-b` 规划入口；ESP32-C3-MINI-1-H4X 的 53 焊盘校验已集成到 Case B 组合计划闸门，并与 SHT30 的 SDA/SCL 网络映射做一致性校验；新增拒绝 SDA/SCL 短接、共用 GPIO 及与 USB/UART 编程接口复用 GPIO 的交叉约束，检查 USB D-/D+ 或 UART RX/TX 焊盘连接，并将已分配 strap GPIO 映射到逐 pin 的启动采样审查提示，并与需求中的目标层数/USB 编程约束对账；新增显式设计决策对象，并由确定性校验器要求 I2C 参数、strap、电源、下载接口、板框/层数和封装证据完整且互相一致；缺信息时可输出澄清，确定性 SHT30 校验对上拉、电气和物理审查未关闭时 fail-closed。新增模拟 API 测试验证严格结构、模型澄清/provider 错误及执行器零调用。该入口目前没有 Case B CLI 执行器，不写入 EDA，故不计作端到端验收；2026-12-09 已通过 `npm run agent:case-b:env` 使用配置模型完成真实 API 规划复跑；结果为 `needs_clarification`，提问覆盖 strap、GPIO、I2C 上拉、电源、调试和物理约束，未配置/调用 EDA 执行器。脱敏记录见 `docs/evidence/case-b-agent-planning-2026-12-09.json`；模型输出仍须人工确认，硬件需求核实未完成。 Case A Agent 规划→同一 IR 复用执行路径已于 2026-12-09 重新通过 Agent 入口进行现场 EDA 集成复跑，完整脱敏证据见 `docs/evidence/case-a-agent-plan-reuse-2026-12-09/summary.json`。2026-12-09 已记录真实 DeepSeek 解析和完整受限 EDA 执行；最终运行状态 `manufacturing_exported`，包含 scratch 原理图、PCB 导入、8 器件固定布局、临时板框、自动布线、fresh DRC 及 Gerber/BOM/坐标输出。迭代中曾因 createProject 可选参数失败、旧连接器 grouped pin 不匹配及 5 项图框越界警告而停止；各失败结果均如实记录，后续通过文档规定的最小 createProject 调用、改用已验证的 C55111723 并调整 J1 坐标完成复验。完整最终证据及文件见 `docs/evidence/case-a-agent-manufacturing-exported-2026-12-09.json` 和同目录导出物；迭代记录见 `docs/evidence/case-a-agent-run-2026-12-09.json`。当前受限执行器覆盖案例 A 固定流程；案例 C 已完成独立干净工程的一键复跑，基线与差异可由仓库证据独立复算；修改、布线、DRC 和草稿导出证据已归档。通用 PCB 布局优化、DRC 自动修复，以及库存/电气/热/机械签核仍未完成。完整输出标记为 `productionReady=false`。离线测试不能替代真实 EDA 验收。

另提供 `npm run case -- A|B|C|D|E|F` 六个可单独运行的离线案例入口。E 使用 2026-12-08 现场结果的固定回归夹具而非实时搜索。它们验证规则行为与可复现命令，不改变上表各案例的真实 EDA 验收状态；真实模型、工程写入和制造文件仍未由这些命令验收。

## 开发里程碑（内部计划）

日期用于倒排工作，不代表官方中间检查节点；按实际进度更新并保持 commit 连续、真实。

| 截止目标 | 交付 | 验收闸门 |
|---|---|---|
| 2026-12-14 | 定义 Agent 输入/输出数据结构、规格校验和候选器件筛选；固定至少 3 个自动化案例入口 | 规格缺项可判定；选型错误能被拒绝；测试命令可复现 |
| 2026-12-28 | 参数化模板形成真实原理图生成与网表核验闭环 | 至少案例 A 在目标 EDA 版本实际运行，保留 DRC/netlist 证据 |
| 2027-01-11 | PCB 导入、布局布线、DRC 与制造文件导出；失败状态统一 | A 端到端证据完整；至少一个明确失败案例不误报成功 |
| 2027-01-25 | 增量改版与网表差异保护；B/C/D/E/F 覆盖补齐 | 原工程改版且未变约束有可机读对账；至少 3 个案例可运行 |
| 2027-02-05 | 文档、干净环境复现、演示视频彩排 | 外部用户按 README 复现；视频展示正常、变更/异常与真实证据 |
| 2027-02-12 | 作品提交 | 仓库公开可访问；README、验收表、测试案例与视频链接齐全 |

## 状态与证据规则

- **已验证**：按记录的版本和命令真实运行，并有对应 EDA 回读/产物；应能由他人复查。
- **部分验证**：只验证了明确列出的子步骤；不得外推为端到端完成。
- **未实现/未验证**：没有运行证据，或结果不可复查。
- 测试记录至少包含日期、软件/CLI/模型版本（适用时）、输入、命令、结果、证据位置和已知限制。演示视频与截图可辅助说明，但不能替代工程和结构化回读。


Case B read-only probe command (the `--output` argument is optional; choose a new filename when archiving evidence):

```powershell
npm run case-b:probe -- --session <ALIVE_SESSION_ID>
```

The probe queries MCU and temperature-sensor candidates, records normalized fields, hard-constraint decisions, and unknown stock. It creates the output file exclusively to protect existing evidence and does not write to EDA. A search hit or datasheet link does not prove current availability.

Case B 符号/封装编号只读审计命令：

```powershell
npm run case-b:geometry -- --session <ALIVE_SESSION_ID> --output docs/evidence/case-b-library-geometry-YYYY-MM-DD.json
```

该审计按逻辑引脚与物理焊盘的编号集合对账并报告重复焊盘号，不按记录数错误拒绝多焊盘封装。其结果不是供应商 land-pattern 对比或生产签核。

### 决策来源追溯门禁

Case B 规划结果中的每个非空设计决策必须提供 `confirmations` 字段引用，且引用必须是本次原始用户请求的连续原文。引用不存在、字段不匹配或决策无来源时，不允许进入 CLI/EDA 写入阶段。该校验只证明引用的字面来源与字段绑定，不自动判定引用语义是否充分，仍需用户确认与工程验证。
