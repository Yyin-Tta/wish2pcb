'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { candidateNames, capacitanceCode, resistanceCode, selectPassives } = require('../src/passive-selection');
const { placementIssues, rectangleGap } = require('../src/placement-check');
const { routableNets, validateDesignIr } = require('../src/design-ir');

// Library geometry recorded from the live EDA on 2026-12-09 (mil).
const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'library-geometry-2026-12-09.json'), 'utf8')).geometry.devices;
const esp32 = recorded.find(device => device.partNumber === 'C41349510');
const sht30 = recorded.find(device => device.partNumber === 'C77361');
// A two-pin part as the live library returned 0603 resistors on 2026-12-10 (mil).
const resistor = { partNumber: 'C-RES', footprintPads: [{ padNumber: '1', x: -30, y: 0, width: 32, height: 34 }, { padNumber: '2', x: 30, y: 0, width: 32, height: 34 }] };
const devices = [esp32, sht30, resistor];

const connection = (symbolPin, net) => ({ symbolPin, netlistPins: [symbolPin], ...(net === null ? { type: 'no_connect' } : { type: 'net', net }) });
const part = (ref, supplierPart, connections) => ({ ref, supplierPart, placement: { x: 100, y: 100 }, connections });
const resistorPart = (ref, first, second) => part(ref, 'C-RES', [connection('1', first), connection('2', second)]);
const withPcb = (components, pcb = {}) => ({
  schema: 'wish2pcb.design-ir', version: 1, designId: 'test', templateId: 'test',
  blocks: [{ id: 'b', type: 't', componentRefs: components.map(component => component.ref), ports: {} }],
  rails: [{ name: 'A', kind: 'power', nominalVoltageV: 3.3 }],
  nets: [{ name: 'A', kind: 'power' }, { name: 'GND', kind: 'ground' }],
  components,
  pcb: { units: 'mil', outline: { left: 0, right: 1000, bottom: 0, top: 1000 }, placements: {}, routeNets: routableNets({ components }), ...pcb },
});
const ready = components => validateDesignIr(withPcb(components)).status === 'ready';

test('Passive part numbers follow the library naming rules and a part is chosen only when every attribute matches', () => {
  assert.equal(resistanceCode(10000), '1002');
  assert.equal(resistanceCode(4700), '4701');
  assert.equal(resistanceCode(47), null);
  assert.equal(capacitanceCode(100000), '104');
  assert.equal(capacitanceCode(1000000), '105');
  assert.deepEqual(candidateNames({ kind: 'resistor', ohms: 10000, package: '0603' }), ['0603WAF1002T5E']);
  assert.deepEqual(candidateNames({ kind: 'capacitor', pF: 1000000, package: '0603' }), ['CC0603KRX7R9BB105', 'CL10A105KB8NNNC', 'CL10A105KP8NNNC']); // every series known for the package
  assert.deepEqual(candidateNames({ kind: 'capacitor', pF: 10000000, package: '0805' }), ['CL21A106KAYNNNE']); // 10 µF, the ESP32-C3 decoupling the Agent could not select before
  assert.deepEqual(candidateNames({ kind: 'capacitor', pF: 100000, package: '1206' }), []);

  const spec = { ref: 'R4', kind: 'resistor', ohms: 10000, package: '0603' };
  const good = { supplierPart: 'C25804', name: '0603WAF1002T5E', manufacturerPart: '0603WAF1002T5E', manufacturer: 'UNI-ROYAL', attributes: { Value: '10kΩ', Tolerance: '±1%', 'Supplier Footprint': '0603', 'JLCPCB Part Class': 'Basic Part' }, symbolPins: [{ pinNumber: '1' }, { pinNumber: '2' }], footprintPads: [{ padNumber: '1' }, { padNumber: '2' }] };
  const wrongValue = { ...good, supplierPart: 'C-x', attributes: { ...good.attributes, Value: '1kΩ' } };
  const extended = { ...good, supplierPart: 'C-y', attributes: { ...good.attributes, 'JLCPCB Part Class': 'Extended Part' } };
  const [chosen] = selectPassives([spec], [{ ref: 'R4', candidates: [wrongValue, extended, good] }]);
  assert.equal(chosen.status, 'selected');
  assert.equal(chosen.supplierPart, 'C25804');
  assert.deepEqual(chosen.considered.map(item => item.reasons.length), [1, 1, 0]);
  assert.equal(selectPassives([spec], [{ ref: 'R4', candidates: [wrongValue] }])[0].status, 'no_match');
  assert.equal(selectPassives([spec], [])[0].status, 'no_match'); // no known series covers the spec

  // A library record without manufacturer data, as the live library returns for 10 µF 0603 X5R: rejected, and the
  // reasons name what is missing instead of comparing against an unspecified minimum voltage.
  const bare = { supplierPart: 'C9900126666', name: 'CL10A106KB8NNNC', attributes: {} };
  const [capacitor] = selectPassives([{ ref: 'C9', kind: 'capacitor', pF: 10000000, package: '0603', dielectric: 'X5R' }], [{ ref: 'C9', candidates: [bare] }]);
  assert.equal(capacitor.status, 'no_match');
  assert.ok(capacitor.considered[0].reasons.includes('耐压未知'));
  assert.ok(!capacitor.considered[0].reasons.some(reason => reason.includes('undefined')));
});

// The library returned C15850 on 2026-12-10 as a real basic 10 µF 0805 whose library name carries the LCSC number
// as a suffix. Matching the name exactly had rejected it, which is why 10 µF could not be selected.
test('a real basic part whose library name ends in its LCSC number is selectable; the voltage asked for and a stable dielectric are still enforced', () => {
  const spec = { ref: 'C5', kind: 'capacitor', pF: 10000000, package: '0805', minVoltageV: 6.6 };
  const library = [
    { supplierPart: 'C2980800', name: 'CL21A106KAYNNNE', manufacturerPart: 'CL21A106KAYNNNE', manufacturer: null, attributes: { 'Supplier Footprint': '0805' }, symbolPins: [{ pinNumber: '1' }, { pinNumber: '2' }], footprintPads: [{ padNumber: '1' }, { padNumber: '2' }] },
    { supplierPart: 'C2922480', name: 'CL21A106KAYNNNE_C2922480', manufacturerPart: 'CL21A106KAYNNNE', manufacturer: 'SAMSUNG(三星)', attributes: { Value: '10uF', 'Voltage Rating': '25V', 'Temperature Coefficient': 'X5R', 'JLCPCB Part Class': 'Extended Part', 'Supplier Footprint': '0805' }, symbolPins: [{ pinNumber: '1' }, { pinNumber: '2' }], footprintPads: [{ padNumber: '1' }, { padNumber: '2' }] },
    { supplierPart: 'C15850', name: 'CL21A106KAYNNNE_C15850', manufacturerPart: 'CL21A106KAYNNNE', manufacturer: 'SAMSUNG(三星)', attributes: { Value: '10uF', 'Tolerance': '±10%', 'Voltage Rating': '25V', 'Temperature Coefficient': 'X5R', 'JLCPCB Part Class': 'Basic Part', 'Supplier Footprint': '0805' }, symbolPins: [{ pinNumber: '1' }, { pinNumber: '2' }], footprintPads: [{ padNumber: '1' }, { padNumber: '2' }] },
  ];
  const [chosen] = selectPassives([spec], [{ ref: 'C5', candidates: library }]);
  assert.equal(chosen.status, 'selected');
  assert.equal(chosen.supplierPart, 'C15850');
  assert.ok(chosen.considered[0].reasons.includes('不是带厂商信息的真实料号'));
  assert.ok(chosen.considered[1].reasons.includes('不是基础库器件（Extended Part）'));

  // The designer does not name a dielectric: any X-class MLCC is fine, Y5V is not.
  const tenVolt = { ...library[2], supplierPart: 'C19702', name: 'CL10A106KP8NNNC', manufacturerPart: 'CL10A106KP8NNNC', attributes: { ...library[2].attributes, 'Voltage Rating': '10V', 'Supplier Footprint': '0603' } };
  const y5v = { ...tenVolt, supplierPart: 'C-y5v', attributes: { ...tenVolt.attributes, 'Temperature Coefficient': 'Y5V' } };
  const [anyStable] = selectPassives([{ ref: 'C6', kind: 'capacitor', pF: 10000000, package: '0603', minVoltageV: 6.6 }], [{ ref: 'C6', candidates: [y5v, tenVolt] }]);
  assert.equal(anyStable.status, 'selected');
  assert.equal(anyStable.supplierPart, 'C19702');
  assert.ok(anyStable.considered[0].reasons.some(reason => reason.includes('介质 Y5V 不是')));
  // Twice the voltage of a 5 V rail is more than a 10 V part is allowed to cover here.
  const [tooLow] = selectPassives([{ ref: 'C7', kind: 'capacitor', pF: 10000000, package: '0603', minVoltageV: 11 }], [{ ref: 'C7', candidates: [tenVolt] }]);
  assert.equal(tooLow.status, 'no_match');
  assert.ok(tooLow.considered[0].reasons.includes('耐压 10V 低于 11 V'));
});

test('Placement pre-check compares real library footprints: spacing between components and pads inside the board', () => {
  const build = (x2, rotation = 0) => withPcb([resistorPart('R1', 'A', 'GND'), resistorPart('R2', 'A', 'GND')], { placements: { R1: { x: 200, y: 200, rotation: 0 }, R2: { x: x2, y: 200, rotation } } });
  assert.deepEqual(placementIssues(build(400), devices), []);
  const [issue] = placementIssues(build(300), devices); // 100 mil apart leaves 8 mil between the pads
  assert.equal(issue.kind, 'pad_clearance');
  assert.deepEqual(issue.refs, ['R1', 'R2']);
  assert.deepEqual(placementIssues(build(300, 90), devices), []); // turned across, the pads no longer face each other
  assert.ok(placementIssues(build(990), devices).some(item => item.kind === 'pad_outside_outline' && item.ref === 'R2'));
  assert.equal(placementIssues(build(400), [resistor]).filter(item => item.kind === 'missing_footprint').length, 0);
  assert.equal(rectangleGap({ x: 0, y: 0, halfW: 10, halfH: 10 }, { x: 30, y: 0, halfW: 10, halfH: 10 }), 10);
  assert.equal(rectangleGap({ x: 0, y: 0, halfW: 10, halfH: 10 }, { x: 5, y: 5, halfW: 10, halfH: 10 }), 0);
});

test('Design IR validation: structure, PCB section, keepouts, and the antenna rule', () => {
  const parts = [resistorPart('R1', 'A', 'GND'), resistorPart('R2', 'A', 'GND')];
  const check = pcb => validateDesignIr(withPcb(parts, { placements: { R1: { x: 200, y: 200, rotation: 0 }, R2: { x: 400, y: 200, rotation: 0 } }, ...pcb }));
  assert.equal(check({}).status, 'ready');
  assert.equal(validateDesignIr(withPcb(parts, { placements: { R1: { x: 200, y: 200 }, R2: { x: 400, y: 200, rotation: 0 } } })).status, 'invalid'); // R1 has no rotation
  assert.match(check({ routeNets: [] }).errors.join(' '), /routeNets must include A/);
  assert.match(check({ outline: { left: 0, right: 300, bottom: 0, top: 1000 } }).errors.join(' '), /R2 lies outside pcb.outline/);
  assert.match(check({ keepouts: [{ name: 'k', left: 0, right: 100, bottom: 0, top: 2000 }] }).errors.join(' '), /keepouts must list named bounds inside the outline/);
  assert.match(check({ keepouts: [{ name: 'k', left: 0, right: 300, bottom: 0, top: 1000 }] }).errors.join(' '), /R1 sits inside a keepout/);

  const module = { ref: 'U3', supplierPart: 'C41349510', placement: { x: 100, y: 100 }, connections: [connection('3', 'A'), connection('36', 'GND'), connection('8', 'GND')] };
  const antenna = extra => withPcb([module, resistorPart('R1', 'A', 'GND')], {
    placements: { U3: { x: 500, y: 600, rotation: 180 }, R1: { x: 100, y: 100, rotation: 0 } },
    keepouts: [{ name: 'antenna', left: 200, right: 800, bottom: 0, top: 200 }],
    antenna: { ref: 'U3', pads: ['36'], keepout: 'antenna', reach: { x: 270, y: 340 }, ...extra },
  });
  assert.equal(validateDesignIr(antenna({})).status, 'ready');
  assert.match(validateDesignIr(antenna({ pads: ['3', '99'] })).errors.join(' '), /antenna must name a component and a non-empty list of its pins/);
  assert.match(validateDesignIr(antenna({ keepout: 'missing' })).errors.join(' '), /name of a declared keepout/);
  const crowded = antenna({});
  crowded.pcb.placements.R1 = { x: 500, y: 400, rotation: 0 }; // inside the module's antenna reach
  assert.match(validateDesignIr(crowded).errors.join(' '), /R1 lies inside the antenna reach of U3/);
});
