'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ESP32C3_MODULE_PINS } = require('./case-b-esp32c3-pin-plan');
const { SHT30_REQUIRED_PINS } = require('./case-b-sht30-pin-plan');

/**
 * Device facts the Agent carries itself, so users never need to supply datasheets, pin tables, or land patterns.
 * The entries below were read from the named documents and are audited by hand. Entries the Agent learns at
 * runtime through `npm run agent:device` live in devices.local/ (see loadLearnedDevices) and are not audited.
 * Anything absent from both is unknown and must not be guessed.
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
});

const SHT30_DIS = Object.freeze({
  supplierPart: 'C77361',
  name: 'SHT30-DIS-B2.5KS',
  functionIds: Object.freeze(['i2c_temperature_sensor']),
  source: DOCUMENTS.sht30,
  pins: SHT30_REQUIRED_PINS, // Table 7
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
  outputV: 3.3, currentMA: 500, inputV: { min: 1.45, max: 5.5 },
});

const AUDITED_DEVICES = Object.freeze([ESP32_C3_MINI_1_H4X, SHT30_DIS, TLV75533]);
const LEARNED_DIRECTORY = path.join(__dirname, '..', 'devices.local');

/** Entries the Agent learned at runtime (devices.local/, git-ignored). A malformed file is skipped, never guessed. */
function loadLearnedDevices(directory = LEARNED_DIRECTORY) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory).filter(name => /^C\d+\.json$/.test(name)).flatMap(name => {
    try { return [JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'))]; } catch { return []; }
  });
}

/** Every device the Agent can reason about: audited built-in entries first, then learned, not-yet-audited ones. */
function listKnownDevices(directory) {
  const audited = AUDITED_DEVICES.map(device => ({ supplierPart: device.supplierPart, name: device.name, functionIds: device.functionIds, review: 'audited' }));
  const learned = loadLearnedDevices(directory)
    .filter(entry => !audited.some(device => device.supplierPart === entry.supplierPart))
    .map(entry => ({ supplierPart: entry.supplierPart, name: entry.manufacturerPart ?? entry.title ?? null, functionIds: [], review: entry.review?.status ?? 'auto' }));
  return [...audited, ...learned];
}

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
  AUDITED_DEVICES, DOCUMENTS, ESP32_C3_MINI_1_H4X, KNOWN_FUNCTION_IDS, SHT30_DIS, TLV75533,
  listKnownDevices, loadLearnedDevices, sizeI2cPullup, verifyLandPattern, withDeviceKnowledge,
};
