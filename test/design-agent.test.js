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
  assert.deepEqual([...valid.passives], [['C1', { kind: 'capacitor', ohms: null, pF: 1000000, package: '0603', dielectric: null }]]);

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
