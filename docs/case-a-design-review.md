# 案例 A 电气模板审查（2026-12-08）

## 结论

**旧 spike 不等于案例 A。** 本文初次审查阶段只读未写；后续在确认当前用户会话没有打开工程后，新建独立 scratch 工程并生成了 A 的原理图。该原理图 37 项 pin→net/NC 对账通过，原理图 DRC 0；PCB 和制造文件仍未生成。旧 `spike/step1.js`–`step6.js` 通过模糊搜索取得输入连接器，不能作为 USB-C 设计证据。

## 核对到的真实库器件信息

2026-12-08，对用户打开的 JLCEDA Pro 4.1.126 在线会话执行只读 `LIB_Device.getByLcscIds`，回读了 spike 中的 C 编号：

| 旧位号/料号 | 实际回读 | 对案例 A 的影响 |
|---|---|---|
| U1 / C6186 | AMS1117-3.3，SOT-223；库字段标注 3.3V，minimum load 资料字段未显示 | 厂商数据手册称该系列要保证调节，输出电流需大于 10mA（指定压差条件）；A 只要求一个 LED，没有明确保证负载达到此值。不能据此直接复用。 |
| C1/C2 / C15850 | 10uF、25V、0805、X5R 陶瓷 | 不能直接当作 AMS1117 输出电容合格证据。AMS 数据手册称补偿需要输出电容，并称 22uF 固态钽电容可确保所有工作条件稳定；需按所选具体料和完整 datasheet 设计。 |
| C3 / C14663 | 100nF、50V、0603、X7R 陶瓷 | 仅凭输入电容值/库字段不能代替 LDO 输入端要求核对。 |
| D1 / C2286 | KT-0603R 红色 LED；库字段 Vf=1.8–2.4V、IF=20mA | 额定电流不等于本设计目标工作电流；不得把 20mA 当成推荐设定值。 |
| R1 / C21190 | 1kΩ、±1%、0603 | 若串接上述 LED 与 3.3V，按库字段 Vf 范围估算电流约 0.9–1.5mA（未计其他负载）。这不足以证明 AMS1117 满足其最小负载调节条件。 |

以上库字段是器件库回读，不等同于独立审核的完整数据手册或当前库存证明。
第一轮只读环境记录：`lceda-pro` 位于 `D:\lceda-pro\lceda-pro.exe`，客户端/bridge 4.1.126.e878aa07，`doctor.connected=true`、`versionMatch=true`，模式 `ONLINE`。用户会话 `5b808b9d-db08-4481-b354-8413035d5ed1` 为 alive 且项目路径为空；本轮只做 `getByLcscIds` 和 `batchSearchDevices` 查询，**没有调用 Source 写 API，也没有创建或修改工程**。为寻找可替代 LDO 而做的两条模糊查询均返回同一 PT5108-33 记录（C9900012741，Extended Part，Manufacturer 与 Datasheet 字段为空），不能作为可靠备选；这个结果进一步说明必须用精确料号和厂商数据手册选型。

器件库回读附带数据手册字段：AMS1117-3.3 [C6186](https://item.szlcsc.com/datasheet/AMS1117-3.3/6652.html)、10uF [C15850](https://item.szlcsc.com/datasheet/CL21A106KAYNNNE/16532.html)、红 LED [C2286](https://item.szlcsc.com/datasheet/KT-0603R/2659.html)、电阻 [C21190](https://item.szlcsc.com/datasheet/0603WAF1001T5E/21904.html)。库中数据手册 URL 的存在只表明有来源入口；仍须核对厂商原始规格与具体条件。当时USB-C receptacle、CC 电阻、LDO 与实际引脚网络已在后续候选筛选和 scratch schematic 中补齐；C32713004 虽经库回读但实际工程 DRC 报 MISSDEVICE/MISSFOOTPRINT，已弃用并换成 C55111723。仍缺电容 DC-bias/温度降额复核、输入保护/ESD边界定义、C55111723 机械图与板边定位核验、PCB/DRC与制造导出。

## 下一步闸门

1. 选定有可追溯厂商数据手册的 LDO，确认 5V 输入范围、3.3V 输出、负载范围、陶瓷电容稳定条件、启动/热限制及真实 pin mapping。
2. 选定 USB-C receptacle 器件并逐引脚核对 VBUS、GND、CC1/CC2；若采用 USB-C sink 默认电流配置，必须按规范和控制器/器件方案给出适用依据，不能从搜索标题推断。
3. 明确 LED 电流设计值与电阻计算依据；可将推荐亮度/电流作为用户可见默认值，但必须明确标记并允许确认/更改。
4. 已在新建 scratch 工程中完成 typed 原理图写入、保存、等待一致性并回读；C55111723 的 symbol pins 与 footprint pads 已读回，37/37 pin→net/NC 对账通过、schematic DRC 0。下一步取得并核对连接器供应商机械图和推荐焊盘/板边尺寸；只有约束明确且重新连接目标工程后，才在该 scratch 工程创建/同步 PCB。不得用 bbox 猜板框，也不复用旧 spike UUID。

当前案例 A 状态：真实 EDA 原理图与 pin→net/NC 核对已完成，schematic DRC 0；由于 PCB、机械边界和制造导出尚未验收，仍不计完整案例通过。

## 2026-12-08 第二轮器件只读核验

### LDO 已用于 scratch schematic（电容降额仍需补证）

对实时 EDA 目录按精确料号查询 `TLV75533PDBVR`，返回 TI 正品条目 **C404027**：TI、Manufacturer Part `TLV75533PDBVR`、SOT-23-5、3.3V/500mA、供应电压字段 5.5V，并指向 TI 原厂 [TLV755P 数据手册](https://www.ti.com/lit/ds/symlink/tlv755p.pdf)。精确料号命中中还出现几个相似命名但由其他厂商生产的器件；不得混为 TI 原品。

TI Rev. D（2024-09）给出的 DBV/SOT-23-5 引脚为 1=IN、2=GND、3=EN、4=NC、5=OUT；输入与输出各需至少 1µF，数据手册要求 nominal 与 effective capacitance 均大于 0.47µF，并注明该文档按 50% 电容降额估算；输出电容可用陶瓷。推荐工作输入范围 1.45–5.5V，输出电流 0–500mA。因此它比旧 AMS1117 更有希望用于小负载 3.3V 模板；但这只构成**数据手册层面的候选**，EDA 符号 pin 号、实际电容直流偏压/温度降额、EN 接法和热条件仍需核验。不能只因封装/名字相同就把 symbol pins 与 datasheet 对上。

### 首个 USB-C receptacle 候选（后因 EDA DRC 拒绝）

EDA 精确详情回读 `C32713004`：SHOU HAN `TYPE-C 16P LCH10.5-A 143`，16 contacts，标称 3A/20V，TH，库 footprint 标题 `USB-C-TH_TYPE-C-16P-LCH10.5-A-143`，并带供应商数据手册入口。其数据手册连接器引脚表将 A4/A9/B4/B9 列为 VBUS，A1/A12/B1/B12 列为 GND，A5=CC1、B5=CC2；这使其成为比无厂商/无 datasheet 的模糊匹配更好的候选。该旧候选已弃用：在 scratch 工程放置后触发 MISSDEVICE/MISSFOOTPRINT。不能因其库几何可读而继续采用；当前选用 C55111723，几何已读回，但供应商机械图/推荐 land pattern、外壳固定脚和板边尺寸仍未完成独立核验。

### CC 下拉电阻（候选）

从已安装 skill 的标准器件表取已验证料号 `C25905` 后，在本机 EDA 4.1.126 用 `getByLcscIds` 精确回读：UNI-ROYAL `0402WGF5101TCE`、5.1kΩ ±1%、0402、62.5mW、Basic Part，并有料号数据手册入口。TI 的 [TUSB320 数据手册](https://www.ti.com/lit/ds/symlink/tusb320.pdf) 将 UFP/sink 的 CC1、CC2 描述为各自有独立 Rd，Rd=5.1kΩ。若本案例确定为“仅 5V、power-only sink，不实现 PD”，可将两个独立 5.1kΩ Rd 作为候选拓扑；这并不提供 USB-PD 协商或动态电流检测能力，也不能单凭此推断可用库存。

### 当前阻塞

- 不记录实时库存为已确认；`getByLcscIds` 和目录搜索不是库存核验。
- C32713004 的 symbol/pad 映射虽然可读，但其放入工程后 DRC 报 `MISSDEVICE` 与 `MISSFOOTPRINT`，已不采用；改用 C55111723 后该问题消失。
- USB-C 输入保护、VBUS 过压/浪涌边界仍需按目标使用场景确定；当前 schematic 为 power-only、无 PD/USB 数据，尚未完成负载上限/ESD签核。
- 尚未完成正式参数化模板、PCB 机械规则和制造输出；scratch 工程不是生产就绪作品。

## 真实案例 A 原理图运行（2026-12-08）

在确认用户会话当时没有打开工程后，新建并打开独立 scratch 工程：

- 工程 UUID：`428dffc97d9740a5bf231c1316a5a94b`（`wish2pcb-case-a-mxefo8by`）
- 原理图 UUID：`a6886891c3c67c8e`，页面 UUID：`298f0734391108a0`
- EDA/bridge：JLCEDA Pro 4.1.126 / 4.1.126.e878aa07，ONLINE
- 器件：J1=C55111723；U1=C404027；C1/C2=C15850；D1=C2286；R1=C21190；R2/R3=C25905
- 拓扑：5V power-only Type-C sink；CC1、CC2 各由 5.1kΩ Rd 下拉；TLV75533 IN/EN 接 VBUS、OUT 为 +3V3；红 LED 串 1kΩ 接 +3V3；DP/DN/SBU 与 LDO NC 明确 No-Connect。
- 新增的只读 geometry probe 回读了 symbol pin name/number 与 footprint pad number；source pin 回读再次确认。
- 首选 C32713004 虽然名称与几何可读，但实际工程 DRC 稳定报告 J1 `MISSDEVICE` + `MISSFOOTPRINT`。已从工程移除，替换为有单独 A/B 触点编号的 C55111723；替换后 DRC 0。这是“候选器件必须经过实际工程验证”的实测证据。
- 一致性屏障 `waitForAllDocsConsistent` 为 ok；`sch_Document.save()` 为 true；云端工程 `waitForPersistReady` 返回 `notApplicable:true`（按 API 定义属成功）。
- JLCEDA JSON netlist 对账 **37/37** 项通过，含所有器件网络及 NC；详细 DRC 数组为空。
- 当前只验收到 schematic。没有创建 PCB / Board，没有库存回读，没有导出 BOM/Gerber/坐标，未验证热、ESD、机械板边或实物打样，因此不称作端到端/生产就绪。

只读几何探测命令（先使用 `lceda-pro session list` 获取当前 alive 会话）：`lceda-pro invoke --session SESSION_ID --code-file scripts/probe-library-geometry.js --args '{"partNumbers":["C404027","C55111723","C25905","C15850","C2286","C21190"]}'`。

复现/再检查命令：

```powershell
lceda-pro invoke --session SESSION_ID --code-file scripts/verify-case-a-schematic.js
```

机器可读结果：[`evidence/case-a-schematic-2026-12-08.json`](evidence/case-a-schematic-2026-12-08.json)。生成和修正脚本：`scripts/bootstrap-case-a-scratch.js`、`scripts/place-case-a-schematic.js`、`scripts/fix-case-a-layout.js`、`scripts/replace-case-a-usbc.js`；均使用 CLI/官方 typed API，未用 GUI 自动化。

## 2026-12-08 交接续记：PCB 已创建，布局闸门仍关闭

本次所有 EDA 工程操作均使用本机官方 JLCEDA `lceda-pro` CLI（4.1.126.e878aa07）；没有通过 easyeda-agent daemon/connector 操作工程。此前短暂启动用于健康检查的 easyeda-agent daemon 已停止。`doctor` 确认 `connected=true`、`versionMatch=true`；通过 CLI session list 确认用户打开的 alive session 标题为 `wish2pcb Case A Draft`，再以当前工程 UUID 作写入保护。

已在目标 scratch 工程新建独立 `Board1_1`，关联原理图 `a6886891c3c67c8e` 与 PCB `b3ef3aa6bcb58b13`，执行 schematic→PCB 导入，PCB 保存返回 true；随后 fresh readback 确认 Board 关联及 8 个器件/全部焊盘网络。机器证据：[`evidence/case-a-pcb-import-2026-12-08.json`](evidence/case-a-pcb-import-2026-12-08.json)，复核脚本：`scripts/verify-case-a-pcb-import.js`；创建/导入脚本：`scripts/create-case-a-pcb-scratch.js`。

当前完成 PCB 创建和器件/网络导入，并执行基线 PCB DRC。导入初始坐标下 DRC 有 30 条原始 No Connection 记录（6 个连接组），Clearance/Physical/Netlist 错误组均为 0；这是未布局、未布线板的基线，不是通过。USB-C 机械图已从 LCSC 数据手册入口下载并检查：厂商深圳莱联图纸标称 16-pin 直插 Type-C、H10.0，推荐 PCB layout 有 0.90mm 排距、6.50mm 外侧焊脚跨度、4.60mm/2.70mm 特定跨距、3.86mm 两排中心距及 ±0.05mm 未注公差；机械视图还示出 8.94mm 外壳宽度与 10.0mm 插合深度。详细尺寸以原厂图为准。本次对官方器件库 C55111723 封装与供应商推荐焊盘图进行了逐项几何核对：30 项检查全部通过（焊盘跨距、排距、孔位及尺寸）。证据与复核脚本见 [`evidence/case-a-usbc-mechanical-audit-2026-12-08.json`](evidence/case-a-usbc-mechanical-audit-2026-12-08.json)、[`evidence/case-a-usbc-footprint-2026-12-08.json`](evidence/case-a-usbc-footprint-2026-12-08.json) 与 `scripts/audit-case-a-usbc-footprint.js`。这说明该官方封装与供应商推荐焊盘图尺寸一致，并非发现封装缺陷；它仍不替代整板边缘定位、朝向和 keepout 设计。下一步按供应商图示确定 USB 插口朝外的方向、将器件摆位约束成可复验的参数化候选，再进入 layout。不得凭 bbox 猜板框或宣称 PCB 验收通过。

## 2026-12-08 再续：候选板框、布线与临时导出

后续操作继续使用用户打开的 JLCEDA Pro 会话和官方 `lceda-pro` CLI，所有写操作均先校验工程 UUID `428dffc97d9740a5bf231c1316a5a94b`、板名 `Board1_1` 与 PCB UUID `b3ef3aa6bcb58b13`。通过本机 API 文档确认 `PCB_PrimitivePolyline.create` 可在启用的 `Board Outline Layer`（id 11）创建板框折线，因此不再沿用“没有可用板框 setter”的旧结论。

已创建临时 1000×1000 mil 矩形板框，用作路由和制造导出工作流候选，不代表连接器插口、外壳、插合空间或外壳尺寸已机械定版。官方自动布线作业在 `GND`、`VBUS`、`CC1`、`CC2`、`+3V3`、`LED_A` 上完成；保存后重新读取 8 个器件、68 段走线及 1 个过孔，详细 PCB DRC **0 项**。本次取得实际 Gerber ZIP、BOM CSV 与坐标 TSV，放在 `evidence/case-a-provisional/` 并记录哈希。截图 `evidence/case-a-pcb-routed-2026-12-08.png` 为编辑器真实渲染。

此状态仅证明当前候选几何的连接性、当前 DRC 规则结果和 CLI 导出链路。随后使用官方 `LIB_Footprint.getGeometry` 将 8 个封装 full bbox 与候选矩形板框比较，8/8 均在框内，J1 顶侧余量约 286.3 mil；但该 USB-C PCB 实例未绑定 3D 模型 UUID，所以该检查不能证明插口面、外壳与板边关系，也不是装配 fit 验证。连接器板边/插合 fit、电源输入边界、LDO 电容降额、温升与库存均未签核；导出物标为 provisional，禁止据此投板。可复现说明及证据目录见 [`case-a-pcb-cli.md`](case-a-pcb-cli.md) 与 [`evidence/case-a-provisional-exports-2026-12-08.json`](evidence/case-a-provisional-exports-2026-12-08.json)。

## 2026-12-08 电容/LDO 原厂规格复核续记

按 TI TLV755P 原厂 Rev. D（SBVS320D，2024-09）重新核对：DBV 的 IN、OUT 引脚表各要求对地至少 1µF；脚注要求输入/输出标称容量大于 0.47µF、按文档采用 50% nominal derating 后有效引脚电容仍大于 0.47µF。应用章节另明确输出稳定至少 0.47µF，建议 X5R/X7R、考虑 DC bias、一般按 50% 降额，输入至少 1µF。C1/C2 当前为 10µF ±10%；用 9µF 公差下限再乘 50% 得 4.5µF，仅是保守筛选估算，仍高于 0.47µF 门槛，但不是器件厂保证的有效值或板级验证。TI 还指出热阻受具体 PCB 铜面积影响，故当前候选 PCB DRC 不能替代热核算。原厂页面及章节/页码摘要见机器证据 JSON。

Samsung 官方 CL21A106KAYNNN# 页面确认 E 后缀变体、0805、10µF ±10%、25V、X5R（-55~+85°C），且列有 DC Bias、TCC、Bias-TCC 曲线；但网页文本没有可机器读取的曲线坐标。未把图形目测数值伪装为保证值，5V/3.3V 偏压下的实际曲线数值、温度与老化组合仍待提取/验证。机器记录：[`evidence/case-a-capacitor-ldo-review-2026-12-08.json`](evidence/case-a-capacitor-ldo-review-2026-12-08.json)。结论仍是**暂时筛选通过、尚未完成电气签核**；USB VBUS 过压/ESD边界、总负载与 LDO 热条件仍未定义。

## 2026-12-08 负载与 LDO 热筛选

补看 TI TLV755P SBVS320D 的规格表：推荐输出电流范围从 0mA 起，未见 AMS1117 类的最小负载要求；DBV 的 JEDEC 标准板 θJA 列为 231.1°C/W。TI 明确指出实际热阻依赖 PCB 铜面积、铜厚和铺铜位置，不能把标准板数字直接套到本候选板。

按现有 1kΩ ±1% 和 LED 库 Vf=1.8–2.4V 做一阶估算，3.3V 标称时 LED 支路约 0.9–1.5mA；计入 TLV755 ±1.5% 输出与电阻公差，估值约 0.84–1.57mA。LED Vf 字段对应测试条件未证明适用于亚 2mA，故这些是筛选边界而不是已验证亮度/电流保证。即使按 5.5V 输入、1.57mA 估算，LDO 线性损耗约 3.5mW（未计静态电流/启动），说明这个单 LED 场景热风险低，但并非热签核。总负载范围只覆盖“一个 LED”这一明确结构；仍无对外 3.3V 负载接口。需要定义 USB 5V 输入的稳态/瞬态边界并决定是否增加保护，才能继续电气签核。

原厂数值、筛选假设与限制一并记录在 [`evidence/case-a-capacitor-ldo-review-2026-12-08.json`](evidence/case-a-capacitor-ldo-review-2026-12-08.json)。TI 数据手册 SBVS320D 的 θJA 条目及 PCB 热设计说明已纳入上述机器证据；请以数据手册原文和特定板级条件为准。

## 2026-12-09 J1 插合轴只读审计

通过本机官方 `lceda-pro` 4.1.126.e878aa07 在线会话，对目标项目/PCB 做只读身份校验并调用工程副本 `LIB_Footprint.getGeometry`。当前 J1 rotation=0；实时几何中信号焊盘外侧跨度沿局部 X 为 6.4999mm、两排中心距沿局部 Y 为 1.3998mm；固定脚中心跨距为 X=4.00mm、Y=3.8600mm。与莱联图纸第 1 页推荐 layout 的 6.50mm、1.40mm、4.00mm、3.86mm 尺寸吻合。结合图纸 8.94mm 外壳横向宽度和 10.0mm mating-depth 标注，当前封装的插合轴可以判定沿局部 Y，跨板宽轴沿 X。

**方向正负号仍未能从这张二维图和 footprint 源数据唯一确定。** 图纸没有给 PCB 原点/坐标方向与插口端的明确关联，当前器件也没有 3D 模型。因此现有矩形板框上边位于 y=+200mil，而 J1 anchor y=-180mil；不能据此断言该边距就是插口板边 setback。没有改动 J1、板框或布线，避免基于猜测造成错误机械设计。需取得供应商对 footprint Y 正负方向/插口面的确认、可关联 3D 模型，或实际样品测量，再决定板边定位与插合净空。

审计结构化证据：[`evidence/case-a-usbc-axis-audit-2026-12-09.json`](evidence/case-a-usbc-axis-audit-2026-12-09.json)。该结论只收敛了插合轴，不构成板边、外壳、线缆或整机装配签核。

## 2026-12-09 USB-C 电气保护边界复核

复核 TI TLV755P 原厂规格表可确认：推荐 VIN 上限 5.5V，绝对最大 VIN 6.0V。标称 5V 输入处于推荐范围，但绝对最大值不是允许长期工作的范围，也没有覆盖瞬态。当前原理图没有 VBUS OVP/浪涌钳位或 CC1/CC2 短接 VBUS 保护。

TI 的 USB Type-C 保护技术说明明确讨论了即使标称只用 5V 的系统，也可能因不合规/故障线缆在协商前发生 VBUS 对 CC 短接、达到 20V 的风险。当前 Rd 直接接在 CC 网络上，不能把“没有 PD 控制器”当作故障保护。故此案例 A 的公开输入边界现定为：**仅预期 5V sink 功能；不支持 PD；在增加并核验 CC 过压和 VBUS OVP/浪涌保护前，不得接入未知/不受控线缆并称为安全可用。** 尚未选定保护料号或改 PCB：保护方案需核验器件工作电压、故障钳位、动态电阻/浪涌能力、封装库与布局回路，不能只凭“TVS”名称盲选。

来源：TI《TLV755P datasheet SBVS320D》规格 5.1/5.3（VIN 绝对最大 6.0V、推荐最高 5.5V）；TI《The problem with short-to-VBUS protection integrated into your USB Type-C/USB Power Delivery system》（SSZT550）与《Protecting USB Type-C ports》（SSZTA04）讨论 Type-C 的 VBUS-to-CC 短路和端口保护。现状仍以 `case-a-capacitor-ldo-review-2026-12-08.json` 与原理图回读为准。

## 2026-12-09 保护器件候选调查（未写入设计）

官方 CLI 只读搜索在 JLCEDA 器件库找到 TI TPD6S300RUKR（C2649810），类别标为 Extended Part，含 3D 模型字段；其 symbol 有 CC1/CC2、RPD_G1/G2、VPWR、VBIAS 等引脚，符合进一步评估 USB-C sink 端 CC 短路/ESD保护的候选方向。后续只读几何对比发现其 JLCEDA footprint 与 TI land pattern 有尺寸差异，详情和 pin/pad 回读见 [`case-a-protection-screening.md`](case-a-protection-screening.md) 与 [`case-a-protection-library-readback-2026-12-09.json`](evidence/case-a-protection-library-readback-2026-12-09.json)。该库回读仅用于发现候选，不是料号批准、可采购库存或电气签核。

同时搜索到 TPS259470ARPWR（C3662799）这一 TI eFuse 候选，器件库将其描述为最高 23V 输入系列的过压保护 eFuse。但其实际门限容差、故障持续能力、与 TLV755 输入/USB源组合的协调、启动压降及热性能尚未逐项对账；搜索条目也没有库存回读。未把它们加入原理图，也未修改已布线 PCB，避免把“找到器件”错误地当成“保护设计完成”。下一步需按两份 TI 原厂数据手册的推荐应用电路、阈值 min/max 与故障波形进行电气计算，再在独立候选工程实现并回读 DRC/网表。

TI 数据手册复核补充：TPD6S300 的连接器侧 CC 通道可承受 24V DC，并提供 CC 线 IEC ESD 保护；其 pin guidance 指明死电池 Rd 场景可把 RPD_G1/G2 分别接到 C_CC1/C_CC2，未使用时接地。器件的 VPWR 需要 2.7–3.6V，因此现有 +3V3 rail 在电压范围上可作为候选供电，但启动时序、接法、NC/GND/EP、RPD 和无 SBU/USB2 使用时的所有引脚处理仍须按数据手册逐项实现。当前方案未要求死电池充电，所以评估时 RPD_G1/G2 应按 TI 建议接地；不可误接到 C_CCx。原厂应用章节也明确要求客户自行验证应用实现。参考设计含 0.1µF VBIAS 电容、VPWR 去耦等外围，不能只加 IC 符号便算完成。 [TI TPD6S300 数据手册（Rev. C）](https://www.ti.com/lit/ds/symlink/tpd6s300.pdf)

TPS25947 产品资料有 3.8V、5.7V、13.8V 选择性 OVC 阈值，或可调 OVLO 选项；这表明需针对 5V 正常最大容差选择合适的可调断开门限，固定 5.7V OVC 与设计最大输入裕量的兼容性必须另行计算。已通过在线器件库发现的 TPS259470ARPWR (C3662799) 只是系列候选；不可根据系列页简述推导该具体后缀的阈值选项、料号供应状态或最终电路。 [TI TPS25947 数据手册（Rev. C）](https://www.ti.com/lit/ds/symlink/tps25947.pdf)
