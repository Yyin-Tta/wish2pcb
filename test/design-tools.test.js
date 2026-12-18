'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { candidateNames, capacitanceCode, describeAvailable, describeFamily, familyQueries, parseFarads, parseOhms, resistanceCode, selectPassives, selectPassivesFromLibrary, unavailableAdvice } = require('../src/passive-selection');
const { placementIssues, rectangleGap, outsideOutline } = require('../src/placement-check');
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
  // Three significant digits and a multiplier, a letter below one volt's worth of ohms: 0805W8F470JT5E is 47 Ω,
  // 1206W4F200LT5E is the 0.2 Ω sense resistor of a battery protection board, and 0603WAF0000T5E is a jumper.
  assert.deepEqual([47, 178, 1, 0.3, 0.02, 0, 2200000].map(resistanceCode), ['470J', '1780', '100K', '300L', '200M', '0000', '2204']);
  assert.deepEqual([candidateNames({ kind: 'resistor', ohms: 0.3, package: '0805' }), candidateNames({ kind: 'resistor', ohms: 0, package: '0402' }), candidateNames({ kind: 'resistor', ohms: 10000, package: '1206' })], [['0805W8F300LT5E'], ['0402WGF0000TCE'], ['1206W4F1002T5E']]);
  assert.equal(parseOhms('300mΩ'), 0.3);
  assert.equal(capacitanceCode(100000), '104');
  assert.equal(capacitanceCode(1000000), '105');
  assert.deepEqual(candidateNames({ kind: 'resistor', ohms: 10000, package: '0603' }), ['0603WAF1002T5E']);
  assert.deepEqual(candidateNames({ kind: 'capacitor', pF: 1000000, package: '0603' }), ['CC0603KRX7R9BB105', 'CL10A105KB8NNNC', 'CL10A105KP8NNNC', 'CL10C105JB8NNNC', 'CL10B105KB8NNNC', '0603B105K500NT', 'CL10A105KO8NNNC', '0603B105K101NT']); // every series known for the package
  assert.deepEqual(candidateNames({ kind: 'capacitor', pF: 10000000, package: '0805' }), ['CL21A106KAYNNNE', 'CC0805KRX7R9BB106', '0805B106K500NT', '0805B106K101NT']); // 10 µF, the ESP32-C3 decoupling the Agent could not select before
  // 1 nF in 0603 is a basic part only in a series added on 2026-12-11; the series known before hold it as extended parts.
  assert.ok(candidateNames({ kind: 'capacitor', pF: 1000, package: '0603' }).includes('CL10B102KB8NNNC'));
  assert.ok(candidateNames({ kind: 'capacitor', pF: 10000, package: '0603' }).includes('0603B103K500NT'));
  assert.deepEqual(candidateNames({ kind: 'capacitor', pF: 100000, package: '1206' }), ['1206B104K500NT', '1206B104K250NT', '1206B104K101NT']); // 1206 is asked for by name since 2026-12-11 (7 reference boards use it)
  assert.deepEqual(candidateNames({ kind: 'capacitor', pF: 100000, package: '1210' }), []); // only the family spells 1210

  const spec = { ref: 'R4', kind: 'resistor', ohms: 10000, package: '0603' };
  const good = { supplierPart: 'C25804', name: '0603WAF1002T5E', manufacturerPart: '0603WAF1002T5E', manufacturer: 'UNI-ROYAL', attributes: { Value: '10kΩ', Tolerance: '±1%', 'Supplier Footprint': '0603', 'JLCPCB Part Class': 'Basic Part' }, symbolPins: [{ pinNumber: '1' }, { pinNumber: '2' }], footprintPads: [{ padNumber: '1' }, { padNumber: '2' }] };
  const wrongValue = { ...good, supplierPart: 'C-x', attributes: { ...good.attributes, Value: '1kΩ' } };
  const extended = { ...good, supplierPart: 'C-y', attributes: { ...good.attributes, 'JLCPCB Part Class': 'Extended Part' } };
  const [chosen] = selectPassives([spec], [{ ref: 'R4', candidates: [wrongValue, extended, good] }]);
  assert.equal(chosen.status, 'selected');
  // Both the extended and the basic part satisfy the spec: the basic one is preferred, never required. On 2026-12-11 the
  // user set the order of priorities: meet the requirement first, loading fee and stock last.
  assert.deepEqual([chosen.supplierPart, chosen.partClass, chosen.considered.map(item => item.reasons.length)], ['C25804', 'basic', [1, 0, 0]]);
  const [onlyExtended] = selectPassives([spec], [{ ref: 'R4', candidates: [wrongValue, extended] }]);
  assert.deepEqual([onlyExtended.status, onlyExtended.supplierPart, onlyExtended.partClass], ['selected', 'C-y', 'extended']);
  assert.equal(selectPassives([spec], [{ ref: 'R4', candidates: [wrongValue] }])[0].status, 'no_match');
  assert.equal(selectPassives([spec], [])[0].status, 'no_match'); // the library gave nothing for it

  // A library record without manufacturer data, as the live library returns for 10 µF 0603 X5R: rejected, and the
  // reasons name what is missing instead of comparing against an unspecified minimum voltage.
  const bare = { supplierPart: 'C9900126666', name: 'CL10A106KB8NNNC', attributes: {} };
  const [capacitor] = selectPassives([{ ref: 'C9', kind: 'capacitor', pF: 10000000, package: '0603', dielectric: 'X5R' }], [{ ref: 'C9', candidates: [bare] }]);
  assert.equal(capacitor.status, 'no_match');
  assert.ok(capacitor.considered[0].reasons.includes('耐压未知'));
  assert.ok(!capacitor.considered[0].reasons.some(reason => reason.includes('undefined')));
});

// A real run lost a circuit round to "10µF": the model had copied the micro sign out of the chip's datasheet facts.
test('a value written with the micro sign, or without the ohm sign, is read like 10uF and 10kΩ; anything else is still refused', () => {
  // Compared in whole pF and whole ohms: 10 × 1e-6 is not exactly 1e-5 in floating point, and neither side rounds.
  const pF = value => Math.round(parseFarads(value) * 1e12);
  assert.deepEqual(['10uF', '10µF', '10μF', '10UF', ' 10 µF ', '100nF', '100pF', '1F'].map(pF), [1e7, 1e7, 1e7, 1e7, 1e7, 1e5, 100, 1e12]);
  assert.deepEqual(['10kΩ', '10k', '4.7K', '1M', '0', '330Ω'].map(value => Math.round(parseOhms(value))), [1e4, 1e4, 4.7e3, 1e6, 0, 330]);
  for (const unreadable of [undefined, '', 'about 10uF', '10uF 10%', '10 µF ±10%', 'x10uF']) assert.equal(parseFarads(unreadable), null, String(unreadable));
  for (const unreadable of [undefined, '', 'R4', '1R0', '10k 1%', '10kΩ 1%', '100n']) assert.equal(parseOhms(unreadable), null, String(unreadable));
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
  // The extended twin satisfies the spec as well; with only it to choose from it is selected and reported as extended.
  assert.deepEqual([chosen.considered[1].reasons, chosen.partClass], [[], 'basic']);
  const [extendedOnly] = selectPassives([spec], [{ ref: 'C5', candidates: library.slice(0, 2) }]);
  assert.deepEqual([extendedOnly.status, extendedOnly.supplierPart, extendedOnly.partClass], ['selected', 'C2922480', 'extended']);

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

  // 100 pF in 0603 is a basic part only in C0G, which is as stable as an X-class MLCC.
  const c0g = { supplierPart: 'C1653', name: 'CL10C101JB8NNNC', manufacturerPart: 'CL10C101JB8NNNC', manufacturer: 'SAMSUNG(三星)', attributes: { Value: '100pF', Tolerance: '±5%', 'Voltage Rating': '50V', 'Temperature Coefficient': 'C0G', 'JLCPCB Part Class': 'Basic Part', 'Supplier Footprint': '0603' }, symbolPins: [{ pinNumber: '1' }, { pinNumber: '2' }], footprintPads: [{ padNumber: '1' }, { padNumber: '2' }] };
  assert.equal(selectPassives([{ ref: 'C8', kind: 'capacitor', pF: 100, package: '0603', minVoltageV: 6.6 }], [{ ref: 'C8', candidates: [c0g] }])[0].status, 'selected');

  // 22 pF, a crystal's load capacitor. Until 2026-12-13 the Agent could not spell its name, and told the model the
  // library held no such thing: the value is the two digits and the power is 0.
  const load = { ...c0g, name: 'CL10C220JB8NNNC', manufacturerPart: 'CL10C220JB8NNNC', attributes: { ...c0g.attributes, Value: '22pF' } };
  assert.deepEqual([22, 12, 5].map(capacitanceCode), ['220', '120', null]);
  assert.ok(candidateNames({ kind: 'capacitor', pF: 22, package: '0603' }).includes('CL10C220JB8NNNC'));
  assert.equal(selectPassives([{ ref: 'C9', kind: 'capacitor', pF: 22, package: '0603', minVoltageV: 6.6 }], [{ ref: 'C9', candidates: [load] }])[0].supplierPart, 'C1653');
});

// Each of these values cost a design round before: the model asked for it and only then learned that the basic
// library does not hold it. It is now told what the basic library holds, and where to go when nothing can be had.
// On 2026-12-11 the user set the order: meet the requirement first, the loading fee and the stock of extended parts
// last. So an extended part is used whenever a basic one does not satisfy the spec, and only a real dead end goes
// back to the user.
test('the model is told which passive values the basic library holds, and what to do when nothing in the library fits', () => {
  const hint = describeAvailable();
  for (const value of ['15 kΩ', '47 kΩ', '12 pF（50 V）', '22 pF（50 V）', '22 nF（50 V）', '1 µF（50 V）', '10 µF（10 V）', '10 µF（25 V）']) assert.ok(hint.includes(value), value);
  for (const value of ['16 kΩ', '150 nF', '22 µF']) assert.ok(!hint.includes(value), value);
  const advice = spec => unavailableAdvice({ minVoltageV: 6.6, ...spec });
  assert.match(advice({ kind: 'resistor', ohms: 16000, package: '0603' }), /器件库里没有找到 16 kΩ 的 0603 电阻；最接近的基础库阻值是 15 kΩ 和 18 kΩ/);
  // Below 100 Ω is selectable since 2026-12-11 (the 0.2 Ω and 0.3 Ω sense resistors of the reference boards), so it is
  // reported like any other value that was not found, with the unchecked power rating named.
  assert.match(advice({ kind: 'resistor', ohms: 68, package: '0603' }), /器件库里没有找到 68 Ω 的 0603 电阻；最接近的基础库阻值是 100 Ω。请换一个阻值或封装，电阻的功率 Agent 没有核对/);
  assert.match(advice({ kind: 'resistor', ohms: 4700, package: '2010' }), /只会在 0402、0603、0805、1206 里选电阻/);
  assert.match(advice({ kind: 'capacitor', pF: 150000, package: '0603' }), /器件库里没有找到 150 nF、耐压不低于 6\.6 V 的 0603 电容（基础库和扩展库都找了）。.*最接近的基础库容值是 100 nF 和 1 µF/);
  assert.match(advice({ kind: 'capacitor', pF: 22e6, package: '0805' }), /最接近的基础库容值是 10 µF/);
  assert.match(advice({ kind: 'capacitor', pF: 10e6, package: '0603', minVoltageV: 20 }), /基础库里有 10 µF（10 V），耐压不到它所接网络要求的 20 V；扩展库里也没有找到耐压够的/);
  // A value the library is known to hold that it did not return is not reported as absent from the library.
  assert.match(advice({ kind: 'resistor', ohms: 10000, package: '0603' }), /器件库这次没有返回 10 kΩ 的基础库电阻/);
  assert.match(advice({ kind: 'capacitor', pF: 100000, package: '0603' }), /基础库里按记录有 100 nF（50 V），这次器件库没有返回/);
  // Asked on 2026-12-11, name by name: 1.1 kΩ is an extended part, so it is not offered as a basic value.
  assert.ok(!describeAvailable().includes('1.1 kΩ'));
  assert.match(advice({ kind: 'resistor', ohms: 1100, package: '0603' }), /器件库里没有找到 1\.1 kΩ 的 0603 电阻；最接近的基础库阻值是 1 kΩ 和 1\.2 kΩ/);
  // Twice 55 V is more than the library holds for a 1 µF 0805 at any class. Lowering the voltage is then the only
  // thing left, and it is the user's to lower: two real runs offered relaxations the Agent cannot honour.
  const tooHigh = advice({ kind: 'capacitor', pF: 1e6, package: '0805', minVoltageV: 110 });
  assert.match(tooHigh, /器件库里没有找到 1 µF、耐压不低于 110 V 的 0805 电容（基础库和扩展库都找了）。请换一个容值或封装，或者用几只耐压够的小容值并联。.*是用户说的就不能降，请在 questions 里告诉用户，请用户降低这个电压/);
  assert.ok(!/放宽/.test(tooHigh));
});

// A capacitor outside the series known is asked for by the name of the family that spells out package, dielectric,
// voltage and value: asked for "CC0805X7R100V104" on 2026-12-11, the library returned that family's 100 nF 100 V 0805
// parts and nothing else. A search by value and voltage ("100nF 100V 0805") came back with entries carrying no attributes.
test('a capacitor is searched for in that family when the series known cannot cover it, and again when they cover it but gave nothing', () => {
  assert.deepEqual(familyQueries({ kind: 'capacitor', pF: 4.7e6, package: '0805', minVoltageV: 72 }), ['CC0805X7R100V475', 'CC0805X5R100V475']);
  // Every class up to 50 V: 22 µF in 0805 sits in the 25 V class, and a real run was told it was not to be had.
  assert.deepEqual(familyQueries({ kind: 'capacitor', pF: 22e6, package: '0805', minVoltageV: 6.6 }), ['10', '16', '25', '50'].flatMap(volts => ['X7R', 'X5R'].map(dielectric => `CC0805${dielectric}${volts}V226`)));
  assert.deepEqual(familyQueries({ kind: 'capacitor', pF: 1e7, package: '1210', minVoltageV: 6.6 }).slice(0, 2), ['CC1210X7R10V106', 'CC1210X5R10V106']);
  // From 10 pF up the value is its own code (15 pF is 150); below that it cannot be spelled.
  assert.deepEqual(familyQueries({ kind: 'capacitor', pF: 15, package: '0603', minVoltageV: 6.6, dielectric: 'C0G' }), ['CC0603C0G10V150', 'CC0603C0G16V150', 'CC0603C0G25V150', 'CC0603C0G50V150']);
  assert.deepEqual(familyQueries({ kind: 'capacitor', pF: 7, package: '0603', minVoltageV: 6.6, dielectric: 'C0G' }), []);
  assert.deepEqual(familyQueries({ kind: 'resistor', ohms: 1100, package: '0603' }), []);
  assert.match(describeFamily(), /1210：25 V 到 47 µF、50 V 到 10 µF、100 V 到 2\.2 µF/);

  // The library is a fake that answers by candidate name and by family query.
  const calls = [];
  const part = (supplierPart, manufacturerPart, attributes) => ({ supplierPart, name: manufacturerPart, manufacturerPart, manufacturer: 'ACME', symbolPins: [{ pinNumber: '1' }, { pinNumber: '2' }], footprintPads: [{ padNumber: '1' }, { padNumber: '2' }], attributes });
  const library = {
    CC0603KRX7R9BB104: part('C14663', 'CC0603KRX7R9BB104', { Value: '100nF', 'Voltage Rating': '50V', 'Temperature Coefficient': 'X7R', 'JLCPCB Part Class': 'Basic Part', 'Supplier Footprint': '0603' }),
    '0603WAF1101T5E': part('C22764', '0603WAF1101T5E', { Value: '1.1kΩ', Tolerance: '±1%', 'JLCPCB Part Class': 'Extended Part', 'Supplier Footprint': '0603' }),
    CC0805X7R50V475: part('C54916818', 'CC0805X7R50V475KN', { Value: '4.7uF', 'Voltage Rating': '50V', 'Temperature Coefficient': 'X7R', 'JLCPCB Part Class': 'Extended Part', 'Supplier Footprint': '0805' }),
    // The 0.3 Ω sense resistor of the PT4115 lamp of the open-source set, as the library spells it.
    '0805W8F300LT5E': part('C247157', '0805W8F300LT5E', { Value: '300mΩ', Tolerance: '±1%', 'JLCPCB Part Class': 'Extended Part', 'Supplier Footprint': '0805' }),
  };
  const invoke = (_executable, args) => {
    const input = JSON.parse(args[args.indexOf('--args') + 1]);
    calls.push(input.parts);
    const parts = input.parts.map(item => ({ ref: item.ref, candidates: [...(item.candidates ?? []), ...(item.queries ?? [])].filter(term => library[term]).map(term => library[term]) }));
    return { status: 0, stdout: Buffer.from(JSON.stringify({ ok: true, value: { readOnly: true, parts }, logs: [], durationMs: 1 })) };
  };
  const specs = [
    { ref: 'C1', kind: 'capacitor', pF: 100000, package: '0603', minVoltageV: 6.6 }, // a series covers it and answers by name
    { ref: 'C2', kind: 'capacitor', pF: 4.7e6, package: '0805', minVoltageV: 48 }, // a series covers it, no name answers: the family is asked
    { ref: 'R3', kind: 'resistor', ohms: 1100, package: '0603' }, // a value only the extended library holds
    { ref: 'R4', kind: 'resistor', ohms: 0.3, package: '0805' }, // below 100 Ω, spelled with a letter for the multiplier
    { ref: 'R5', kind: 'resistor', ohms: 10000, package: '2010' }, // nothing can be asked for it
  ];
  const selection = selectPassivesFromLibrary(specs, { sessionId: 'session-1', executable: 'fake-lceda-pro', invoke });
  // One call for everything that can be asked for, then one for the capacitor nothing named satisfied.
  assert.deepEqual(calls.map(parts => parts.map(item => [item.ref, item.candidates.length, (item.queries ?? []).length])), [[['C1', 8, 0], ['C2', 4, 0], ['R3', 1, 0], ['R4', 1, 0]], [['C2', 4, 2]]]);
  assert.deepEqual(selection.parts.map(item => [item.ref, item.status, item.supplierPart, item.partClass]), [['C1', 'selected', 'C14663', 'basic'], ['C2', 'selected', 'C54916818', 'extended'], ['R3', 'selected', 'C22764', 'extended'], ['R4', 'selected', 'C247157', 'extended'], ['R5', 'no_match', null, null]]);
  assert.equal(selection.status, 'no_match');
});

// An aluminium electrolytic capacitor, SMD. Asked for the value and the voltage ("470uF 25V") the library returns
// user-contributed entries and parts that merely contain the numbers (2026-12-12); by series it returns the parts with
// their attributes. The series count in microfarads, and their letters are rated voltages.
test('an aluminium electrolytic capacitor is looked for by the series that spell its capacitance and voltage, and held to its own attributes', () => {
  const bulk = { ref: 'C1', kind: 'capacitor', pF: 470e6, package: 'electrolytic', polarised: true, minVoltageV: 24 };
  assert.deepEqual(familyQueries(bulk), ['1E', '1V', '1H', '1K', '2A'].flatMap(letters => [`VEJ471M${letters}`, `EEEFK${letters}471`]));
  assert.deepEqual(familyQueries({ ...bulk, pF: 10e6, minVoltageV: 0 }).slice(0, 2), ['VEJ100M0G', 'EEEFK0G100']);
  assert.deepEqual(familyQueries({ ...bulk, pF: 4.7e6 }), []); // below 10 µF the code cannot be spelled
  assert.deepEqual(candidateNames(bulk), []); // no series of size codes covers it

  const part = (supplierPart, manufacturerPart, attributes) => ({ supplierPart, name: manufacturerPart, manufacturerPart, manufacturer: 'ACME', symbolPins: [{ pinNumber: '1' }, { pinNumber: '2' }], footprintPads: [{ padNumber: '1' }, { padNumber: '2' }], attributes });
  const can = { 'JLCPCB Part Class': 'Extended Part', 'Supplier Footprint': 'CAP-SMD_BD10.0-L10.3', 'Polarity type': '有极性' };
  const good = part('C176672', 'VEJ471M1ETR-1010', { Value: '470uF', Tolerance: '±20%', 'Voltage Rating': '25V', ...can });
  const panasonic = part('C248607', 'EEEFK1E471P', { Value: '470uF', 'Voltage Rating': '25V', ...can });
  const tooLow = part('C401717', 'EEEFK1C471P', { Value: '470uF', 'Voltage Rating': '16V', ...can });
  const ceramic = part('C24497', 'CL31B104KBCNNNC', { Value: '470uF', 'Voltage Rating': '50V', 'Temperature Coefficient': 'X7R', 'JLCPCB Part Class': 'Basic Part', 'Supplier Footprint': 'C1206', 'Polarity type': '无极性' });
  const otherValue = part('C176673', 'VEJ221M1ETR-0808', { Value: '220uF', 'Voltage Rating': '25V', ...can });
  const [chosen] = selectPassives([{ ...bulk, minVoltageV: 20 }], [{ ref: 'C1', candidates: [ceramic, tooLow, otherValue, good, panasonic] }]);
  assert.deepEqual([chosen.status, chosen.supplierPart, chosen.partClass], ['selected', 'C176672', 'extended']);
  assert.deepEqual(chosen.considered.map(item => item.reasons), [['不是有极性的电容（无极性）'], ['耐压 16V 低于 20 V'], ['容值 220uF 不等于规格'], [], []]);
  // What the model is told when nothing came back, and when the value is not one the library can hold.
  assert.match(unavailableAdvice(bulk), /^器件库里没有找到 470 µF、耐压不低于 24 V 的贴片铝电解电容。请换一个常见的容值/);
  assert.match(unavailableAdvice({ ...bulk, pF: 4.7e6 }), /^贴片铝电解电容请写 10 µF 到 1000 µF 之间的常见容值/);
});

test('Placement pre-check compares real library footprints: spacing between components and pads inside the board', () => {
  const build = (x2, rotation = 0) => withPcb([resistorPart('R1', 'A', 'GND'), resistorPart('R2', 'A', 'GND')], { placements: { R1: { x: 200, y: 200, rotation: 0 }, R2: { x: x2, y: 200, rotation } } });
  assert.deepEqual(placementIssues(build(400), devices), []);
  const [issue] = placementIssues(build(300), devices); // 100 mil apart leaves 8 mil between the pads
  assert.equal(issue.kind, 'pad_clearance');
  assert.deepEqual(issue.refs, ['R1', 'R2']);
  assert.deepEqual(placementIssues(build(300, 90), devices), []); // turned across, the pads no longer face each other
  assert.ok(placementIssues(build(990), devices).some(item => item.kind === 'pad_outside_outline' && item.ref === 'R2'));
  // R2's second pad reaches from 974 to 1006, 6 mil past the right edge; at 940 it stops 14 mil short of the edge, under
  // the 20 mil asked. Measured to its far edge, both passed (2026-12-14): a run set a header's pads 6.5 mil inside the
  // edge, and the EDA's DRC refused the routed board.
  const [crossing] = placementIssues(build(960), devices);
  assert.deepEqual([crossing.kind, crossing.ref, crossing.pad, crossing.side, crossing.marginMil], ['pad_outside_outline', 'R2', '2', 'right', -6]);
  assert.match(outsideOutline(crossing), /R2 的焊盘 2 离板框右边只有 -6 mil/);
  assert.equal(placementIssues(build(940), devices).length, 1);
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
  // A part whose anchor lies in a keepout is not refused here: whether it is in the keepout is judged by its pads, with
  // the library's geometry, by the layout check. An 18650 holder's anchor lies in the keepout made for the cell's body.
  assert.equal(check({ keepouts: [{ name: 'cell', left: 150, right: 250, bottom: 150, top: 250 }] }).status, 'ready');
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

// A board can have no power rail of its own: a run of an encoder module (an encoder, two resistors and a header)
// ended on the rule that demanded one.
test('a board with no power rail of its own is a valid design', () => {
  const passive = withPcb([resistorPart('R1', 'A', 'B'), resistorPart('R2', 'B', 'C'), resistorPart('R3', 'C', 'A')], {
    placements: { R1: { x: 200, y: 200, rotation: 0 }, R2: { x: 400, y: 200, rotation: 0 }, R3: { x: 600, y: 200, rotation: 0 } },
  });
  passive.nets = ['A', 'B', 'C'].map(name => ({ name, kind: 'signal' }));
  passive.rails = [];
  assert.equal(validateDesignIr(passive).status, 'ready', JSON.stringify(validateDesignIr(passive)));
});
