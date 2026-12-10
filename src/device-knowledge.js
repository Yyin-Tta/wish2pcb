'use strict';

const { ESP32C3_MODULE_PINS } = require('./case-b-esp32c3-pin-plan');
const { SHT30_REQUIRED_PINS } = require('./case-b-sht30-pin-plan');

/**
 * Device facts the Agent carries itself, so users never need to supply datasheets, pin tables, or land patterns.
 * Every entry names the document it was read from. Anything absent here is unknown and must not be guessed.
 */
const DOCUMENTS = Object.freeze({
  esp32c3: { name: 'ESP32-C3-MINI-1 & MINI-1U Datasheet v2.2（Espressif，2026-05-06）', url: 'https://documentation.espressif.com/esp32-c3-mini-1_datasheet_en.pdf' },
  sht30: { name: 'Datasheet SHT3x-DIS v7（Sensirion，2022-12）', review: 'docs/evidence/case-b-datasheet-review-2026-12-09.json' },
  tlv755: { name: 'TLV755P datasheet SBVS320D（TI，2024-09）', review: 'docs/evidence/case-a-capacitor-ldo-review-2026-12-08.json' },
  i2c: { name: 'NXP UM10204 I2C-bus specification and user manual, §7.1', url: 'http://www.nxp.com/documents/user_manual/UM10204.pdf' },
  library: { name: 'JLCEDA 器件库只读回读（2026-12-09）', evidence: 'docs/evidence/case-b-library-geometry-2026-12-09.json' },
});

/** Canonical function IDs the Agent can design for. The requirement parser is told this list so it never invents its own IDs. */
const KNOWN_FUNCTION_IDS = Object.freeze([['indicator_led', 'LED 指示灯'], ['mcu_esp32c3', 'ESP32-C3 主控'], ['i2c_temperature_sensor', 'I2C 温湿度传感器']]);

const ESP32_C3_MINI_1_H4X = Object.freeze({
  supplierPart: 'C41349510',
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
});

const SHT30_DIS = Object.freeze({
  supplierPart: 'C77361',
  source: DOCUMENTS.sht30,
  pins: SHT30_REQUIRED_PINS, // Table 7
  supply: { minV: 2.15, maxV: 5.5, source: 'Table 3' },
  i2cMaxHz: 1e6,
  decouplingNF: 100, decouplingSource: '§3.1：100 nF，尽量靠近传感器',
  addressByAddrLevel: Object.freeze({ VSS: '0x44', VDD: '0x45' }), addressSource: 'Table 8',
  libraryFootprint: {
    source: DOCUMENTS.library,
    ioPadMM: [0.25, 0.7], centerPadMM: [1.8, 1.1],
    datasheetLandPattern: { source: 'Figure 15', ioPadMM: [0.25, 0.2], pitchMM: 0.5, overallMM: 2.35, centerPadMM: [1.7, 1.0] },
    note: '库封装 I/O 焊盘比数据手册推荐焊盘更长（向外延伸），宽度和间距一致；是否可接受需要工程确认，不能自动记为已核实。',
  },
});

const TLV75533 = Object.freeze({
  partNumber: 'TLV75533PDBVR', supplierPart: 'C404027', source: DOCUMENTS.tlv755,
  outputV: 3.3, currentMA: 500, inputV: { min: 1.45, max: 5.5 },
});

/** Fill a requirement a known device already determines, such as the MCU's own supply rail. */
function withDeviceKnowledge(requirements) {
  if (!requirements?.power || requirements.power.outputVoltageV != null) return requirements;
  if (!requirements.functions?.some(fn => fn.type === 'mcu_esp32c3')) return requirements;
  return { ...requirements, power: { ...requirements.power, outputVoltageV: ESP32_C3_MINI_1_H4X.supply.typV } };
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

module.exports = { DOCUMENTS, ESP32_C3_MINI_1_H4X, KNOWN_FUNCTION_IDS, SHT30_DIS, TLV75533, sizeI2cPullup, withDeviceKnowledge };
