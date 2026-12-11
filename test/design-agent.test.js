'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const designer = require('../src/design-agent');
const { auditedCatalog, validateCircuit } = require('../src/design-agent');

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
  assert.deepEqual(learned({ outputCurrent: { milliamps: null, topic: '未给出', source: '§1' } }).map(device => device.outputCurrentMA), [null]);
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
});

// ---- The designer end to end, with a fake model and a fake lceda-pro -------------------------------------------------
// Nothing here talks to a model or an EDA. The fake model answers from a queue, the fake lceda-pro answers from
// the script named in the call, and the designer's own validators decide whether each answer stands.
const fs = require('node:fs');
const path = require('node:path');
const { createDesigner } = require('../src/design-agent');
const { validateDesignIr } = require('../src/design-ir');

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
  const library = [...LIBRARY, ...extraDevices];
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
function fakeModel() {
  const inputs = [];
  let next = {};
  return {
    inputs,
    enqueue: outputs => { next = outputs; },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      const name = body.text.format.name;
      inputs.push({ name, context: JSON.parse(body.input) });
      const output = next[name].shift();
      if (!output) throw new Error(`the model was asked for ${name} with nothing queued`);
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
  pin: pin.number, net: pin.name === 'GND' ? 'GND' : pin.name === '3V3' || pin.name === 'EN' ? '3V3' : pin.name === 'GPIO0' ? 'ALERT' : null,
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
  placements: [
    { ref: 'U1', x: 1000, y: 700, rotation: 0 }, { ref: 'U2', x: 400, y: 400, rotation: 0 },
    { ref: 'R1', x: withError ? 500 : 300, y: 1000, rotation: 0 }, { ref: 'R2', x: 500, y: 1000, rotation: 0 },
    { ref: 'C1', x: 300, y: 1150, rotation: 0 }, { ref: 'C2', x: 600, y: 1150, rotation: 0 }, { ref: 'C3', x: 800, y: 400, rotation: 0 },
  ],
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
  assert.deepEqual(result.design.history.map(round => [round.stage, round.attempt, round.errors.length]), [['circuit', 1, 1], ['circuit', 2, 1], ['circuit', 3, 0], ['layout', 1, 1], ['layout', 2, 0]]);
  assert.match(result.design.history[0].errors[0], /U2: 缺少引脚 6（nRESET）/);
  assert.match(result.design.history[1].errors[0], /需求“连接 0：ALERT 接到 GPIO”没有满足：设计没有为这条连接要求恰好给出一条绑定/);
  // A revision sees what it wrote last time and what was wrong with it.
  assert.match(model.inputs[1].context.feedback.join('\n'), /缺少引脚 6/);
  assert.equal(model.inputs[1].context.previous.components[1].connections.length, 8);
  // The layout that follows sees the geometry error and the placements it had proposed.
  assert.match(model.inputs[4].context.feedback.join('\n'), /R1 与 R2 的焊盘只相隔/);
  assert.equal(model.inputs[4].context.previous.placements[2].x, 500);
  assert.equal(model.inputs[3].context.components.find(item => item.ref === 'U1').antenna.startsWith('焊盘 36'), true);
  assert.equal(model.inputs[0].context.requirement.lines.join('; '), '功能 0：mcu_esp32c3（ESP32-C3） × 1; 功能 1：i2c_temperature_humidity_sensor（SHT30） × 1; 连接 0：ALERT 接到 GPIO');
  assert.equal(rounds.length, 5);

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
  for (const [ref, { x, y }] of Object.entries(drawn)) {
    assert.ok(x - 100 >= 40 && x + 100 <= 1120 && y - 130 >= 40 && y + 130 <= 770, `${ref} at ${JSON.stringify(drawn[ref])}`);
  }
  // No lead wire of one symbol reaches a neighbour's.
  const anchors = Object.values(drawn);
  for (const [index, a] of anchors.entries()) {
    for (const b of anchors.slice(index + 1)) if (a.y === b.y) assert.ok(Math.abs(a.x - b.x) >= 160);
  }
});

test('a circuit whose symbols do not fit on one sheet is refused before anything is written', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const crowded = board();
  for (let index = 7; index < 70; index += 1) crowded.components.push(passive(`C${index}`, 'capacitor', '100nF', '3V3', 'GND'));
  const grid = { outline: { left: 0, right: 8000, bottom: 0, top: 8000 }, keepouts: [], placements: crowded.components.map((component, index) => ({ ref: component.ref, x: 300 + (index % 12) * 600, y: 300 + Math.floor(index / 12) * 600, rotation: 0 })) };
  grid.placements[0] = { ref: 'U1', x: 300, y: 7000, rotation: 0 };
  grid.keepouts = [{ name: 'antenna', left: 0, right: 8000, bottom: 7220, top: 8000 }];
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
  circuit.components[0].connections = ESP.pins.map(pin => ({ pin: pin.number, net: pin.name === 'GND' ? 'GND' : pin.name === '3V3' ? '3V3' : ['EN', 'GPIO8', 'GPIO9'].includes(pin.name) ? pin.name : pin.name === 'GPIO0' ? 'ALERT' : null }));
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
  { ref: 'U1', x: 1000, y: 700, rotation: 0 }, { ref: 'U2', x: 400, y: 400, rotation: 0 }, { ref: 'J1', x: 1500, y: 900, rotation: 0 }, { ref: 'U3', x: 1600, y: 400, rotation: 0 },
  { ref: 'R1', x: 300, y: 1000, rotation: 0 }, { ref: 'R2', x: 500, y: 1000, rotation: 0 }, { ref: 'C1', x: 300, y: 1150, rotation: 0 }, { ref: 'C2', x: 600, y: 1150, rotation: 0 }, { ref: 'C3', x: 800, y: 400, rotation: 0 },
  ...['C4', 'C5', 'C6', 'C7'].map((ref, index) => ({ ref, x: 1400 + index * 150, y: 600, rotation: 0 })),
  ...['R3', 'R4', 'R5', 'R6'].map((ref, index) => ({ ref, x: 1400 + index * 150, y: 1250, rotation: 0 })),
  { ref: 'R7', x: 1400, y: 700, rotation: 0 },
] });

test('eighteen symbols fit on one sheet: a row of two-terminal parts is only as tall as the parts in it', async () => {
  const model = fakeModel();
  const eda = fakeEda([{ partNumber: 'C55111723', symbolPins: TYPE_C_PINS, footprintPads: TYPE_C_PADS }]);
  const typeC = { supplierPart: 'C55111723', title: 'Type-C 16P', manufacturerPart: 'TYPE-C-TEST', crossCheck: { status: 'match' }, knowledge: { supplyV: null, pins: TYPE_C_PINS.map(pin => ({ number: pin.pinNumber, name: pin.pinName, kind: pin.pinName === 'EH' ? 'ground' : 'io' })), facts: [] } };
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
  model.enqueue({ wish2pcb_circuit: [mixed], wish2pcb_layout: [{ ...layout(false), placements: [...layout(false).placements, { ref: 'R3', x: 300, y: 1300, rotation: 0 }] }] });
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
  assert.match(model.inputs[0].context.passives, /电容的 package 只填 0603 或 0805/);

  const bad = board();
  bad.components.find(component => component.ref === 'C1').part.package = 'X5R';
  model.enqueue({ wish2pcb_circuit: [bad] });
  const failed = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, maxRounds: 1 })(REQUIREMENT, { requestText: REQUEST });
  assert.equal(failed.status, 'design_failed');
  assert.match(failed.errors.join('\n'), /C1: 无法识别的封装“X5R”；package 只填封装尺寸，如 0603 或 0805/);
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

test('a question from the model goes to the user before anything is designed or written', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  model.enqueue({ wish2pcb_circuit: [{ ...board(), summary: '', components: [], bindings: { functions: [], connections: [] }, questions: ['这块板要输出多少伏？', 'x'.repeat(1000)] }] });
  const result = await createDesigner({ sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke })(REQUIREMENT, { requestText: REQUEST });
  assert.equal(result.status, 'needs_clarification');
  assert.deepEqual(result.questions, ['这块板要输出多少伏？', 'x'.repeat(300)]);
  assert.equal(eda.calls.length, 0);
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
const switchLayout = () => ({ ...layout(false), placements: [...layout(false).placements, { ref: 'U3', x: 1500, y: 400, rotation: 0 }, { ref: 'C4', x: 1000, y: 400, rotation: 0 }] });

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
      return needs.map(need => ({ need, queries: ['负载开关 SOT-23-5'], candidates: SWITCH_CANDIDATES, choice: SWITCH_CANDIDATES[0], onboarding: { status: 'learned', crossCheck: { status: 'match' }, entryPath: 'devices.local/C382319.json' }, status: 'learned', reason: null }));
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

test('a device that cannot be had comes back to the model with the candidates that were considered, and a design that keeps needing it is reported', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const asked = [];
  model.enqueue({ wish2pcb_circuit: [withSwitch(describedSwitch()), withSwitch(describedSwitch())] });
  const result = await createDesigner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, maxRounds: 2,
    learn: async needs => { asked.push(needs); return needs.map(need => ({ need, queries: ['负载开关'], candidates: [{ supplierPart: 'C1', title: 'buck A' }, { supplierPart: 'C2', title: 'buck B' }], choice: null, onboarding: null, status: 'not_found', reason: '候选的效率最高 95%' })); },
  })(REQUIREMENT, { requestText: REQUEST });

  assert.equal(result.status, 'design_failed');
  assert.equal(result.stage, 'circuit');
  assert.equal(asked.length, 1);
  assert.match(model.inputs[1].context.feedback.join('\n'), /U3: 没有找到可用的“5 V 电子负载开关，SOT-23-5”：候选的效率最高 95%。考虑过的候选：C1 buck A、C2 buck B。请换一种可用器件能实现的方案/);
  assert.match(result.errors.join('\n'), /没有找到可用的/);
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
const powerBoard = (regulator, inductor = null) => ({
  summary: '把 5 V 降到 3.3 V', questions: [], power: [{ net: 'VBUS', voltageV: 5 }, { net: '3V3', voltageV: 3.3 }], nets: ['VBUS', '3V3', 'GND', ...(inductor ? ['SW'] : [])],
  components: [regulator, passive('C1', 'capacitor', '10uF', 'VBUS', 'GND'), passive('C2', 'capacitor', '10uF', '3V3', 'GND'), ...(inductor ? [inductor] : [])],
  bindings: { functions: [{ index: 0, refs: ['U1', 'C1', 'C2', ...(inductor ? ['L1'] : [])] }], connections: [] },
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
const powerLayout = () => ({ outline: { left: 0, right: 1200, bottom: 0, top: 900 }, keepouts: [], placements: [{ ref: 'U1', x: 300, y: 450, rotation: 0 }, { ref: 'C1', x: 600, y: 450, rotation: 0 }, { ref: 'C2', x: 900, y: 450, rotation: 0 }, { ref: 'L1', x: 1000, y: 700, rotation: 0 }] });

test('a current the user asked for sends a too-small regulator back, and the device learned in its place is checked against it', async () => {
  const model = fakeModel();
  const eda = fakeEda();
  const entries = [];
  model.enqueue({ wish2pcb_circuit: [powerBoard(smallRegulator()), powerBoard(describedRegulator()), powerBoard(wiredBuck(), describedInductor()), powerBoard(wiredBuck(), inductorPart())], wish2pcb_layout: [powerLayout()] });
  const result = await createDesigner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl: model.fetchImpl, invoke: eda.invoke, learnedDevices: () => entries,
    learn: async needs => needs.map(need => {
      const entry = need.includes('电感') ? INDUCTOR_ENTRY : BUCK_ENTRY;
      entries.push(entry);
      const candidate = { supplierPart: entry.supplierPart, title: entry.title };
      return { need, queries: ['…'], candidates: [candidate], choice: candidate, onboarding: { status: 'learned', crossCheck: { status: 'match' }, entryPath: `devices.local/${entry.supplierPart}.json`, runId: null }, status: 'learned', reason: null };
    }),
  })(POWER_REQUIREMENT, { requestText: POWER_REQUEST });

  assert.equal(result.status, 'planned');
  // Each learned part comes back with its pins to connect, and the inductor leaves SW with one pin until it is wired.
  assert.deepEqual(result.design.history.map(round => [round.stage, round.attempt, round.errors.length]), [['circuit', 1, 1], ['circuit', 2, 7], ['circuit', 3, 3], ['circuit', 4, 0], ['layout', 1, 0]]);
  // The 500 mA regulator was refused for the user's 2 A, by name; the model then asked for a bigger part.
  assert.match(result.design.history[0].errors[0], /需求“输出电流 2 A”没有满足：3V3：U1 的输出电流 500 mA，不到 2 A。/);
  assert.match(model.inputs[1].context.feedback.join('\n'), /需求“输出电流 2 A”没有满足/);
  // The parts learned in its place show the model what they are and deliver, and the same check passes through the inductor.
  assert.deepEqual(model.inputs[3].context.catalog.filter(device => ['C123456', 'C780210'].includes(device.supplierPart)).map(device => [device.category, device.outputCurrentMA ?? null]), [['power_supply', 3000], ['inductor', null]]);
  assert.deepEqual(result.design.requirementChecks.checks.map(check => [check.id, check.ok]), [['functions[0]', true], ['power.输出电压', true], ['power.输出电流', true]]);
  assert.match(result.design.requirementChecks.checks[2].evidence, /^3V3：U1 的输出电流 3000 mA$/);
  assert.deepEqual([result.design.devices.U1.pinKinds['4'], result.design.devices.L1.category], ['other', 'inductor']);
  assert.equal(result.designPlan.components.find(component => component.ref === 'U1').supplierPart, 'C123456');
});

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
