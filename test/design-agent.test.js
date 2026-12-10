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
  ];
  for (const [edit, expected] of edits) {
    const broken = circuit();
    edit(broken);
    assert.match(validateCircuit(broken, CATALOG).errors.join('\n'), expected);
  }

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
function fakeEda() {
  const calls = [];
  const scriptOf = args => path.basename(args[args.indexOf('--code-file') + 1]);
  return { calls, scriptOf, invoke: (executable, args) => {
    calls.push(args);
    const input = JSON.parse(args[args.indexOf('--args') + 1]);
    const value = scriptOf(args) === 'select-passives.js'
      ? { readOnly: true, parts: input.parts.map(part => ({ ref: part.ref, candidates: part.candidates.filter(name => PARTS[name]).map(name => libraryCandidate(name)) })) }
      : { readOnly: true, devices: input.partNumbers.map(partNumber => ({ partNumber,
        symbolPins: LIBRARY.find(device => device.partNumber === partNumber)?.symbolPins ?? PASSIVE_PINS,
        footprintPads: LIBRARY.find(device => device.partNumber === partNumber)?.footprintPads ?? PASSIVE_PADS })) };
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
  schemaVersion: 2, description: REQUEST, power: { inputVoltageV: null, outputVoltageV: null }, constraints: {},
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
