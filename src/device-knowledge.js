'use strict';

const fs = require('node:fs');
const path = require('node:path');
// ESP32-C3-MINI-1-H4X pad -> function, Datasheet v2.2 Table 3-1 (cross-checked against the library symbol and the Agent's own datasheet extraction).
const ESP32C3_MODULE_PINS = Object.freeze({
  ...Object.fromEntries([1, 2, 11, 14, ...Array.from({ length: 18 }, (_, index) => index + 36)].map(pin => [String(pin), 'GND'])),
  '3': '3V3',
  '4': 'NC', '7': 'NC', '9': 'NC', '10': 'NC', '15': 'NC', '17': 'NC',
  '24': 'NC', '25': 'NC', '28': 'NC', '29': 'NC', '32': 'NC', '33': 'NC', '34': 'NC', '35': 'NC',
  '5': 'GPIO2', '6': 'GPIO3', '8': 'EN', '12': 'GPIO0', '13': 'GPIO1', '16': 'GPIO10',
  '18': 'GPIO4', '19': 'GPIO5', '20': 'GPIO6', '21': 'GPIO7', '22': 'GPIO8', '23': 'GPIO9',
  '26': 'GPIO18_USB_D-', '27': 'GPIO19_USB_D+', '30': 'GPIO20_U0RXD', '31': 'GPIO21_U0TXD',
});
// SHT30-DIS pin -> { name, kind }, Datasheet SHT3x-DIS v7 Table 7.
const SHT30_PINS = Object.freeze({
  '1': { name: 'SDA', kind: 'io' }, '2': { name: 'ADDR', kind: 'input' }, '3': { name: 'ALERT', kind: 'output' }, '4': { name: 'SCL', kind: 'io' },
  '5': { name: 'VDD', kind: 'power' }, '6': { name: 'nRESET', kind: 'input' },
  '7': { name: 'R', kind: 'ground' }, '8': { name: 'VSS', kind: 'ground' }, '9': { name: 'EPAD', kind: 'ground' },
});

/**
 * Device facts the Agent carries itself, so users never need to supply datasheets, pin tables, or land patterns.
 * The entries below were read from the named documents and are audited by hand; the developer's review notes
 * are not kept in the repository (commit b2fa146 has them under docs/evidence/). Entries the Agent learns at
 * runtime through `npm run agent:device` live in devices.local/ (see loadLearnedDevices) and are not audited.
 * Anything absent from both is unknown and must not be guessed.
 */
const DOCUMENTS = Object.freeze({
  esp32c3: { name: 'ESP32-C3-MINI-1 & MINI-1U Datasheet v2.2（Espressif，2026-05-06）', url: 'https://documentation.espressif.com/esp32-c3-mini-1_datasheet_en.pdf' },
  sht30: { name: 'Datasheet SHT3x-DIS v7（Sensirion，2022-12）', review: 'commit b2fa146: docs/evidence/case-b-datasheet-review-2026-12-09.json' },
  tlv755: { name: 'TLV755P datasheet SBVS320D（TI，2024-09）', review: 'commit b2fa146: docs/evidence/case-a-capacitor-ldo-review-2026-12-08.json' },
  i2c: { name: 'NXP UM10204 I2C-bus specification and user manual, §7.1', url: 'http://www.nxp.com/documents/user_manual/UM10204.pdf' },
  library: { name: 'JLCEDA 器件库只读回读（2026-12-09）', evidence: 'test/fixtures/library-geometry-2026-12-09.json' },
});

const ESP32_C3_MINI_1_H4X = Object.freeze({
  supplierPart: 'C41349510',
  name: 'ESP32-C3-MINI-1-H4X',
  functionIds: Object.freeze(['mcu_esp32c3']),
  source: DOCUMENTS.esp32c3,
  pins: ESP32C3_MODULE_PINS, // Table 3-1
  libraryCheck: '库符号 53 个引脚号与 Table 3-1 一致（命名写作 IO4、TXD0 等）',
  gpioPads: Object.freeze(Object.fromEntries(Object.entries(ESP32C3_MODULE_PINS).filter(([, signal]) => signal.startsWith('GPIO')).map(([pad, signal]) => [signal.slice(0, 6), pad]))),
  // GPIO0/1/3/10 carry no strap, USB, UART, or JTAG role (Table 3-1, Table 4-1, Figure 9-1).
  freeGpios: Object.freeze(['GPIO0', 'GPIO1', 'GPIO3', 'GPIO10']),
  supply: { minV: 3.0, typV: 3.3, maxV: 3.6, externalSupplyMinA: 0.5, txPeakA: 0.35, source: 'Table 6-2、6-4' },
  enable: { note: 'EN 不得悬空；建议 RC 延迟 R = 10 kΩ、C = 1 µF；电源稳定 ≥50 µs 后再拉高', pullupOhm: 10000, capNF: 1000, source: 'Table 3-1 注、图 9-1 注、Table 4-6' },
  straps: {
    GPIO9: '内部弱上拉 = 1', GPIO8: '浮空', GPIO2: '浮空，建议上拉防毛刺',
    spiBoot: 'GPIO9 = 1、GPIO8 任意、GPIO2 建议为 1', source: 'Table 4-1、Table 4-3',
  },
  decouplingNF: [10000, 100], decouplingSource: 'Figure 9-1（C1、C2）',
  usb: { dMinusPad: '26', dPlusPad: '27', note: '内置 USB Serial/JTAG，图 9-1 经 0 Ω 连接' },
  uart: { rxdPad: '30', txdPad: '31' },
  pcbNote: '推荐焊盘图（Figure 11-1）、模块位置与天线净空（§11.2）属于 PCB 阶段闸门，规划阶段不验证。',
  // Figure 3-1 / 10-1 and the library footprint: the antenna sits above pads 36-53; pads 51 and 52 are the
  // corner pads at the far end and pad 49 is the exposed pad in the centre. At rotation 0 the antenna faces +Y.
  antenna: Object.freeze({ pads: Object.freeze([...Array.from({ length: 13 }, (_, index) => String(36 + index)), '50', '53']), side: 'top', source: 'Datasheet v2.2 Figure 3-1、10-1' }),
});

const SHT30_DIS = Object.freeze({
  supplierPart: 'C77361',
  name: 'SHT30-DIS-B2.5KS',
  functionIds: Object.freeze(['i2c_temperature_sensor']),
  source: DOCUMENTS.sht30,
  pins: SHT30_PINS, // Table 7
  supply: { minV: 2.15, maxV: 5.5, source: 'Table 3' },
  i2cMaxHz: 1e6,
  decouplingNF: 100, decouplingSource: '§3.1：100 nF，尽量靠近传感器',
  addressByAddrLevel: Object.freeze({ VSS: '0x44', VDD: '0x45' }), addressSource: 'Table 8',
  // Figure 15: pads 0.25 wide at 0.5 mm pitch, rows 2.35 mm apart outside to outside, center pad 1.0 x 1.7.
  landPattern: Object.freeze({
    source: 'Figure 15 Recommended metal land pattern',
    ioPads: Object.freeze({ numbers: Object.freeze(['1', '2', '3', '4', '5', '6', '7', '8']), widthMM: 0.25, lengthMM: 0.2, pitchMM: 0.5, rowCenterOffsetMM: 1.075 }),
    centerPad: Object.freeze({ number: '9', sizeMM: Object.freeze([1.0, 1.7]) }),
  }),
});

const TLV75533 = Object.freeze({
  supplierPart: 'C404027',
  name: 'TLV75533PDBVR',
  functionIds: Object.freeze([]),
  partNumber: 'TLV75533PDBVR',
  source: DOCUMENTS.tlv755,
  description: '3.3 V / 500 mA 线性稳压器（SOT-23-5），输入 1.45–5.5 V，输入输出各需至少 1 µF 电容',
  // DBV (SOT-23-5) pin functions, TI TLV755P SBVS320D.
  pins: Object.freeze([
    Object.freeze({ number: '1', name: 'IN', kind: 'power' }), Object.freeze({ number: '2', name: 'GND', kind: 'ground' }),
    Object.freeze({ number: '3', name: 'EN', kind: 'input', mustConnect: true }), Object.freeze({ number: '4', name: 'NC', kind: 'nc' }),
    Object.freeze({ number: '5', name: 'OUT', kind: 'output' }),
  ]),
  outputV: 3.3, currentMA: 500, inputV: { min: 1.45, max: 5.5 },
});

const AUDITED_DEVICES = Object.freeze([ESP32_C3_MINI_1_H4X, SHT30_DIS, TLV75533]);

/**
 * Entries the Agent extracted from a datasheet, which the developer then checked line by line against it. They have
 * the shape of the entries the Agent writes to devices.local/, so the designer reads them the same way, and they ship
 * with the repository. The first two are named by an open-source module whose part the library lists without a
 * datasheet: six runs were talked out of XL6009 before 2026-12-17.
 */
const XL6009 = Object.freeze({
  supplierPart: 'C15831',
  title: 'XL6009_C15831',
  manufacturerPart: 'XL6009E1',
  documentTitle: 'XL6009 400KHz 60V 4A Switching Current Boost / Buck-Boost / Inverting DC/DC Converter, Rev 1.1（XLSEMI）',
  source: Object.freeze({ url: 'https://www.mouser.com/datasheet/2/830/DFRobot_03312022_DF00123_DC_DC_Converter_XL60091_D-2935664.pdf', sha256: 'e44e7359f0db6635fc616596391ff351b58e26d4b0a8569acea19e000f4e3a35' }),
  crossCheck: Object.freeze({ status: 'match', note: '库符号 6 个引脚号与 Table 1、Figure 2 一致；引脚 6 是金属散热片，Figure 2 写明它就是 SW' }),
  provenance: Object.freeze({ extractedAt: '2026-12-17', method: 'datasheet-extraction-developer-reviewed', model: 'glm-5.3-flash' }),
  review: Object.freeze({ status: 'reviewed', note: 'Agent 从数据手册提取，开发者逐条对照 Table 1、Figure 2、Figure 4 和电气特性表复核过；改正了反馈电阻（13.5 kΩ，提取成了 13.8 kΩ）。' }),
  knowledge: Object.freeze({
    category: 'power_supply',
    supplyV: Object.freeze({ min: 5, max: 32 }), // Electrical Characteristics: input operation voltage
    peakCurrentMA: 4000, // Electrical Characteristics: switch current limit, typical
    // The 4 A is the current through the switch, not what the part delivers: no output current is claimed.
    outputCurrent: null,
    // Table 1；Figure 4；Electrical Characteristics: the feedback pin is held at 1.25 V and the output is set by a divider on it.
    feedback: Object.freeze({ pin: '5', referenceV: 1.25, byDivider: true }),
    interfaces: Object.freeze([]),
    pins: Object.freeze([
      Object.freeze({ number: '1', name: 'GND', kind: 'ground', function: '接地' }),
      Object.freeze({ number: '2', name: 'EN', kind: 'input', function: '使能：拉低关断，拉高开启，悬空默认为高' }),
      Object.freeze({ number: '3', name: 'SW', kind: 'output', function: '功率开关输出，内置过压保护' }),
      Object.freeze({ number: '4', name: 'VIN', kind: 'power', function: '输入电源 5–32 V，就近用足够大的电容对地旁路' }),
      Object.freeze({ number: '5', name: 'FB', kind: 'input', function: '反馈，阈值 1.25 V，外接输出分压网络' }),
      Object.freeze({ number: '6', name: 'EP', kind: 'output', function: '金属散热片，电气上就是 SW' }),
    ]),
    facts: Object.freeze([
      Object.freeze({ topic: '输入去耦', value: 'VIN 就近用足够大的电容对地旁路；典型升压电路输入端是 47 µF 并联 1 µF', source: 'Table 1；Figure 4' }),
      Object.freeze({ topic: '使能', value: 'EN 拉低关断、拉高开启，悬空默认为高；阈值高 1.4 V、低 0.8 V', source: 'Table 1；Electrical Characteristics' }),
      Object.freeze({ topic: '输出电压', value: 'VOUT = 1.25 ×（R上 + R下）/ R下，FB 阈值 1.25 V（1.213–1.287 V）；典型升压电路 R上 13.5 kΩ、R下 1 kΩ，输出 18.5 V', source: 'Table 1；Figure 4；Electrical Characteristics' }),
      Object.freeze({ topic: '开关', value: '固定 400 kHz（320–480 kHz），最大占空比 90%，开关限流典型 4 A（这是开关电流，不是输出电流）', source: 'Electrical Characteristics' }),
      Object.freeze({ topic: '典型升压电路', value: '输入 12–18 V、输出 18.5 V 2.5 A 时：电感 33 µH / 4 A，续流二极管 1N5824，输出电容 220 µF / 50 V', source: 'Figure 4' }),
      Object.freeze({ topic: '续流肖特基', value: '按电流（1、3、5 A）和耐压（20–60 V，不低于最高输入电压）选，例如 3 A、40 V 用 SK34', source: 'Schottky Diode Selection Table' }),
      Object.freeze({ topic: '散热', value: 'TO263-5L 无散热器、自然空气时 RJA = 30 °C/W；金属散热片电气上是 SW', source: 'Absolute Maximum Ratings；Figure 2' }),
      Object.freeze({ topic: '绝对最大', value: '输入 −0.3 到 36 V，SW 对地 −0.3 到 60 V', source: 'Absolute Maximum Ratings' }),
      Object.freeze({ topic: '应用', value: '可接成升压、反激、SEPIC、反相；典型应用：升压 12–16 V 输入、18.5 V / 2.5 A 输出，SEPIC 10–30 V 输入、12 V / 2 A 输出，反相 ±12 V / 1 A', source: 'General Description；Figure 5–7' }),
    ]),
  }),
});
/**
 * The buck converter of the 12 V to 3.3 V module. The maker's site (pwchip.com) gives the whole datasheet only behind
 * a login, so the Agent read what the site shows everyone: the datasheet's first page, its pin table, the demo circuit
 * and BOM, and twelve slides of layout advice, saved as one PDF. The electrical tables are not among them.
 */
const PW2162 = Object.freeze({
  supplierPart: 'C9900006107',
  title: 'PW2162',
  manufacturerPart: 'PW2162',
  documentTitle: 'PW2162 16V, Synchronous Step-Down Converter（无锡平芯微）',
  source: Object.freeze({
    url: 'https://www.pwchip.com/product/PW2162-86.html',
    // Of the PDF made from the sixteen page images of that product page, not of the maker's datasheet file.
    sha256: '0f6369a51442cf7a98ab70884bf731b8082379bb7bc2da6239e31daebff176d6',
    note: '厂商公开产品页的 16 张图片（数据手册首页、引脚表、DEMO 电路和 BOM、PCB 布局建议）拼成的 PDF；完整的数据手册要登录才能下载，没有读',
  }),
  crossCheck: Object.freeze({ status: 'match', note: '库符号 6 个引脚的编号和名称与数据手册的引脚表一致（1 BS、2 GND、3 FB、4 EN、5 VIN、6 SW）；公开页面上没有封装图和焊盘图，未核对' }),
  provenance: Object.freeze({ extractedAt: '2026-12-17', method: 'datasheet-extraction-developer-reviewed', model: 'glm-5.3-flash' }),
  review: Object.freeze({
    status: 'reviewed',
    note: 'Agent 从厂商公开产品页的图片提取，开发者逐条对照这些图片复核过；改正了电感一条（建议 2.2 µH，4.7 µH 是典型应用和 DEMO 用的值）。没有读到的：绝对最大额定值、电气特性表（FB 精度、EN 阈值、限流点）、封装图和焊盘图。网站参数表写输入 3.3–16 V，数据手册首页写 4.5–16 V，这里取 4.5–16 V。',
  }),
  knowledge: Object.freeze({
    category: 'power_supply',
    supplyV: Object.freeze({ min: 4.5, max: 16 }), // Features: input voltage range
    peakCurrentMA: null,
    outputCurrent: Object.freeze({ milliamps: 2000, topic: '输出电流', source: 'Features' }),
    // DEMO-BOM；Typical Application Circuit: VOUT = (R上/R下 + 1) x 0.6 V.
    feedback: Object.freeze({ pin: '3', referenceV: 0.6, byDivider: true }),
    interfaces: Object.freeze([]),
    pins: Object.freeze([
      Object.freeze({ number: '1', name: 'BS', kind: 'other', function: '自举：SW 和 BS 之间接一个电容，给高侧开关驱动器做浮动电源' }),
      Object.freeze({ number: '2', name: 'GND', kind: 'ground', function: '芯片地' }),
      Object.freeze({ number: '3', name: 'FB', kind: 'input', function: '反馈输入，接输出分压的中点' }),
      Object.freeze({ number: '4', name: 'EN', kind: 'input', function: '使能：高电平工作，低电平关断并进入微功耗关断模式' }),
      Object.freeze({ number: '5', name: 'VIN', kind: 'power', function: '输入电源 4.5–16 V，就近接输入电容和 0.1–1 µF 去耦电容' }),
      Object.freeze({ number: '6', name: 'SW', kind: 'output', function: '开关节点，接电感' }),
    ]),
    facts: Object.freeze([
      Object.freeze({ topic: '自举电容', value: 'BS（引脚 1）和 SW（引脚 6）之间接一个电容，给高侧开关驱动器做浮动电源；典型应用电路里是 0.1 µF', source: 'Pin Description；Typical Application Circuit' }),
      Object.freeze({ topic: '输出电压', value: 'VOUT =（R上/R下 + 1）× 0.6 V，FB 接输出分压的中点；典型应用电路 R上 110 kΩ、R下 15 kΩ（1%）时输出 5 V，R上 两端可以并联 22 pF 前馈电容', source: 'DEMO-BOM；Typical Application Circuit' }),
      Object.freeze({ topic: '输入电容', value: 'CIN 和与它并联的 0.1–1 µF 高频去耦陶瓷电容（X5R 或 X7R）必须靠近 VIN（引脚 5）；DEMO 里是 2 个 22 µF 0805 X7R 并联 0.1 µF', source: 'PCB 布局建议；DEMO-BOM' }),
      Object.freeze({ topic: '输出电容', value: 'COUT 靠近电感，可以多个并联，再并联一个 0.1 µF；COUT 的地回路只经过电感底部时，带载的最大输出电流会下降约 50%；DEMO 里是 2 个 22 µF 0805 X7R', source: 'PCB 布局建议；DEMO-BOM' }),
      Object.freeze({ topic: '反馈电阻', value: 'R上、R下 靠近 FB（引脚 3）放置，远离 SW 节点和电感；R上 从输出电容 COUT 单点走线取电，不从电感那一端接', source: 'PCB 布局建议' }),
      Object.freeze({ topic: '使能', value: 'EN 高电平工作、低电平关断；输入电压低（如锂电池）时直接接 VIN，输入电压高时串一个电阻，DEMO 里是 100 kΩ', source: 'Pin Description；PCB 布局建议；DEMO-BOM' }),
      Object.freeze({ topic: '电感', value: '建议 2.2 µH，典型应用电路和 DEMO 用 4.7 µH；饱和电流取实际最大电流的两倍左右（DEMO 用饱和电流 3 A 或 5 A 的 0530 封装电感），饱和电流不够时电路不稳定、效率低、电感量下降', source: 'PCB 布局建议；DEMO-BOM' }),
      Object.freeze({ topic: '功率级布局', value: '先放功率器件（芯片、电感、CIN、COUT）；电感的大电流走线短而宽；SW 节点的铜面积尽量小，下面留接地铜皮屏蔽；VIN、CIN、COUT、VOUT 的地和芯片 GND 脚之间的地线要宽、要直', source: 'PCB 布局建议' }),
      Object.freeze({ topic: '输入尖峰', value: '插拔或开关时输入端会出现数倍于输入电压的尖峰：可以在输入端并联 TVS 管，加大或加 47–470 µF 电解电容，或用 RC 电路吸收', source: 'PCB 布局建议' }),
      Object.freeze({ topic: '开关与保护', value: '600 kHz，PWM 和 PFM 两种模式，效率最高 96%；内部补偿，可用低 ESR 的陶瓷输出电容；有浪涌电流限制和软启动、过流保护（打嗝模式）、热关断；工作温度 −40 到 +85 °C', source: 'Features' }),
    ]),
  }),
});
/**
 * The protection chip of the charger module with a protection board, named by that wish. Its GND pin takes the cell's
 * negative terminal and is not the ground of the board: the pack's negative terminal (VM) is. Two boards of 2026-12-17
 * had the cell's terminal on GND and the switch inside the chip bypassed, so the pin got a kind of its own, and the
 * chip was extracted again with that in the instructions.
 */
const XB7608AJ = Object.freeze({
  supplierPart: 'C2681921',
  title: 'XB7608AJ',
  manufacturerPart: 'XB7608AJ',
  documentTitle: 'XB7608AJ One Cell Lithium-ion/Polymer Battery Protection IC, REV0.1（XySemi）',
  source: Object.freeze({ url: 'https://atta.szlcsc.com/upload/public/pdf/source/20201230/C2681921_63F43FD1A79E48A5DEB3B0D5E2CF4C87.pdf', sha256: '27e920647beafded4febfd3d516cf6252e55d8cb783cd7a7484811afaf25ab87' }),
  crossCheck: Object.freeze({ status: 'match', note: '库符号 5 个引脚的编号和名称与 PIN DESCRIPTION 一致（1 VDD、2 GND、3 GND、4 VM、5 VM）' }),
  provenance: Object.freeze({ extractedAt: '2026-12-18', method: 'datasheet-extraction-developer-reviewed', model: 'glm-5.3-flash' }),
  review: Object.freeze({
    status: 'reviewed',
    note: 'Agent 从器件库链接的数据手册提取，开发者对照 Figure 1、PIN DESCRIPTION、ORDERING INFORMATION、ABSOLUTE MAXIMUM RATINGS 和 ELECTRICAL CHARACTERISTICS 逐条复核过；改正了两处：类别（提取成了 power_supply，它是保护 IC，归 other），输出电流（把过流检测电流 9 A 当成了它能输出的电流，改为没有）。封装图（Figure 2）没有核对。',
  }),
  knowledge: Object.freeze({
    category: 'other',
    supplyV: null,
    peakCurrentMA: null,
    // The 9 A is the current at which it cuts the cell off, not what it delivers: no output current is claimed.
    outputCurrent: null,
    interfaces: Object.freeze([]),
    pins: Object.freeze([
      Object.freeze({ number: '1', name: 'VDD', kind: 'power', function: '电源：经 1 kΩ 接电芯正极，并用 0.1 µF 电容接到 GND（电芯负极）' }),
      Object.freeze({ number: '2', name: 'GND', kind: 'battery', function: '电芯负极：接电池的负极；它经芯片内部的开关管才连到 VM，不是板子的地' }),
      Object.freeze({ number: '3', name: 'GND', kind: 'battery', function: '电芯负极：接电池的负极；它经芯片内部的开关管才连到 VM，不是板子的地' }),
      Object.freeze({ number: '4', name: 'VM', kind: 'ground', function: '电池组负极，也就是板子的地：充电和放电的电流都经内部开关管从这里进出；与引脚 5 用大面积金属连在一起' }),
      Object.freeze({ number: '5', name: 'VM', kind: 'ground', function: '电池组负极，也就是板子的地：充电和放电的电流都经内部开关管从这里进出；与引脚 4 用大面积金属连在一起' }),
    ]),
    facts: Object.freeze([
      Object.freeze({ topic: '接法', value: '电芯负极接 GND（引脚 2、3），VM（引脚 4、5）是对外的负极，也是板子的地：充电器、负载和板上其余电路的地都接 VM，不接 GND 引脚。两者接在同一个网络上，芯片内部的保护就被旁路', source: 'PIN DESCRIPTION；Figure 1' }),
      Object.freeze({ topic: '去耦', value: '只需一个外部电容：0.1 µF，接在 VDD 与 GND（电芯负极）之间，尽量靠近芯片', source: 'FEATURES；Figure 1' }),
      Object.freeze({ topic: 'VDD 串联电阻', value: 'VDD 经 1 kΩ 接电芯正极（Figure 1 的 R1）', source: 'Figure 1' }),
      Object.freeze({ topic: '布局', value: 'VM（引脚 4、5）要用大面积金属连接；大电流路径尽可能短，走线要宽', source: 'PIN DESCRIPTION' }),
      Object.freeze({ topic: '保护阈值', value: '过充检测 4.30 V（4.25–4.35）、过充释放 4.10 V；过放检测 2.40 V（2.3–2.5）、过放释放 3.0 V；过流检测 9 A（典型）；负载短路检测 45 A（典型）', source: 'ORDERING INFORMATION；ELECTRICAL CHARACTERISTICS' }),
      Object.freeze({ topic: '延时', value: '过充检测延时 130–200 ms，过放检测延时 40–60 ms，过流检测延时 8–16 ms，短路检测延时 360–600 µs；延时都由内部产生', source: 'ELECTRICAL CHARACTERISTICS' }),
      Object.freeze({ topic: '开关管', value: '内置功率 MOSFET，等效导通电阻典型 15.5 mΩ（VDD = 3.6 V，IVM = 1.0 A）', source: 'FEATURES；FET on Resistance' }),
      Object.freeze({ topic: '过温保护', value: '过温保护 150 °C，恢复 110 °C', source: 'ELECTRICAL CHARACTERISTICS' }),
      Object.freeze({ topic: '静态电流', value: '工作模式典型 3.5 µA（最大 6 µA），掉电模式典型 1.6 µA（最大 4 µA）', source: 'FEATURES；ELECTRICAL CHARACTERISTICS' }),
      Object.freeze({ topic: '首次上电', value: '电池第一次接到芯片时，芯片可能不进入可放电的正常状态：把 VM 与 GND 短接一下，或接上充电器，就进入正常状态', source: '0V Battery Charging Function 注 (3)' }),
      Object.freeze({ topic: '绝对最大', value: 'VDD 引脚 −0.3 到 6 V，VM 引脚 −6 到 10 V；25 °C 时耗散功率 0.3 W，结到环境热阻 150 °C/W', source: 'ABSOLUTE MAXIMUM RATINGS' }),
    ]),
  }),
});
const REVIEWED_ENTRIES = Object.freeze([XL6009, PW2162, XB7608AJ]);

const LEARNED_DIRECTORY = path.join(__dirname, '..', 'devices.local');

/** Entries the Agent learned at runtime (devices.local/, git-ignored). A malformed file is skipped, never guessed. */
function loadLearnedDevices(directory = LEARNED_DIRECTORY) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory).filter(name => /^C\d+\.json$/.test(name)).flatMap(name => {
    try { return [JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'))]; } catch { return []; }
  });
}

/**
 * Remember a learned part by what the user called it. The library names many a part by its part number alone
 * ("3296W-1-103LF" for a trimming potentiometer), so a requirement that says "电位器" would not recognise the very
 * part the Agent learned for it: a real run was asked to confirm a potentiometer it had just learned. The names
 * are the words of the need the part was found for, which are the model's, so only those the requirement itself
 * uses are kept.
 */
function nameLearnedDevice(entryFile, names) {
  const file = path.isAbsolute(entryFile) ? entryFile : path.join(__dirname, '..', entryFile);
  try {
    const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
    const kept = [...new Set([...(entry.userNames ?? []), ...names])];
    if (kept.length === (entry.userNames ?? []).length) return;
    fs.writeFileSync(file, `${JSON.stringify({ ...entry, userNames: kept }, null, 2)}\n`, 'utf8');
  } catch { /* the entry stays as it is: the name is a help, not a condition */ }
}

/** Every device the Agent can reason about: audited built-in entries first, then the reviewed ones, then learned, not-yet-reviewed ones. */
function listKnownDevices(directory) {
  const audited = AUDITED_DEVICES.map(device => ({ supplierPart: device.supplierPart, name: device.name, functionIds: device.functionIds, review: 'audited' }));
  const shipped = new Set([...audited, ...REVIEWED_ENTRIES].map(device => device.supplierPart));
  const reviewed = REVIEWED_ENTRIES.map(entry => ({ supplierPart: entry.supplierPart, name: entry.manufacturerPart ?? entry.title ?? null, functionIds: [], review: 'reviewed' }));
  const learned = loadLearnedDevices(directory)
    .filter(entry => !shipped.has(entry.supplierPart))
    .map(entry => ({ supplierPart: entry.supplierPart, name: entry.manufacturerPart ?? entry.title ?? null, functionIds: [], review: entry.review?.status ?? 'auto' }));
  return [...audited, ...reviewed, ...learned];
}

/**
 * The entries the designer may use short of the audited devices: the reviewed ones, then those the Agent learned at
 * runtime. A reviewed entry stands over a local one for the same part, whatever the Agent made of it since.
 */
function knownEntries(directory = LEARNED_DIRECTORY) {
  const local = loadLearnedDevices(directory);
  return [...REVIEWED_ENTRIES, ...local.filter(entry => !REVIEWED_ENTRIES.some(reviewed => reviewed.supplierPart === entry.supplierPart))];
}

/**
 * E24 pull-up inside both I2C limits (UM10204 §7.1):
 * Rp(max) = tr / (0.8473 · Cb) and Rp(min) = (VDD − 0.4 V) / 3 mA. Returns chosenOhm = null when no value fits.
 */
function sizeI2cPullup({ vddV, frequencyHz, busCapacitancePF }) {
  const riseTimeNs = frequencyHz <= 100e3 ? 1000 : frequencyHz <= 400e3 ? 300 : 120;
  const minOhm = (vddV - 0.4) / 0.003;
  const maxOhm = riseTimeNs / (0.8473 * busCapacitancePF) * 1000;
  const mantissa = [10, 11, 12, 13, 15, 16, 18, 20, 22, 24, 27, 30, 33, 36, 39, 43, 47, 51, 56, 62, 68, 75, 82, 91];
  const values = [100, 1000, 10000, 100000].flatMap(decade => mantissa.map(m => m * decade)).filter(value => value >= minOhm && value <= maxOhm);
  return { minOhm, maxOhm, riseTimeNs, chosenOhm: [4700, 10000, 2200, 3300, 1000].find(value => values.includes(value)) ?? values[0] ?? null };
}

/**
 * Project rule for accepting a library footprint: every datasheet pad must lie inside the library pad
 * with the same number, and pads along a row must keep the datasheet width and pitch. Library pads may be
 * longer. `libraryPads` are in mil, as returned by the EDA library.
 */
function verifyLandPattern(landPattern, libraryPads, { toleranceMM = 0.05 } = {}) {
  const mm = value => value / 39.37;
  const round = value => Number(value.toFixed(4));
  const library = new Map((libraryPads ?? []).map(pad => [String(pad.padNumber), { x: mm(pad.x), y: mm(pad.y), w: mm(pad.width), h: mm(pad.height) }]));
  const checks = [];
  const check = (name, actualMM, limitMM) => checks.push({ name, actualMM: round(actualMM), limitMM, passed: Math.abs(actualMM - limitMM) <= toleranceMM });
  for (const number of landPattern.ioPads.numbers) if (!library.has(number)) checks.push({ name: `pad ${number} present`, passed: false });
  const pads = landPattern.ioPads.numbers.map(number => library.get(number)).filter(Boolean);
  if (!pads.length) return { status: 'mismatch', checks };
  const spread = axis => Math.max(...pads.map(pad => pad[axis])) - Math.min(...pads.map(pad => pad[axis]));
  const size = (pad, axis) => axis === 'x' ? pad.w : pad.h;
  // Rows sit apart on the axis with the larger spread; the pitch runs along the other one.
  const [normal, pitch] = spread('y') >= spread('x') ? ['y', 'x'] : ['x', 'y'];
  const origin = pads.reduce((sum, pad) => sum + pad[normal], 0) / pads.length;
  for (const pad of pads) check('I/O pad width along the row', size(pad, pitch), landPattern.ioPads.widthMM);
  const rows = new Map();
  for (const pad of pads) {
    const key = round(pad[normal] - origin);
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push(pad[pitch]);
  }
  for (const centers of rows.values()) {
    centers.sort((a, b) => a - b);
    for (let index = 1; index < centers.length; index += 1) check('pad pitch along the row', centers[index] - centers[index - 1], landPattern.ioPads.pitchMM);
  }
  const inner = landPattern.ioPads.rowCenterOffsetMM - landPattern.ioPads.lengthMM / 2;
  const outer = landPattern.ioPads.rowCenterOffsetMM + landPattern.ioPads.lengthMM / 2;
  for (const pad of pads) {
    const centre = Math.abs(pad[normal] - origin);
    const half = size(pad, normal) / 2;
    checks.push({ name: 'library pad does not intrude past the datasheet pad', actualMM: round(centre - half), limitMM: `<= ${inner}`, passed: centre - half <= inner + toleranceMM });
    checks.push({ name: 'library pad reaches the datasheet pad outer edge', actualMM: round(centre + half), limitMM: `>= ${outer}`, passed: centre + half >= outer - toleranceMM });
  }
  if (landPattern.centerPad) {
    const pad = library.get(landPattern.centerPad.number);
    if (!pad) checks.push({ name: `center pad ${landPattern.centerPad.number} present`, passed: false });
    else {
      const actual = [pad.w, pad.h].sort((a, b) => a - b);
      const wanted = [...landPattern.centerPad.sizeMM].sort((a, b) => a - b);
      actual.forEach((value, index) => checks.push({ name: `center pad dimension ${index + 1} covers datasheet`, actualMM: round(value), limitMM: `>= ${wanted[index]}`, passed: value >= wanted[index] - toleranceMM }));
      check('center pad centred on the footprint', Math.hypot(pad.x, pad.y), 0);
    }
  }
  return { status: checks.every(item => item.passed) ? 'covered' : 'mismatch', totalChecks: checks.length, failed: checks.filter(item => !item.passed) };
}

module.exports = {
  AUDITED_DEVICES, DOCUMENTS, ESP32_C3_MINI_1_H4X, REVIEWED_ENTRIES, SHT30_DIS, TLV75533,
  knownEntries, listKnownDevices, loadLearnedDevices, nameLearnedDevice, sizeI2cPullup, verifyLandPattern,
};
