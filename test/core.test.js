'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkRequirements, describeRequirements, validateRequirements } = require('../src/requirements');
const { selectDevice } = require('../src/devices');

const requirement = overrides => validateRequirements({
  schemaVersion: 3,
  description: 'ESP32-C3 + SHT30 温湿度板，ALERT 接 GPIO',
  power: { inputVoltageV: null, outputVoltageV: [] },
  functions: [{ type: 'mcu_esp32c3', count: 1, device: 'ESP32-C3' }, { type: 'i2c_temperature_humidity_sensor', count: 1, device: 'SHT30' }],
  connections: [{ from: { device: null, pin: 'ALERT' }, to: { device: null, pin: 'GPIO' } }],
  constraints: {},
  ...overrides,
});

test('a requirement validates as a whole: functions, wiring requests, and voltages the user did or did not state', () => {
  const result = requirement();
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.requirements.connections, [{ from: { device: null, pin: 'ALERT' }, to: { device: null, pin: 'GPIO' } }]);
  assert.deepEqual(describeRequirements(result.requirements), [
    '功能 0：mcu_esp32c3（ESP32-C3） × 1',
    '功能 1：i2c_temperature_humidity_sensor（SHT30） × 1',
    '连接 0：ALERT 接到 GPIO',
  ]);
  const stated = requirement({ power: { inputVoltageV: 5, outputVoltageV: [3.3] }, connections: [] });
  assert.deepEqual(describeRequirements(stated.requirements).slice(-2), ['输入电压 5 V', '输出电压 3.3 V']);
  const twoRails = requirement({ power: { inputVoltageV: null, outputVoltageV: [5, 3.3] }, connections: [] });
  assert.deepEqual(describeRequirements(twoRails.requirements).slice(-1), ['输出电压 5 V、3.3 V']);
});

// A board whose devices fix their own supply voltage used to be stopped here with a question about it.
// Whether a missing voltage matters is now the designer's call, so parsing never asks on its own.
test('a missing voltage is not a question at parse time, and malformed structures are still refused', () => {
  const unstated = requirement({ power: { inputVoltageV: null, outputVoltageV: [] } });
  assert.equal(unstated.status, 'ready');
  assert.deepEqual(unstated.requirements.power.outputVoltageV, []);

  const broken = [
    [{ schemaVersion: 2 }, /schemaVersion 必须为 3/],
    [{ functions: [] }, /functions 必须是非空数组/],
    [{ functions: [{ type: 'LED', count: 1, device: null }] }, /functions\[0\]\.type 必须是 snake_case/],
    [{ functions: [{ type: 'led', count: 0, device: null }] }, /count 必须是正整数/],
    [{ connections: [{ from: { device: null, pin: null }, to: { device: null, pin: 'GPIO' } }] }, /connections\[0\]\.from 必须是/],
    [{ connections: [{ from: 'SHT30.ALERT', to: { device: null, pin: 'GPIO' } }] }, /connections\[0\]\.from 必须是/],
    [{ power: { inputVoltageV: '5V', outputVoltageV: [] } }, /power\.inputVoltageV 必须是/],
    [{ power: { inputVoltageV: null, outputVoltageV: 3.3 } }, /power\.outputVoltageV 必须是数组/],
    [{ power: { inputVoltageV: null, outputVoltageV: [5, '3.3'] } }, /power\.outputVoltageV 必须是数组/],
    [{ constraints: { size: 'small' } }, /constraints\.size 不是支持的约束字段/],
  ];
  for (const [overrides, expected] of broken) {
    const result = requirement(overrides);
    assert.equal(result.status, 'invalid', JSON.stringify(overrides));
    assert.match(result.errors.join('\n'), expected);
  }
});

// The circuit and the readback of the same board: U1 is the module, U2 the sensor, R1 a pull-up the
// library picked. The bindings are the designer's own claim about which pins answer which requirement.
const CIRCUIT = {
  netlist: { U1: { '3': '3V3', '5': 'GPIO0', '8': '3V3', '36': '' }, U2: { '1': 'SDA', '3': 'GPIO0', '5': '3V3', '8': 'GND' }, R1: { '1': '3V3', '2': 'SDA' } },
  devices: {
    U1: { name: 'ESP32-C3-MINI-1-H4X', description: 'ESP32-C3 Wi-Fi / 蓝牙模组', pins: { '3': '3V3', '5': 'GPIO0', '8': 'EN', '36': 'GND' } },
    U2: { name: 'SHT30-DIS-B2.5KS', description: 'SHT30 I2C 温湿度传感器', pins: { '1': 'SDA', '3': 'ALERT', '5': 'VDD', '8': 'VSS' } },
    R1: { name: '0603WAF4701T5E', description: null, pins: {} },
  },
  bindings: { functions: [{ index: 0, refs: ['U1'] }, { index: 1, refs: ['U2'] }], connections: [{ index: 0, from: 'U2.3', to: 'U1.5' }] },
  rails: [{ net: '3V3', voltageV: 3.3 }],
};

test('"ALERT 接 GPIO" is checked pin by pin against the netlist, on the design and on the EDA readback alike', () => {
  const requirements = requirement().requirements;
  const check = bindings => checkRequirements(requirements, { ...CIRCUIT, bindings });
  const passed = check(CIRCUIT.bindings);
  assert.equal(passed.ok, true);
  assert.deepEqual(passed.checks.map(item => [item.id, item.ok]), [['functions[0]', true], ['functions[1]', true], ['connections[0]', true]]);
  assert.match(passed.checks[2].evidence, /U2\.3 与 U1\.5 同在网络 GPIO0/);

  // The EDA readback agrees with the design, or it does not: the same check runs on what came back.
  const readback = { ...CIRCUIT, netlist: { ...CIRCUIT.netlist, U2: { ...CIRCUIT.netlist.U2, '3': '' } } };
  assert.equal(checkRequirements(requirements, readback).checks[2].ok, false);
  assert.match(checkRequirements(requirements, readback).checks[2].evidence, /不在同一个网络/);

  const rejected = [
    [{ connections: [] }, /设计没有为这条连接要求恰好给出一条绑定/],
    [{ connections: [{ index: 0, from: 'U2.1', to: 'U1.5' }] }, /U2\.1 名称与“ALERT”不符/],
    [{ connections: [{ index: 0, from: 'U2.3', to: 'U1.8' }] }, /U1\.8 名称与“GPIO”不符/],
    [{ connections: [{ index: 0, from: 'U2.3', to: 'U2.1' }] }, /U2\.1 名称与“GPIO”不符/],
    [{ connections: [{ index: 0, from: 'U2.9', to: 'U1.5' }] }, /U2\.9 不在网表里/],
    [{ functions: [{ index: 0, refs: ['R1'] }, { index: 1, refs: ['U2'] }] }, /只有 0 个绑定器件的名称与“ESP32-C3”相符，需要 1 个/],
    [{ functions: [{ index: 0, refs: ['U9'] }, { index: 1, refs: ['U2'] }] }, /绑定了网表里不存在的器件：U9/],
    [{ functions: [{ index: 0, refs: ['U1'] }] }, /functions\[1\].*设计没有为这条功能恰好给出一条绑定/],
  ];
  for (const [override, expected] of rejected) {
    const result = check({ ...CIRCUIT.bindings, ...override });
    assert.equal(result.ok, false, JSON.stringify(override));
    assert.match(result.checks.filter(item => !item.ok).map(item => `${item.id} ${item.evidence}`).join('\n'), expected);
  }
});

// Case A stopped five times on "只有 0 个绑定器件的名称与“LED”相符": the library's red LED is KT-0603R, and
// only its datasheet says that it is an LED.
test('a device the user named by what it is, is recognised by its name, its description, or what its datasheet says', () => {
  const led = { ...CIRCUIT, devices: { ...CIRCUIT.devices, R1: { name: 'KT-0603R', description: '0603-0.6 红光', facts: 'LED must be driven at rated current with a series current-limiting resistor.', pins: {} } } };
  const requirements = requirement({ functions: [{ type: 'indicator_led', count: 1, device: 'LED' }, { type: 'i2c_temperature_humidity_sensor', count: 1, device: 'SHT30' }], connections: [] }).requirements;
  const check = checkRequirements(requirements, { ...led, bindings: { functions: [{ index: 0, refs: ['R1'] }, { index: 1, refs: ['U2'] }], connections: [] } });
  assert.equal(check.ok, true);
  assert.match(check.checks[0].evidence, /由 R1 实现/);
  // Without that knowledge the same binding is still refused.
  const { facts, ...bare } = led.devices.R1;
  assert.match(checkRequirements(requirements, { ...led, devices: { ...led.devices, R1: bare }, bindings: { functions: [{ index: 0, refs: ['R1'] }, { index: 1, refs: ['U2'] }], connections: [] } }).checks[0].evidence, /只有 0 个绑定器件的名称与“LED”相符/);
});

test('a voltage the user stated has to be a rail of the design; a floating binding does not count', () => {
  const requirements = requirement({ power: { inputVoltageV: 5, outputVoltageV: [3.3] } }).requirements;
  const checks = bindings => checkRequirements(requirements, { ...CIRCUIT, bindings }).checks;
  const [output, input] = checks(CIRCUIT.bindings).slice(-2).reverse();
  assert.deepEqual([output.text, output.ok, input.text, input.ok], ['输出电压 3.3 V', true, '输入电压 5 V', false]);
  assert.match(input.evidence, /缺少 5 V 的电源轨；设计里的电源轨：3V3 3\.3 V/);

  // "5V 和 3.3V 两路": both rails are the user's words, so both are checked, and one of them missing is a failure.
  const twoRails = requirement({ power: { inputVoltageV: null, outputVoltageV: [5, 3.3] }, connections: [] }).requirements;
  const outputCheck = board => checkRequirements(twoRails, board).checks.at(-1);
  const declared5V = { ...CIRCUIT, rails: [...CIRCUIT.rails, { net: 'VBUS', voltageV: 5 }] };
  const wired5V = { ...declared5V, netlist: { ...declared5V.netlist, J1: { A4: 'VBUS', A9: 'VBUS', A1: 'GND' } } };
  assert.deepEqual(outputCheck(CIRCUIT), { id: 'power.输出电压', text: '输出电压 5 V、3.3 V', ok: false, evidence: '缺少 5 V 的电源轨；设计里的电源轨：3V3 3.3 V' });
  // A rail the design declares but nothing is connected to does not count.
  assert.match(outputCheck(declared5V).evidence, /缺少 5 V 的电源轨；设计里的电源轨：3V3 3\.3 V、VBUS 5 V/);
  assert.deepEqual([outputCheck(wired5V).ok, outputCheck(wired5V).evidence], [true, 'VBUS（5 V，2 个引脚）、3V3（3.3 V，4 个引脚）']);

  const floating = { ...CIRCUIT, netlist: { ...CIRCUIT.netlist, U1: { ...CIRCUIT.netlist.U1, '3': '', '5': '', '8': '', '36': '' } } };
  assert.match(checkRequirements(requirements, { ...floating, bindings: CIRCUIT.bindings }).checks[0].evidence, /绑定的器件没有接线：U1/);
});

test('exact pin-count constraints reject the first fuzzy-search 1x4 candidate', () => {
  const result = selectDevice([
    { partNumber: 'C-4PIN', description: '1x4P header', pinCount: 4, footprint: 'PinHeader_1x04_P2.54mm', inStock: true },
    { partNumber: 'C-2PIN', description: '1x2P header', pinCount: 2, footprint: 'PinHeader_1x02_P2.54mm', inStock: true },
  ], { pinCount: 2, footprints: ['PinHeader_1x02_P2.54mm'] });
  assert.equal(result.status, 'selected');
  assert.equal(result.selected.partNumber, 'C-2PIN');
  assert.equal(result.rejected[0].partNumber, 'C-4PIN');
  assert.match(result.rejected[0].reasons.join(' '), /针数不匹配/);
});

test('no qualified part returns alternatives instead of silently selecting one', () => {
  const result = selectDevice([
    { partNumber: 'C-LOW-V', description: 'low voltage part', pinCount: 2, footprint: 'SOT-23', maxVoltageV: 3, inStock: false },
  ], { pinCount: 2, footprints: ['SOT-23'], minVoltageV: 5 });
  assert.equal(result.status, 'no_match');
  assert.equal(result.selected, null);
  assert.ok(result.alternatives[0].differences.some(reason => reason.includes('耐压不足')));
  assert.ok(result.alternatives[0].differences.some(reason => reason.includes('库存已确认无货')));
});
