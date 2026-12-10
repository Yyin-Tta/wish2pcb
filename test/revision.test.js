'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkScope, deliveredDesign, diffDesigns, diffPlacement, inPlaceTarget, loadDeliveredDesign, scopeErrors } = require('../src/revision');
const { compileExpectedNetlist, routableNets } = require('../src/design-ir');

const pin = (symbolPin, net) => ({ symbolPin, netlistPins: [symbolPin], ...(net === null ? { type: 'no_connect' } : { type: 'net', net }) });
const sensor = alertNet => [
  pin('1', 'SDA'), pin('2', 'GND'), pin('3', alertNet), pin('5', '3V3'), pin('8', 'GND'), pin('9', 'GND'),
];
const resistor = (ref, supplierPart, first, second) => ({ ref, supplierPart, placement: { x: 400, y: 100 }, connections: [pin('1', first), pin('2', second)] });
// Version one of a small board; `extra` is what a later version adds or changes.
const design = (components, extra = {}) => ({
  schema: 'wish2pcb.design-ir', version: 1, designId: 'test', templateId: 'test',
  blocks: [{ id: 'design', type: 'model_designed', componentRefs: components.map(component => component.ref), ports: {} }],
  rails: [{ name: '3V3', kind: 'power', nominalVoltageV: 3.3 }],
  nets: [{ name: '3V3', kind: 'power' }, { name: 'GND', kind: 'ground' }, { name: 'SDA', kind: 'signal' }, { name: 'ALERT', kind: 'signal' }],
  components,
  pcb: {
    units: 'mil', outline: { left: 0, right: 2000, bottom: 0, top: 2000 }, routeNets: [], keepouts: [],
    placements: Object.fromEntries(components.map(component => [component.ref, { x: 600, y: 600, rotation: 0 }])),
    ...extra,
  },
});
const v1 = () => design([{ ref: 'U1', supplierPart: 'C77361', placement: { x: 100, y: 100 }, connections: sensor(null) }, resistor('R1', 'C25804', '3V3', 'SDA')]);
// Version two: the sensor's ALERT pin is grounded (rewired) and a pull-up is added from 3V3 to a new ALERT net,
// so the 3V3 rail gains a pin as well.
const v2 = () => design([{ ref: 'U1', supplierPart: 'C77361', placement: { x: 100, y: 100 }, connections: sensor('GND') }, resistor('R1', 'C25804', '3V3', 'SDA'), resistor('R2', 'C25804', '3V3', 'ALERT')]);
const ready = ir => { ir.pcb.routeNets = routableNets(ir); return ir; };
const state = ir => ({ netlist: compileExpectedNetlist(ready(ir)), parts: Object.fromEntries(ir.components.map(component => [component.ref, component.supplierPart])) });

test('the change plan names what a revision added, removed, replaced and rewired, and which nets that touches', () => {
  const plan = diffDesigns(state(v1()), state(v2()));
  assert.deepEqual(plan.components, { added: ['R2'], removed: [], replaced: [], rewired: ['U1'], unchanged: ['R1'] });
  assert.deepEqual(plan.touchedRefs, ['R2', 'U1']);
  assert.deepEqual(plan.nets, { added: ['ALERT'], removed: [], changed: ['3V3', 'GND'] });
  assert.deepEqual(plan.touchedNets, ['3V3', 'ALERT', 'GND']);

  const back = diffDesigns(state(v2()), state(v1()));
  assert.deepEqual(back.components, { added: [], removed: ['R2'], replaced: [], rewired: ['U1'], unchanged: ['R1'] });
  // A component swapped for another library part with the same wiring counts as replaced, not unchanged.
  const swapped = v2();
  swapped.components[1].supplierPart = 'C21190';
  assert.deepEqual(diffDesigns(state(v2()), state(swapped)).components.replaced, ['R1']);
  assert.deepEqual(diffDesigns(state(v1()), state(v1())).touchedRefs, []);
});

test('the plan says which positions, outline and keepouts differ', () => {
  const later = v2();
  later.pcb.placements.R1 = { x: 700, y: 600, rotation: 90 };
  later.pcb.outline = { left: 0, right: 2400, bottom: 0, top: 2000 };
  later.pcb.keepouts = [{ name: 'antenna', left: 0, right: 2400, bottom: 1600, top: 2000 }];
  assert.deepEqual(diffPlacement(ready(v1()), ready(later)), { moved: ['R1'], outlineChanged: true, keepoutsChanged: true });
  assert.deepEqual(diffPlacement(ready(v1()), ready(v2())), { moved: [], outlineChanged: false, keepoutsChanged: false });
});

test('what the revision changed has to stay inside what the model said it would change', () => {
  const plan = { ...diffDesigns(state(v1()), state(v2())), placement: { moved: [], outlineChanged: false } };
  assert.deepEqual(scopeErrors(plan, { refs: ['R2', 'U1'], nets: ['3V3', 'ALERT', 'GND'] }), []);
  const [refError, netError] = scopeErrors(plan, { refs: ['R2'], nets: ['ALERT'] });
  assert.match(refError, /却不在你声明的改动清单 changes\.refs 里：U1/);
  assert.match(netError, /却不在 changes\.nets 里：3V3、GND/);
  // A revision that changes nothing at all did not carry out the request.
  const noop = { ...diffDesigns(state(v1()), state(v1())), placement: { moved: [], outlineChanged: false } };
  assert.deepEqual(scopeErrors(noop, { refs: [], nets: [] }), ['新设计和上一版完全一样，修改要求没有落实。']);
  // A revision that only moves something is a real change.
  assert.deepEqual(scopeErrors({ ...noop, placement: { moved: ['R1'], outlineChanged: false } }, { refs: [], nets: [] }), []);
});

test('after the revision was written, the read-back netlist may differ from the one read before only on the plan', () => {
  const before = compileExpectedNetlist(ready(v1()));
  const after = compileExpectedNetlist(ready(v2()));
  const within = checkScope(before, after, ['R2', 'U1'], ['3V3', 'ALERT', 'GND']);
  assert.equal(within.ok, true);
  assert.deepEqual(within.changedComponents, [{ ref: 'R2', change: 'added' }, { ref: 'U1', change: 'changed' }]);
  assert.deepEqual(within.changedNets, ['3V3', 'ALERT', 'GND']);

  const outside = checkScope(before, after, ['R2'], ['3V3', 'ALERT', 'GND']);
  assert.equal(outside.ok, false);
  assert.match(outside.errors.join('\n'), /器件 U1 不在改动清单里，但回读的网表变了/);
  const strayNet = checkScope(before, { ...after, R1: { ...after.R1, '2': 'OTHER' } }, ['R2', 'U1', 'R1'], ['3V3', 'ALERT', 'GND']);
  assert.equal(strayNet.ok, false);
  assert.match(strayNet.errors.join('\n'), /网络 OTHER 不在改动清单里/);
  // Unconnected pins read back as empty strings on both sides and are not nets.
  assert.equal(checkScope(before, before, [], []).ok, true);
});

test('the design a run delivered is taken from its record, or rebuilt from what an older record holds', () => {
  const circuit = { summary: 'v1', components: [{ ref: 'R1' }], bindings: {} };
  const layout = { outline: {}, keepouts: [], placements: [{ ref: 'R1', x: 1, y: 2, rotation: 0 }] };
  const result = {
    status: 'manufacturing_exported',
    requirements: { functions: [{ type: 'led', count: 1, device: null }], connections: [], power: {} },
    execution: {
      project: { uuid: 'p1', friendlyName: 'wish2pcb design mxh000000', schematicUuid: 's1', schematicName: 'SCH', pageName: 'P1' },
      pcb: { pcbUuid: 'pcb1', boardName: 'BOARD' },
      design: { passives: [{ ref: 'R1', supplierPart: 'C25804' }] },
      designPlan: ready(v1()),
    },
  };
  const rounds = [
    { stage: 'circuit', attempt: 1, errors: ['x'], output: { summary: 'discarded' } },
    { stage: 'circuit', attempt: 2, errors: [], output: circuit },
    { stage: 'layout', attempt: 1, errors: [], output: layout },
  ];
  const delivered = deliveredDesign(result, rounds, 'a board');
  assert.equal(delivered.request, 'a board');
  assert.equal(delivered.circuit, circuit);
  assert.equal(delivered.designPlan, result.execution.designPlan);
  assert.equal(deliveredDesign({ ...result, status: 'verification_failed' }, rounds, 'a board'), null);

  // A record with the delivered design in it is read as it is.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-revision-'));
  try {
    const record = path.join(directory, 'design-run.json');
    fs.writeFileSync(record, JSON.stringify({ status: 'manufacturing_exported', request: 'a board', result, rounds, delivered }));
    assert.equal(loadDeliveredDesign(record).designPlan.components.length, 2);

    // A record from before the field existed: the model's last accepted output, and the IR of the EDA run next to it.
    const { designPlan, ...executionWithoutPlan } = result.execution;
    fs.writeFileSync(record, JSON.stringify({ status: 'manufacturing_exported', request: 'a board', result: { ...result, execution: executionWithoutPlan }, rounds }));
    fs.mkdirSync(path.join(directory, 'agent-run'));
    fs.writeFileSync(path.join(directory, 'agent-run', 'design-ir.json'), JSON.stringify(ready(v2())));
    const rebuilt = loadDeliveredDesign(record);
    assert.deepEqual(rebuilt.circuit, circuit);
    assert.equal(rebuilt.designPlan.components.length, 3);
    assert.equal(rebuilt.record, record);

    // Nothing to revise from when the run did not export, or when the pieces are missing.
    fs.writeFileSync(record, JSON.stringify({ status: 'verification_failed', result: { status: 'verification_failed' }, rounds: [] }));
    assert.throws(() => loadDeliveredDesign(record), /没有导出成功/);
    fs.writeFileSync(record, JSON.stringify({ status: 'manufacturing_exported', request: 'a board', result: { execution: { project: { uuid: 'p1' } } }, rounds: [] }));
    assert.throws(() => loadDeliveredDesign(record), /没有可用的交付设计（缺少/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('the in-place target carries the identity of the delivered board, its netlist, and what the plan allows', () => {
  const delivered = { project: { uuid: 'p1', friendlyName: 'wish2pcb design mxh000000', schematicUuid: 's1', schematicName: 'SCH', pageName: 'P1' }, pcb: { pcbUuid: 'pcb1', boardName: 'BOARD' }, designPlan: ready(v1()) };
  const target = inPlaceTarget(delivered, diffDesigns(state(v1()), state(v2())));
  assert.deepEqual(target, {
    projectUuid: 'p1', friendlyName: 'wish2pcb design mxh000000', schematicUuid: 's1', schematicName: 'SCH', pageName: 'P1', pcbUuid: 'pcb1', boardName: 'BOARD',
    previousDesignPlan: ready(v1()), previousNetlist: compileExpectedNetlist(ready(v1())), baselineNetlist: null,
    allowedRefs: ['R2', 'U1'], allowedNets: ['3V3', 'ALERT', 'GND'],
  });
});
