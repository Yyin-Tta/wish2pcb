# 案例 A 输入保护候选筛选（2026-12-09）

## 目的与结论

本记录只评估候选保护器件是否值得进入隔离原理图，不构成元件选型批准，也没有改动已生成工程。案例 A 当前 USB-C 输入只定义为 5V sink；旧原理图仍是 J1 VBUS 直接到 TLV75533 输入，CC1/CC2 各自通过 5.1kΩ Rd 到地，缺少端口过压保护。

**结论：本轮没有器件获准进入原理图。TPD6S300RUKR 的实时工程库封装与 TI 推荐 land pattern 存在可量化差异（信号焊盘长度 0.80mm 对 0.60mm，焊盘行中心距 3.00mm 对 2.80mm），需修正或取得书面封装依据后再使用。TPS259470ARPWR 的分压门限可初步设置在正常 5V 区间以上，但其典型响应时间和输出瞬态没有足够的最大值保证，不能仅靠它证明 TLV755 输入始终不超过推荐上限。**

## 原厂依据与可计算部分

### CC/SBU 保护：TPD6S300RUKR

TI 原厂资料列明该器件为 20-pin RUK WQFN，可对 CC1/CC2/SBU1/SBU2 提供 24V DC short-to-VBUS OVP，对 CC、SBU、DP、DM 提供 IEC 61000-4-2 ESD 保护；其内部高压开关在检测到 OVP 后隔离系统侧。官方 CLI 对 C2649810 的工程库副本回读到 symbol 21 pins（含 EP）和 footprint 21 pads。与 TI RUK0020B 第 33 页 example board layout 对照后，库封装信号焊盘约 0.20×0.80mm、外围两排中心距约 3.00mm；TI 图示为 0.20×0.60mm、中心距 2.80mm。除非有供应商另版推荐焊盘图或确认文档，否则该封装不得直接用于板级实现。完整回读与差异摘要：[`case-a-protection-library-readback-2026-12-09.json`](evidence/case-a-protection-library-readback-2026-12-09.json)。JLCEDA 库记录 C2649810 仅证明有库条目，不证明可采购或 footprint 合格。

对于本设计不要求 dead-battery charging：数据手册要求 RPD_G1 和 RPD_G2 接地。若要求 dead-battery 支持，才分别连接 C_CC1/C_CC2。参考设计的 VBIAS 标称电容为 0.1µF；TI 明确要求该电容至少 35V、建议 50V X7R，因为短接事件中存在约 20V 及振铃应力。VPWR 范围、去耦、FLT、D1/D2、全部 NC、中心散热焊盘和未使用 SBU/数据通道的处理，仍须结合具体符号 pin map 和应用电路逐脚核对后才能画入。

来源： [TPD6S300 数据手册 SLVSDK3C（2017 年 1 月修订）](https://www.ti.com/lit/ds/symlink/tpd6s300.pdf)，章节 6、7、8.3.4、9.2；[TI 精确料号产品页](https://www.ti.com/product/TPD6S300/part-details/TPD6S300RUKR)。实时 footprint 原始源码另存于 [`case-a-protection-footprint-source-2026-12-09.json`](evidence/case-a-protection-footprint-source-2026-12-09.json)。

### VBUS 断开候选：TPS259470ARPWR

精确后缀 TPS259470ARPWR 对应 10-pin RPW 封装；TI 的器件比较表将该 A 版本列为可调 OVLO、Active Current Limit、Auto-Retry。实时库回读到 10-pin symbol 与 10-pad footprint，实际别名为 OVLO/OVCSEL、PG/AUXOFF、FLT#/PGTH；对此料号应分别按 OVLO、AUXOFF、FLT 的功能接线，不能把共享系列名误当成器件功能。把 live EDA footprint 与 TI RPW0010A 示例比较后，中心大焊盘及侧边焊盘尺寸分别对应 0.30×2.40mm、0.25×0.60mm；角焊盘边界和几何位置仍需复核，观察到行距差值为 0.01–0.05mm、侧边小焊盘 pitch 差值为 −0.025mm。TI 图中这些是括号参考尺寸，不是公差，因此这里只记录偏差，不判为合格/不合格。完整数值见同一回读 JSON。库类别是 Extended Part。TI 数据手册最小电流限值设定（RILM=6.65kΩ）给出 0.425A min、0.500A typ、0.575A max；这远高于 LED 正常负载，对正常工作有余量，但短路电流仍可能达到 0.575A，并经计时/自动重试逻辑作用，需按走线、连接器和热条件核对。TI 数据手册给出 OVLO 上升比较器门限 1.183V min、1.200V typ、1.223V max，漏电流最大绝对值 0.1µA；1.2V 为 typ，不应当作精确阈值。分压公式为：

`VIN_OV = VOV(R) × (R1 + R2) / R2`

初试 R1=360kΩ、R2=100kΩ（均 1%）的比较器/电阻角落为 **5.357–5.715V**，下角低于 TLV755 推荐 VIN 上限 5.5V，因此该组值可能在输入尚处于设计正常上界时误断开，已淘汰。计入比较器门限、电阻容差和 OVLO pin 漏电流 ±0.1µA 后，R1=383kΩ、R2=100kΩ（均 0.1%）的静态筛选范围约 **5.667–5.955V**。它高于 5.5V 正常工作上界，静态上限距离 TLV755 6.0V 绝对最大值仅约 45mV。此组仅用于比较可行窗口；0.1% 电阻库存未确认，且静态分压不包含线路上升速率和 eFuse 断开期间的 OUT 电压过冲。计算数据及前一组淘汰原因已写入现场库回读 JSON 的 `ovloDividerScreen`。

这个算术结果还不足以成为设计结论：TI 标出的 OVLO 响应时间 1.2µs 是典型值；未据此找到能保证全温/全工艺最大响应时间的上限。器件不是输出钳位方案。必须继续核对故障源阻抗、IN/OUT 端瞬态波形、LDO 输入端峰值、输入/输出电容承压、启动浪涌、LED 负载及 eFuse 热耗散；否则不能证明 20V 插入后 TLV755 的输入应力受控。还须核对 JLCEDA 的 C3662799 封装/焊盘与真实采购渠道库存。

TI 同系列 TPS259472x 的 OVC 不能直接替代：3.8V 档低于本项目 5V 输入需求；5.7V 档在 10mA 负载下的输出钳位上限为 6.12V，高于 TLV755 的 6.0V 绝对最大输入。更大的负载还需要按曲线/热条件重新验证。TI 手册 8.3.1 另外要求根据输入/输出电感评估瞬态，给出本地 >1µF OUT 电容、额定电压至少为输入 2 倍的 1µF 陶瓷 CIN，以及必要时 TVS 的指导。保护器件两侧的电容、线路/线缆阻抗和故障能量必须进入下一轮计算；当前方案没有选这些值。详见本文件底部引用的 TI 原厂手册及 `ovloDividerScreen` / `familyAlternativeScreen` / `tps25947TransientGuidance` 证据字段。TLV755 的推荐 VIN 上限 5.5V、绝对最大 6.0V 见 [案例 A 电容/LDO 审查证据](evidence/case-a-capacitor-ldo-review-2026-12-08.json)。

来源： [TPS25947 数据手册 SLVSFC9C（2026 年 5 月修订）](https://www.ti.com/lit/ds/symlink/tps25947.pdf)，章节 4、5、6.5、7.3.3、7.3.4、8.2、8.3.1；[TI 精确料号产品页](https://www.ti.com/product/TPS25947/part-details/TPS259470ARPWR)。TPS 实时 footprint 原始源码同见 [`case-a-protection-footprint-source-2026-12-09.json`](evidence/case-a-protection-footprint-source-2026-12-09.json)。

## 机械边界与本轮禁止推断

USB-C 连接器莱联供应商图纸及 JLCEDA live footprint 检查已证明焊盘中心距与推荐焊盘尺寸对应，且插合轴沿 footprint 局部 Y；但尚无 footprint 原点到插口端的正式方向标注、3D 模型或样品测量。二维 footprint 和壳体外形尺寸不足以推出板边 setback、插头插合空间或外壳干涉。本轮没有调整 J1、板框或走线。机械方向仍是外部待确认项。

## 放行到隔离候选原理图前的检查项

- TPD6S300 的符号、pad mapping 与几何已从 EDA 工程库副本读回；先解决其信号焊盘长度和外围行距与 TI 示例 land pattern 的差异，再做旋转/编号核对。
- 逐 pin 依数据手册参考电路规划 connector-side/system-side CC，RPD_G1/G2、VBIAS 50V 电容、VPWR 去耦、FLT 和 NC/GND/thermal pad。
- TPS259470ARPWR 的符号、10 个 pad 与几何已从 EDA 工程库副本读回；主体焊盘尺寸与 TI RPW0010A 示例对应，但位置存在小幅差值且未按 pin-1 方向做独立实物验证。继续核对铜箔多边形、阻焊/钢网及 EN/UVLO、OVLO、AUXOFF、FLT、ILM、ITIMER、dVdT 所有引脚状态。
- 定义 5V 正常输入上界与器件/电容容差，确定 eFuse 两侧 CIN/COUT、线缆/源阻抗与瞬态模型；通过瞬态分析或实测证明 OUT 与 TLV755 VIN 峰值不会越界，并验证短路重试电流和温升。
- 两颗保护器件若进入隔离工程，先核验工程 UUID、使用独立 scratch 工程，保存后等待一致性，再回读 pin→net/NC、网表、DRC 与 BOM；没有电气分析闭环前不回写正式候选布局。

## 状态

- TI 原厂器件功能/部分门限数据：已核验。
- TPS259470 分压初筛：360kΩ/100kΩ 1% 初试被淘汰；383kΩ/100kΩ 0.1% 静态窗口可行性待审，但只有约 45mV 到 LDO 绝对最大值且瞬态未验证；封装主体尺寸基本对应、位置细节待核；电气设计适用性未签核。
- TPD6S300 应用接线及封装核对：发现相对 TI 示例 land pattern 的尺寸差异，未放行。
- EDA 写入：未执行；本轮仅使用 CLI 对当前 Case A 工程身份校验后只读查询。
- 真实库存、瞬态/热验证、连接器板边机械签核：未完成。
- 可投板状态：否。
