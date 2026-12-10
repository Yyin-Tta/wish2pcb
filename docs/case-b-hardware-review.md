# Case B 硬件资料核查与生成前闸门

## 本轮结论

本文件只记录已核查的数据手册约束和当前设计缺口，不是完整原理图，也不授权自动写入 EDA。器件库字段、官方数据手册、供应商封装几何和库存是不同证据来源，不可相互替代。

## SHT30-DIS（C77361）数据手册要点

来源：Sensirion《Datasheet SHT3x-DIS》，Version 7，December 2022。官方 PDF 地址、复核副本 SHA-256 和结构化要点见 `docs/evidence/case-b-datasheet-review-2026-12-09.json`。

- 器件工作温度范围为 -40°C 至 +125°C；这只是可工作范围，不等于测量精度规格在整个范围成立。
- SHT30 的温度精度容差列为典型 ±0.2°C，条件为 0°C 至 65°C；规格另有随温度变化的最大值曲线。当前器件库 `Temperature Tolerance: ±0.2℃` 没有适用温区字段，因此必须规范化为**目录容差**，不能当作已验证的 `temperatureAccuracyC`。
- VDD/VSS 需以 100 nF 去耦，且电容应尽量靠近传感器。
- ADDR 不可悬空；需明确绑至逻辑高或逻辑低以固定 I2C 地址。
- pin 7 `R` 无电气功能，数据手册要求接 VSS。
- ALERT 未使用时可悬空。
- nRESET 未使用时建议悬空；也可经 R ≥ 2 kΩ 接 VDD。
- 中央 die pad 内部接 VSS；出于机械考虑建议焊接到 PCB。
- SDA/SCL 需有上拉（典型应用图标为 Rp），但最终上拉阻值要依据总线电容、频率、电压和 MCU GPIO 条件计算，本项目尚未定值。

因此，当前 Case B 候选字段筛选不再虚构传感器测量精度要求，只检查用户/案例明确提出的接口和供电兼容性；若后续用户要求精度，必须同时给出目标温区并验证数据手册在该温区的精度。

## 当前候选已知字段

| 器件 | C 编号 | 可观测供电 | 接口 | 目录工作范围 | 目录温度容差 | 库存 |
|---|---|---:|---|---|---|---|
| ESP32-C3-MINI-1-H4X | C41349510 | 3.0–3.6 V | 含 I2C | -40–105°C | 未提供 | 未知 |
| SHT30-DIS-B2.5KS | C77361 | 2.15–5.5 V | I2C | -40–125°C | ±0.2°C（未含精度适用范围，不可作完整精度承诺） | 未知 |

实时字段与库内器件几何证据见 `docs/evidence/case-b-device-probe-corrected-tolerance-2026-12-09.json`、`docs/evidence/case-b-library-geometry-2026-12-09.json`。ESP32-C3 模组的供应商硬件设计指南/数据手册尚未完成逐项设计核查；其上电、EN/启动配置、USB 编程、供电峰值、天线 keepout 和外围电路不得凭该候选查询推断。

## 禁止进入工程写入的剩余闸门

1. 核对 ESP32-C3-MINI-1-H4X 对应版本的 Espressif 官方 datasheet 与 hardware design guidelines，并形成每个供电脚、EN/启动、USB D+/D−、GPIO 分配、天线净空和必要外围器件的 pin-to-net 表。
2. 选择并核验可采购的 5V→3.3V 稳压器：输出容差、连续/瞬态电流、输入范围、热耗散、稳定性及输入/输出电容要求均须满足模组要求；当前无库存证据。
3. 固化 SHT30 pin-to-net/外围表，至少覆盖 100 nF 去耦、SDA/SCL 上拉计算、ADDR strap、pin 7 接地、ALERT/nRESET 策略及 exposed pad 处理。
4. 官方器件库 footprint 与官方 datasheet/recommended land pattern 做尺寸与焊盘编号对比；仅编号集合相同不构成封装尺寸验证。
5. 形成经过审核的原理图模板和网表预期后，才允许在明确的用户 EDA 会话新建 scratch 工程并验证 pin→net/NC、DRC 与保存读回。
6. 库查询不提供库存/报价；须从可审计采购页面或后续官方库存 API 获得带时间戳的可采购证据，否则 BOM 保持 `needs_verification`。

任何单板 DRC 通过、Gerber 导出或器件库命中都不能单独解除上述闸门，也不能宣称 production-ready。

## 可机检的 SHT30 pin-to-net 计划

新增 `src/case-b-sht30-pin-plan.js` 只校验显式声明，不生成或写入 EDA。离线案例 `npm run case -- B` 用固定示例验证：1→SDA、2→VSS（明确 strap）、3→NC、4→SCL、5→VDD、6→NC、7→VSS、8→VSS、9→VSS，以及 C1 100 nF 跨 VDD/VSS 的去耦声明。ADDR 只接受 VDD/VSS；pin 7、VSS 和 EPAD 只接受 VSS；ALERT 可 NC；nRESET 可 NC，或使用 `RESET_PULLUP` 并声明串联至 VDD、阻值 ≥2 kΩ 的电阻。

该夹具中的 ADDR 绑低仅为测试样例，不是项目设计决策。验证器会将未确定的 SDA/SCL 上拉方案留在 reviewItems，且“靠近传感器”仅是计划字段，不能证明实际 PCB 几何距离。`structurally_valid_needs_review` 不等同于电气审核、原理图、DRC 或生产放行。完整规则详见 `src/case-b-sht30-pin-plan.js`；回归测试详见 `test/case-b-sht30-pin-plan.test.js`。

## ESP32-C3-MINI-1-H4X 焊盘结构闸门（非电气签核）

2026-12-09 对照 Espressif 官方《ESP32-C3-MINI-1 & MINI-1U Datasheet》v2.2（2026-05-06）建立了独立的焊盘声明校验器 `src/case-b-esp32c3-pin-plan.js`。它按模块 53 个焊盘的 pin-definition 表固定要求 GND/3V3/NC 声明，并要求 EN(8) 不得为 NC；信号焊盘接受明确网络名。其作用是捕获编号、供电/接地、NC 与遗漏错误，不推断 GPIO 复用，也不代表电气审核。重复物理焊盘/封装尺寸仍须单独对照推荐 land pattern。

官方核查依据：
- Datasheet v2.2：<https://documentation.espressif.com/esp32-c3-mini-1_datasheet_en.pdf>，第 3 章 Table 3-1（pin definitions）、第 4 章（启动 strap）、第 9 章（外围参考电路）、第 11 章（推荐 PCB land pattern）。该版本将 ESP32-C3-MINI-1-H4X 列为推荐型号，模块尺寸 13.2 × 16.6 × 2.4 mm，环境温度范围 -40 至 105°C。
- 53-pin plan 在启动 strap（GPIO2/8/9）、EN/复位时序、3V3 供电瞬态和去耦、USB/UART 下载、天线 keepout、封装几何方面始终返回 review items；必须继续阅读官方 hardware design guidelines 并结合最终电路与 PCB 回读处理后，才可逐项解除。

离线测试覆盖缺失焊盘、错误 GND/3V3/NC、EN 悬空、错误模组变体和未知焊盘。此模块校验器现已接入 Case B 的组合模型计划 schema/确定性闸门，并校验 SHT30 SDA/SCL 确实映射到 ESP32-C3 GPIO。2026-12-09 使用配置模型实跑更新后的组合规划器，返回 `needs_clarification`；没有生成 MCU/SHT30 完整计划，也未调用 EDA 执行器。不能据此宣称完整 MCU 电路已设计，Case B 硬件生成闸门仍保持关闭。


## 2026-12-09 组合设计决策闸门更新

Agent 的组合计划现在必须携带明确的 `decisions` 对象：I2C GPIO/频率/总线电容/上拉，SHT30 ADDR/ALERT/nRESET，稳压器料号/电流预算，编程接口，PCB 层数/板框及 SHT30 footprint 核验状态。未确认值应为 null；确定性校验返回字段路径，不允许模型只靠自然语言声称“已完成”。此外，确定性校验会检查计划中的 SDA/SCL GPIO 与两器件 pin-to-net 一致，ADDR/ALERT/nRESET 决策与传感器引脚映射一致。该逻辑仍是生成前资料完整性闸门，不等于元件参数或电气正确性签核。

本轮模型真实运行按新版 JSON Schema 成功返回澄清；缺失字段由代码规范为稳定路径，且完整 Agent 运行状态为 `needs_clarification`。无 CLI 执行器、无 EDA 写入。当前完整自动化测试为 91 项，详见 `npm test`。


## 2026-12-09 应用 GPIO 冲突硬闸门

组合设计计划校验已拒绝 SHT30 的 SDA/SCL 同网短接、I2C 两线映射同一 GPIO，并按下载接口隔离 ESP32-C3 引脚：USB 编程不可将 GPIO18/19 同时用于传感器信号；UART 编程不可将 GPIO20/21 同时复用。该检查只覆盖已明确的资源冲突，不替代启动 strap、USB/UART 电路、电气参数、PCB 天线净空或信号完整性审核。回归测试在 `test/case-b-design-plan.test.js`；Case B EDA 执行器仍未实现。


## 2026-12-09 下载接口映射一致性

若选择 USB 编程，组合校验要求 ESP32-C3 pad 26/27 分别接 `USB_D-`/`USB_D+`；若选择 UART，则 pad 30/31 必须分别接 `UART_RX`/`UART_TX`。此规则防止计划声称启用某下载接口却未在逻辑 pin-to-net 中接出对应引脚；仍不证明连接器、保护器件、测试点可达性或实际布线存在，相关项目仍属 review gate。


组合校验现在会针对实际已分配的 GPIO2/GPIO8/GPIO9 输出具体 pad、网络及启动采样审查提示，帮助用户把 strap 风险对应到当前计划。该提示仍为待审核项，不会基于默认经验自动判定安全。


## 计划与用户约束一致性

组合校验使用 Agent 传入的已校验 requirements：若用户给定 `constraints.layers` 或 `constraints.usbProgramming`，则拒绝不一致的 PCB 层数或编程接口决定，避免规划模型覆盖显式需求。此检查只对已表达约束作一致性对账，不补全未指定的层数/接口，也不替代电路审核。


## 2026-12-10 器件知识改由 Agent 自带

此前规划器让模型手写 ESP32-C3 的 53 焊盘映射，而引脚表只在事后校验时使用，没有交给模型，也没有由代码使用。真实运行中，模型向用户提出 8 个工程问题，回答后的计划被 57 条错误拒绝（`docs/evidence/case-b-agent-clarification-2026-12-10.json`）。现在 `src/device-knowledge.js` 按数据手册章节保存器件事实并注明出处，`src/case-b-planner.js` 让模型只抽取用户明确决定的事实（每条附原文引用），再由代码编译引脚表与外围电路：

- ESP32-C3-MINI-1-H4X（Datasheet v2.2）：Table 3-1 的 53 焊盘表；EN 不得悬空，建议 RC 延迟 R = 10 kΩ、C = 1 µF（图 9-1 注）；供电 3.0–3.6 V，外部电源应能提供 ≥0.5 A，Wi-Fi 发射峰值 350 mA（Table 6-2、6-4）；strap 默认值 GPIO9 弱上拉、GPIO8 浮空、GPIO2 浮空且建议上拉（Table 4-1、4-3）；电源去耦 10 µF + 0.1 µF（图 9-1）。库符号的 53 个引脚号与 Table 3-1 一致（`docs/evidence/case-b-library-geometry-2026-12-09.json`）。
- SHT30-DIS（Datasheet v7）：Table 7 引脚、100 nF 去耦、ADDR 不得悬空且接 VSS 为 0x44（Table 8）、ALERT 与 nRESET 不用时悬空、I2C 最高 1 MHz。
- I2C 上拉按 NXP UM10204 §7.1 计算取值范围后选 E24 标准值（100 kHz、100 pF 时 0.97–11.8 kΩ，取 4.7 kΩ）。

用户没有决定的事项由 Agent 给出带依据的建议值，只问一次；回复“按建议”后，这些值以该回复为出处进入 `confirmations`。实跑结果见 `docs/evidence/case-b-agent-knowledge-2026-12-10.json`：一个问题、0 条闸门错误。3.3 V 电源轨取自 ESP32-C3 的供电要求，不再向用户追问。

尚未完成：知识条目是按章节人工录入的，没有经过独立的工程审核；7 条审查项仍开放；Case B 仍无 EDA 执行器。另外，用 2026-12-09 的库回读数据对照 SHT30 datasheet v7 Figure 15，发现库封装 I/O 焊盘为 0.25×0.7 mm、中心焊盘 1.8×1.1 mm，而推荐焊盘图为 0.25×0.2 mm、整体宽 2.35 mm、中心焊盘 1.7×1.0 mm。宽度与 0.5 mm 间距一致，但库焊盘更长，因此 `pcb.sht30FootprintVerified` 保持为空，需要先确定验收口径，再做成 Agent 的封装核对工具。


## 2026-12-10 器件入库流水线与封装核对

**封装验收口径（用户已确认）：采用覆盖规则。** 库封装的每个焊盘必须包住数据手册焊盘图中同编号的焊盘，同一排焊盘保持手册的宽度和间距，允许库焊盘更长；中心焊盘须覆盖手册尺寸并居中，容差 0.05 mm。规则实现在 `verifyLandPattern`（`src/device-knowledge.js`），SHT30 的期望尺寸来自 Figure 15：I/O 焊盘 0.25×0.2 mm、间距 0.5 mm、两排外缘相距 2.35 mm，中心焊盘 1.0×1.7 mm。案例 B 规划带 `--session` 运行时，Agent 用只读 CLI 读取库封装并执行该规则，实跑 33 项检查全部通过（`docs/evidence/case-b-agent-footprint-2026-12-10.json`）。该规则不涉及阻焊、铜箔间距或装配。

**知识不再靠人工录入。** `npm run agent:device` 让 Agent 自己学：在器件库只读查找器件 → 取库里的立创数据手册链接并下载 PDF（记录 SHA-256）→ 上传到模型服务的 Files API 做版面识别、按严格 Schema 提取 → 与库符号引脚交叉核对 → 写入 `devices.local/<C编号>.json`。型号有多个候选或手册拿不到时，Agent 说明已尝试的来源并询问用户。

实跑结果（`docs/evidence/device-onboarding-2026-12-10/summary.json`）与人工条目的对照：

- ESP32-C3-MINI-1-H4X：53 个焊盘编号与上文的内置表完全一致，"36-53" 等范围正确展开；4 处只是命名写法不同（手册和库符号写 IO18、RXD0，内置表写 GPIO18_USB_D-、GPIO20_U0RXD）。提取到的 EN 的 RC（10 kΩ、1 µF）、供电 ≥0.5 A、峰值 350 mA、strap 默认值、去耦 10 µF + 0.1 µF 与内置条目一致。立创托管的手册是中文 v1.5，内置条目依据的是英文 v2.2。
- SHT30：9 个引脚与供电范围 2.15–5.5 V 与内置条目一致。
- SHT31-DIS-B2.5kS（知识库里没有）：用户从 3 个候选中选定后入库。

模型提取有波动：早期一次运行漏掉了引脚表之外描述的中心焊盘，现由“缺哪个引脚就补问一次”处理，并用单元测试固定。交叉核对只证明引脚编号和名称与器件库一致，不证明功能描述正确；条目均标记为未经审核，且要用于生成设计还需要对应的模板。
