'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const designer = require('../src/design-agent');
const { PASSIVE_NEED, isPassiveNeed, schematicLayout } = designer;
const { createResponsesParser } = require('../src/openai-responses');
const { loadLearnedDevices, nameLearnedDevice } = require('../src/device-knowledge');
const { auditedCatalog, validateCircuit } = require('../src/design-agent');
const { deliveredDesign } = require('../src/revision');

// The designer is being rebuilt around a model that designs and validators that feed errors back;
// these tests only pin the pieces that already work: the audited catalog and the circuit rules.
const CATALOG = auditedCatalog();
const LDO = { ref: 'U1', part: { supplierPart: 'C404027', kind: null, value: null, package: null }, connections: [
  { pin: '1', net: 'VIN' }, { pin: '2', net: 'GND' }, { pin: '3', net: 'VIN' }, { pin: '4', net: null }, { pin: '5', net: '3V3' },
] };
const CAP = { ref: 'C1', part: { supplierPart: null, kind: 'capacitor', value: '1uF', package: '0603' }, connections: [{ pin: '1', net: '3V3' }, { pin: '2', net: 'GND' }] };
const circuit = () => ({
  summary: '稳压器把 5 V 降到 3.3 V，输出电容 1 µF',
  power: [{ net: 'VIN', voltageV: 5 }, { net: '3V3', voltageV: 3.3 }],
  nets: ['VIN', '3V3', 'GND'],
  components: [structuredClone(LDO), structuredClone(CAP)],
});

test('audited device knowledge carries the pin tables the circuit rules rely on', () => {
  const byPart = new Map(CATALOG.map(device => [device.supplierPart, device]));
  assert.equal(byPart.size, 3);
  assert.equal(byPart.get('C41349510').pins.length, 53);
  assert.equal(byPart.get('C41349510').pins.find(pin => pin.number === '8').mustConnect, true);
  assert.deepEqual(byPart.get('C77361').pins.map(pin => pin.number), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  assert.deepEqual(byPart.get('C404027').pins.map(pin => `${pin.number}:${pin.name}:${pin.kind}`), ['1:IN:power', '2:GND:ground', '3:EN:input', '4:NC:nc', '5:OUT:output']);
  assert.deepEqual(designer.learnedCatalog().every(entry => Array.isArray(entry.pins)), true);
  // What a regulator is known to deliver is part of its knowledge; a load has no such number.
  assert.deepEqual(CATALOG.map(device => [device.supplierPart, device.outputCurrentMA ?? null]), [['C41349510', null], ['C77361', null], ['C404027', 500]]);
  const learned = extra => designer.learnedCatalog([{ supplierPart: 'C1', title: 'part', crossCheck: { status: 'match' }, knowledge: { pins: [], ...extra } }]);
  assert.deepEqual(learned({ outputCurrent: { milliamps: 3000, topic: '输出电流', source: '§1' } }).map(device => [device.outputCurrentMA, device.outputCurrentTopic]), [[3000, '输出电流']]);
  assert.deepEqual(learned({ outputCurrent: null }).map(device => device.outputCurrentMA), [null]);
  // Learned with no datasheet to check against (the library's symbol and the model's knowledge of the part): said so,
  // and what it claims to deliver is not taken for a current the user asked for.
  const unchecked = designer.learnedCatalog([{ supplierPart: 'C15831', title: 'XL6009_C15831', unverified: true, crossCheck: { status: 'match', source: 'library-symbol' }, knowledge: { category: 'power_supply', pins: [], supplyV: { min: 5, max: 32 }, outputCurrent: { milliamps: 2000, topic: '输出电流', source: '模型知识' } } }])[0];
  assert.deepEqual([unchecked.unverified, unchecked.outputCurrentMA, unchecked.supplyV], [true, null, { min: 5, max: 32 }]);
  assert.match(unchecked.description, /未经数据手册核对/);
  assert.deepEqual(learned({ outputCurrent: { milliamps: null, topic: '未给出', source: '§1' } }).map(device => device.outputCurrentMA), [null]);
});

// Two sensor modules of 2026-12-11 got their I²C on a two-pin plug with no ground in it, and nothing objected: a
// rule cannot tell a signal plug from a jumper or a battery lead, so a connector without ground has to say which.
test('a connector without ground has to say why it needs none', () => {
  const catalog = [...CATALOG, { supplierPart: 'C20504437', name: 'B2B-PH-K-S', description: 'JST PH CONNECTOR', category: 'connector', supplyV: null, facts: [], pins: [{ number: '1', name: '1', kind: 'other' }, { number: '2', name: '2', kind: 'other' }] }];
  const board = (components, first, second, withoutGround = null) => {
    const design = circuit();
    design.components = components.map(component => structuredClone(component));
    design.nets = [...new Set([...design.nets, first, second])];
    design.components.push({ ref: 'J1', part: { supplierPart: 'C20504437', kind: null, value: null, package: null, need: null, withoutGround }, connections: [{ pin: '1', net: first }, { pin: '2', net: second }] });
    return validateCircuit(design, catalog).errors.filter(error => /没有 GND|withoutGround/.test(error));
  };
  assert.deepEqual(board([LDO, CAP], '3V3', 'GND'), []);
  const [asked] = board([LDO, CAP], 'SDA', 'SCL');
  assert.match(asked, /^J1: 连接器上没有 GND。.*"two-wire" 或 "onboard"。$/);
  assert.deepEqual(board([LDO, CAP], 'SDA', 'SCL', 'two-wire'), []);
  assert.deepEqual(board([LDO, CAP], 'CS', 'VREG', 'onboard'), []);
  // A reason that is not one of the two is no reason.
  assert.deepEqual(board([LDO, CAP], 'BAT+', 'BATT-', 'battery').map(error => error.split('。')[0]), ['J1: withoutGround 只能是 "two-wire" 或 "onboard"', 'J1: 连接器上没有 GND']);
  // Until a device with a ground pin is known, the ground is the net the instructions call GND.
  assert.deepEqual(board([CAP], '3V3', 'GND'), []);
  assert.equal(board([CAP], '3V3', 'VCC').length, 1);
});

// The negative terminal of a cell on a protection chip with its own switch is not the ground of the board: the chip's
// pin for the pack's negative terminal is. Two charger modules of 2026-12-17 were delivered with the cell's negative
// terminal on GND and the switch bypassed: a pin named GND was a ground, and the rule that grounds share one net did
// the rest. Such a pin is a kind of its own now.
const XB7608 = {
  supplierPart: 'C2681921', name: 'XB7608AJ', description: '单节锂电池保护 IC，内置开关管', category: 'other', supplyV: null,
  pins: [{ number: '1', name: 'VDD', kind: 'power' }, { number: '2', name: 'GND', kind: 'battery' }, { number: '3', name: 'GND', kind: 'battery' }, { number: '4', name: 'VM', kind: 'ground' }, { number: '5', name: 'VM', kind: 'ground' }], facts: [],
};
// The holder the cell sits in, as the Agent learned it: its "−" is a ground, which it is only on a board without a protection chip.
const HOLDER = { supplierPart: 'C2988620', name: 'BH-18650-B1BA002', description: '18650 电池座', category: 'connector', supplyV: null, pins: [{ number: '1', name: '1', kind: 'power' }, { number: '2', name: '2', kind: 'ground' }], facts: [] };
const SOCKET = { supplierPart: 'C22388624', name: 'ZX-XH2.54-2PZZ-R', description: 'XH2.54 2P 插座', category: 'connector', supplyV: null, pins: [{ number: '1', name: '1', kind: 'other' }, { number: '2', name: '2', kind: 'other' }], facts: [] };
const CELL_WIRES = [{ pin: '1', net: 'VBAT' }, { pin: '2', net: 'BATT_NEG' }, { pin: '3', net: 'BATT_NEG' }, { pin: '4', net: 'GND' }, { pin: '5', net: 'GND' }];
const protectedCell = ({ wires = CELL_WIRES, holder = [{ pin: '1', net: 'VBAT' }, { pin: '2', net: 'BATT_NEG' }], nets = ['VBAT', 'BATT_NEG', 'GND', '3V3'] } = {}) => ({
  summary: '', power: [{ net: 'VBAT', voltageV: 3.7 }, { net: '3V3', voltageV: 3.3 }], nets,
  components: [
    { ref: 'U2', part: { supplierPart: 'C2681921' }, connections: wires },
    { ref: 'BT1', part: { supplierPart: 'C2988620' }, connections: holder },
    { ref: 'J1', part: { supplierPart: 'C22388624' }, connections: [{ pin: '1', net: 'VBAT' }, { pin: '2', net: 'GND' }] },
    { ref: 'U1', part: { supplierPart: 'C404027' }, connections: [{ pin: '1', net: 'VBAT' }, { pin: '2', net: 'GND' }, { pin: '3', net: 'VBAT' }, { pin: '4', net: null }, { pin: '5', net: '3V3' }] },
    { ref: 'C1', part: { supplierPart: null, kind: 'capacitor', value: '100nF', package: '0603' }, connections: [{ pin: '1', net: '3V3' }, { pin: '2', net: 'GND' }] },
  ],
});
test('a protection chip: the cell negative terminal is neither on the ground of the board nor without the cell, and may not float', () => {
  const check = (options) => validateCircuit(protectedCell(options), [XB7608, HOLDER, SOCKET, ...CATALOG]).errors;
  const withPin = (pin, net) => CELL_WIRES.map(wire => (wire.pin === pin ? { pin, net } : wire));
  const BYPASS = '接的是电芯的负极，经芯片内部的保护管才连到地；现在它接在板子的地 GND 上，保护被旁路了。电芯的负极接这几个引脚，板子的地接引脚 4（VM）、5（VM）。';
  // The cell's negative terminal on the pins that take it and on the holder, the pack's negative terminal as the ground
  // of the board. The holder's "−" makes the cell's net no second ground, and the holder needs no ground of its own.
  assert.deepEqual(check(), []);
  // On the ground of the board the switch inside the chip is bypassed: said with the pins that are the ground instead.
  const onGround = ['VBAT', 'GND', '3V3'];
  assert.deepEqual(check({ wires: withPin('2', 'GND').map(wire => (wire.pin === '3' ? { pin: '3', net: 'GND' } : wire)), holder: [{ pin: '1', net: 'VBAT' }, { pin: '2', net: 'GND' }], nets: onGround }), [`U2: 引脚 2（GND）、3（GND）${BYPASS}`]);
  assert.deepEqual(check({ wires: withPin('3', 'GND') }), [`U2: 引脚 3（GND）${BYPASS}`]);
  // The chip wired right and the holder on the ground of the board, as a board of 2026-12-18 ended after the rules above
  // were first put: the cell never reaches the chip, so it protects nothing.
  assert.deepEqual(check({ holder: [{ pin: '1', net: 'VBAT' }, { pin: '2', net: 'GND' }] }), ['网络 BATT_NEG 上只有保护芯片自己的引脚和无源器件，电芯的负极没有接上来：把电池座或电池连接器的负极接到这个网络（它的另一个引脚接电芯正极），保护才起作用。']);
  // It has to be connected, and the pack's negative terminal is held to the ground of the board like any other.
  assert.deepEqual(check({ wires: withPin('3', null), holder: [{ pin: '1', net: 'VBAT' }, { pin: '2', net: 'GND' }] }).filter(error => /悬空/.test(error)), ['U2: 引脚 3（GND）不能悬空，必须接到一个网络。']);
  const packOffGround = CELL_WIRES.map(wire => (['4', '5'].includes(wire.pin) ? { pin: wire.pin, net: 'BATT_NEG' } : wire));
  assert.deepEqual(check({ wires: packOffGround }).filter(error => /接地引脚/.test(error)), ['接地引脚没有接同一个地网络：U2→BATT_NEG，U2→BATT_NEG，U1→GND。']);
});

// An indicator LED belongs in series with the pin that lights it. In parallel the pin shorts it: by 2026-12-18 nine
// delivered boards had a charger's status pin, which pulls low, on the anode of an LED whose cathode was grounded, so
// the light went out while charging. A board of that day had its two status LEDs hanging by one pin instead.
const CHARGER = {
  supplierPart: 'C2763448', name: 'TP4056X', description: '1 A 线性充电 IC', category: 'charger', supplyV: { min: 4.5, max: 5.5 },
  pins: [{ number: '1', name: 'TEMP', kind: 'input' }, { number: '2', name: 'PROG', kind: 'other' }, { number: '3', name: 'GND', kind: 'ground' }, { number: '4', name: 'VCC', kind: 'power' }, { number: '5', name: 'BAT', kind: 'output' }, { number: '6', name: 'STDBY#', kind: 'output' }, { number: '7', name: 'CHRG#', kind: 'output' }, { number: '8', name: 'CE', kind: 'input' }, { number: '9', name: 'EP', kind: 'other' }],
  facts: [],
};
const RED_LED = { supplierPart: 'C2286', name: '0603-0.6 红光', description: '0603 红光 LED', category: 'load', supplyV: null, pins: [{ number: '1', name: 'A', kind: 'input' }, { number: '2', name: 'K', kind: 'output' }], facts: [] };
const chargerBoard = (statusNet, parts, nets = []) => ({
  summary: '', power: [{ net: 'VBUS', voltageV: 5 }, { net: 'BAT', voltageV: 3.7 }], nets: ['VBUS', 'GND', 'BAT', 'PROG', ...nets],
  components: [
    { ref: 'U1', part: { supplierPart: 'C2763448' }, connections: [{ pin: '1', net: 'GND' }, { pin: '2', net: 'PROG' }, { pin: '3', net: 'GND' }, { pin: '4', net: 'VBUS' }, { pin: '5', net: 'BAT' }, { pin: '6', net: 'GND' }, { pin: '7', net: statusNet }, { pin: '8', net: 'VBUS' }, { pin: '9', net: 'GND' }] },
    passive('R1', 'resistor', '1.2kΩ', 'PROG', 'GND'), passive('C1', 'capacitor', '10uF', 'VBUS', 'GND'), passive('C2', 'capacitor', '10uF', 'BAT', 'GND'),
    ...parts,
  ],
});
test('an indicator LED is refused in parallel with the pin that should light it, and with a pin declared on no net', () => {
  const led = (anode, cathode) => ({ ref: 'D1', part: { supplierPart: 'C2286' }, connections: [{ pin: '1', net: anode }, { pin: '2', net: cathode }] });
  const check = (statusNet, parts, nets) => validateCircuit(chargerBoard(statusNet, parts, nets), [CHARGER, RED_LED, ...CATALOG]).errors;
  // In series, pulled down by the open-drain pin; in series, driven high by a push-pull pin.
  assert.deepEqual(check('CHRG', [passive('R2', 'resistor', '1kΩ', 'VBUS', 'LED_A'), led('LED_A', 'CHRG')], ['LED_A', 'CHRG']), []);
  assert.deepEqual(check('N1', [passive('R2', 'resistor', '1kΩ', 'N1', 'LED_A'), led('LED_A', 'GND')], ['N1', 'LED_A']), []);
  // In parallel with the pin: the light goes out when the pin pulls the node low.
  const PARALLEL = 'D1: LED 和 U1 的输出引脚 7（CHRG#）并联：它的阳极和这个引脚在同一个网络 CHRG 上，另一端接在 GND 上，引脚驱动这个网络时 LED 被短路。指示灯要和引脚串联：开漏输出的引脚，电源经限流电阻、LED 接到这个引脚（引脚拉低时点亮）；推挽输出的引脚，引脚经限流电阻接 LED 的阳极，阴极接地。';
  assert.deepEqual(check('CHRG', [passive('R2', 'resistor', '1kΩ', 'VBUS', 'CHRG'), led('CHRG', 'GND')], ['CHRG']), [PARALLEL]);
  // Without the resistor it is refused for the same reason: the LED hangs right across the pin.
  assert.deepEqual(check('CHRG', [led('CHRG', 'GND')], ['CHRG']), [PARALLEL]);
  // Hung by one pin: a two-terminal part with a pin declared on no net.
  assert.deepEqual(check('CHRG', [passive('R2', 'resistor', '1kΩ', 'VBUS', 'CHRG'), led('CHRG', null)], ['CHRG']), ['D1: 两脚器件有引脚没有接（2）：两脚器件的两只引脚都要接到网络上，不用的器件请删掉。']);
  // A resistor is held to the same: a pin declared on no net is no connection.
  assert.deepEqual(check('CHRG', [passive('R2', 'resistor', '1kΩ', 'VBUS', null), led('CHRG', null)], ['CHRG']), ['R2: 两脚器件有引脚没有接（2）：两脚器件的两只引脚都要接到网络上，不用的器件请删掉。', 'D1: 两脚器件有引脚没有接（2）：两脚器件的两只引脚都要接到网络上，不用的器件请删掉。']);
});

// A regulator whose datasheet says a pin is held at a reference voltage gets its divider checked against the rail: the
// reference voltage is the part's own, read from its datasheet when the Agent learned it. A buck module of 2026-12-17
// was delivered with its divider upside down, 1.3 V where 3.3 V was asked, and "输出电压 3.3 V" passed because that
// check reads the voltage the rail is declared at. Only a plain divider is judged.
const BUCK = {
  supplierPart: 'C40133', name: 'MP4560', description: '降压稳压器', category: 'power_supply', supplyV: null,
  pins: [{ number: '1', name: 'EN', kind: 'input' }, { number: '2', name: 'VIN', kind: 'power' }, { number: '3', name: 'SW', kind: 'output' }, { number: '4', name: 'FB', kind: 'input' }, { number: '5', name: 'GND', kind: 'ground' }],
  feedback: { pin: '4', referenceV: 0.8, byDivider: true }, facts: [],
};
const COIL = { supplierPart: 'C7587720', name: '功率电感', description: '10 µH 功率电感', category: 'inductor', supplyV: null, pins: [{ number: '1', name: '1', kind: 'other' }, { number: '2', name: '2', kind: 'other' }], facts: [] };
const POT = { supplierPart: 'C58159', name: '3362-LF', description: '微调电位器', category: 'other', supplyV: null, pins: [{ number: '1', name: '1', kind: 'other' }, { number: '2', name: 'Wiper', kind: 'other' }, { number: '3', name: '3', kind: 'other' }], facts: [] };
const buckBoard = ({ divider, rail = { net: 'VOUT', voltageV: 3.3 }, fbNet = 'FB', extra = [], nets = [] } = {}) => ({
  summary: '', power: [{ net: 'VBUS', voltageV: 12 }, rail], nets: ['VBUS', 'GND', rail.net, 'FB', ...nets],
  components: [
    { ref: 'U1', part: { supplierPart: 'C40133' }, connections: [{ pin: '1', net: 'VBUS' }, { pin: '2', net: 'VBUS' }, { pin: '3', net: 'SW' }, { pin: '4', net: fbNet }, { pin: '5', net: 'GND' }] },
    { ref: 'L1', part: { supplierPart: 'C7587720' }, connections: [{ pin: '1', net: 'SW' }, { pin: '2', net: rail.net }] },
    passive('C1', 'capacitor', '10uF', 'VBUS', 'GND'), passive('C2', 'capacitor', '10uF', rail.net, 'GND'),
    ...divider, ...extra,
  ],
});
test('a feedback divider is checked against the voltage its rail is declared at, and nothing but a plain divider is judged', () => {
  const check = ({ feedback = BUCK.feedback, ...options } = {}) => {
    const circuit = { ...buckBoard({ ...options, feedback }), nets: ['VBUS', 'GND', 'SW', ...(options.nets ?? ['VOUT', 'FB'])] };
    return validateCircuit(circuit, [{ ...BUCK, feedback }, COIL, POT, ...CATALOG]).errors.filter(error => !/只连接了 \d+ 个引脚/.test(error));
  };
  const RULE = '；输出电压 = 基准电压 ×（1 + 上 ÷ 下））。请核对分压电阻。';
  // A sound divider, a few per cent off as any divider built from a coarse series of values is.
  assert.deepEqual(check({ divider: [passive('R1', 'resistor', '10kΩ', 'VOUT', 'FB'), passive('R2', 'resistor', '3.3kΩ', 'FB', 'GND')] }), []);
  // The same two resistors the other way round.
  assert.deepEqual(check({ divider: [passive('R1', 'resistor', '3.3kΩ', 'VOUT', 'FB'), passive('R2', 'resistor', '10kΩ', 'FB', 'GND')] }), [`U1: 按反馈分压算，VOUT 是 1.06 V，不是 power 里声明的 3.3 V（引脚 4（FB）的基准电压 0.8 V，输出到它的电阻 3.3 kΩ，它到地的电阻 10 kΩ${RULE}`]);
  // A feed-forward capacitor across the top resistor changes nothing.
  assert.deepEqual(check({ divider: [passive('R1', 'resistor', '10kΩ', 'VOUT', 'FB'), passive('R2', 'resistor', '3.3kΩ', 'FB', 'GND'), passive('C3', 'capacitor', '22pF', 'VOUT', 'FB')] }), []);
  // Legs of two resistors in series are one leg: 188 kΩ over 10 kΩ at 0.6 V gives 12.08 V, as the rail says; the same
  // divider upside down is refused.
  const twelve = { feedback: { pin: '4', referenceV: 0.6, byDivider: true }, rail: { net: 'VOUT', voltageV: 12 }, nets: ['VOUT', 'FB', 'MID'] };
  const chain = [passive('R1', 'resistor', '68kΩ', 'MID', 'FB'), passive('R2', 'resistor', '120kΩ', 'VOUT', 'MID'), passive('R3', 'resistor', '10kΩ', 'FB', 'GND')];
  assert.deepEqual(check({ ...twelve, divider: chain }), []);
  assert.deepEqual(check({ ...twelve, divider: [passive('R1', 'resistor', '10kΩ', 'VOUT', 'FB'), passive('R2', 'resistor', '68kΩ', 'FB', 'MID'), passive('R3', 'resistor', '120kΩ', 'MID', 'GND')] }), [`U1: 按反馈分压算，VOUT 是 0.63 V，不是 power 里声明的 12 V（引脚 4（FB）的基准电压 0.6 V，输出到它的电阻 10 kΩ，它到地的电阻 188 kΩ${RULE}`]);
  // Nothing is claimed where the divider is not plain: a potentiometer on the pin, a junction something else sits on, the
  // pin tied straight to its rail, a leg ending on a second rail, or a part whose datasheet gives another formula.
  const upsideDown = [passive('R1', 'resistor', '3.3kΩ', 'VOUT', 'FB'), passive('R2', 'resistor', '10kΩ', 'FB', 'GND')];
  assert.deepEqual(check({ divider: [...upsideDown, { ref: 'RV1', part: { supplierPart: 'C58159' }, connections: [{ pin: '1', net: 'VOUT' }, { pin: '2', net: 'FB' }, { pin: '3', net: 'FB' }] }] }), []);
  assert.deepEqual(check({ ...twelve, divider: [passive('R1', 'resistor', '10kΩ', 'VOUT', 'FB'), passive('R2', 'resistor', '68kΩ', 'FB', 'MID'), passive('R3', 'resistor', '120kΩ', 'MID', 'GND'), passive('C4', 'capacitor', '100pF', 'MID', 'GND')] }), []);
  assert.deepEqual(check({ fbNet: 'VOUT', nets: ['VOUT'], divider: [] }), []);
  assert.deepEqual(check({ divider: [passive('R1', 'resistor', '3.3kΩ', 'VOUT', 'FB'), passive('R2', 'resistor', '10kΩ', 'FB', 'VBUS')] }), []);
  assert.deepEqual(check({ feedback: { pin: '4', referenceV: 0.8, byDivider: false }, divider: upsideDown }), []);
});

// The LED rule reads an LED by the names of its pins. LEDs are named A and K, or + and −: a blue LED of 2026-12-18,
// named + and −, was wired in parallel with the pin that was to light it and was not caught.
test('an LED whose pins are named + and − is held to the same rule as one named A and K', () => {
  const BLUE = { supplierPart: 'C9900009099', name: 'XL-0805QBC', description: '蓝色 LED 0805', category: 'load', supplyV: null, pins: [{ number: '1', name: '+', kind: 'other' }, { number: '2', name: '−', kind: 'other' }], facts: [] };
  // The sensor's ALERT pin (pin 3, an output) drives the LED through the 1 kΩ resistor R1.
  const board = (pinNet, wires) => ({ summary: '', power: [{ net: '3V3', voltageV: 3.3 }], nets: ['3V3', 'GND', 'LED_A', 'LED_K'], components: [
    { ref: 'U1', part: { supplierPart: 'C77361' }, connections: [{ pin: '1', net: 'GND' }, { pin: '2', net: '3V3' }, { pin: '3', net: pinNet }, { pin: '4', net: '3V3' }, { pin: '5', net: '3V3' }, { pin: '6', net: null }, { pin: '7', net: 'GND' }, { pin: '8', net: 'GND' }, { pin: '9', net: 'GND' }] },
    passive('R1', 'resistor', '1kΩ', '3V3', 'LED_A'),
    { ref: 'D1', part: { supplierPart: 'C9900009099' }, connections: wires },
  ] });
  const led = (anode, cathode) => [{ pin: '1', net: anode }, { pin: '2', net: cathode }];
  // In parallel: the pull-up resistor and the driving pin both on the anode, the cathode grounded.
  assert.ok(validateCircuit(board('LED_A', led('LED_A', 'GND')), [BLUE, ...CATALOG]).errors.some(error => /^D1: LED 和 U1 的输出引脚 3（ALERT）并联：它的阳极和这个引脚在同一个网络 LED_A 上，另一端接在 GND 上/.test(error)));
  // In series with the pin: the cathode on the pin.
  assert.equal(validateCircuit(board('LED_K', led('LED_A', 'LED_K')), [BLUE, ...CATALOG]).errors.some(error => /LED 和/.test(error)), false);
});

test('circuit rules accept a sound design and name what is wrong in an unsound one', () => {
  const valid = validateCircuit(circuit(), CATALOG);
  assert.deepEqual(valid.errors, []);
  assert.deepEqual([...valid.passives], [['C1', { kind: 'capacitor', ohms: null, pF: 1000000, package: '0603' }]]);

  const edits = [
    [c => { c.components[0].connections.splice(2, 1); }, /U1: 缺少引脚 3（EN）/],
    [c => { c.components[0].connections[3].net = 'VIN'; }, /U1: 引脚 4（NC）数据手册标为 NC/],
    [c => { c.components[0].connections[2].net = null; }, /U1: 引脚 3（EN）不能悬空/],
    [c => { c.components[0].connections[0].net = 'VOTHER'; }, /U1: 电源引脚 1（IN）所在网络 VOTHER 没有在 power 里声明电压/],
    [c => { c.components[1].connections[1].net = 'PGND'; c.nets.push('PGND'); }, /网络 PGND 只连接了 1 个引脚/],
    [c => { c.components[0].connections.push({ pin: '6', net: 'GND' }); }, /U1: 引脚 6 不存在/],
    [c => { c.components[1].part.value = 'about 1 uF maybe'; }, /C1: 无法识别的容值/],
    [c => { c.components[1].part = { supplierPart: 'C999999999', kind: null, value: null, package: null }; }, /不在可用器件里/],
    [c => { c.components[1].part = { supplierPart: null, kind: null, value: null, package: null, need: null }; }, /用 need 写明需要什么/],
  ];
  for (const [edit, expected] of edits) {
    const broken = circuit();
    edit(broken);
    assert.match(validateCircuit(broken, CATALOG).errors.join('\n'), expected);
  }

  // A device the model could only describe is not an error: it is what the designer goes and learns.
  const described = circuit();
  described.components.push({ ref: 'U2', part: { supplierPart: null, kind: null, value: null, package: null, need: ' 5 V 负载开关 ' }, connections: [{ pin: '1', net: 'VIN' }, { pin: '99', net: 'GND' }] });
  const looked = validateCircuit(described, CATALOG);
  assert.deepEqual([looked.errors, looked.missing], [[], [{ ref: 'U2', need: '5 V 负载开关' }]]);

  // The module's 3V3 pin (pad 3) on the 5 V rail is outside its 3–3.6 V supply range.
  const onFiveVolt = circuit();
  onFiveVolt.components.push({ ref: 'U2', part: { supplierPart: 'C41349510', kind: null, value: null, package: null }, connections: [{ pin: '3', net: 'VIN' }] });
  assert.match(validateCircuit(onFiveVolt, CATALOG).errors.join('\n'), /U2: 引脚 3（3V3）接在 5 V 的 VIN 上，超出该器件的供电范围 3–3.6 V/);

  // An output over a range is one rail with adjustableV. A real run of a boost module wrote its output net twice,
  // once at each end of the range, and the design could not be compiled at all.
  const twice = circuit();
  twice.power.push({ net: 'VIN', voltageV: 24 });
  assert.match(validateCircuit(twice, CATALOG).errors.join('\n'), /电源轨 VIN 在 power 里写了两次（5 V 和 24 V）；同一个网络只能有一条电源轨，电压可调的输出写一条，用 adjustableV: \[最低, 最高\] 表示范围。/);
  const askew = circuit();
  askew.power[0] = { net: 'VIN', voltageV: 12, adjustableV: [5, 9] };
  assert.match(validateCircuit(askew, CATALOG).errors.join('\n'), /电源轨 VIN 的 adjustableV 要写成 \[最低, 最高\]（单位 V），标称电压 voltageV 在两者之间。/);
  // What a device has to take on an adjustable rail is the top of the range.
  const sweeping = circuit();
  sweeping.power[0] = { net: 'VIN', voltageV: 4, adjustableV: [3.5, 6] };
  sweeping.components.push({ ref: 'U2', part: { supplierPart: 'C41349510', kind: null, value: null, package: null }, connections: [{ pin: '3', net: 'VIN' }] });
  assert.match(validateCircuit(sweeping, CATALOG).errors.join('\n'), /U2: 引脚 3（3V3）接在 4 V 的 VIN（可调到 6 V） 上，超出该器件的供电范围 3–3.6 V/);
});

// ---- The designer end to end, with a fake model and a fake lceda-pro -------------------------------------------------
// Nothing here talks to a model or an EDA. The fake model answers from a queue, the fake lceda-pro answers from
// the script named in the call, and the designer's own validators decide whether each answer stands.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ASKING_FOR_DATASHEET, createDesigner, straightenPlacement } = require('../src/design-agent');
const { validateDesignIr } = require('../src/design-ir');
const { padRectangles, rectangleGap } = require('../src/placement-check');

const LIBRARY = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'library-geometry-2026-12-09.json'), 'utf8')).geometry.devices;
const PASSIVE_PADS = [{ padNumber: '1', x: -30, y: 0, width: 32, height: 34 }, { padNumber: '2', x: 30, y: 0, width: 32, height: 34 }];
const PASSIVE_PINS = [{ pinNumber: '1', pinName: '1', side: 'left', x: -60, y: 0 }, { pinNumber: '2', pinName: '2', side: 'right', x: 60, y: 0 }];
const TWO_PINS = { symbolPins: [{ pinNumber: '1' }, { pinNumber: '2' }], footprintPads: [{ padNumber: '1' }, { padNumber: '2' }] };
const PARTS = {
  '0603WAF4701T5E': { supplierPart: 'C23162', value: '4.7kΩ', tolerance: '±1%' },
  'CC0603KRX7R9BB104': { supplierPart: 'C14663', value: '100nF', volts: '50V', dielectric: 'X7R' },
  'CL10A106KP8NNNC': { supplierPart: 'C19702', value: '10uF', volts: '10V', dielectric: 'X5R', package: '0603' },
  'CL21A106KAYNNNE': { supplierPart: 'C15850', value: '10uF', volts: '25V', dielectric: 'X5R', package: '0805' },
};
const libraryCandidate = name => {
  const part = PARTS[name];
  return { supplierPart: part.supplierPart, name, manufacturerPart: name, manufacturer: 'fixture',
    attributes: { Value: part.value, Tolerance: part.tolerance ?? null, 'Voltage Rating': part.volts ?? null, 'Temperature Coefficient': part.dielectric ?? null, 'JLCPCB Part Class': 'Basic Part', 'Supplier Footprint': part.package ?? '0603' }, ...TWO_PINS };
};
function fakeEda(extraDevices = []) {
  const calls = [];
  const scriptOf = args => path.basename(args[args.indexOf('--code-file') + 1]);
  // A device added by a test stands in for the fixture's own entry when they share a part number.
  const library = [...extraDevices, ...LIBRARY];
  return { calls, scriptOf, invoke: (executable, args) => {
    calls.push(args);
    const input = JSON.parse(args[args.indexOf('--args') + 1]);
    const value = scriptOf(args) === 'select-passives.js'
      ? { readOnly: true, parts: input.parts.map(part => ({ ref: part.ref, candidates: part.candidates.filter(name => PARTS[name]).map(name => libraryCandidate(name)) })) }
      : { readOnly: true, devices: input.partNumbers.map(partNumber => ({ partNumber,
        symbolPins: library.find(device => device.partNumber === partNumber)?.symbolPins ?? PASSIVE_PINS,
        footprintPads: library.find(device => device.partNumber === partNumber)?.footprintPads ?? PASSIVE_PADS })) };
    return { status: 0, stdout: Buffer.from(JSON.stringify({ ok: true, value, logs: [], durationMs: 1 })) };
  } };
}
const NO_TEXT = Symbol('a response with no text in it');
function fakeModel() {
  const inputs = [];
  let next = {};
  return {
    inputs,
    enqueue: outputs => { next = outputs; },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      const name = body.text.format.name;
      inputs.push({ name, context: JSON.parse(body.input), instructions: body.instructions });
      const output = next[name].shift();
      // Said with what the validators sent back, so that a refused answer can be read from the failure.
      if (!output) throw new Error(`the model was asked for ${name} with nothing queued; feedback: ${JSON.parse(body.input).feedback?.join(' | ') ?? 'none'}`);
      // What a service sends when the model spent itself before writing any text.
      if (output === NO_TEXT) return new Response(JSON.stringify({ model: 'test-model', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'reasoning', summary: [] }] }), { status: 200 });
      return new Response(JSON.stringify({ model: 'test-model', output_text: JSON.stringify(output) }), { status: 200 });
    },
  };
}

const REQUEST = 'ESP32-C3 + SHT30 温湿度板，ALERT 接 GPIO';
const REQUIREMENT = {
  schemaVersion: 4, description: REQUEST, power: { inputVoltageV: null, outputVoltageV: [], outputCurrentA: null }, constraints: {},
  functions: [{ type: 'mcu_esp32c3', count: 1, device: 'ESP32-C3' }, { type: 'i2c_temperature_humidity_sensor', count: 1, device: 'SHT30' }],
  connections: [{ from: { device: null, pin: 'ALERT' }, to: { device: null, pin: 'GPIO' } }],
};
const ESP = auditedCatalog().find(device => device.supplierPart === 'C41349510');
const MODULE = { ref: 'U1', part: { supplierPart: 'C41349510', kind: null, value: null, package: null }, connections: ESP.pins.map(pin => ({
  pin: pin.number, net: pin.name === 'GND' ? 'GND' : pin.name === '3V3' || pin.name === 'EN' ? '3V3' : pin.name === 'GPIO0' ? 'ALERT' : pin.name === 'GPIO1' ? 'SDA' : pin.name === 'GPIO3' ? 'SCL' : null,
})) };
const SENSOR = { ref: 'U2', part: { supplierPart: 'C77361', kind: null, value: null, package: null }, connections: [
  { pin: '1', net: 'SDA' }, { pin: '2', net: 'GND' }, { pin: '3', net: 'ALERT' }, { pin: '4', net: 'SCL' }, { pin: '5', net: '3V3' }, { pin: '6', net: null }, { pin: '7', net: 'GND' }, { pin: '8', net: 'GND' }, { pin: '9', net: 'GND' },
] };
const passive = (ref, kind, value, first, second) => ({ ref, part: { supplierPart: null, kind, value, package: '0603' }, connections: [{ pin: '1', net: first }, { pin: '2', net: second }] });
const board = () => ({
  summary: 'ESP32-C3 由 3.3 V 供电（模组供电范围 3.0–3.6 V），SHT30 的 ALERT 接到 GPIO0。',
  questions: [], power: [{ net: '3V3', voltageV: 3.3 }], nets: ['3V3', 'GND', 'SDA', 'SCL', 'ALERT'],
  components: [structuredClone(MODULE), structuredClone(SENSOR), passive('R1', 'resistor', '4.7kΩ', '3V3', 'SDA'), passive('R2', 'resistor', '4.7kΩ', '3V3', 'SCL'),
    passive('C1', 'capacitor', '10uF', '3V3', 'GND'), passive('C2', 'capacitor', '100nF', '3V3', 'GND'), passive('C3', 'capacitor', '100nF', '3V3', 'GND')],
  bindings: { functions: [{ index: 0, refs: ['U1'] }, { index: 1, refs: ['U2'] }], connections: [{ index: 0, from: 'U2.3', to: 'U1.12' }] },
});
const layout = withError => ({
  outline: { left: 0, right: 2000, bottom: 0, top: 1400 },
  keepouts: [{ name: 'antenna', left: 740, right: 1260, bottom: 914, top: 1400 }],
  // The sensor keeps 400 mil from the module, each has a capacitor of its own next to it, and nothing else is near.
  placements: [
    { ref: 'U1', x: 1000, y: 700, rotation: 0 }, { ref: 'U2', x: 300, y: 400, rotation: 0 },
    { ref: 'R1', x: withError ? 500 : 300, y: 1000, rotation: 0 }, { ref: 'R2', x: 500, y: 1000, rotation: 0 },
    { ref: 'C1', x: 300, y: 250, rotation: 0 }, { ref: 'C2', x: 600, y: 1150, rotation: 0 }, { ref: 'C3', x: 800, y: 400, rotation: 0 },
  ],
});

// An aluminium electrolytic capacitor is looked up by its series and rated for twice its rail like any capacitor. Its
// pin 1 is the positive one in the library's symbols, so it may not sit on the lower of the two rails it touches.
test('an aluminium electrolytic capacitor is chosen from the library, and is sent back when its positive pin is on the lower rail', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const electrolytic = { supplierPart: 'C176672', name: 'VEJ471M1ETR-1010', manufacturerPart: 'VEJ471M1ETR-1010', manufacturer: 'Lelon', attributes: { Value: '470uF', Tolerance: '±20%', 'Voltage Rating': '25V', 'Polarity type': '有极性', 'JLCPCB Part Class': 'Extended Part', 'Supplier Footprint': 'CAP-SMD_BD10.0-L10.3' }, ...TWO_PINS };
  const invoke = (executable, args) => {
    const input = JSON.parse(args[args.indexOf('--args') + 1]);
    if (eda.scriptOf(args) !== 'select-passives.js') return eda.invoke(executable, args);
    eda.calls.push(args);
    // The series the Agent asks for by name: the library answers with the part such a name spells.
    const value = { readOnly: true, parts: input.parts.map(part => ({ ref: part.ref, candidates: [...(part.candidates ?? []).filter(name => PARTS[name]).map(name => libraryCandidate(name)), ...((part.queries ?? []).includes('VEJ471M1E') ? [electrolytic] : [])] })) };
    return { status: 0, stdout: Buffer.from(JSON.stringify({ ok: true, value, logs: [], durationMs: 1 })) };
  };
  const withBulk = (plus, minus) => {
    const design = board();
    design.components.push({ ref: 'C4', part: { supplierPart: null, kind: 'capacitor', value: '470uF', package: 'electrolytic' }, connections: [{ pin: '1', net: plus }, { pin: '2', net: minus }] });
    return design;
  };
  // To the right of the module's antenna reach, which is kept clear above it, and near enough to decouple it.
  const placed = { ...layout(false), placements: [...layout(false).placements, { ref: 'C4', x: 1400, y: 1000, rotation: 0 }] };
  model.enqueue({ wish2pcb_circuit: [withBulk('GND', '3V3'), withBulk('3V3', 'GND')], wish2pcb_layout: [placed] });

  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke })(REQUIREMENT, { requestText: REQUEST });

  assert.equal(result.status, 'planned');
  assert.deepEqual(result.design.history.map(round => [round.stage, round.attempt, round.errors.length]), [['circuit', 1, 1], ['circuit', 2, 0], ['layout', 1, 0]]);
  assert.match(result.design.history[0].errors[0], /^C4: 极性电容接反了。它的 1 脚是正极，现在接在 0 V 的 GND 上，2 脚接在 3\.3 V 的 3V3 上；把两只引脚对调。$/);
  // Nothing was asked of the library while the capacitor was the wrong way round; then it was asked by its series.
  const asks = eda.calls.filter(args => eda.scriptOf(args) === 'select-passives.js');
  assert.equal(asks.length, 1);
  const bulk = JSON.parse(asks[0][asks[0].indexOf('--args') + 1]).parts.find(part => part.ref === 'C4');
  assert.deepEqual([bulk.candidates, bulk.queries.includes('VEJ471M1E'), bulk.queries.length], [[], true, 16]);
  assert.equal(result.designPlan.components.find(component => component.ref === 'C4').supplierPart, 'C176672');
  assert.match(model.inputs[0].context.passives, /package 填 electrolytic/);
});

test('the model designs, the validators send back what is wrong, and the result binds every requirement to pins', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const missing = board();
  missing.components[1].connections.splice(5, 1); // nRESET left undeclared
  const unbound = board();
  unbound.bindings.connections = [];
  model.enqueue({ wish2pcb_circuit: [missing, unbound, board()], wish2pcb_layout: [layout(true), layout(false)] });
  const rounds = [];
  const design = createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, record: round => rounds.push(round) });

  const result = await design(REQUIREMENT, { requestText: REQUEST });

  assert.equal(result.status, 'planned');
  assert.deepEqual(result.design.history.map(round => [round.stage, round.attempt, round.errors.length]), [['circuit', 1, 1], ['circuit', 2, 1], ['circuit', 3, 0], ['layout', 1, 0]]);
  assert.match(result.design.history[0].errors[0], /U2: 缺少引脚 6（nRESET）/);
  assert.match(result.design.history[1].errors[0], /需求“连接 0：ALERT 接到 GPIO”没有满足：设计没有为这条连接要求恰好给出一条绑定/);
  // A revision sees what it wrote last time and what was wrong with it.
  assert.match(model.inputs[1].context.feedback.join('\n'), /缺少引脚 6/);
  assert.equal(model.inputs[1].context.previous.components[1].connections.length, 8);
  // The second resistor was set down on the first: the Agent sets it apart itself, and the layout costs no round.
  assert.notEqual(result.designPlan.pcb.placements.R2.x, 500);
  assert.equal(model.inputs[3].context.components.find(item => item.ref === 'U1').antenna.startsWith('焊盘 36'), true);
  assert.equal(model.inputs[0].context.requirement.lines.join('; '), '功能 0：mcu_esp32c3（ESP32-C3） × 1; 功能 1：i2c_temperature_humidity_sensor（SHT30） × 1; 连接 0：ALERT 接到 GPIO');
  assert.equal(rounds.length, 4);

  // The passives are real library parts; the 10 µF the module needs is one of them.
  const byRef = Object.fromEntries(result.designPlan.components.map(component => [component.ref, component.supplierPart]));
  assert.deepEqual([byRef.C1, byRef.C2, byRef.R1], ['C19702', 'C14663', 'C23162']);
  assert.ok(eda.calls.some(args => eda.scriptOf(args) === 'select-passives.js'));
  // Every requirement is bound and checked on the design; the same check runs later on the EDA readback.
  assert.deepEqual(result.design.requirementChecks.checks.map(check => check.ok), [true, true, true]);
  assert.match(result.design.devices.U2.pins['3'], /ALERT/);
  assert.equal(result.designPlan.source.bindings.connections[0].to, 'U1.12');
  assert.equal(validateDesignIr(result.designPlan).status, 'ready');
  assert.deepEqual({ ref: result.designPlan.pcb.antenna.ref, pads: result.designPlan.pcb.antenna.pads, keepout: result.designPlan.pcb.antenna.keepout }, { ref: 'U1', pads: ESP.antenna.pads, keepout: 'antenna' });
  assert.deepEqual(result.design.unaudited, []);

  // Symbols are drawn on the sheet by the Agent: the tall module goes in a low row with room for its pins, and
  // every pin end stays well inside the sheet that was measured against the DRC (about 1170 x 800 mil).
  const drawn = Object.fromEntries(result.designPlan.components.map(component => [component.ref, component.placement]));
  assert.ok(drawn.U1.y - 130 >= 60 && drawn.U1.y + 130 <= 700, `U1 at ${JSON.stringify(drawn.U1)}`);
  // The other symbols are two-terminal parts or the sensor, 40 mil across with their pins: they stand in shelves
  // beside the module, each by its own reach.
  for (const [ref, { x, y }] of Object.entries(drawn)) {
    const half = ref === 'U1' ? 130 : 20;
    assert.ok(x - 100 >= 40 && x + 100 <= 1120 && y - half - 30 >= 40 && y + half + 30 <= 770, `${ref} at ${JSON.stringify(drawn[ref])}`);
  }
  // No lead wire of one symbol reaches a neighbour's.
  const anchors = Object.values(drawn);
  for (const [index, a] of anchors.entries()) {
    for (const b of anchors.slice(index + 1)) if (a.y === b.y) assert.ok(Math.abs(a.x - b.x) >= 160);
  }
});

// Beside a symbol that stands much taller than all the others, the shorter ones go in shelves one over the other. A
// controller board of 33 symbols did not fit on the sheet twice in thirteen runs (2026-12-13): six to a row, seven rows.
test('short symbols go in shelves beside a tall one: nothing overlaps, and a board that needed seven rows fits', () => {
  const geometry = [...LIBRARY, { partNumber: 'C-RES', symbolPins: PASSIVE_PINS, footprintPads: PASSIVE_PADS }];
  const board = count => [{ ref: 'U1', part: { supplierPart: 'C41349510' } }, ...Array.from({ length: count }, (_value, index) => ({ ref: `R${index + 1}`, part: { supplierPart: 'C-RES' } }))];
  // Each symbol's reach from its anchor, lead wires included, by the layout's own measures.
  const reach = component => {
    const pins = geometry.find(device => device.partNumber === component.part.supplierPart).symbolPins;
    const side = name => pins.filter(pin => pin.side === name);
    return { left: Math.max(20, ...side('left').map(pin => Math.abs(pin.x))) + 30, right: Math.max(20, ...pins.filter(pin => pin.side !== 'left').map(pin => Math.abs(pin.x))) + 30,
      below: Math.max(20, ...pins.map(pin => Math.abs(pin.y)), ...side('bottom').map(pin => Math.abs(pin.y) + 30)), above: Math.max(20, ...pins.map(pin => Math.abs(pin.y)), ...side('top').map(pin => Math.abs(pin.y) + 30)) };
  };
  const check = components => {
    const placement = schematicLayout(components, geometry, new Map(), {});
    const placed = components.map(component => ({ ref: component.ref, ...reach(component), ...placement[component.ref] }));
    for (const { ref, left, right, below, above, x, y } of placed) assert.ok(x - left >= 40 && x + right <= 1120 && y - below >= 40 && y + above <= 770, `${ref} leaves the sheet`);
    // Anchors sit on a 5 mil grid, so a clearance may lose 5 mil; it never disappears.
    for (const [index, a] of placed.entries()) for (const b of placed.slice(index + 1)) {
      assert.ok(a.x + a.right + 55 <= b.x - b.left || b.x + b.right + 55 <= a.x - a.left || a.y + a.above + 35 <= b.y - b.below || b.y + b.above + 35 <= a.y - b.below || b.y + b.above + 35 <= a.y - a.below, `${a.ref} and ${b.ref} are too close`);
    }
    return placed;
  };
  const placed = check(board(24));
  // Six resistors stand beside the module, in three shelves either side of it, inside its row.
  const module = placed[0];
  assert.equal(placed.slice(1).filter(item => item.y - item.below >= module.y - module.below - 5 && item.y + item.above <= module.y + module.above + 5).length, 6);
  assert.throws(() => check(board(30)), /放不进一张图纸/);
});

// Pads too close are set apart by the Agent, as pins are set on the grid: a model that puts two-terminal parts at a
// pitch of its own leaves 29.6 mil where 30 are asked for, and one answering without thinking set capacitors down on
// the chip they decouple (2026-12-14). What the board's edge stops is the model's to move, and the error says how far.
test('pads too close are set apart by the Agent; what the board\'s edge stops is left to the model and said with the distance', async () => {
  const attempt = async (firstX, secondX, outline = { left: 0, right: 2000, bottom: 0, top: 1400 }) => {
    const model = fakeModel();
    const base = layout(false);
    const placed = { ...base, outline, placements: base.placements.map(item => (item.ref === 'R1' ? { ...item, x: firstX } : item.ref === 'R2' ? { ...item, x: secondX } : item)) };
    model.enqueue({ wish2pcb_circuit: [board()], wish2pcb_layout: [placed, layout(false)] });
    const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: fakeEda().invoke })(REQUIREMENT, { requestText: REQUEST });
    return { result, model };
  };
  const planned = history => history.map(round => [round.stage, round.errors.length]);
  // 28 mil where 30 are asked for: the Agent moves R2 ten mil further from R1, and no round is spent on it.
  const hair = await attempt(300, 420);
  assert.deepEqual([hair.result.status, planned(hair.result.design.history)], ['planned', [['circuit', 0], ['layout', 0]]]);
  assert.deepEqual(['R1', 'R2'].map(ref => hair.result.designPlan.pcb.placements[ref].x), [300, 430]);
  // One part set down on another is set apart the same way.
  const overlapped = await attempt(300, 350);
  assert.deepEqual([overlapped.result.status, planned(overlapped.result.design.history), overlapped.result.designPlan.pcb.placements.R2.x], ['planned', [['circuit', 0], ['layout', 0]], 430]);
  // With the board's edge leaving no room either way, the model is told which way, and how far.
  const edge = await attempt(1930, 1930, { left: 1860, right: 2000, bottom: 100, top: 300 });
  assert.match(edge.model.inputs[2].context.feedback.join('\n'), /R1 与 R2 的焊盘只相隔 0 mil（[^）]*），至少需要 30 mil：请把 R2 沿 x 方向远离 R1 挪至少 70 mil。/);
  // A part hemmed in by two others has no room where it was set: moved off one, it lands on the other. Told to move
  // up and then down, a model without thinking spent its rounds that way (2026-12-17). Whoever frees the pair by
  // the least move goes to the nearest free spot, here the lower resistor 25 mil down, and no round is spent.
  // C3 is set last, so it is the one asked to give way each time, as the resistor of that run was. The cluster sits
  // under the module, where the two capacitors stay within reach of what they decouple.
  const hemmed = fakeModel();
  const squeezed = { ...layout(false), placements: layout(false).placements.map(item => ({ ...item, ...(item.ref === 'R1' ? { x: 700, y: 250 } : item.ref === 'C3' ? { x: 700, y: 290 } : item.ref === 'C2' ? { x: 720, y: 360 } : {}) })) };
  hemmed.enqueue({ wish2pcb_circuit: [board()], wish2pcb_layout: [squeezed] });
  const freed = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: hemmed.fetchImpl, invoke: fakeEda().invoke })(REQUIREMENT, { requestText: REQUEST });
  assert.deepEqual([freed.status, planned(freed.design.history)], ['planned', [['circuit', 0], ['layout', 0]]]);
  assert.deepEqual(['R1', 'C3', 'C2'].map(ref => [freed.designPlan.pcb.placements[ref].x, freed.designPlan.pcb.placements[ref].y]), [[700, 225], [700, 290], [720, 360]]);
  // A part set down on another is moved once: its pads, its placement and the model's list end in the same place.
  // The list and the placement were the same object, and adding to both reported what was left from a place the
  // part never went to: "挪至少 -5 mil" for a layout that was already sound (2026-12-17).
  const device = { partNumber: 'C-RES', footprintPads: PASSIVE_PADS };
  const placements = [{ ref: 'R1', x: 300, y: 200, rotation: 0 }, { ref: 'R2', x: 350, y: 200, rotation: 0 }];
  const padsOf = new Map(placements.map(placement => [placement.ref, { placement, pads: padRectangles(device, 0).map(pad => ({ ...pad, x: pad.x + placement.x, y: pad.y + placement.y })) }]));
  assert.equal(straightenPlacement(padsOf, placements, { left: 0, right: 2000, bottom: 0, top: 1400 }, []), true);
  assert.deepEqual([padsOf.get('R2').placement.x, placements[1].x, padsOf.get('R2').pads[0].x], [430, 430, 400]);
  assert.equal(rectangleGap(padsOf.get('R1').pads[1], padsOf.get('R2').pads[0]) >= 30, true);
  // What keep refuses is not moved at all: with the resistor kept where it is, the capacitor above it is the one that goes.
  const pinned = new Map(Object.entries({ R1: [700, 250], C2: [720, 360], C3: [700, 290] }).map(([ref, [x, y]]) => {
    const placement = { ref, x, y, rotation: 0 };
    return [ref, { placement, pads: padRectangles(device, 0).map(pad => ({ ...pad, x: pad.x + x, y: pad.y + y })) }];
  }));
  assert.equal(straightenPlacement(pinned, [...pinned.values()].map(entry => entry.placement), { left: 0, right: 2000, bottom: 0, top: 1400 }, [], { keep: ref => ref !== 'R1' }), true);
  assert.deepEqual(['R1', 'C3'].map(ref => [pinned.get(ref).placement.x, pinned.get(ref).placement.y]), [[700, 250], [700, 185]]);
});

// ---- What has to sit next to what -----------------------------------------------------------------------------------
// Until 2026-12-17 "a decoupling capacitor goes next to its device" was advice in the instructions that nothing
// checked, and the Agent's own moves paid it no mind. The relations are read from the circuit, told to the model
// before it places a part, and checked against real footprints afterwards.
const passivesOf = circuit => new Map(circuit.components.filter(component => component.part.kind).map(component => [component.ref, { kind: component.part.kind }]));
const proximityOf = circuit => designer.proximityOf(circuit, CATALOG, passivesOf(circuit));
const said = relation => `${relation.relation} ${relation.refs.join(',')} ${relation.distance}`;

test('what has to sit next to what is read from the circuit: a decoupling capacitor goes to what its rail feeds, a part that reaches one device goes to it, a sensor keeps away from heat, and a connector hosts nothing', () => {
  // Three capacitors on 3V3, which feeds the module and the sensor: each goes to one of them, and with one to spare
  // each of the two is given one. The pull-ups reach the module and the sensor both: they are next to nobody in particular.
  assert.deepEqual(proximityOf(board()).map(said), ['near C1,U1,U2 300', 'near C2,U1,U2 300', 'near C3,U1,U2 300', 'near U1,C1,C2,C3 300', 'near U2,C1,C2,C3 300', 'apart U2,U1 400']);
  // Fewer capacitors than the devices the rail feeds: no device is promised one, for a layout cannot add a capacitor.
  const one = board();
  for (const ref of ['C2', 'C3']) one.components.splice(one.components.findIndex(component => component.ref === ref), 1);
  assert.deepEqual(proximityOf(one).map(said), ['near C1,U1,U2 300', 'apart U2,U1 400']);
  // A fuller board: the socket is no host, so its CC resistors reach no device; the enable and strap parts and the
  // enable capacitor reach the module alone; the sensor keeps away from the module and from the regulator.
  const wide = designer.proximityOf(fullBoard(), [...CATALOG, { supplierPart: 'C55111723', category: 'connector', pins: [] }], passivesOf(fullBoard()));
  assert.deepEqual(wide.map(said), [
    'near C1,U1,U2,U3 300', 'near C2,U1,U2,U3 300', 'near C3,U1,U2,U3 300', 'near C5,U1,U2,U3 300',
    'near C6,U3 300', 'near C7,U3 300',
    'near U1,C1,C2,C3,C5 300', 'near U2,C1,C2,C3,C5 300', 'near U3,C1,C2,C3,C5 300',
    'near R5,U1 300', 'near R6,U1 300', 'near R7,U1 300', 'near C4,U1 300',
    'apart U2,U1 400', 'apart U2,U3 400',
  ]);
  // What heats up is said of the audited regulator and module, and of a learned regulator or charger, of nothing else.
  assert.deepEqual(CATALOG.map(device => [device.name, device.heats ?? false, device.sensesTemperature ?? false]), [['ESP32-C3-MINI-1-H4X', true, false], ['SHT30-DIS-B2.5KS', false, true], ['TLV75533PDBVR', true, false]]);
  const heats = category => designer.learnedCatalog([{ supplierPart: 'C9', title: 'part', crossCheck: { status: 'match' }, knowledge: { category, pins: [] } }])[0].heats;
  assert.deepEqual(['power_supply', 'charger', 'load', 'connector', 'other'].map(heats), [true, true, undefined, undefined, undefined]);
});

test('a layout is held to what has to sit next to what: the model is told first, a breach is sent back with the distance, the Agent keeps it when it sets pads apart, and the model may add pairs of its own', async () => {
  const design = model => createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: fakeEda().invoke })(REQUIREMENT, { requestText: REQUEST });
  const at = (base, ...moves) => ({ ...base, placements: base.placements.map(item => ({ ...item, ...Object.fromEntries(moves.filter(([ref]) => ref === item.ref).flatMap(([, x, y]) => [['x', x], ['y', y]])) })) });
  const own = (spacing, base = layout(false)) => ({ ...base, spacing });
  // Two capacitors were set down in a far corner. The Agent brings them next to the module itself, to the nearest free
  // spot within reach, and the layout costs no round.
  const stray = fakeModel();
  stray.enqueue({ wish2pcb_circuit: [board()], wish2pcb_layout: [at(layout(false), ['C2', 300, 250], ['C1', 1700, 300], ['C3', 1700, 500])] });
  const gathered = await design(stray);
  assert.deepEqual([gathered.status, gathered.design.history.map(round => [round.stage, round.errors.length])], ['planned', [['circuit', 0], ['layout', 0]]]);
  // Told before it placed a part.
  assert.deepEqual(stray.inputs[1].context.proximity.map(said), ['near C1,U1,U2 300', 'near C2,U1,U2 300', 'near C3,U1,U2 300', 'near U1,C1,C2,C3 300', 'near U2,C1,C2,C3 300', 'apart U2,U1 400']);
  const placed = gathered.designPlan.pcb.placements;
  const pads = (ref, footprintPads) => padRectangles({ footprintPads }, placed[ref].rotation).map(pad => ({ ...pad, x: pad.x + placed[ref].x, y: pad.y + placed[ref].y }));
  const modulePads = pads('U1', LIBRARY.find(device => device.partNumber === 'C41349510').footprintPads);
  assert.deepEqual(['C1', 'C3'].map(ref => [placed[ref].x < 1700, Math.min(...pads(ref, PASSIVE_PADS).map(a => Math.min(...modulePads.map(b => rectangleGap(a, b))))) <= 300]), [[true, true], [true, true]]);
  // What the Agent does not move is the model's, and is sent back with the distance: the sensor set down beside what
  // heats it. The sensor moved next to the module is left without a capacitor, since both others went to the module:
  // the Agent gives it the one that is spare, the module keeping two.
  const beside = fakeModel();
  const rounds = [];
  beside.enqueue({ wish2pcb_circuit: [board()], wish2pcb_layout: [at(layout(false), ['C1', 1700, 300], ['C3', 1700, 500], ['U2', 560, 400]), layout(false)] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: beside.fetchImpl, invoke: fakeEda().invoke, record: round => rounds.push(round) })(REQUIREMENT, { requestText: REQUEST });
  assert.equal(result.status, 'planned');
  assert.deepEqual(result.design.history.map(round => [round.stage, round.errors.length]), [['circuit', 0], ['layout', 1], ['layout', 0]]);
  const feedback = beside.inputs[2].context.feedback;
  assert.deepEqual(feedback.length, 1);
  assert.match(feedback[0], /^U2 要远离 U1（U2 是温湿度传感器，U1 发热）：现在只相隔 \d+ mil，至少要隔开 400 mil。$/);
  const first = rounds.find(round => round.stage === 'layout').output.placements;
  const padsFirst = (ref, footprintPads) => padRectangles({ footprintPads }, first.find(item => item.ref === ref).rotation).map(pad => ({ ...pad, x: pad.x + first.find(item => item.ref === ref).x, y: pad.y + first.find(item => item.ref === ref).y }));
  const sensorPads = padsFirst('U2', LIBRARY.find(device => device.partNumber === 'C77361').footprintPads);
  const toSensor = ref => Math.min(...padsFirst(ref, PASSIVE_PADS).map(a => Math.min(...sensorPads.map(b => rectangleGap(a, b)))));
  // None of the three was within reach of the sensor as the model set them down; one is now, and it is the one that was spare.
  assert.deepEqual([['C1', 'C2', 'C3'].filter(ref => toSensor(ref) <= 300), first.find(item => item.ref === 'C2').y !== 1150], [['C2'], true]);
  // Neither the Agent's relations nor the model's own word is worth a board once the model has had its rounds: a pair
  // the model declared itself is let through unmet from the third round on, any relation in the last round. What was
  // not met is in the result.
  const stubborn = fakeModel();
  stubborn.enqueue({ wish2pcb_circuit: [board()], wish2pcb_layout: Array.from({ length: 5 }, () => own([{ refs: ['R1', 'R2'], relation: 'apart', reason: '麦克风和功放' }])) });
  const excused = await design(stubborn);
  assert.deepEqual([excused.status, excused.design.history.map(round => [round.stage, round.errors.length]), excused.design.unmetProximity], ['planned', [['circuit', 0], ['layout', 1], ['layout', 1], ['layout', 0]], ['R1 要远离 R2（麦克风和功放）：现在只相隔 108 mil，至少要隔开 400 mil。']]);
  const late = fakeModel();
  late.enqueue({ wish2pcb_circuit: [board()], wish2pcb_layout: Array.from({ length: 5 }, () => at(layout(false), ['U2', 560, 400])) });
  const excusedLate = await design(late);
  assert.deepEqual([excusedLate.status, excusedLate.design.history.filter(round => round.stage === 'layout').map(round => round.errors.length), excusedLate.design.unmetProximity.length], ['planned', [1, 1, 1, 1, 0], 1]);
  assert.match(excusedLate.design.unmetProximity[0], /^U2 要远离 U1（U2 是温湿度传感器，U1 发热）：现在只相隔 \d+ mil，至少要隔开 400 mil。$/);
  // A resistor set down on a decoupling capacitor that sits at the edge of the module's reach. The capacitor gives
  // way first, but off the resistor it would leave that reach: it stays, and the resistor is the one set apart, at no round.
  const pressed = fakeModel();
  pressed.enqueue({ wish2pcb_circuit: [board()], wish2pcb_layout: [at(layout(false), ['C3', 470, 1080], ['R2', 490, 1080])] });
  const kept = await design(pressed);
  assert.deepEqual([kept.status, kept.design.history.map(round => [round.stage, round.errors.length])], ['planned', [['circuit', 0], ['layout', 0]]]);
  assert.deepEqual(['C3', 'R2'].map(ref => [kept.designPlan.pcb.placements[ref].x, kept.designPlan.pcb.placements[ref].y]), [[470, 1080], [600, 1080]]);
  // Pairs the model asked for itself are held the same way, each with its reason; one that is not two components of the circuit is refused as written.
  const pairs = fakeModel();
  pairs.enqueue({ wish2pcb_circuit: [board()], wish2pcb_layout: [own([{ refs: ['R1', 'R2'], relation: 'apart', reason: '麦克风和功放' }]), own([{ refs: ['R1', 'X9'], relation: 'apart', reason: 'x' }]), own([{ refs: ['C1', 'U2'], relation: 'near', reason: '去耦' }, { refs: ['C2', 'U2'], relation: 'apart', reason: '' }])] });
  const paired = await design(pairs);
  assert.equal(paired.status, 'planned');
  assert.deepEqual(paired.design.history.map(round => [round.stage, round.errors.length]), [['circuit', 0], ['layout', 1], ['layout', 1], ['layout', 0]]);
  assert.equal(paired.design.history[1].errors[0], 'R1 要远离 R2（麦克风和功放）：现在只相隔 108 mil，至少要隔开 400 mil。');
  assert.equal(paired.design.history[2].errors[0], 'spacing 的每一条要是 {refs:[位号1,位号2], relation:"near" 或 "apart", reason}，refs 是电路中两个不同的位号。');
});

// A symbol made of several sub-parts is placed as its first one only, and a wire meant for another lands on a pin of
// the first. Three EDA attempts of a light sensor board went on finding that out on 2026-12-17: the unused
// comparator's pins were tied to ground, and the sheet came back with every net in a heap. So wires on the other
// sub-parts' pins are refused while the circuit can still be changed, before anything is written.
test('wires on the pins of a sub-part other than the first are refused before anything is written', async () => {
  const esp = LIBRARY.find(device => device.partNumber === 'C41349510');
  // The module's symbol as if it were made of two sub-parts, with two of its I/O pins on the second.
  const halved = { ...esp, symbolPins: esp.symbolPins.map(pin => ({ ...pin, subPart: ['26', '27'].includes(pin.pinNumber) ? 1 : 0 })) };
  const model = fakeModel();
  const eda = fakeEda([halved]);
  const rounds = [];
  const wired = () => { const design = board(); design.components[0].connections.find(connection => connection.pin === '27').net = 'SDA'; return design; };
  model.enqueue({ wish2pcb_circuit: [wired(), board()], wish2pcb_layout: [layout(false)] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, record: round => rounds.push(round) })(REQUIREMENT, { requestText: REQUEST });
  assert.equal(result.status, 'planned');
  assert.deepEqual(result.design.history.map(round => [round.stage, round.errors.length]), [['circuit', 1], ['circuit', 0], ['layout', 0]]);
  assert.equal(rounds[0].errors[0], 'U1: 它的符号有 2 个单元，Agent 只放得下第一个单元，其余单元的引脚（27、26）只能悬空（net 填 null）；现在接了网络：27 接 SDA。两个单元都要用的电路，换成两颗只有一个单元的器件（可用器件里没有就写 need）。');
  // The symbols were read from the library once, when the circuit first stood, and the layout's own checks used the same reading.
  assert.equal(eda.calls.filter(args => eda.scriptOf(args) === 'read-library-geometry.js').length, 1);
});

// A 2.54 mm pin header written to its size is chosen from the library the way a resistor is. Asked for it as a need,
// the model's search terms turned up the user-contributed entries the library lists first: no 6-pin header could be
// had in the open-source batches of 2026-12-17, two wishes got other headers, and a requirement naming 排针 could not
// be met by the one the library has, which it names by its number.
const PZ254 = (supplierPart, pins) => {
  const numbers = Array.from({ length: pins }, (_value, index) => String(index + 1));
  return {
    supplierPart, name: `PZ254V-11-${String(pins).padStart(2, '0')}P`, manufacturerPart: `PZ254V-11-${String(pins).padStart(2, '0')}P`, manufacturer: 'XKB',
    symbolPins: numbers.map(pinNumber => ({ pinNumber })), footprintPads: numbers.map(padNumber => ({ padNumber })),
    attributes: { Pitch: '2.54mm', 'Number of Rows': '单排', 'Number of Pins': `${pins}P`, 'Mounting Type': '直插', 'Current Rating': '3A', 'Pin Structure': `1x${pins}P`, 'JLCPCB Part Class': 'Extended Part' },
  };
};
const headerGeometry = { partNumber: 'C492405', symbolPins: Array.from({ length: 6 }, (_value, index) => ({ pinNumber: String(index + 1), pinName: String(index + 1), side: index < 3 ? 'left' : 'right', x: index < 3 ? -60 : 60, y: (index % 3) * 50 })), footprintPads: Array.from({ length: 6 }, (_value, index) => ({ padNumber: String(index + 1), x: index * 100 - 250, y: 0, width: 40, height: 60 })) };
const withHeader = (connections) => {
  const design = board();
  design.components.push({ ref: 'J1', part: { supplierPart: null, kind: 'pin_header', value: '1x6P', package: '2.54mm', need: null, withoutGround: null }, connections });
  design.bindings.functions.push({ index: 2, refs: ['J1'] });
  return design;
};
const HEADER_WIRES = [{ pin: '1', net: '3V3' }, { pin: '2', net: 'GND' }, { pin: '3', net: 'SDA' }, { pin: '4', net: 'SCL' }, { pin: '5', net: 'ALERT' }, { pin: '6', net: null }];
const HEADER_REQUIREMENT = { ...REQUIREMENT, functions: [...REQUIREMENT.functions, { type: 'pin_header', count: 1, device: '排针' }] };
const headerEda = () => {
  const eda = fakeEda([headerGeometry]);
  const held = { 'PZ254V-11-06P': PZ254('C492405', 6) };
  return { eda, invoke: (executable, args) => {
    if (eda.scriptOf(args) !== 'select-passives.js') return eda.invoke(executable, args);
    eda.calls.push(args);
    const input = JSON.parse(args[args.indexOf('--args') + 1]);
    const value = { readOnly: true, parts: input.parts.map(part => ({ ref: part.ref, candidates: [...(part.candidates ?? []), ...(part.queries ?? [])].filter(name => held[name] || PARTS[name]).map(name => held[name] ?? libraryCandidate(name)) })) };
    return { status: 0, stdout: Buffer.from(JSON.stringify({ ok: true, value, logs: [], durationMs: 1 })) };
  } };
};
const withHeaderPlaced = () => ({ ...layout(false), placements: [...layout(false).placements, { ref: 'J1', x: 1600, y: 400, rotation: 0 }] });

test('a pin header written to its size is chosen from the library, goes on the board as a connector, and answers to the name 排针', async () => {
  const model = fakeModel();
  const { eda, invoke } = headerEda();
  const rounds = [];
  model.enqueue({ wish2pcb_circuit: [withHeader(HEADER_WIRES)], wish2pcb_layout: [withHeaderPlaced()] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke, record: round => rounds.push(round) })(HEADER_REQUIREMENT, { requestText: REQUEST });
  assert.equal(result.status, 'planned');
  // The part the library spells for six positions, with the six connections the model wrote.
  const header = result.designPlan.components.find(component => component.ref === 'J1');
  assert.deepEqual([header.supplierPart, header.connections.map(connection => `${connection.symbolPin}=${connection.net ?? ''}`)], ['C492405', ['1=3V3', '2=GND', '3=SDA', '4=SCL', '5=ALERT', '6=']]);
  assert.deepEqual(result.design.headers, [{ ref: 'J1', pins: 6, supplierPart: 'C492405', name: 'PZ254V-11-06P', partClass: 'extended' }]);
  // Nobody has reviewed the part, so it is said so, like any other part learned at runtime.
  assert.ok(result.design.unaudited.includes('C492405'));
  // The requirement asking for 排针 is met by it, as it is read back from the EDA.
  assert.deepEqual(result.design.requirementChecks.checks.find(check => check.id === 'functions[2]'), { id: 'functions[2]', text: '功能 2：pin_header（排针） × 1', ok: true, evidence: '由 J1 实现' });
  // One circuit round and one layout round: nothing was looked up in the library as a device to learn.
  assert.deepEqual(result.design.history.map(round => [round.stage, round.errors.length]), [['circuit', 0], ['layout', 0]]);
  assert.deepEqual(model.inputs.map(input => input.name), ['wish2pcb_circuit', 'wish2pcb_layout']);
  // Asked for by the name the series spells for six positions, in a call of its own: the resistors and capacitors are another.
  assert.deepEqual(eda.calls.filter(args => eda.scriptOf(args) === 'select-passives.js').map(args => JSON.parse(args[args.indexOf('--args') + 1]).parts.filter(part => part.ref === 'J1').map(part => part.candidates)).filter(parts => parts.length), [[['PZ254V-11-06P']]]);
  // The record keeps what the model wrote, not the part chosen for it.
  assert.deepEqual(rounds[0].output.components.find(component => component.ref === 'J1').part, { supplierPart: null, kind: 'pin_header', value: '1x6P', package: '2.54mm', need: null, withoutGround: null });
  // The rule about ground on a connector holds for it: the same header without ground is refused in the same round.
  const model2 = fakeModel();
  const second = headerEda();
  model2.enqueue({ wish2pcb_circuit: [withHeader(HEADER_WIRES.map(connection => (connection.net === 'GND' ? { pin: '2', net: null } : connection))), withHeader(HEADER_WIRES)], wish2pcb_layout: [withHeaderPlaced()] });
  const grounded = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model2.fetchImpl, invoke: second.invoke })(HEADER_REQUIREMENT, { requestText: REQUEST });
  assert.deepEqual([grounded.status, grounded.design.history.map(round => [round.stage, round.errors.length])], ['planned', [['circuit', 1], ['circuit', 0], ['layout', 0]]]);
  assert.match(grounded.design.history[0].errors[0], /^J1: 连接器上没有 GND。/);
});

test('a pin header the library has nothing for, one written with a pin missing, and one asked for as a need', async () => {
  // Twenty-one positions: the series does not come in that size.
  const model = fakeModel();
  const twentyOne = Array.from({ length: 21 }, (_value, index) => ({ pin: String(index + 1), net: ['3V3', 'GND', 'SDA', 'SCL', 'ALERT'][index % 5] }));
  model.enqueue({ wish2pcb_circuit: [{ ...withHeader(HEADER_WIRES), components: withHeader(HEADER_WIRES).components.map(component => (component.ref === 'J1' ? { ...component, part: { ...component.part, value: '1x21P' }, connections: twentyOne } : component)) }] });
  const absent = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: headerEda().invoke, maxRounds: 1 })(HEADER_REQUIREMENT, { requestText: REQUEST });
  assert.deepEqual([absent.status, absent.errors[0]], ['design_failed', 'J1: 选不到 2.54 mm 单排直插排针 1×21P。器件库里没有找到 2.54 mm 单排直插排针 1×21P（基础库和扩展库都找了）。这个系列在库里实测有 1 到 20 针和 22、24、25、26、30、40 针，请换成其中的一种，针数不够时用两个排针并排；也可以写成 need，让 Agent 到器件库里找别的排针。']);
  // A pin left out is asked for by its number, before anything is chosen.
  const model3 = fakeModel();
  model3.enqueue({ wish2pcb_circuit: [withHeader(HEADER_WIRES.slice(0, 5))] });
  const gapped = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model3.fetchImpl, invoke: headerEda().invoke, maxRounds: 1 })(HEADER_REQUIREMENT, { requestText: REQUEST });
  assert.match(gapped.errors.join('\n'), /J1: 缺少引脚 6 的连接声明。/);
  assert.equal(gapped.errors.join('\n').includes('选不到'), false);
  // Asked for as a need, the way the model says it: sent back to be written to its size, and nothing is looked up.
  const model4 = fakeModel();
  const asked = { ...withHeader([]), components: withHeader([]).components.map(component => (component.ref === 'J1' ? { ...component, part: { supplierPart: null, kind: null, value: null, package: null, need: '2.54mm 间距 6 针直插排针（pin header 1x6P）', withoutGround: null } } : component)) };
  model4.enqueue({ wish2pcb_circuit: [asked, withHeader(HEADER_WIRES)], wish2pcb_layout: [withHeaderPlaced()] });
  const learns = [];
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model4.fetchImpl, invoke: headerEda().invoke, learn: async needs => { learns.push(needs); return []; } })(HEADER_REQUIREMENT, { requestText: REQUEST });
  assert.deepEqual([result.status, learns, result.design.history[0].errors], ['planned', [], ['J1: 2.54 mm 的单排直插排针请按规格写：kind 填 pin_header、value 填 1x6P 这样的规格、package 填 2.54mm，引脚编号是 1 到针数，Agent 会到器件库里按规格选；不要写成 need。']]);
});

// A revision keeps the pin header the last version chose by size. The number the Agent fills in for it is not what the
// model wrote: shown as the previous design in the next round, the model wrote the number back, and that is what the
// record kept. On 2026-12-18 the revision that was to take one LED back was then told that the number was of no
// available device, replaced the header with a socket and declared it, and the board was delivered that way.
test('a pin header stays written to its size in what the model is shown next, and a revision keeps the one the last version chose', async () => {
  const rounds = [];
  const model = fakeModel();
  model.enqueue({ wish2pcb_circuit: [withHeader(HEADER_WIRES.map(connection => (connection.net === 'GND' ? { pin: '2', net: null } : connection))), withHeader(HEADER_WIRES)], wish2pcb_layout: [withHeaderPlaced()] });
  const first = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: headerEda().invoke, record: round => rounds.push(round) })(HEADER_REQUIREMENT, { requestText: REQUEST });
  assert.equal(first.status, 'planned');
  const SIZE = { supplierPart: null, kind: 'pin_header', value: '1x6P', package: '2.54mm', need: null, withoutGround: null };
  // Round two is shown the size it wrote, not C492405, so the record keeps the size.
  assert.deepEqual(model.inputs[1].context.previous.components.find(component => component.ref === 'J1').part, SIZE);
  assert.deepEqual(rounds.filter(round => round.stage === 'circuit' && !round.errors.length).at(-1).output.components.find(component => component.ref === 'J1').part, SIZE);
  assert.equal(first.designPlan.components.find(component => component.ref === 'J1').supplierPart, 'C492405');

  const delivered = deliveredDesign({ status: 'manufacturing_exported', requirements: HEADER_REQUIREMENT, execution: { project: { uuid: 'p1', friendlyName: 'wish2pcb design mxh000000', schematicUuid: 's1', schematicName: 'SCH', pageName: 'P1' }, pcb: { pcbUuid: 'pcb1', boardName: 'BOARD' }, design: first.design, designPlan: first.designPlan } }, rounds, REQUEST);
  assert.deepEqual(delivered.headers, [{ ref: 'J1', pins: 6, supplierPart: 'C492405', name: 'PZ254V-11-06P', partClass: 'extended' }]);
  const pullUp = previous => {
    const circuit = structuredClone(previous);
    circuit.components.push(passive('R3', 'resistor', '4.7kΩ', '3V3', 'ALERT'));
    circuit.changes = { refs: ['R3'], nets: ['3V3', 'ALERT'] };
    return circuit;
  };
  const reviseFrom = async (base, eda) => {
    const model = fakeModel();
    model.enqueue({ wish2pcb_circuit: [pullUp(base.circuit)], wish2pcb_layout: [{ ...withHeaderPlaced(), placements: [...withHeaderPlaced().placements, { ref: 'R3', x: 300, y: 1300, rotation: 0 }] }] });
    return createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke })(HEADER_REQUIREMENT, { requestText: REVISION_TEXT, revision: { text: REVISION_TEXT, design: base, previousLines: ['功能 0：mcu_esp32c3（ESP32-C3） × 1'] } });
  };
  // The record of a run that is current: the header is written to its size and is chosen again.
  const again = headerEda();
  const kept = await reviseFrom(delivered, again);
  assert.equal(kept.status, 'planned');
  assert.equal(kept.designPlan.components.find(component => component.ref === 'J1').supplierPart, 'C492405');
  // The record of a run that went to the EDA again with its circuit, where the model was shown the number: the part
  // is known from what the record says was chosen, and nothing is asked of the library for it.
  const byNumber = { ...delivered, circuit: { ...delivered.circuit, components: delivered.circuit.components.map(component => (component.ref === 'J1' ? { ...component, part: { ...SIZE, supplierPart: 'C492405', kind: null, value: null, package: null } } : component)) } };
  const keptToo = headerEda();
  const numbered = await reviseFrom(byNumber, keptToo);
  assert.deepEqual([numbered.status, numbered.errors], ['planned', undefined]);
  assert.deepEqual(numbered.design.history.map(round => [round.stage, round.errors.length]), [['circuit', 0], ['layout', 0]]);
  for (const result of [kept, numbered]) {
    assert.deepEqual(result.design.changePlan.components, { added: ['R3'], removed: [], replaced: [], rewired: [], unchanged: ['C1', 'C2', 'C3', 'J1', 'R1', 'R2', 'U1', 'U2'] });
    assert.deepEqual(result.design.headers, delivered.headers);
    assert.equal(result.designPlan.components.find(component => component.ref === 'J1').supplierPart, 'C492405');
  }
  assert.deepEqual(keptToo.eda.calls.filter(args => keptToo.eda.scriptOf(args) === 'select-passives.js').map(args => JSON.parse(args[args.indexOf('--args') + 1]).parts.filter(part => part.ref === 'J1')).filter(parts => parts.length), []);
  // A revision that leaves the header out does not say it is on the board.
  const later = fakeModel();
  const without = { ...pullUp(delivered.circuit), components: pullUp(delivered.circuit).components.filter(component => component.ref !== 'J1'), bindings: { ...pullUp(delivered.circuit).bindings, functions: pullUp(delivered.circuit).bindings.functions.filter(binding => !binding.refs.includes('J1')) } };
  without.changes = { refs: ['J1', 'R3'], nets: ['SDA', 'SCL', 'ALERT', '3V3', 'GND'] };
  later.enqueue({ wish2pcb_circuit: [without], wish2pcb_layout: [layoutWithR3()] });
  const removed = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: later.fetchImpl, invoke: headerEda().invoke })(REQUIREMENT, { requestText: '去掉排针', revision: { text: '去掉排针', design: { ...delivered, requirements: REQUIREMENT }, previousLines: [] } });
  assert.deepEqual(removed.status === 'planned' ? removed.design.headers : removed.status, []);
});

// The library answered a part of a batch without its footprint, once in 186 recorded runs (2026-12-18: a 100 nF
// capacitor of a thermometer board), and the layout was refused five rounds long over a part the model could do
// nothing about. The part is asked for again; what still has none is said as it is.
test('a part the library answered without its footprint is asked for again before the model is told anything', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  let silent = true;
  const invoke = (executable, args) => {
    const answer = eda.invoke(executable, args);
    if (eda.scriptOf(args) !== 'read-library-geometry.js' || !silent) return answer;
    silent = false;
    // The first reading leaves the 100 nF capacitors (C2 and C3 share the part) without their pads.
    const value = JSON.parse(answer.stdout.toString());
    for (const device of value.value.devices) if (device.partNumber === 'C14663') device.footprintPads = null;
    return { ...answer, stdout: Buffer.from(JSON.stringify(value)) };
  };
  model.enqueue({ wish2pcb_circuit: [board()], wish2pcb_layout: [layout(false)] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke })(REQUIREMENT, { requestText: REQUEST });
  assert.deepEqual([result.status, result.design.history.map(round => [round.stage, round.errors.length])], ['planned', [['circuit', 0], ['layout', 0]]]);
  // Asked for every part at once, then for the one part that came back without pads, and for nothing more.
  const readings = eda.calls.filter(args => eda.scriptOf(args) === 'read-library-geometry.js').map(args => JSON.parse(args[args.indexOf('--args') + 1]).partNumbers);
  assert.deepEqual([readings.length, readings[0].includes('C14663'), readings[0].length > 1, readings[1]], [2, true, true, ['C14663']]);
  // What never answers is said as it is, and is not laid out blind.
  const model2 = fakeModel();
  const blind = (executable, args) => {
    const answer = eda.invoke(executable, args);
    if (eda.scriptOf(args) !== 'read-library-geometry.js') return answer;
    const value = JSON.parse(answer.stdout.toString());
    for (const device of value.value.devices) if (device.partNumber === 'C14663') device.footprintPads = null;
    return { ...answer, stdout: Buffer.from(JSON.stringify(value)) };
  };
  model2.enqueue({ wish2pcb_circuit: [board()], wish2pcb_layout: [layout(false), layout(false), layout(false), layout(false), layout(false)] });
  const stuck = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model2.fetchImpl, invoke: blind, maxRounds: 2 })(REQUIREMENT, { requestText: REQUEST });
  assert.deepEqual([stuck.status, stuck.stage, stuck.errors], ['design_failed', 'layout', ['C2: 器件库里读不到 C14663 的封装数据（已重读），Agent 没法核对这只器件的摆放。', 'C3: 器件库里读不到 C14663 的封装数据（已重读），Agent 没法核对这只器件的摆放。']]);
});

// A named device the Agent could not get and asked about: when the user agrees to another, the requirement lets go of
// the name after one pointed question. Twice in two days the parser kept the name, and each run was lost after the
// user had already agreed (2026-12-12, 2026-12-14).
test('a named device the user agreed to replace is let go of the requirement after one pointed question', async () => {
  const named = { ...REQUIREMENT, functions: [{ type: 'boost_converter', count: 1, device: 'XL6009' }, REQUIREMENT.functions[1]] };
  const question = 'XL6009 在器件库里没有数据手册，Agent 学不了它。能否换成 MT3608？';
  const run = async (dialogue, verdicts) => {
    const model = fakeModel();
    const rounds = [];
    model.enqueue({ device_replacement: verdicts, wish2pcb_circuit: [board()], wish2pcb_layout: [layout(false)] });
    const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: fakeEda().invoke, maxRounds: 1, record: round => rounds.push(round) })(named, { requestText: REQUEST, dialogue });
    // What the designer was shown as the requirement to meet.
    const shown = model.inputs.find(input => input.name === 'wish2pcb_circuit').context.requirement;
    return { result, model, shown, rounds };
  };
  const agreed = await run([{ questions: [question], answer: '可以换，能升压就行，你帮我选。' }], [{ agreed: true, device: null }]);
  assert.deepEqual([agreed.result.status, agreed.shown.functions[0].device, agreed.shown.lines[0]], ['planned', null, '功能 0：boost_converter × 1']);
  // The run reports the requirement it designed for, so that the EDA's readback is held to the same one, and its record says why the name was let go.
  assert.deepEqual([agreed.result.requirement.functions[0].device, agreed.result.requirement !== named], [null, true]);
  assert.deepEqual(agreed.rounds.filter(round => round.stage === 'named_device').map(round => [round.device, round.letGo, round.verdict]), [['XL6009', true, { agreed: true, device: null }]]);
  // What the user is said to have agreed to counts as a name only when it is a short one unlike the device: a
  // description is no name to bind a part to, and the same name back is no agreement.
  const described = await run([{ questions: [question], answer: '听你的。' }], [{ agreed: true, device: '3P 排针（5V、DIN、GND，外接 XL6009 灯带）' }]);
  assert.deepEqual([described.shown.functions[0].device, described.rounds.filter(round => round.stage === 'named_device').map(round => round.letGo)], [null, [true]]);
  const itself = await run([{ questions: [question], answer: '听你的。' }], [{ agreed: true, device: 'XL6009' }]);
  assert.deepEqual([itself.shown.functions[0].device, itself.rounds.filter(round => round.stage === 'named_device').map(round => round.letGo)], ['XL6009', [false]]);
  // A name the user is said to have chosen is kept as the name to meet.
  const chosen = await run([{ questions: [question], answer: '听你的。' }], [{ agreed: true, device: 'MT3608' }]);
  assert.deepEqual([chosen.shown.functions[0].device, chosen.result.status], ['MT3608', 'design_failed']);
  // The pointed question carries the Agent's question and the user's answer, and nothing else of the run.
  assert.deepEqual(agreed.model.inputs.find(input => input.name === 'device_replacement').context, { device: 'XL6009', question, answer: '可以换，能升压就行，你帮我选。' });
  // A refusal keeps the name, and the board designed around another device is refused for it.
  const refused = await run([{ questions: [question], answer: '不行，我就要 XL6009。' }], [{ agreed: false, device: null }]);
  assert.deepEqual([refused.result.status, refused.shown.functions[0].device], ['design_failed', 'XL6009']);
  assert.match(refused.result.errors.join('\n'), /只有 0 个绑定器件的名称与“XL6009”相符，需要 1 个/);
  // Where the Agent never asked about the device, nobody is asked again.
  const unasked = await run([{ questions: ['输出电压是多少？'], answer: '12 V' }], []);
  assert.deepEqual([unasked.model.inputs.some(input => input.name === 'device_replacement'), unasked.shown.functions[0].device], [false, 'XL6009']);
});

test('a circuit whose symbols do not fit on one sheet is refused before anything is written', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const crowded = board();
  // Pull-downs on a net the module and the sensor share are next to nobody in particular, so they take any room.
  for (let index = 8; index < 70; index += 1) crowded.components.push(passive(`R${index}`, 'resistor', '4.7kΩ', 'SDA', 'GND'));
  const grid = { outline: { left: 0, right: 8000, bottom: 0, top: 8000 }, keepouts: [], placements: crowded.components.map((component, index) => ({ ref: component.ref, x: 300 + (index % 12) * 600, y: 300 + Math.floor(index / 12) * 600, rotation: 0 })) };
  grid.keepouts = [{ name: 'antenna', left: 0, right: 8000, bottom: 7220, top: 8000 }];
  // The module goes to a far corner, each capacitor next to what it decouples.
  for (const [ref, x, y] of [['U1', 300, 7000], ['C1', 1200, 300], ['C2', 700, 7000], ['C3', 700, 6800]]) Object.assign(grid.placements.find(item => item.ref === ref), { x, y });
  model.enqueue({ wish2pcb_circuit: [crowded], wish2pcb_layout: [grid] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke })(REQUIREMENT, { requestText: REQUEST });
  assert.equal(result.status, 'design_failed');
  assert.equal(result.stage, 'schematic');
  assert.match(result.errors.join('\n'), /放不进一张图纸/);
  // Nothing reached an EDA write: the designer only reads the library.
  assert.ok(eda.calls.every(args => ['read-library-geometry.js', 'select-passives.js'].includes(eda.scriptOf(args))));
});

// The eighth real run of B-prime, on the Agent as it then stood, never reached the EDA. Its circuit was sound
// (a module, a Type-C socket, an LDO, the sensor and 14 two-terminal parts), but the Agent's own packing wanted
// a fourth row of symbols and the sheet has room for three when every row is given lead wires above and below it.
const TYPE_C_SIDES = [-60, -30, -20, -10, 0, 10, 20, 30, 50];
const TYPE_C_PINS = [
  ...TYPE_C_SIDES.map((y, index) => ({ pinNumber: `L${index}`, pinName: `L${index}`, side: 'left', x: -60, y })),
  ...TYPE_C_SIDES.map((y, index) => ({ pinNumber: `R${index}`, pinName: `R${index}`, side: 'right', x: 60, y })),
  ...[-10, 10].map(x => ({ pinNumber: `T${x}`, pinName: 'EH', side: 'top', x, y: 90 })),
  ...[-10, 10].map(x => ({ pinNumber: `B${x}`, pinName: 'EH', side: 'bottom', x, y: -90 })),
];
const TYPE_C_PADS = Array.from({ length: 20 }, (_, index) => ({ padNumber: `P${index}`, x: Math.round(-150 + index * (300 / 19)), y: index % 2 ? 75 : -75, width: 34, height: 70 }));
const fullBoard = () => {
  const circuit = board();
  circuit.power = [{ net: 'VBUS', voltageV: 5 }, ...circuit.power];
  circuit.nets = [...circuit.nets, 'VBUS', 'CC1', 'CC2', 'EN', 'GPIO8', 'GPIO9'];
  // The module's enable pin gets its own RC, and two strap pins their pull-ups, as the datasheet asks.
  circuit.components[0].connections = ESP.pins.map(pin => ({ pin: pin.number, net: pin.name === 'GND' ? 'GND' : pin.name === '3V3' ? '3V3' : ['EN', 'GPIO8', 'GPIO9'].includes(pin.name) ? pin.name : pin.name === 'GPIO0' ? 'ALERT' : pin.name === 'GPIO1' ? 'SDA' : pin.name === 'GPIO3' ? 'SCL' : null }));
  circuit.components.push(
    { ref: 'J1', part: { supplierPart: 'C55111723', kind: null, value: null, package: null, need: null }, connections: [
      { pin: 'L0', net: 'GND' }, { pin: 'L1', net: 'VBUS' }, { pin: 'L2', net: 'CC1' }, { pin: 'R0', net: 'GND' }, { pin: 'R1', net: 'VBUS' }, { pin: 'R2', net: 'CC2' },
      ...TYPE_C_PINS.filter(pin => !['L0', 'L1', 'L2', 'R0', 'R1', 'R2'].includes(pin.pinNumber)).map(pin => ({ pin: pin.pinNumber, net: pin.pinName === 'EH' ? 'GND' : null })),
    ] },
    { ref: 'U3', part: { supplierPart: 'C404027', kind: null, value: null, package: null, need: null }, connections: [{ pin: '1', net: 'VBUS' }, { pin: '2', net: 'GND' }, { pin: '3', net: 'VBUS' }, { pin: '4', net: null }, { pin: '5', net: '3V3' }] },
    passive('R3', 'resistor', '4.7kΩ', '3V3', 'SDA'), passive('R4', 'resistor', '4.7kΩ', '3V3', 'SCL'), passive('R5', 'resistor', '4.7kΩ', '3V3', 'GPIO8'), passive('R6', 'resistor', '4.7kΩ', '3V3', 'GPIO9'),
    passive('R7', 'resistor', '4.7kΩ', '3V3', 'EN'), passive('C4', 'capacitor', '1uF', 'EN', 'GND'),
  );
  // Two-terminal parts as the fake library knows them: 4.7 kOhm, 100 nF and 10 uF.
  circuit.components.find(component => component.ref === 'C4').part.value = '100nF';
  circuit.components.push(passive('C5', 'capacitor', '100nF', '3V3', 'GND'), passive('C6', 'capacitor', '10uF', 'VBUS', 'GND'), passive('C7', 'capacitor', '100nF', 'VBUS', 'GND'));
  // R1 and R2 are the I2C pull-ups of board(); R3 and R4 take their place so that R1 and R2 can be the CC resistors.
  for (const [ref, net] of [['R1', 'CC1'], ['R2', 'CC2']]) circuit.components.find(component => component.ref === ref).connections = [{ pin: '1', net }, { pin: '2', net: 'GND' }];
  return circuit;
};
const fullLayout = () => ({ outline: { left: 0, right: 2000, bottom: 0, top: 1400 }, keepouts: [{ name: 'antenna', left: 740, right: 1260, bottom: 914, top: 1400 }], placements: [
  { ref: 'U1', x: 1000, y: 700, rotation: 0 }, { ref: 'U2', x: 300, y: 400, rotation: 0 }, { ref: 'J1', x: 1500, y: 900, rotation: 0 }, { ref: 'U3', x: 1600, y: 400, rotation: 0 },
  { ref: 'R1', x: 300, y: 1000, rotation: 0 }, { ref: 'R2', x: 500, y: 1000, rotation: 0 }, { ref: 'C1', x: 300, y: 250, rotation: 0 }, { ref: 'C2', x: 600, y: 1150, rotation: 0 }, { ref: 'C3', x: 800, y: 400, rotation: 0 },
  // The enable and strap parts and the output capacitor of the LDO: each next to the one device they reach.
  { ref: 'C4', x: 1350, y: 450, rotation: 0 }, { ref: 'R7', x: 1350, y: 650, rotation: 0 }, { ref: 'R5', x: 1350, y: 740, rotation: 0 }, { ref: 'R6', x: 1350, y: 1050, rotation: 0 },
  { ref: 'C5', x: 1500, y: 600, rotation: 0 }, { ref: 'C6', x: 1650, y: 600, rotation: 0 }, { ref: 'C7', x: 1800, y: 600, rotation: 0 },
  ...['R3', 'R4'].map((ref, index) => ({ ref, x: 1500 + index * 150, y: 1200, rotation: 0 })),
] });

test('eighteen symbols fit on one sheet: a row of two-terminal parts is only as tall as the parts in it', async () => {
  const model = fakeModel();
  const eda = fakeEda([{ partNumber: 'C55111723', symbolPins: TYPE_C_PINS, footprintPads: TYPE_C_PADS }]);
  const typeC = { supplierPart: 'C55111723', title: 'Type-C 16P', manufacturerPart: 'TYPE-C-TEST', crossCheck: { status: 'match' }, knowledge: { category: 'connector', supplyV: null, pins: TYPE_C_PINS.map(pin => ({ number: pin.pinNumber, name: pin.pinName, kind: pin.pinName === 'EH' ? 'ground' : 'io' })), facts: [] } };
  model.enqueue({ wish2pcb_circuit: [fullBoard()], wish2pcb_layout: [fullLayout()] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, learnedDevices: () => [typeC] })(REQUIREMENT, { requestText: REQUEST });

  assert.equal(result.status, 'planned');
  assert.equal(validateDesignIr(result.designPlan).status, 'ready');
  const drawn = Object.fromEntries(result.designPlan.components.map(component => [component.ref, component.placement]));
  assert.equal(Object.keys(drawn).length, 18);
  // Five rows here, four with the real library's narrower two-terminal symbols: the two tall symbols share the
  // lowest one, and the Type-C socket keeps room for its shell pins above and below. The old packing stopped at
  // "four rows, up to 900 mil, the sheet ends near 770".
  assert.deepEqual([...new Set(Object.values(drawn).map(placement => placement.y))].sort((a, b) => a - b), [200, 390, 470, 550, 630]);
  assert.equal(drawn.J1.y, drawn.U1.y);
  // No symbol's body leaves the measured sheet, pin ends and lead wires included.
  for (const [ref, { y }] of Object.entries(drawn)) assert.ok(y + (ref === 'J1' ? 120 : ref === 'U1' ? 130 : 20) <= 770 && y - (ref === 'J1' ? 120 : ref === 'U1' ? 130 : 20) >= 40, `${ref} at ${JSON.stringify(drawn[ref])}`);
});

// The ninth real run of B-prime wrote its first wires and stopped: the model had named a net nRESET, the editor
// keeps net names in upper case, and the Agent compared what came back with what the model had written.
test('a design says its net names the way the editor keeps them, and names that differ only in case are one net', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const mixed = board();
  mixed.nets.push('nRESET');
  mixed.components[1].connections.find(connection => connection.pin === '6').net = 'nRESET';
  mixed.components.push(passive('R3', 'resistor', '4.7kΩ', 'nRESET', '3V3'));
  model.enqueue({ wish2pcb_circuit: [mixed], wish2pcb_layout: [{ ...layout(false), placements: [...layout(false).placements, { ref: 'R3', x: 300, y: 560, rotation: 0 }] }] });
  const rounds = [];
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, record: round => rounds.push(round) })(REQUIREMENT, { requestText: REQUEST });

  assert.equal(result.status, 'planned');
  assert.deepEqual([result.designPlan.nets.map(net => net.name).filter(name => /reset/i.test(name)), result.designPlan.components.find(component => component.ref === 'R3').connections[0].net], [['NRESET'], 'NRESET']);
  // The record keeps the model's own spelling.
  assert.ok(rounds[0].output.nets.includes('nRESET'));
  assert.equal(rounds[0].output.components[1].connections.find(connection => connection.pin === '6').net, 'nRESET');

  // Two names that were different only to the model are one net in the editor: it is told, not left guessing.
  const colliding = board();
  colliding.nets.push('sda');
  colliding.components.push(passive('R3', 'resistor', '4.7kΩ', 'sda', 'GND'));
  model.enqueue({ wish2pcb_circuit: [colliding] });
  const failed = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, maxRounds: 1 })(REQUIREMENT, { requestText: REQUEST });
  assert.equal(failed.status, 'design_failed');
  assert.match(failed.errors.join('\n'), /网络 SDA、sda 只差大小写，编辑器把它们当成同一个网络；请换成不同的名字。/);
});

// The fourth real run failed here: the model copied a series spelling that used to be listed in the prompt into
// the package field, and five rounds of "not found" never told it what to write instead.
test('a passive whose package comes with its dielectric is still selected, and a package that is not a size is refused with what to write', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const written = board();
  const partOf = ref => written.components.find(component => component.ref === ref).part;
  partOf('C1').package = '0603|X5R 10V';
  partOf('C2').package = '0603 X7R';
  partOf('C3').package = 'C0603';
  model.enqueue({ wish2pcb_circuit: [written], wish2pcb_layout: [layout(false)] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke })(REQUIREMENT, { requestText: REQUEST });
  assert.equal(result.status, 'planned');
  const byRef = Object.fromEntries(result.designPlan.components.map(component => [component.ref, component.supplierPart]));
  assert.deepEqual([byRef.C1, byRef.C2, byRef.C3], ['C19702', 'C14663', 'C14663']);
  assert.equal(model.inputs[0].context.passives.includes('|'), false); // the Agent's series spellings stay its own
  assert.match(model.inputs[0].context.passives, /电容的 package 填 0402、0603、0805、1206、1210/);

  const bad = board();
  bad.components.find(component => component.ref === 'C1').part.package = 'X5R';
  model.enqueue({ wish2pcb_circuit: [bad] });
  const failed = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, maxRounds: 1 })(REQUIREMENT, { requestText: REQUEST });
  assert.equal(failed.status, 'design_failed');
  assert.match(failed.errors.join('\n'), /C1: 无法识别的封装“X5R”；package 只填封装尺寸，如 0402 或 0603 或 0805 或 1206/);
});

test('a PCB failure keeps the circuit: the layout is redone with the EDA errors and no passive is looked up again', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  model.enqueue({ wish2pcb_layout: [layout(false)] });
  const chosen = { R1: '0603WAF4701T5E', R2: '0603WAF4701T5E', C1: 'CL10A106KP8NNNC', C2: 'CC0603KRX7R9BB104', C3: 'CC0603KRX7R9BB104' };
  const previous = { circuit: board(), layout: layout(true), requirementChecks: { ok: true, checks: [] },
    passives: Object.entries(chosen).map(([ref, name]) => ({ ref, kind: ref[0] === 'R' ? 'resistor' : 'capacitor', package: '0603', supplierPart: PARTS[name].supplierPart, name })) };
  const design = createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke });

  const result = await design(REQUIREMENT, { requestText: REQUEST, previous, feedback: { stage: 'layout', errors: ['PCB DRC 间距不足：R1.1 与 R2.2 只相隔 4 mil，规则要求 6 mil'] } });

  assert.equal(result.status, 'planned');
  assert.deepEqual(model.inputs.map(input => input.name), ['wish2pcb_layout']);
  assert.match(model.inputs[0].context.feedback.join('\n'), /R1\.1 与 R2\.2/);
  assert.equal(model.inputs[0].context.previous.placements[2].x, 500);
  assert.equal(eda.calls.some(args => eda.scriptOf(args) === 'select-passives.js'), false);
  assert.equal(result.designPlan.components.find(component => component.ref === 'C1').supplierPart, 'C19702');
});

// The Agent never asks for a datasheet: one the user gives is used, one is never asked for. On 2026-12-17 the model
// asked for a link all the same, taking after the onboarder's own question, which it had been shown as the reason a
// controller could not be learned, and the user was asked for one. Such a question is handed back; one about
// replacing the device is put to the user.
test('a question that asks the user for a datasheet is handed back, and is not put to the user', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const asking = () => ({ ...board(), summary: '', components: [], bindings: { functions: [], connections: [] }, questions: ['STC8G1K08 的数据手册文件太大，系统自动下载不了。您可以提供一个可直接下载的 STC8G1K08 数据手册 PDF 链接或本地路径吗？'] });
  const replacing = () => ({ ...asking(), questions: ['STC8G1K08 学不了，可以换成 CH552G 吗？'] });
  model.enqueue({ wish2pcb_circuit: [asking(), replacing()] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke })(REQUIREMENT, { requestText: REQUEST });
  assert.deepEqual([result.status, result.questions], ['needs_clarification', ['STC8G1K08 学不了，可以换成 CH552G 吗？']]);
  assert.match(result.history[0].errors[0], /^这些问题在向用户要数据手册。Agent 不向用户要数据手册，用户自己给了才用：去掉这类问题。/);
  // A question that only mentions the datasheet is a question still.
  assert.equal(ASKING_FOR_DATASHEET.test('数据手册要求电池带 NTC，你想用带保护板的电池吗？'), false);
  assert.equal(ASKING_FOR_DATASHEET.test('能把 XL6009 的手册发给我吗？'), true);
});

// A question put to a user is about what only the user can decide, in a user's words. Held to wiring nobody had asked
// for, the designer of a key-and-LED board (2026-12-18) asked whether pin names had to match "按字面", and listed which
// names did not. Such a question is handed back.
test('a question that speaks of the Agent\'s own workings is handed back, and is not put to the user', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const talking = () => ({ ...board(), summary: '', components: [], bindings: { functions: [], connections: [] }, questions: ['需求要求引脚名按字面写成 GPIO，而 STC8G1K08 的引脚名是 P3.0～P3.3。是否接受用 P3.2 接按键，当作需求的 GPIO 使用？'] });
  const deciding = () => ({ ...talking(), questions: ['这块板用 5 V 还是 3.3 V 供电？'] });
  model.enqueue({ wish2pcb_circuit: [talking(), deciding()] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke })(REQUIREMENT, { requestText: REQUEST });
  assert.deepEqual([result.status, result.questions], ['needs_clarification', ['这块板用 5 V 还是 3.3 V 供电？']]);
  assert.match(result.history[0].errors[0], /^这些问题在说 Agent 内部的事（校验器、绑定、按字面匹配、JSON）。提问只用用户看得懂的话，只问用户才能定的事：某个引脚接到哪里由你自己决定，不要问用户；需求没有要求的接法不用去满足。$/);
});

test('a question from the model goes to the user before anything is designed or written', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  model.enqueue({ wish2pcb_circuit: [{ ...board(), summary: '', components: [], bindings: { functions: [], connections: [] }, questions: ['这块板要输出多少伏？', 'x'.repeat(1000)] }] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke })(REQUIREMENT, { requestText: REQUEST });
  assert.equal(result.status, 'needs_clarification');
  assert.deepEqual(result.questions, ['这块板要输出多少伏？', 'x'.repeat(300)]);
  assert.equal(eda.calls.length, 0);
  // "宽电压输入" names a range and no top. The top decides what the input capacitors and the freewheel diode must
  // take, so it is asked for like an output voltage: a real run assumed 12 V and then claimed a range up to 55 V
  // for a board whose input capacitors were rated 25 V.
  assert.match(model.inputs[0].instructions, /需求说输入是宽电压或者一个电压范围，却没有说最高到多少时，也必须问用户最高输入电压是多少/);
  // The design summary is what the user reads. A real run of a Chinese wish wrote it in English.
  assert.match(model.inputs[0].instructions, /summary：设计说明，用中文写/);
});

test('a design that never passes is reported as such, and nothing is looked up while the circuit itself is wrong', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const stillWrong = board();
  stillWrong.components[0].connections.pop();
  model.enqueue({ wish2pcb_circuit: [stillWrong, stillWrong, stillWrong] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, maxRounds: 3 })(REQUIREMENT, { requestText: REQUEST });
  assert.equal(result.status, 'design_failed');
  assert.equal(result.stage, 'circuit');
  assert.equal(result.history.length, 3);
  assert.match(result.errors.join('\n'), /U1: 缺少引脚 \d+/);
  assert.equal(eda.calls.length, 0);
});

// ---- Devices the catalog does not have ------------------------------------------------------------------------------
// The model describes the device it needs, the Agent looks for it and learns it, and the model finishes the circuit
// with the real pins. The lookup and the learned entries are fakes: what is pinned here is the flow around them.
const SWITCH_NEED = '5 V 电子负载开关，SOT-23-5';
const LEARNED_ENTRY = {
  supplierPart: 'C382319', title: '5 V 负载开关', manufacturerPart: 'APT3205', crossCheck: { status: 'match' },
  knowledge: { supplyV: { min: 2.5, max: 5.5 }, pins: [{ number: '1', name: 'IN', kind: 'power' }, { number: '2', name: 'GND', kind: 'ground' }, { number: '3', name: 'EN', kind: 'input' }, { number: '4', name: 'OUT', kind: 'output' }], facts: [] },
};
const SWITCH_CANDIDATES = [{ supplierPart: 'C382319', title: 'APT3205' }, { supplierPart: 'C777777', title: 'another switch' }];
const describedSwitch = () => ({ ref: 'U3', part: { supplierPart: null, kind: null, value: null, package: null, need: SWITCH_NEED }, connections: [] });
const wiredSwitch = () => ({ ref: 'U3', part: { supplierPart: 'C382319', kind: null, value: null, package: null, need: null }, connections: [
  { pin: '1', net: '5V' }, { pin: '2', net: 'GND' }, { pin: '3', net: '5V' }, { pin: '4', net: '5V' },
] });
const withSwitch = loadSwitch => {
  const circuit = board();
  circuit.nets.push('5V');
  circuit.power.push({ net: '5V', voltageV: 5 });
  circuit.components.push(loadSwitch, passive('C4', 'capacitor', '100nF', '5V', 'GND'));
  return circuit;
};
const switchLayout = () => ({ ...layout(false), placements: [...layout(false).placements, { ref: 'U3', x: 1500, y: 400, rotation: 0 }, { ref: 'C4', x: 1350, y: 400, rotation: 0 }] });

test('a device the catalog lacks is looked for and learned, and the model finishes the circuit with its real pins', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const asked = [];
  const entries = [];
  model.enqueue({ wish2pcb_circuit: [withSwitch(describedSwitch()), withSwitch(wiredSwitch())], wish2pcb_layout: [switchLayout()] });
  const rounds = [];
  const design = createDesigner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, record: round => rounds.push(round),
    learnedDevices: () => entries,
    learn: async needs => {
      asked.push(needs);
      entries.push(LEARNED_ENTRY);
      // The entry path points where nothing is stored: these fakes must not touch the Agent's real learned devices.
      return needs.map(need => ({ need, queries: ['负载开关 SOT-23-5'], candidates: SWITCH_CANDIDATES, choice: SWITCH_CANDIDATES[0], onboarding: { status: 'learned', crossCheck: { status: 'match' }, entryPath: 'never-written/C382319.json' }, status: 'learned', reason: null }));
    },
  });

  const result = await design(REQUIREMENT, { requestText: REQUEST });

  assert.equal(result.status, 'planned');
  // One lookup for the whole run, and only for what the catalog lacked.
  assert.deepEqual(asked, [[SWITCH_NEED]]);
  assert.deepEqual(result.design.history.map(round => [round.stage, round.attempt]), [['circuit', 1], ['circuit', 2], ['layout', 1]]);
  // The first round came back with the learned device's real pins, which the model had not known to connect.
  assert.match(result.design.history[0].errors.join('\n'), /U3: 缺少引脚 1（IN）的连接声明/);
  assert.equal(model.inputs[0].context.catalog.some(device => device.supplierPart === 'C382319'), false);
  assert.deepEqual(model.inputs[1].context.catalog.find(device => device.supplierPart === 'C382319').pins.map(pin => pin.name), ['IN', 'GND', 'EN', 'OUT']);
  assert.equal(model.inputs[1].context.previous.components.find(component => component.ref === 'U3').part.supplierPart, 'C382319');
  // The record keeps what the model wrote; the learned device is marked as not reviewed by anyone yet.
  assert.equal(rounds.find(round => round.stage === 'circuit').output.components.find(component => component.ref === 'U3').part.supplierPart, null);
  assert.deepEqual([rounds.find(round => round.stage === 'device_learning').outcomes[0].status, result.design.learned.length, result.design.learned[0].status], ['learned', 1, 'learned']);
  assert.deepEqual(result.design.unaudited, ['C382319']);
  assert.equal(result.designPlan.components.find(component => component.ref === 'U3').supplierPart, 'C382319');
  assert.equal(validateDesignIr(result.designPlan).status, 'ready');
});

// A user who brings a datasheet of their own accord (with the request, or in an answer) has it used for the devices
// the Agent has to learn. Users are never asked for one; what does not point at a PDF that is there is not taken.
test('a datasheet the user gives with the request or in an answer is handed to the lookup, and the circuit model is told', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-datasheet-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const uploaded = path.join(directory, 'switch datasheet.pdf').replaceAll(path.sep, '/');
  fs.writeFileSync(uploaded, '%PDF-1.4');
  const linked = 'https://docs.example.test/a/switch-datasheet.pdf';
  const looked = [];
  const model = fakeModel();
  model.enqueue({ wish2pcb_circuit: [withSwitch(describedSwitch()), withSwitch(wiredSwitch())], wish2pcb_layout: [switchLayout()] });
  const result = await createDesigner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: fakeEda().invoke, learnedDevices: () => [LEARNED_ENTRY],
    learn: async (needs, options) => {
      looked.push([needs, options]);
      return needs.map(need => ({ need, queries: ['…'], candidates: [], choice: SWITCH_CANDIDATES[0], onboarding: { status: 'learned', crossCheck: { status: 'match' }, entryPath: 'never-written/C382319.json' }, status: 'learned', reason: null }));
    },
  })(REQUIREMENT, { requestText: `5 V 负载开关板。手册在 ${uploaded}，还有一个在 ${linked}；下面两个不算：C:/nowhere/x.pdf、https://docs.example.test/a/page.html`, dialogue: [{ questions: ['能换个开关吗？'], answer: `不行，手册在这里 ${linked}。` }] });
  assert.equal(result.status, 'planned');
  // Each datasheet once, in the order written; the circuit model knows the user brought them.
  assert.deepEqual(looked[0][1], { datasheets: [uploaded, linked] });
  assert.deepEqual([model.inputs[0].context.datasheets, /用户随需求给了数据手册（见 input\.datasheets）/.test(model.inputs[0].instructions)], [[uploaded, linked], true]);
  // Without a datasheet from the user the lookup is asked as it always was, and nothing is said about one.
  const plain = fakeModel();
  plain.enqueue({ wish2pcb_circuit: [withSwitch(describedSwitch()), withSwitch(wiredSwitch())], wish2pcb_layout: [switchLayout()] });
  const bare = [];
  await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: plain.fetchImpl, invoke: fakeEda().invoke, maxRounds: 1, learn: async (needs, options) => { bare.push(options); return needs.map(need => ({ need, queries: [], candidates: [], choice: null, onboarding: null, status: 'not_found', reason: '没有' })); } })(REQUIREMENT, { requestText: '5 V 负载开关板' });
  assert.deepEqual([bare, 'datasheets' in plain.inputs[0].context, /用户随需求给了数据手册/.test(plain.inputs[0].instructions)], [[{ datasheets: [] }], false, false]);
});

// A real run was told 55 V in. No basic capacitor takes that with the margin the Agent keeps, so the model wrote the
// capacitors as devices to look for: the Agent learned a 100 V 1206 part that way, and the model put forty-seven of
// them in. A resistor or capacitor comes from the basic library or not at all.
test('a resistor or capacitor written as a device to look for is refused and never looked up', async () => {
  const model = fakeModel();
  const looked = [];
  const needing = board();
  needing.components.push({ ref: 'C9', part: { supplierPart: null, kind: null, value: null, package: null, need: '贴片陶瓷电容 100 nF，耐压 ≥100 V' }, connections: [] });
  model.enqueue({ wish2pcb_circuit: [needing, needing] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: fakeEda().invoke, maxRounds: 2, learn: async needs => { looked.push(needs); return []; } })(REQUIREMENT, { requestText: REQUEST });
  assert.deepEqual(looked, []);
  assert.deepEqual(result.learned, []);
  assert.match(result.errors.join('\n'), /C9: 电阻和电容请按 kind、value、package 写，Agent 会到器件库里按规格选（基础库和扩展库都可以），不要写成 need/);
  // A thermistor, a varistor, a light-dependent or an adjustable resistor asked for as a device is not a fixed one:
  // it still goes to the library. The reference boards of the open-source set carry trimmers, a rotary potentiometer
  // and a GL5506, and the first of these rules would have refused all three.
  assert.deepEqual(['热敏电阻 10 kΩ NTC 0603', '压敏电阻', '可调电阻 3362 10 kΩ', '光敏电阻 GL5506', 'photoresistor', 'supercapacitor 1 F', 'NTC thermistor', 'Ceramic capacitor 100 nF', '贴片电阻 10 kΩ', 'resistor 10 kΩ'].map(need => PASSIVE_NEED.test(need)), [false, false, false, false, false, false, false, true, true, true]);
  // A photoresistor's need also gives its light and dark resistance, and that second "电阻" caught it on 2026-12-17:
  // the need was refused as a resistor five rounds long and a light sensor board failed on it. The kind is looked for
  // anywhere in the need now.
  assert.deepEqual(['光敏电阻（LDR，GL5528，φ5mm，亮电阻 8-20kΩ）', 'NTC 热敏电阻 10 kΩ B=3950', '电位器（可变电阻）10 kΩ', '压敏电阻 14D471K，阻值…', '水泥电阻 5 W 10 Ω', '电流采样电阻 0.01 Ω 1%', '0805 电容 100 nF 50 V'].map(need => isPassiveNeed(need)), [false, false, false, false, true, true, true]);
});

// A response with no text in it ended a real run of an LED lamp after six rounds of design. It is one failed round.
test('a model response with no text in it is one failed round, not the end of the run', async () => {
  const model = fakeModel();
  model.enqueue({ wish2pcb_circuit: [NO_TEXT, board()], wish2pcb_layout: [layout(false)] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: fakeEda().invoke })(REQUIREMENT, { requestText: REQUEST });
  assert.equal(result.status, 'planned');
  assert.deepEqual(result.design.history.map(round => [round.stage, round.attempt]), [['circuit', 1], ['circuit', 2], ['layout', 1]]);
  assert.match(result.design.history[0].errors[0], /上一版没有读到有效的设计输出（不是有效的 JSON，或者响应里没有文本）/);
  // Where the text cannot be done without, the requirement, the error says what the service did send.
  const parser = createResponsesParser({ apiKey: 'k', model: 'm', fetchImpl: async () => new Response(JSON.stringify({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'reasoning' }] }), { status: 200 }) });
  await assert.rejects(parser('x'), /模型响应缺少 output_text（status incomplete，max_output_tokens；output 里是 reasoning）。/);
});

// The library names many a part by its number alone. A real run of "an LED lamp dimmed by a potentiometer" learned
// 3296W-1-103LF for the model's need "10 kΩ 电位器…", was then told that no bound device was named "电位器", and
// asked the user to confirm a potentiometer. A part learned for a need that names the device the user asked for is
// that device by name, in this run and in the runs after it.
test('a device learned for a need that names the device the user asked for is recognised by that name', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-named-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const entryFile = path.join(directory, 'C382319.json');
  fs.writeFileSync(entryFile, JSON.stringify({ schema: 'wish2pcb.device-knowledge', supplierPart: 'C382319', title: 'APT3205', manufacturerPart: 'APT3205', crossCheck: { status: 'match' }, knowledge: LEARNED_ENTRY.knowledge }));
  const requirement = { ...REQUIREMENT, functions: [...REQUIREMENT.functions, { type: 'power_switch', count: 1, device: '负载开关' }] };
  const model = fakeModel();
  const withBinding = circuit => { circuit.bindings.functions.push({ index: 2, refs: ['U3'] }); return circuit; };
  model.enqueue({ wish2pcb_circuit: [withBinding(withSwitch(describedSwitch())), withBinding(withSwitch(wiredSwitch()))], wish2pcb_layout: [switchLayout()] });
  const result = await createDesigner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: fakeEda().invoke, learnedDevices: () => loadLearnedDevices(directory),
    learn: async needs => needs.map(need => ({ need, queries: ['负载开关 SOT-23-5'], candidates: SWITCH_CANDIDATES, choice: SWITCH_CANDIDATES[0], onboarding: { status: 'learned', crossCheck: { status: 'match' }, entryPath: entryFile, runId: null }, status: 'learned', reason: null })),
  })(requirement, { requestText: REQUEST });

  assert.equal(result.status, 'planned');
  // The first round was refused for the switch's four pins to connect and for the name, which no device carried
  // yet; the second passed, the learned switch now answering to the user's name.
  assert.deepEqual(result.design.history.map(round => [round.stage, round.errors.length]), [['circuit', 5], ['circuit', 0], ['layout', 0]]);
  assert.equal(result.designPlan.components.find(component => component.ref === 'U3').supplierPart, 'C382319');
  assert.equal(model.inputs[1].context.catalog.find(device => device.supplierPart === 'C382319').description, 'APT3205；负载开关');
  assert.deepEqual(JSON.parse(fs.readFileSync(entryFile, 'utf8')).userNames, ['负载开关']);
  // A need that does not name the user's device gives the part no name.
  fs.writeFileSync(entryFile, JSON.stringify({ schema: 'wish2pcb.device-knowledge', supplierPart: 'C382319', title: 'APT3205', crossCheck: { status: 'match' }, knowledge: LEARNED_ENTRY.knowledge }));
  nameLearnedDevice(entryFile, []);
  assert.equal('userNames' in JSON.parse(fs.readFileSync(entryFile, 'utf8')), false);
  nameLearnedDevice(path.join(directory, 'C000000.json'), ['nothing']);

  // A part the user named by its number is not given that name. A real run of "用 PW2162 做一个降压模块" had a
  // TPS82130 learned for a need written for PW2162; naming that "PW2162" let a board without PW2162 pass.
  const chipFile = path.join(directory, 'C123456.json');
  const chipEntry = { ...BUCK_ENTRY, supplierPart: 'C123456', title: 'TPS82130' };
  // The parts the second round needs are on disk, as learned parts are; the one learned in this run is written by the lookup.
  for (const entry of [CONNECTOR_ENTRY, INDUCTOR_ENTRY]) fs.writeFileSync(path.join(directory, `${entry.supplierPart}.json`), JSON.stringify(entry));
  const chip = { model: fakeModel(), needs: [], answer: needs => needs.map(need => {
    fs.writeFileSync(chipFile, JSON.stringify(chipEntry));
    return { need, queries: ['…'], candidates: [{ supplierPart: 'C123456', title: 'TPS82130' }], choice: { supplierPart: 'C123456', title: 'TPS82130' }, onboarding: { status: 'learned', crossCheck: { status: 'match' }, entryPath: chipFile, runId: null }, status: 'learned', reason: null };
  }) };
  chip.model.enqueue({ wish2pcb_circuit: [powerBoard({ ref: 'U1', part: regulatorPart({ supplierPart: null, need: 'PW2162 降压稳压器，12 V 转 3.3 V' }), connections: [] }), powerBoard({ ...wiredBuck(), part: regulatorPart({ supplierPart: 'C123456' }) }, inductorPart())] });
  // One design round, and the one the lookup earns: two rounds in all.
  const substituted = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: chip.model.fetchImpl, invoke: fakeEda().invoke, learnedDevices: () => loadLearnedDevices(directory), maxRounds: 1, learn: async needs => { chip.needs.push(needs); return chip.answer(needs); } })({ ...NAMED_REQUIREMENT, functions: [{ type: 'regulated_power_supply', count: 1, device: 'PW2162' }] }, { requestText: POWER_REQUEST });
  // The part learned for PW2162 is wired with its real pins, and still is not PW2162: the board is refused.
  assert.deepEqual(chip.needs, [['PW2162 降压稳压器，12 V 转 3.3 V']]);
  assert.equal(substituted.status, 'design_failed');
  assert.match(substituted.errors.join('\n'), /需求“功能 0：regulated_power_supply（PW2162） × 1”没有满足：只有 0 个绑定器件的名称与“PW2162”相符，需要 1 个/);
  assert.equal('userNames' in JSON.parse(fs.readFileSync(chipFile, 'utf8')), false);
  // When no device the Agent can use carries the name, the designer is told so and told what to do about it; when one
  // does, it is told which. The library names a header by its number (PZ254-1-05-Z-8.5), and on 2026-12-17 a charger
  // board was refused five rounds long over a header that was one, with nothing to go on but the count.
  assert.match(substituted.errors.join('\n'), /可用器件里没有名称对得上“PW2162”的器件。请把这条功能写成 need/);
  fs.writeFileSync(entryFile, JSON.stringify({ schema: 'wish2pcb.device-knowledge', supplierPart: 'C382319', title: 'APT3205', userNames: ['负载开关'], crossCheck: { status: 'match' }, knowledge: LEARNED_ENTRY.knowledge }));
  const other = { model: fakeModel(), needs: [] };
  other.model.enqueue({ wish2pcb_circuit: [Object.assign(board(), { bindings: { functions: [...board().bindings.functions, { index: 2, refs: ['U2'] }], connections: [] } })] });
  const mismatched = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: other.model.fetchImpl, invoke: fakeEda().invoke, learnedDevices: () => loadLearnedDevices(directory), maxRounds: 1, learn: async needs => other.needs.push(needs) && [] })({ ...requirement }, { requestText: REQUEST });
  assert.deepEqual([mismatched.status, other.needs.length], ['design_failed', 0]);
  assert.match(mismatched.errors.join('\n'), /需求“功能 2：power_switch（负载开关） × 1”没有满足：只有 0 个绑定器件的名称与“负载开关”相符，需要 1 个。\n可用器件里名称对得上“负载开关”的有：C382319（APT3205；负载开关，4 个引脚）。请用它们实现这条功能/);
});

// Every pin and wire end has to sit on the sheet's 5 mil grid. A row of unlike symbols adds up to half a mil, and
// rounding the anchor to a whole mil left the pins off it: a real run of an LM2596 board (its pins at -55 and 50 mil)
// lost two EDA attempts to 19 NETOBJECTONGRID warnings.
test('every pin of every symbol lands on the sheet grid, whatever its row adds up to', () => {
  const lm2596 = { partNumber: 'C1355634', symbolPins: [
    { pinNumber: '1', pinName: 'VIN', side: 'left', x: -55, y: 20 }, { pinNumber: '2', pinName: 'Output', side: 'left', x: -55, y: 10 }, { pinNumber: '3', pinName: 'Ground', side: 'left', x: -55, y: 0 },
    { pinNumber: '4', pinName: 'Feedback', side: 'left', x: -55, y: -10 }, { pinNumber: '5', pinName: 'ON#/OFF', side: 'left', x: -55, y: -20 }, { pinNumber: '6', pinName: 'Ground', side: 'right', x: 50, y: 0 },
  ] };
  // A symbol drawn off the grid altogether: its first pin sits 2 mil off where the grid would put it.
  const shifted = { partNumber: 'C-SHIFT', symbolPins: [{ pinNumber: '1', pinName: 'A', side: 'left', x: -62, y: 0 }, { pinNumber: '2', pinName: 'K', side: 'right', x: 38, y: 0 }] };
  const components = [
    { ref: 'U1', part: { supplierPart: 'C1355634' }, connections: [] },
    { ref: 'D1', part: { supplierPart: 'C-SHIFT' }, connections: [] },
    ...['R1', 'R2', 'R3', 'R4'].map(ref => ({ ref, part: { supplierPart: null, kind: 'resistor' }, connections: [] })),
  ];
  const passives = new Map(['R1', 'R2', 'R3', 'R4'].map(ref => [ref, { supplierPart: 'C-RES' }]));
  const placement = schematicLayout(components, [lm2596, shifted, { partNumber: 'C-RES', symbolPins: PASSIVE_PINS }], passives);
  // The row is 705 mil wide, so its symbols start at x = 342.5 mil before there was a grid: 343 rounded put U1's
  // pins at 288 and 393.
  assert.ok(Object.values(placement).length === components.length);
  for (const component of components) {
    const pins = [lm2596, shifted, { partNumber: 'C-RES', symbolPins: PASSIVE_PINS }].find(device => device.partNumber === (passives.get(component.ref)?.supplierPart ?? component.part.supplierPart)).symbolPins;
    for (const pin of pins) assert.deepEqual([(placement[component.ref].x + pin.x) % 5, (placement[component.ref].y + pin.y) % 5], [0, 0], `${component.ref}.${pin.pinNumber} at ${placement[component.ref].x + pin.x}, ${placement[component.ref].y + pin.y}`);
  }
});

test('a device that cannot be had comes back to the model with the candidates that were considered, and a design that keeps needing it is reported', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const asked = [];
  // Two rounds, and a third for the one lookup: after that the model is still describing the same part.
  model.enqueue({ wish2pcb_circuit: [withSwitch(describedSwitch()), withSwitch(describedSwitch()), withSwitch(describedSwitch())] });
  const result = await createDesigner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, maxRounds: 2,
    learn: async needs => { asked.push(needs); return needs.map(need => ({ need, queries: ['负载开关'], candidates: [{ supplierPart: 'C1', title: 'buck A' }, { supplierPart: 'C2', title: 'buck B' }], choice: null, onboarding: null, status: 'not_found', reason: '候选的效率最高 95%' })); },
  })(REQUIREMENT, { requestText: REQUEST });

  assert.equal(result.status, 'design_failed');
  assert.equal(result.stage, 'circuit');
  assert.equal(asked.length, 1);
  assert.match(model.inputs[1].context.feedback.join('\n'), /U3: 没有找到可用的“5 V 电子负载开关，SOT-23-5”：候选的效率最高 95%。考虑过的候选：C1 buck A、C2 buck B。这些候选 Agent 都没有学会，不能把它们的编号直接填进 supplierPart/);
  assert.match(result.errors.join('\n'), /没有找到可用的/);
  assert.equal(result.history.length, 3);
  assert.deepEqual(result.learned.map(outcome => [outcome.need, outcome.status, outcome.candidates.map(candidate => candidate.supplierPart)]), [[SWITCH_NEED, 'not_found', ['C1', 'C2']]]);

  // Without device learning there is nothing to look for, and the model is told that rather than left guessing.
  model.enqueue({ wish2pcb_circuit: [withSwitch(describedSwitch())] });
  const bare = await createDesigner({ apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, maxRounds: 1 })(REQUIREMENT, { requestText: REQUEST });
  assert.equal(bare.status, 'design_failed');
  assert.match(bare.errors.join('\n'), /U3: 没有找到可用的“5 V 电子负载开关，SOT-23-5”：这个入口没有接器件入库。考虑过的候选：没有搜到候选/);
});

// ---- A current the user asked for ----------------------------------------------------------------------------------
// "3.3V 2A": the requirement now carries the current, and a design is held to it. The only regulator in the catalog
// delivers 500 mA, so the model has to ask for a bigger one, and the Agent checks what it learned against the 2 A.
const POWER_REQUEST = 'USB-C 供电，输出 3.3V 2A 的稳压板';
const POWER_REQUIREMENT = { schemaVersion: 4, description: POWER_REQUEST, power: { inputVoltageV: null, outputVoltageV: [3.3], outputCurrentA: 2 }, constraints: {}, functions: [{ type: 'regulated_power_supply', count: 1, device: null }], connections: [] };
const regulatorPart = extra => ({ supplierPart: 'C404027', kind: null, value: null, package: null, need: null, ...extra });
// The board is a power module: its output has to come out somewhere, so a two-pin connector sits on 3V3.
const outputSocket = () => ({ ref: 'J2', part: { supplierPart: 'C20504437', kind: null, value: null, package: null, need: null }, connections: [{ pin: '1', net: '3V3' }, { pin: '2', net: 'GND' }] });
const powerBoard = (regulator, inductor = null) => ({
  summary: '把 5 V 降到 3.3 V', questions: [], power: [{ net: 'VBUS', voltageV: 5 }, { net: '3V3', voltageV: 3.3 }], nets: ['VBUS', '3V3', 'GND', ...(inductor ? ['SW'] : [])],
  components: [regulator, passive('C1', 'capacitor', '10uF', 'VBUS', 'GND'), passive('C2', 'capacitor', '10uF', '3V3', 'GND'), ...(inductor ? [inductor] : []), outputSocket()],
  bindings: { functions: [{ index: 0, refs: ['U1', 'C1', 'C2', ...(inductor ? ['L1'] : []), 'J2'] }], connections: [] },
});
const smallRegulator = () => ({ ref: 'U1', part: regulatorPart({}), connections: [{ pin: '1', net: 'VBUS' }, { pin: '2', net: 'GND' }, { pin: '3', net: 'VBUS' }, { pin: '4', net: null }, { pin: '5', net: '3V3' }] });
const describedRegulator = () => ({ ref: 'U1', part: regulatorPart({ supplierPart: null, need: '3.3 V 2 A 以上的同步降压稳压器' }), connections: [] });
// A switching regulator reaches its rail through an inductor: its switch pin is on SW, SW meets 3V3 at L1.
const wiredBuck = () => ({ ref: 'U1', part: regulatorPart({ supplierPart: 'C123456' }), connections: [{ pin: '1', net: 'VBUS' }, { pin: '2', net: 'GND' }, { pin: '3', net: 'VBUS' }, { pin: '4', net: 'SW' }, { pin: '5', net: '3V3' }] });
const inductorPart = extra => ({ ref: 'L1', part: { supplierPart: 'C780210', kind: null, value: null, package: null, need: null, ...extra }, connections: [{ pin: '1', net: 'SW' }, { pin: '2', net: '3V3' }] });
const describedInductor = () => ({ ...inductorPart({ supplierPart: null, need: '功率电感 4.7 µH，饱和电流 3 A 以上' }), connections: [] });
const BUCK_ENTRY = { supplierPart: 'C123456', title: '3 A 同步降压', manufacturerPart: 'MP1584EN', crossCheck: { status: 'match' }, knowledge: {
  supplyV: null, category: 'power_supply', outputCurrent: { milliamps: 3000, topic: '输出电流', source: '§1' }, facts: [],
  pins: [{ number: '1', name: 'VIN', kind: 'power' }, { number: '2', name: 'GND', kind: 'ground' }, { number: '3', name: 'EN', kind: 'input' }, { number: '4', name: 'SW', kind: 'other' }, { number: '5', name: 'FB', kind: 'input' }],
} };
const INDUCTOR_ENTRY = { supplierPart: 'C780210', title: 'SRN6045-4R7Y', manufacturerPart: 'SRN6045-4R7Y', crossCheck: { status: 'match' }, knowledge: {
  supplyV: null, category: 'inductor', pins: [{ number: '1', name: '1', kind: 'other' }, { number: '2', name: '2', kind: 'other' }], facts: [],
} };
const CONNECTOR_ENTRY = { supplierPart: 'C20504437', title: 'JST PH CONNECTOR', manufacturerPart: 'B2B-PH-K-S', crossCheck: { status: 'match' }, knowledge: {
  supplyV: null, category: 'connector', pins: [{ number: '1', name: '1', kind: 'other' }, { number: '2', name: '2', kind: 'other' }], facts: [],
} };
const powerLayout = () => ({ outline: { left: 0, right: 1200, bottom: 0, top: 900 }, keepouts: [], placements: [{ ref: 'U1', x: 300, y: 450, rotation: 0 }, { ref: 'C1', x: 600, y: 450, rotation: 0 }, { ref: 'C2', x: 450, y: 250, rotation: 0 }, { ref: 'L1', x: 450, y: 650, rotation: 0 }, { ref: 'J2', x: 300, y: 750, rotation: 0 }] });

test('a current the user asked for sends a too-small regulator back, and the device learned in its place is checked against it', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const entries = [CONNECTOR_ENTRY];
  model.enqueue({ wish2pcb_circuit: [powerBoard(smallRegulator()), powerBoard(describedRegulator()), powerBoard(wiredBuck(), describedInductor()), powerBoard(wiredBuck(), inductorPart())], wish2pcb_layout: [powerLayout()] });
  const result = await createDesigner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, learnedDevices: () => entries,
    learn: async needs => needs.map(need => {
      const entry = need.includes('电感') ? INDUCTOR_ENTRY : BUCK_ENTRY;
      entries.push(entry);
      const candidate = { supplierPart: entry.supplierPart, title: entry.title };
      return { need, queries: ['…'], candidates: [candidate], choice: candidate, onboarding: { status: 'learned', crossCheck: { status: 'match' }, entryPath: `never-written/${entry.supplierPart}.json`, runId: null }, status: 'learned', reason: null };
    }),
  })(POWER_REQUIREMENT, { requestText: POWER_REQUEST });

  assert.equal(result.status, 'planned');
  // Each learned part comes back with its pins to connect; VBUS is left with one pin until the regulator is wired,
  // and SW with one pin until the inductor is.
  assert.deepEqual(result.design.history.map(round => [round.stage, round.attempt, round.errors.length]), [['circuit', 1, 1], ['circuit', 2, 6], ['circuit', 3, 3], ['circuit', 4, 0], ['layout', 1, 0]]);
  // The 500 mA regulator was refused for the user's 2 A, by name; the model then asked for a bigger part.
  assert.match(result.design.history[0].errors[0], /需求“输出电流 2 A”没有满足：3V3：U1 的输出电流 500 mA，不到 2 A。/);
  assert.match(model.inputs[1].context.feedback.join('\n'), /需求“输出电流 2 A”没有满足/);
  // The parts learned in its place show the model what they are and deliver, and the same check passes through the inductor.
  assert.deepEqual(model.inputs[3].context.catalog.filter(device => ['C123456', 'C780210'].includes(device.supplierPart)).map(device => [device.category, device.outputCurrentMA ?? null]), [['power_supply', 3000], ['inductor', null]]);
  assert.deepEqual(result.design.requirementChecks.checks.map(check => [check.id, check.ok]), [['functions[0]', true], ['power.输出电压', true], ['power.输出电流', true], ['power.输出引出', true]]);
  assert.match(result.design.requirementChecks.checks[2].evidence, /^3V3：U1 的输出电流 3000 mA$/);
  assert.deepEqual([result.design.devices.U1.pinKinds['4'], result.design.devices.L1.category], ['other', 'inductor']);
  assert.equal(result.designPlan.components.find(component => component.ref === 'U1').supplierPart, 'C123456');
});

// "输出 5–24 V 可调" is one rail. A real run of a boost module wrote its output net twice and could not be compiled;
// had it been, its capacitors would have been chosen for the nominal voltage instead of the top of the range.
const POT_ENTRY = { supplierPart: 'C58159', title: '3362P-1-103LF', manufacturerPart: '3362P-1-103LF', crossCheck: { status: 'match' }, knowledge: {
  supplyV: null, category: 'other', pins: [{ number: '1', name: '1', kind: 'other' }, { number: '2', name: '2', kind: 'other' }, { number: '3', name: '3', kind: 'other' }], facts: [],
} };
const ADJUSTABLE_REQUIREMENT = { schemaVersion: 4, description: '输出电压可调的稳压模块', power: { inputVoltageV: null, outputVoltageV: [5, 24], outputCurrentA: null, adjustableOutputV: { min: 5, max: 24 } }, functions: [{ type: 'adjustable_power_supply', count: 1, device: null }], connections: [], constraints: {} };
const adjustableBoard = capacitor => ({
  summary: '输出 5–24 V 可调', questions: [], power: [{ net: 'VBUS', voltageV: 5 }, { net: 'VOUT', voltageV: 12, adjustableV: [5, 24] }], nets: ['VBUS', 'VOUT', 'GND'],
  components: [
    { ...smallRegulator(), connections: smallRegulator().connections.map(connection => (connection.net === '3V3' ? { ...connection, net: 'VOUT' } : connection)) },
    { ref: 'RV1', part: { supplierPart: 'C58159', kind: null, value: null, package: null }, connections: [{ pin: '1', net: 'VOUT' }, { pin: '2', net: 'GND' }, { pin: '3', net: 'GND' }] },
    capacitor,
    { ref: 'J1', part: { supplierPart: 'C20504437', kind: null, value: null, package: null }, connections: [{ pin: '1', net: 'VOUT' }, { pin: '2', net: 'GND' }] },
  ],
  bindings: { functions: [{ index: 0, refs: ['U1', 'RV1', 'C1', 'J1'] }], connections: [] },
});
const adjustableLayout = () => ({ outline: { left: 0, right: 1400, bottom: 0, top: 1000 }, keepouts: [], placements: [{ ref: 'U1', x: 200, y: 400, rotation: 0 }, { ref: 'RV1', x: 600, y: 400, rotation: 0 }, { ref: 'C1', x: 200, y: 200, rotation: 0 }, { ref: 'J1', x: 200, y: 800, rotation: 0 }] });

test('an adjustable output is one rail: both of its ends are checked on it, it needs an adjusting part, and its capacitors take the top of the range', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  // A 25 V capacitor on an output that rises to 24 V is refused: the margin is kept against 24 V, not the 12 V nominal.
  const tooLow = passive('C1', 'capacitor', '10uF', 'VOUT', 'GND');
  model.enqueue({ wish2pcb_circuit: [adjustableBoard({ ...tooLow, part: { ...tooLow.part, package: '0805' } }), adjustableBoard(passive('C1', 'capacitor', '100nF', 'VOUT', 'GND'))], wish2pcb_layout: [adjustableLayout()] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, learnedDevices: () => [CONNECTOR_ENTRY, POT_ENTRY] })(ADJUSTABLE_REQUIREMENT, { requestText: '升压模块，输出 5–24 V 可调' });

  assert.equal(result.status, 'planned');
  assert.match(result.design.history[0].errors.join('\n'), /C1: 选不到 0805 10 µF（耐压 ≥ 48 V） 的无源器件/);
  // The 5 V end of the range is answered by the adjustable output, not by the 5 V input rail, and it is brought out once.
  assert.deepEqual(result.design.requirementChecks.checks.map(check => [check.id, check.ok]), [['functions[0]', true], ['power.输出电压', true], ['power.输出可调', true], ['power.输出引出', true]]);
  assert.deepEqual(result.design.requirementChecks.checks.slice(1).map(check => check.evidence), ['VOUT（可调 5–24 V，4 个引脚）、VOUT（可调 5–24 V，4 个引脚）', 'VOUT：可调 5–24 V，由 RV1 调节', 'VOUT：J1']);

  // The same board with a fixed divider where the adjusting part should be: the rail claims a range nothing adjusts.
  const fixed = fakeModel();
  const fixedPot = { ...POT_ENTRY, supplierPart: 'C777777', title: '0603WAF1002T5E', manufacturerPart: '0603WAF1002T5E' };
  const withoutAdjuster = adjustableBoard(passive('C1', 'capacitor', '100nF', 'VOUT', 'GND'));
  withoutAdjuster.components[1].part.supplierPart = 'C777777';
  fixed.enqueue({ wish2pcb_circuit: [withoutAdjuster, withoutAdjuster], wish2pcb_layout: [adjustableLayout()] });
  const refused = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: fixed.fetchImpl, invoke: fakeEda().invoke, learnedDevices: () => [CONNECTOR_ENTRY, fixedPot], maxRounds: 2 })(ADJUSTABLE_REQUIREMENT, { requestText: '升压模块，输出 5–24 V 可调' });
  assert.equal(refused.status, 'design_failed');
  assert.match(refused.errors.join('\n'), /需求“输出电压 5–24 V 可调”没有满足：VOUT：可调 5–24 V，但这条电源轨和稳压器的网络上没有可调的器件（电位器）/);
});

// A real run spent all five design rounds on three parts it had to learn first (the chip, a diode, the diode
// again at a lower voltage) and failed with the diode's two pins still to connect. A round that only went to the
// library for a device earns one more round, up to twice the usual number.
test('rounds spent looking for devices the catalog lacked do not use up the design rounds', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const entries = [CONNECTOR_ENTRY];
  model.enqueue({ wish2pcb_circuit: [powerBoard(smallRegulator()), powerBoard(describedRegulator()), powerBoard(wiredBuck(), describedInductor()), powerBoard(wiredBuck(), inductorPart())], wish2pcb_layout: [powerLayout()] });
  const result = await createDesigner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, learnedDevices: () => entries, maxRounds: 3,
    learn: async needs => needs.map(need => {
      const entry = need.includes('电感') ? INDUCTOR_ENTRY : BUCK_ENTRY;
      entries.push(entry);
      const candidate = { supplierPart: entry.supplierPart, title: entry.title };
      return { need, queries: ['…'], candidates: [candidate], choice: candidate, onboarding: { status: 'learned', crossCheck: { status: 'match' }, entryPath: `never-written/${entry.supplierPart}.json`, runId: null }, status: 'learned', reason: null };
    }),
  })(POWER_REQUIREMENT, { requestText: POWER_REQUEST });

  // Four circuit rounds for a limit of three: two of them went to the library.
  assert.equal(result.status, 'planned');
  assert.deepEqual(result.design.history.filter(round => round.stage === 'circuit').map(round => round.attempt), [1, 2, 3, 4]);

  // The credit is bounded: a limit of one gives two rounds for that one lookup, and no further, because asking
  // for the same part again earns nothing.
  const stubborn = fakeModel();
  stubborn.enqueue({ wish2pcb_circuit: [powerBoard(describedRegulator()), powerBoard(describedRegulator()), powerBoard(describedRegulator())] });
  const lookups = [];
  const exhausted = await createDesigner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: stubborn.fetchImpl, invoke: eda.invoke, learnedDevices: () => [CONNECTOR_ENTRY], maxRounds: 1,
    learn: async needs => { lookups.push(needs); return needs.map(need => ({ need, queries: ['…'], candidates: [{ supplierPart: 'C999999', title: 'too small' }], choice: null, onboarding: null, status: 'not_found', reason: '输出电流只有 500 mA' })); },
  })(POWER_REQUIREMENT, { requestText: POWER_REQUEST });
  assert.equal(exhausted.status, 'design_failed');
  assert.deepEqual(exhausted.history.map(round => round.attempt), [1, 2]);
  assert.deepEqual(lookups, [['3.3 V 2 A 以上的同步降压稳压器']]);
});

// The first wish of the open-source set named a part, "用 MP4560 做…". The model asked at once whether it could use
// another part, and for MP4560's datasheet, though the Agent had not been to the library for it once. A user is
// asked about a named part only after the Agent has looked for it.
const MP4560_ENTRY = { ...BUCK_ENTRY, supplierPart: 'C40133', title: 'MP4560', manufacturerPart: 'MP4560DN-LF-Z' };
const askingAtOnce = question => ({ ...powerBoard(smallRegulator()), summary: '', components: [], bindings: { functions: [], connections: [] }, questions: [question] });
const wantingMP4560 = () => powerBoard({ ref: 'U1', part: regulatorPart({ supplierPart: null, need: 'MP4560 降压稳压器' }), connections: [] });
const withMP4560 = () => powerBoard({ ...wiredBuck(), part: regulatorPart({ supplierPart: 'C40133' }) }, inductorPart());
const NAMED_REQUIREMENT = { ...POWER_REQUIREMENT, functions: [{ type: 'regulated_power_supply', count: 1, device: 'MP4560' }] };
const designerThat = lookup => createDesigner({
  sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: lookup.model.fetchImpl, invoke: fakeEda().invoke, learnedDevices: () => lookup.entries,
  learn: async needs => { lookup.needs.push(needs); return lookup.answer(needs); },
});

test('a question about a named part reaches the user only after the Agent has been to the library for it', async () => {
  const found = { model: fakeModel(), entries: [CONNECTOR_ENTRY, INDUCTOR_ENTRY], needs: [], answer: needs => needs.map(need => { lookupLearned(found.entries, MP4560_ENTRY); return learnedOutcome(need, MP4560_ENTRY); }) };
  found.model.enqueue({ wish2pcb_circuit: [askingAtOnce('器件库中没有 MP4560，可以改用库内的 TPS562201 吗？或者请提供 MP4560 的器件资料。'), wantingMP4560(), withMP4560()], wish2pcb_layout: [powerLayout()] });
  const result = await designerThat(found)(NAMED_REQUIREMENT, { requestText: POWER_REQUEST });

  assert.equal(result.status, 'planned');
  // The question did not go to the user: it went back to the model with the order to ask the Agent for the part first.
  assert.match(result.design.history[0].errors[0], /点名器件“MP4560”还没有让 Agent 到器件库找过，现在不要问用户/);
  assert.match(found.model.inputs[1].context.feedback.join('\n'), /写成 need/);
  assert.deepEqual(found.needs, [['MP4560 降压稳压器']]);
  assert.equal(result.designPlan.components.find(component => component.ref === 'U1').supplierPart, 'C40133');
  assert.match(result.design.requirementChecks.checks[0].evidence, /U1/);

  // Once the Agent has looked and the library has nothing usable, the user is asked.
  const none = { model: fakeModel(), entries: [CONNECTOR_ENTRY], needs: [], answer: needs => needs.map(need => ({ need, queries: ['MP4560'], candidates: [], choice: null, onboarding: null, status: 'not_found', reason: '器件库里没有搜到候选。' })) };
  none.model.enqueue({ wish2pcb_circuit: [askingAtOnce('器件库中没有 MP4560，可以改用库内的 TPS562201 吗？'), wantingMP4560(), askingAtOnce('MP4560 在器件库里找不到，可以换成别的降压芯片吗？')] });
  const asked = await designerThat(none)(NAMED_REQUIREMENT, { requestText: POWER_REQUEST });
  assert.equal(asked.status, 'needs_clarification');
  assert.deepEqual(asked.questions, ['MP4560 在器件库里找不到，可以换成别的降压芯片吗？']);
  assert.deepEqual(none.needs, [['MP4560 降压稳压器']]);
});

// A real run of an LED lamp wrote its potentiometer as a need and asked the user about the lamp's supply in the same
// output. The gate sent it back four times without ever searching for the need, and the design ran out of rounds.
test('a need and a question in the same output: the need is looked for first, then the question goes to the user', async () => {
  const both = { model: fakeModel(), entries: [CONNECTOR_ENTRY], needs: [], answer: needs => needs.map(need => ({ need, queries: ['MP4560'], candidates: [], choice: null, onboarding: null, status: 'not_found', reason: '器件库里没有搜到候选。' })) };
  both.model.enqueue({ wish2pcb_circuit: [{ ...wantingMP4560(), questions: ['台灯的输入电源是多少伏？'] }, askingAtOnce('可以用别的降压芯片吗？')] });
  const result = await designerThat(both)(NAMED_REQUIREMENT, { requestText: POWER_REQUEST });
  assert.equal(result.status, 'needs_clarification');
  assert.deepEqual(both.needs, [['MP4560 降压稳压器']]);
  assert.deepEqual(result.questions, ['台灯的输入电源是多少伏？']);
  assert.match(result.learned[0].reason, /没有搜到候选/);
});
const lookupLearned = (entries, entry) => { if (!entries.includes(entry)) entries.push(entry); };
const learnedOutcome = (need, entry) => ({ need, queries: ['…'], candidates: [{ supplierPart: entry.supplierPart, title: entry.title }], choice: { supplierPart: entry.supplierPart, title: entry.title }, onboarding: { status: 'learned', crossCheck: { status: 'match' }, entryPath: `never-written/${entry.supplierPart}.json`, runId: null }, status: 'learned', reason: null });

// ---- Revisions -----------------------------------------------------------------------------------------------------
// The board a run delivered, as the next revision starts from it.
const REVISION_TEXT = '给 ALERT 加一个上拉电阻';
async function deliveredBoard() {
  const model = fakeModel();
  const eda = fakeEda();
  model.enqueue({ wish2pcb_circuit: [board()], wish2pcb_layout: [layout(false)] });
  const first = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke })(REQUIREMENT, { requestText: REQUEST });
  return {
    project: { uuid: 'p1', friendlyName: 'wish2pcb design mxh000000', schematicUuid: 's1', schematicName: 'SCH', pageName: 'P1' },
    pcb: { pcbUuid: 'pcb1', boardName: 'BOARD' },
    request: REQUEST, requirements: REQUIREMENT,
    designPlan: first.designPlan, circuit: first.design.circuit, layout: first.design.layout, passives: first.design.passives,
  };
}
const pullUpOnAlert = () => {
  const revised = board();
  revised.components.push(passive('R3', 'resistor', '4.7kΩ', '3V3', 'ALERT'));
  revised.changes = { refs: ['R3'], nets: ['3V3', 'ALERT'] };
  return revised;
};
const layoutWithR3 = () => ({ ...layout(false), placements: [...layout(false).placements, { ref: 'R3', x: 300, y: 1300, rotation: 0 }] });
const revise = (delivered, model, eda) => createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke })(REQUIREMENT, { requestText: REVISION_TEXT, revision: { text: REVISION_TEXT, design: delivered, previousLines: ['功能 0：mcu_esp32c3（ESP32-C3） × 1'] } });

test('a revision changes the delivered design, says what it will touch, and leaves the untouched symbols where they were', async () => {
  const delivered = await deliveredBoard();
  const model = fakeModel();
  const eda = fakeEda();
  model.enqueue({ wish2pcb_circuit: [pullUpOnAlert()], wish2pcb_layout: [layoutWithR3()] });
  const result = await revise(delivered, model, eda);

  assert.equal(result.status, 'planned');
  // The model was told what the revision is and worked from the design that was delivered.
  assert.equal(model.inputs[0].context.revision.request, REVISION_TEXT);
  assert.equal(model.inputs[0].context.previous.components.length, 7);
  assert.deepEqual(model.inputs[0].context.previous, delivered.circuit);
  assert.equal(model.inputs[1].name, 'wish2pcb_layout');
  assert.equal(model.inputs[1].context.revision.request, REVISION_TEXT);
  assert.deepEqual(model.inputs[1].context.previous, delivered.layout);
  assert.deepEqual(result.design.declaredChanges, { refs: ['R3'], nets: ['3V3', 'ALERT'] });
  const plan = result.design.changePlan;
  assert.deepEqual(plan.components, { added: ['R3'], removed: [], replaced: [], rewired: [], unchanged: ['C1', 'C2', 'C3', 'R1', 'R2', 'U1', 'U2'] });
  assert.deepEqual(plan.nets, { added: [], removed: [], changed: ['3V3', 'ALERT'] });
  assert.deepEqual(plan.placement, { moved: [], outlineChanged: false, keepoutsChanged: false });
  // On the sheet the seven components that stayed are where they were; the new one is packed above them.
  const before = Object.fromEntries(delivered.designPlan.components.map(component => [component.ref, component.placement]));
  const after = Object.fromEntries(result.designPlan.components.map(component => [component.ref, component.placement]));
  for (const ref of Object.keys(before)) assert.deepEqual(after[ref], before[ref], ref);
  assert.ok(after.R3.y > Math.max(...Object.values(before).map(placement => placement.y)), JSON.stringify(after.R3));
  assert.equal(result.designPlan.pcb.placements.R3.y, 1300);
  assert.equal(validateDesignIr(result.designPlan).status, 'ready');
});

test('a revision that changes something it did not declare is sent back with the change plan, until it stays inside its word', async () => {
  const delivered = await deliveredBoard();
  const model = fakeModel();
  const eda = fakeEda();
  const sloppy = pullUpOnAlert();
  sloppy.changes = { refs: ['R3'], nets: ['3V3'] }; // ALERT gains a pin too, and the model forgot to say so
  model.enqueue({ wish2pcb_circuit: [sloppy, pullUpOnAlert()], wish2pcb_layout: [layoutWithR3()] });
  const result = await revise(delivered, model, eda);

  assert.equal(result.status, 'planned');
  assert.deepEqual(result.design.history.map(round => [round.stage, round.attempt, round.errors.length]), [['circuit', 1, 1], ['circuit', 2, 0], ['layout', 1, 0]]);
  assert.match(result.design.history[0].errors[0], /这些网络相对上一版变了，却不在 changes\.nets 里：ALERT/);
  assert.match(model.inputs[1].context.feedback.join('\n'), /却不在 changes\.nets 里：ALERT/);
});

test('a revision that leaves everything as it was did not carry out the request', async () => {
  const delivered = await deliveredBoard();
  const model = fakeModel();
  const eda = fakeEda();
  const unchanged = board();
  unchanged.changes = { refs: [], nets: [] };
  model.enqueue({ wish2pcb_circuit: [unchanged], wish2pcb_layout: [layout(false)] });
  const result = await revise(delivered, model, eda);
  assert.equal(result.status, 'design_failed');
  assert.equal(result.stage, 'revision');
  assert.match(result.errors.join('\n'), /新设计和上一版完全一样，修改要求没有落实/);
  assert.deepEqual(result.changePlan.touchedRefs, []);
});
