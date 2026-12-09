# 案例 A 输入保护候选筛选（2026-12-09）

## 目的与结论

本记录只评估候选保护器件是否值得进入隔离原理图，不构成元件选型批准，也没有改动已生成工程。案例 A 当前 USB-C 输入只定义为 5V sink；旧原理图仍是 J1 VBUS 直接到 TLV75533 输入，CC1/CC2 各自通过 5.1kΩ Rd 到地，缺少端口过压保护。

**结论：TPD6S300RUKR 可作为 CC/SBU 通道保护候选继续验证；TPS259470ARPWR 的分压门限在纸面上可以放在正常 5V 区间以上，但其典型响应时间和输出瞬态没有足够的最大值保证，不能仅靠它证明 TLV755 输入始终不超过推荐上限。两个器件都没有写入工程。**

## 原厂依据与可计算部分

### CC/SBU 保护：TPD6S300RUKR

TI 原厂资料列明该器件为 20-pin RUK WQFN，可对 CC1/CC2/SBU1/SBU2 提供 24V DC short-to-VBUS OVP，对 CC、SBU、DP、DM 提供 IEC 61000-4-2 ESD 保护；其内部高压开关在检测到 OVP 后隔离系统侧。TI 的产品页当前将 TPD6S300RUKR 标为 ACTIVE，但网页库存显示缺货。JLCEDA 库记录 C2649810 仅证明存在库条目，不证明可采购。

对于本设计不要求 dead-battery charging：数据手册要求 RPD_G1 和 RPD_G2 接地。若要求 dead-battery 支持，才分别连接 C_CC1/C_CC2。参考设计的 VBIAS 标称电容为 0.1µF；TI 明确要求该电容至少 35V、建议 50V X7R，因为短接事件中存在约 20V 及振铃应力。VPWR 范围、去耦、FLT、D1/D2、全部 NC、中心散热焊盘和未使用 SBU/数据通道的处理，仍须结合具体符号 pin map 和应用电路逐脚核对后才能画入。

来源： [TPD6S300 数据手册 Rev. C](https://www.ti.com/lit/ds/symlink/tpd6s300.pdf)，章节 6、7、8.3.4、9.2；[TI 产品页与当前库存状态](https://www.ti.com/product/TPD6S300/part-details/TPD6S300RUKR)。

### VBUS 断开候选：TPS259470ARPWR

精确后缀 TPS259470ARPWR 对应 10-pin RPW 封装，TI 将其标为 ACTIVE。它属于带可调 OVLO 的 TPS259470x，不是固定阈值 OVC 版本。TI 数据手册给出 OVLO 上升比较器门限 1.183V min、1.200V typ、1.223V max；1.2V 为 typ，不应当作精确阈值。分压公式为：

`VIN_OV = VOV(R) × (R1 + R2) / R2`

纸面试算取 R1=360kΩ、R2=100kΩ，均为 1%：在仅计比较器阈值及电阻容差时，理论上升断开点范围约 **5.36V 至 5.72V**，标称约 **5.52V**。该窗口高于 Type-C 5V 输入需要进一步采用的正常上限假设（本轮尚未把电源容差规范化写入设计规格），且明显低于 20V 故障输入。

这个算术结果还不足以成为设计结论：TI 标出的 OVLO 响应时间 1.2µs 是典型值；未据此找到能保证全温/全工艺最大响应时间的上限。器件不是输出钳位方案。必须继续核对故障源阻抗、IN/OUT 端瞬态波形、LDO 输入端峰值、输入/输出电容承压、启动浪涌、LED 负载及 eFuse 热耗散；否则不能证明 20V 插入后 TLV755 的输入应力受控。还须核对 JLCEDA 的 C3662799 封装/焊盘与真实采购渠道库存。

来源： [TPS25947 数据手册 Rev. C](https://www.ti.com/lit/ds/symlink/tps25947.pdf)，章节 6.5、7.3.3、8.2；[TI 精确料号产品页与当前库存状态](https://www.ti.com/product/TPS25947/part-details/TPS259470ARPWR)。

## 机械边界与本轮禁止推断

USB-C 连接器莱联供应商图纸及 JLCEDA live footprint 检查已证明焊盘中心距与推荐焊盘尺寸对应，且插合轴沿 footprint 局部 Y；但尚无 footprint 原点到插口端的正式方向标注、3D 模型或样品测量。二维 footprint 和壳体外形尺寸不足以推出板边 setback、插头插合空间或外壳干涉。本轮没有调整 J1、板框或走线。机械方向仍是外部待确认项。

## 放行到隔离候选原理图前的检查项

- 获取 EDA 实时库的 TPD6S300 符号 pin mapping、封装 pad mapping 和完整 footprint 几何；核对 TI RUK 封装图及中心焊盘。
- 逐 pin 依数据手册参考电路规划 connector-side/system-side CC，RPD_G1/G2、VBIAS 50V 电容、VPWR 去耦、FLT 和 NC/GND/thermal pad。
- 取得 TPS259470ARPWR 官方推荐应用连接及 C3662799 实时封装几何；验证 EN/UVLO、OVLO、AUXOFF、FLT、ILM、ITIMER、dVdt 所有 pin 状态，不能遗留悬空 pin。
- 定义 5V 正常输入上界与器件/电容容差，重算分压角落；通过瞬态分析或实测证明 eFuse OUT 与 TLV755 VIN 峰值不会越界，并验证电流限制和温升。
- 两颗保护器件若进入隔离工程，先核验工程 UUID、使用独立 scratch 工程，保存后等待一致性，再回读 pin→net/NC、网表、DRC 与 BOM；没有电气分析闭环前不回写正式候选布局。

## 状态

- TI 原厂器件功能/部分门限数据：已核验。
- TPS259470 分压初筛：计算通过，设计适用性未签核。
- TPD6S300 应用接线及完整封装核对：未完成。
- EDA 写入：未执行。
- 真实库存、瞬态/热验证、连接器板边机械签核：未完成。
- 可投板状态：否。
