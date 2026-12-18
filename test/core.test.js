'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkRequirements, describeRequirements, pinCounts, validateRequirements } = require('../src/requirements');
const { selectDevice } = require('../src/devices');

const requirement = overrides => validateRequirements({
  schemaVersion: 4,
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

// "8 针排针引出" is one header of eight pins and "4 位拨码开关输入" one switch of four positions. Read as numbers of
// parts on 2026-12-17, a six-axis sensor board was refused for binding two headers where eight were wanted, and the
// designer then stood eight two-pin sockets in for one header; a light sensor board went the same way over "4 针排针".
// A connector is no end of a wiring request either: a motor driver board's "控制信号用 2.54 mm 排针输入" was written
// down as "控制信号 接到 2.54mm 排针", and no pin of any part could be bound to either end.
test('pins of a header and positions of a switch are not numbers of parts, and a connector is no end of a wiring request', () => {
  const sensor = (functions, connections = []) => ({ schemaVersion: 4, description: '六轴传感器模块', power: { inputVoltageV: null, outputVoltageV: [] }, functions: [{ type: 'imu_6axis_sensor', count: 1, device: 'MPU6050' }, ...functions], connections, constraints: {} });
  const said = '用 MPU6050 做一个六轴传感器模块，I2C 接口，8 针排针引出，5 V 供电。';
  const [line] = validateRequirements(sensor([{ type: 'pin_header_interface', count: 8, device: null }]), { requestText: said }).errors;
  assert.match(line, /^functions\[1\]\.count：原文里的“8 针排针引出”数的是针脚，不是器件的个数。这样的器件只有一个：count 记 1/);
  // Without the user's words beside it nothing can be told, and the count stands as it always did.
  assert.equal(validateRequirements(sensor([{ type: 'pin_header_interface', count: 8, device: null }])).status, 'ready');
  // A device the function names, pins said in an answer instead of the request, and a switch's positions.
  assert.match(validateRequirements(sensor([{ type: 'pin_header', count: 4, device: '排针' }]), { requestText: '做一个光照检测模块。', answers: ['4 针排针引出，阈值用电位器调。'] }).errors.join('\n'), /原文里的“4 针排针引出”数的是针脚/);
  assert.match(validateRequirements(sensor([{ type: 'dip_switch_input', count: 4, device: '拨码开关' }]), { requestText: '用 CD4511 做一个数码管显示电路，4 位拨码开关输入。' }).errors.join('\n'), /原文里的“4 位拨码开关输入”数的是拨位，不是器件的个数/);
  // Digits of a display are met with displays, as they always were; another number of the same size belongs to its own
  // function; and a pitch is no count.
  assert.equal(validateRequirements(sensor([{ type: 'seven_segment_display', count: 8, device: '数码管' }]), { requestText: '做一个 8 位数码管显示模块。' }).status, 'ready');
  assert.equal(validateRequirements(sensor([{ type: 'push_buttons', count: 8, device: null }]), { requestText: '…8 针排针引出，8 个按键。' }).status, 'ready');
  const [cores] = validateRequirements(sensor([{ type: 'connector_4pin', count: 4, device: null }]), { requestText: '用 BMP280 做一个测大气压强和温度的传感器模块，I2C 接口，4 芯连接器引出。' }).errors;
  assert.match(cores, /^functions\[1\]\.count：原文里的“4 芯连接器引出”数的是芯数，不是器件的个数。这样的器件只有一个：count 记 1/);
  assert.deepEqual(pinCounts('2.54 mm 排针，32.768 kHz 晶振，250 颗灯珠'), []);
  // Cores of a connector are pins too: "4 芯连接器引出" became four connectors on a sensor board. A cable's cores and
  // a chip are not.
  assert.deepEqual(pinCounts('I2C 接口，4 芯连接器引出。').map(({ number, phrase }) => [number, phrase]), [[4, '4 芯连接器引出']]);
  assert.deepEqual(pinCounts('用 4 芯屏蔽线引出，单芯片方案'), []);
  assert.deepEqual(pinCounts('四针排针和八位数码管').map(({ number, noun }) => [number, noun]), [[4, '排针']]);
  // A connector is how wires are brought out, not which pin goes to which.
  const motor = validateRequirements({ schemaVersion: 4, description: '四路电机驱动板', power: { inputVoltageV: null, outputVoltageV: [] }, functions: [{ type: 'dc_motor_driver', count: 1, device: 'RZ7899' }], connections: [{ from: { device: null, pin: '控制信号' }, to: { device: null, pin: '2.54mm 排针' } }, { from: { device: null, pin: '每路电机' }, to: { device: null, pin: '5.0mm 2P 接线端子' } }], constraints: {} }, { requestText: '电源和每路电机都用 5.0 mm 的 2P 接线端子接，控制信号用 2.54 mm 排针输入。' });
  assert.deepEqual(motor.errors.map(error => /connections\[\d\]\.to\.pin“[^”]+”/.exec(error)[0]), ['connections[0].to.pin“2.54mm 排针”', 'connections[1].to.pin“5.0mm 2P 接线端子”']);
  assert.match(motor.errors[0], /不是接线要求，删掉这一条；用什么连接器引出是功能，写进 functions/);
  // Digits are a number of digits. "用 MAX7219 做一个 8 位数码管显示模块" was read as eight MAX7219 on 2026-12-18: the
  // designer was told to put eight of them on the board, and the sheet could not hold them. Eight displays or one
  // 8-digit display are both right, and so is eight of a chip the user asked eight of.
  const shown = '用 MAX7219 做一个 8 位数码管显示模块，6 针排针引出。';
  const read = (functions, requestText) => validateRequirements(sensor(functions), { requestText });
  assert.match(read([{ type: 'seven_segment_display', count: 8, device: 'MAX7219' }], shown).errors.join('\n'), /^functions\[1\]：原文里的“8 位数码管”数的是显示的位数，不是器件的个数；MAX7219 是用来做它的芯片，不是要装在板上的 8 个器件。count 记这个数时 device 只能是被数的东西（如“数码管”）；或者记成一条功能（type 写明 8 位，count 记 1，device 填 null）。MAX7219 另记一条功能，count 记 1。$/);
  assert.deepEqual([read([{ type: 'seven_segment_display', count: 8, device: '数码管' }], shown).status, read([{ type: 'eight_digit_seven_segment_display', count: 1, device: null }], shown).status, read([{ type: 'led_driver', count: 8, device: '74HC595' }], '用 8 片 74HC595 驱动 64 个灯。').status], ['ready', 'ready', 'ready']);
});

// A board whose devices fix their own supply voltage used to be stopped here with a question about it.
// Whether a missing voltage matters is now the designer's call, so parsing never asks on its own.
test('a missing voltage is not a question at parse time, and malformed structures are still refused', () => {
  const unstated = requirement({ power: { inputVoltageV: null, outputVoltageV: [] } });
  assert.equal(unstated.status, 'ready');
  assert.deepEqual(unstated.requirements.power.outputVoltageV, []);

  const broken = [
    [{ schemaVersion: 3 }, /schemaVersion 必须为 4/],
    [{ functions: [] }, /functions 必须是非空数组/],
    [{ functions: [{ type: ' ', count: 1, device: null }] }, /functions\[0\]\.type 必须是非空的功能 ID/],
    [{ functions: [{ type: 'led', count: 0, device: null }] }, /count 必须是正整数/],
    [{ connections: [{ from: { device: null, pin: null }, to: { device: null, pin: 'GPIO' } }] }, /connections\[0\]\.from 必须是/],
    [{ connections: [{ from: 'SHT30.ALERT', to: { device: null, pin: 'GPIO' } }] }, /connections\[0\]\.from 必须是/],
    // "任意引脚" names no pin: a motor driver board lost its design rounds to a line written down from an answer.
    [{ connections: [{ from: { device: 'MCU 排针', pin: '任意引脚' }, to: { device: 'RZ7899', pin: '任意引脚' } }] }, /connections\[0\]\.from\.pin“任意引脚”不是具体的引脚/],
    // "能直接给 STC、STM32、ESP32 下载程序" is what the board works with, not three parts for it; "RXD（目标板串口）" is an explanation.
    [{ connections: [], functions: [{ type: 'firmware_download_interface', count: 3, device: 'STC、STM32、ESP32' }] }, /functions\[0\]\.device“STC、STM32、ESP32”列了不止一个名称/],
    [{ connections: [{ from: { device: 'CH340C', pin: 'TXD' }, to: { device: null, pin: 'RXD（目标板串口）' } }] }, /connections\[0\]\.to 里不要带括号里的说明/],
    // "I2C 温度传感器" is a sensor that speaks I2C, not a wire called I2C: written down as "温度传感器 的 I2C 接到 ESP32-C3 的 I2C",
    // it could be bound to no pin, and the designer asked the user which pins to use (2026-12-17).
    [{ connections: [{ from: { device: '温度传感器', pin: 'I2C' }, to: { device: 'ESP32-C3', pin: 'I2C' } }] }, /connections\[0\]\.from\.pin“I2C”是接口（总线）的名称，不是引脚/],
    // The same name on both sides with no part named says nothing about what is wired to what.
    [{ connections: [{ from: { device: null, pin: 'SCL' }, to: { device: null, pin: 'SCL' } }] }, /connections\[0\] 的两端相同（“SCL”接到“SCL”）/],
    [{ power: { inputVoltageV: '5V', outputVoltageV: [] } }, /power\.inputVoltageV 必须是/],
    [{ power: { inputVoltageV: null, outputVoltageV: 3.3 } }, /power\.outputVoltageV 必须是数组/],
    [{ power: { inputVoltageV: null, outputVoltageV: [5, '3.3'] } }, /power\.outputVoltageV 必须是数组/],
    [{ power: { inputVoltageV: null, outputVoltageV: [], outputCurrentA: '2A' } }, /power\.outputCurrentA 必须是/],
    [{ constraints: { size: 'small' } }, /constraints\.size 不是支持的约束字段/],
  ];
  for (const [overrides, expected] of broken) {
    const result = requirement(overrides);
    assert.equal(result.status, 'invalid', JSON.stringify(overrides));
    assert.match(result.errors.join('\n'), expected);
  }
  // With the parts named, the same signal name on both sides is a request: the sensor's SCL to the module's SCL.
  assert.equal(requirement({ connections: [{ from: { device: 'SHT30', pin: 'SCL' }, to: { device: 'ESP32-C3', pin: 'SCL' } }] }).status, 'ready');
  assert.equal(requirement({ connections: [{ from: { device: null, pin: 'USB_D+' }, to: { device: null, pin: 'D+' } }] }).status, 'ready');
});

// However the model writes a function's type, it is made into one ID instead of being sent back: a key-and-LED board of
// 2026-12-18 ended "invalid" over the writing of one ID, three times running, after its designer had got the circuit right.
test('a function type is normalised into an ID, whatever way the model wrote it', () => {
  const written = requirement({ functions: [{ type: 'Blue LED (点亮)', count: 1, device: null }, { type: '电源指示', count: 1, device: null }, { type: 'USB-C 供电', count: 1, device: null }] });
  assert.equal(written.status, 'ready');
  assert.deepEqual(written.requirements.functions.map(fn => fn.type), ['blue_led_点亮', '电源指示', 'usb_c_供电']);
});

// A wiring requirement is the user's own: a name in it that the user never wrote was read into the request. Asked for a
// board with a key and two lights, the parser wrote three connections, one of them to a pin called GPIO that nobody had
// mentioned, and the designer was held to them for three rounds.
test('a wiring requirement may only name what the user wrote, in the request, in a revision of it, or in an answer', () => {
  const keyAndLeds = '用 STC8G1K08 做一块小板：一个按键，一颗红色 LED 做电源指示，按住按键时另一颗蓝色 LED 点亮；5 V 供电，用一个 2.54 mm 的 2 针排针接电源。';
  const read = (connections, context = {}) => validateRequirements({
    schemaVersion: 4, description: '一块带按键和灯的板', power: { inputVoltageV: null, outputVoltageV: [] },
    functions: [{ type: 'indicator_led', count: 1, device: null }], connections, constraints: {},
  }, context);
  const invented = [{ from: { device: '按键', pin: null }, to: { device: null, pin: 'GPIO' } }];
  assert.match(read(invented, { requestText: keyAndLeds }).errors.join('\n'), /^connections\[0\]\.to 里的“GPIO”在用户原话里没有出现：接线要求只记用户明确说出的接法，device、pin 按原文写；用户只是描述一个器件起什么作用、什么时候动作时，那是功能，不是接线要求，删掉这一条。$/);
  // What the user did write is a request, whether in the first sentence, in a revision of it, or in an answer.
  const asked = [{ from: { device: 'SHT30', pin: 'ALERT' }, to: { device: 'ESP32-C3', pin: 'GPIO' } }];
  assert.equal(read(asked, { requestText: 'ESP32-C3 + SHT30 温湿度板，ALERT 接 GPIO' }).status, 'ready');
  assert.equal(read(asked, { requestText: '把 LED 换成两个', originalRequest: 'ESP32-C3 + SHT30 温湿度板，ALERT 接 GPIO' }).status, 'ready');
  assert.equal(read(asked, { requestText: 'ESP32-C3 + SHT30 温湿度板', answers: ['ALERT 接 GPIO，其余你定'] }).status, 'ready');
  assert.match(read(asked, { requestText: 'ESP32-C3 + SHT30 温湿度板', answers: ['ALERT 接 P3.2'] }).errors.join('\n'), /connections\[0\]\.to 里的“GPIO”在用户原话里没有出现/);
  // With no words to read, nothing is claimed.
  assert.equal(read(invented).status, 'ready');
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

  // One pin bound to both ends of "SDA 接到 SDA" is on a net with itself. That passed as a connection on 2026-12-17
  // ("U2.4 与 U2.4 同在网络 SCL"); it is none.
  const sameSignal = { ...requirement().requirements, connections: [{ from: { device: null, pin: 'SDA' }, to: { device: null, pin: 'SDA' } }] };
  const selfBound = checkRequirements(sameSignal, { ...CIRCUIT, bindings: { ...CIRCUIT.bindings, connections: [{ index: 0, from: 'U2.1', to: 'U2.1' }] } });
  assert.equal(selfBound.checks[2].ok, false);
  assert.match(selfBound.checks[2].evidence, /两端绑定到了同一个引脚 U2\.1，没有连接任何东西/);
  // The sensor's SDA on the same net as another part's SDA is one.
  const twoParts = { ...CIRCUIT, devices: { ...CIRCUIT.devices, R1: { ...CIRCUIT.devices.R1, pins: { '2': 'SDA' } } } };
  const wired = checkRequirements(sameSignal, { ...twoParts, bindings: { ...CIRCUIT.bindings, connections: [{ index: 0, from: 'U2.1', to: 'R1.2' }] } });
  assert.deepEqual([wired.checks[2].ok, wired.checks[2].evidence], [true, 'U2.1 与 R1.2 同在网络 SDA']);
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

// "输出 5–24 V 可调" is one output over a range. A real run of a boost module was held to two rails, wrote the same
// net twice at the two ends, and the design could not be compiled at all.
test('an adjustable output is one rail over a range, adjusted by a part that is itself adjustable', () => {
  const validation = requirement({ power: { inputVoltageV: 12, outputVoltageV: [5, 24], outputCurrentA: null, adjustableOutputV: { min: 5, max: 24 } }, connections: [] });
  assert.equal(validation.status, 'ready');
  const wanted = validation.requirements;
  assert.deepEqual(wanted.power.adjustableOutputV, { min: 5, max: 24 });
  // Records from before adjustable outputs were kept carry no range.
  assert.equal(requirement({ power: { inputVoltageV: null, outputVoltageV: [3.3] }, connections: [] }).requirements.power.adjustableOutputV, null);
  assert.match(requirement({ power: { inputVoltageV: null, outputVoltageV: [5, 24], adjustableOutputV: { min: 24, max: 5 } }, connections: [] }).errors.join('\n'), /power\.adjustableOutputV 必须是 \{ min, max \}/);
  assert.deepEqual(describeRequirements(wanted).slice(-2), ['输入电压 12 V', '输出电压 5–24 V 可调（一路输出，电压在这个范围里调）']);

  // A boost regulator whose inductor reaches VOUT, a trimming potentiometer from VOUT to the feedback pin, a terminal.
  const boost = { name: 'MT3608', description: '升压转换器', pins: {}, category: 'power_supply', outputCurrentMA: 2000 };
  const trimmer = { name: '3362P-1-103LF', description: null, pins: {} };
  const netlist = { U3: { '1': 'SW', '2': 'GND', '3': 'FB', '4': 'EN', '5': 'VIN' }, L1: { '1': 'SW', '2': 'VOUT' }, RV1: { '1': 'VOUT', '2': 'FB', '3': 'GND' }, J2: { '1': 'VOUT', '2': 'GND' } };
  const parts = { ...CIRCUIT.devices, U3: boost, RV1: trimmer, L1: { category: 'inductor' }, J2: { name: 'KF128-5.08-2P-AA', description: null, category: 'connector' } };
  const board = (range, devices = parts) => ({ ...CIRCUIT, netlist, devices, rails: [...CIRCUIT.rails, { net: 'VOUT', voltageV: 12, adjustableV: range }, { net: 'VIN', voltageV: 12 }], bindings: { ...CIRCUIT.bindings, connections: [] } });
  const checkOf = (id, design) => checkRequirements({ ...wanted, functions: [{ type: 'adjustable_boost_power_supply', count: 1, device: null }], connections: [] }, { ...design, bindings: { functions: [{ index: 0, refs: ['U3', 'L1', 'RV1', 'J2'] }], connections: [] } }).checks.find(check => check.id === id);
  // Both ends of the range are found on the one rail, and it is brought out once.
  assert.deepEqual(checkOf('power.输出电压', board([5, 24])), { id: 'power.输出电压', text: '输出电压 5 V、24 V', ok: true, evidence: 'VOUT（可调 5–24 V，3 个引脚）、VOUT（可调 5–24 V，3 个引脚）' });
  assert.deepEqual(checkOf('power.输出可调', board([5, 24])), { id: 'power.输出可调', text: '输出电压 5–24 V 可调', ok: true, evidence: 'VOUT：可调 5–24 V，由 RV1 调节' });
  assert.deepEqual(checkOf('power.输出引出', board([5, 24])), { id: 'power.输出引出', text: '输出引出到板外', ok: true, evidence: 'VOUT：J2' });
  // A divider of fixed resistors does not make an output adjustable, whatever the rail says.
  const fixed = checkOf('power.输出可调', board([5, 24], { ...parts, RV1: { name: '0603WAF1002T5E', description: '10kΩ', pins: {} } }));
  assert.deepEqual([fixed.ok, fixed.evidence], [false, 'VOUT：可调 5–24 V，但这条电源轨和稳压器的网络上没有可调的器件（电位器）']);
  // A range that does not reach the user's top end is named, and so is the voltage that is missing.
  assert.match(checkOf('power.输出可调', board([5, 12])).evidence, /设计里没有可调范围覆盖 5–24 V 的输出电源轨/);
  assert.match(checkOf('power.输出电压', board([5, 12])).evidence, /^缺少 24 V 的电源轨；设计里的电源轨：3V3 3.3 V、VOUT 12 V（可调 5–12 V）、VIN 12 V$/);

  // The user's input voltage is looked for where it is. A real run of a 5 V-in, 5–20 V-out boost module had its
  // 5 V input "found" on the adjustable output, because that range starts at 5 V too.
  const fiveIn = { ...wanted, power: { ...wanted.power, inputVoltageV: 5, adjustableOutputV: { min: 5, max: 24 } } };
  const withFiveIn = { ...board([5, 24]), netlist: { ...netlist, U3: { ...netlist.U3, '4': 'VIN', '5': 'VIN' } }, rails: [...CIRCUIT.rails, { net: 'VOUT', voltageV: 12, adjustableV: [5, 24] }, { net: 'VIN', voltageV: 5 }] };
  const inputCheck = checkRequirements({ ...fiveIn, functions: [{ type: 'adjustable_boost_power_supply', count: 1, device: null }], connections: [] }, { ...withFiveIn, bindings: { functions: [{ index: 0, refs: ['U3', 'L1', 'RV1', 'J2'] }], connections: [] } }).checks.find(check => check.id === 'power.输入电压');
  assert.equal(inputCheck.evidence, 'VIN（5 V，2 个引脚）');
});

// A current the user asked for is checked on every output rail against what the devices on it are known to
// deliver. Before this check nothing stood between "3.3V 2A" and a 500 mA regulator chosen for it.
test('a current the user stated has to be covered by what a device on each output rail is known to deliver', () => {
  const stated = requirement({ power: { inputVoltageV: null, outputVoltageV: [3.3], outputCurrentA: 0.2 }, connections: [] });
  assert.deepEqual(describeRequirements(stated.requirements).slice(-2), ['输出电压 3.3 V', '输出电流 0.2 A']);
  assert.equal(requirement({ power: { inputVoltageV: null, outputVoltageV: [] } }).requirements.power.outputCurrentA, null, 'unstated current is null');
  // The module and the sensor sit on 3V3; a regulator that feeds the rail says 500 mA.
  const regulator = { name: 'TLV75533PDBVR', description: null, pins: {}, pinKinds: { '3': 'output' }, category: 'power_supply', outputCurrentMA: 500, outputCurrentTopic: '输出电流' };
  const fed = { ...CIRCUIT.netlist, U3: { '1': 'VIN', '2': 'GND', '3': '3V3' }, J1: { A4: 'VBUS', B9: 'VBUS' } };
  const currentCheck = (requirements, devices, rails = CIRCUIT.rails, netlist = fed) => checkRequirements(requirements, { ...CIRCUIT, netlist, devices, rails, bindings: { ...CIRCUIT.bindings, connections: [] } }).checks.at(-1);
  const unknown = currentCheck(stated.requirements, CIRCUIT.devices);
  assert.deepEqual([unknown.ok, unknown.evidence], [false, '3V3：上面的器件 U1、U2、R1、U3 都没有可核对的额定输出电流']);
  const known = currentCheck(stated.requirements, { ...CIRCUIT.devices, U3: regulator });
  assert.deepEqual([known.id, known.ok, known.evidence], ['power.输出电流', true, '3V3：U3 的输出电流 500 mA']);
  // The user asks for more than the part can give: the shortfall is named, not waved through.
  const twoAmperes = requirement({ power: { inputVoltageV: null, outputVoltageV: [3.3], outputCurrentA: 2 }, connections: [] }).requirements;
  const short = currentCheck(twoAmperes, { ...CIRCUIT.devices, U3: regulator });
  assert.deepEqual([short.text, short.ok, short.evidence], ['输出电流 2 A', false, '3V3：U3 的输出电流 500 mA，不到 2 A']);
  // Every output rail is checked: the 5 V rail here is the USB input itself, whose rating nobody knows.
  const twoRails = requirement({ power: { inputVoltageV: null, outputVoltageV: [5, 3.3], outputCurrentA: 0.2 }, connections: [] }).requirements;
  const both = currentCheck(twoRails, { ...CIRCUIT.devices, U3: regulator }, [...CIRCUIT.rails, { net: 'VBUS', voltageV: 5 }]);
  assert.deepEqual([both.ok, both.evidence], [false, '3V3：U3 的输出电流 500 mA；VBUS：上面的器件 J1 都没有可核对的额定输出电流']);

  // A real run got past the first form of this check by tying a switching regulator's enable pin to the rail.
  // Only a pin that carries power out of the device counts, and it may reach the rail across an inductor or a diode.
  const buck = { ...regulator, name: 'MSTPS563201DDCR', pinKinds: { '3': 'other', '4': 'input' } };
  const switching = { ...fed, U3: { '1': 'VIN', '2': 'GND', '3': 'SW', '4': '3V3' } };
  const tiedOnly = currentCheck(stated.requirements, { ...CIRCUIT.devices, U3: buck }, CIRCUIT.rails, switching);
  assert.deepEqual([tiedOnly.ok, tiedOnly.evidence], [false, '3V3：U3 有已知的额定输出电流，但它们的输出引脚没有接到这条电源轨上（直接接，或只经过电感、二极管；供电、使能、反馈这类引脚接在上面不算）']);
  const through = category => currentCheck(stated.requirements, { ...CIRCUIT.devices, U3: buck, L1: { category } }, CIRCUIT.rails, { ...switching, L1: { '1': 'SW', '2': '3V3' } });
  assert.deepEqual([through('inductor').ok, through('inductor').evidence, through('diode').ok], [true, '3V3：U3 的输出电流 500 mA', true]);
  // The user gave a current and no output voltage: an adjustable output whose range nobody asked for (a real run of
  // an LM2596 module, 2026-12-14, was refused on every round). The rails a regulator feeds are then the outputs.
  const noVoltage = requirement({ power: { inputVoltageV: null, outputVoltageV: [], outputCurrentA: 0.2 }, connections: [] }).requirements;
  const fedOnly = currentCheck(noVoltage, { ...CIRCUIT.devices, U3: buck, L1: { category: 'inductor' } }, CIRCUIT.rails, { ...switching, L1: { '1': 'SW', '2': '3V3' } });
  assert.deepEqual([fedOnly.ok, fedOnly.evidence], [true, '3V3：U3 的输出电流 500 mA']);
  const unfed = currentCheck(noVoltage, CIRCUIT.devices);
  assert.deepEqual([unfed.ok, unfed.evidence], [false, '需求说了输出电流，设计里却没有可以作为输出的电源轨']);
  // Across a capacitor the rail is not fed.
  assert.equal(through('capacitor').ok, false);

  // A second real run was asked for a 3 A linear regulator in SOT-23-5, which nothing in that package can be. The
  // model put a switching regulator on the rail and then tied the 500 mA linear part next to it so that a bound
  // device carried the name "SOT-23-5". Two regulators on one rail are refused, and the part that feeds the rail is
  // the one held to the name the user asked for.
  const named = requirement({ power: { inputVoltageV: null, outputVoltageV: [3.3], outputCurrentA: 3 }, connections: [], functions: [{ type: 'regulated_power_supply', count: 1, device: 'SOT-23-5' }] }).requirements;
  const buckBoard = { ...switching, L1: { '1': 'SW', '2': '3V3' }, U9: { '1': 'VIN', '2': 'GND', '3': '3V3' } };
  const parts = { ...CIRCUIT.devices, U3: { ...buck, outputCurrentMA: 3000 }, L1: { category: 'inductor' }, U9: { ...regulator, name: 'TLV75533PDBVR', description: '3.3 V / 500 mA 线性稳压器（SOT-23-5）' } };
  const supply = (netlist, devices, refs) => ({ ...CIRCUIT, netlist, devices, bindings: { functions: [{ index: 0, refs }], connections: [] } });
  const currentOf = (requirements, world) => checkRequirements(requirements, world).checks.find(check => check.id === 'power.输出电流');
  const paralleled = checkRequirements(named, supply(buckBoard, parts, ['U9', 'U3', 'L1'])).checks;
  assert.deepEqual([paralleled[0].ok, currentOf(named, supply(buckBoard, parts, ['U9', 'U3', 'L1'])).ok, currentOf(named, supply(buckBoard, parts, ['U9', 'U3', 'L1'])).evidence], [true, false, '3V3：U3、U9 的输出接在了同一条电源轨上；一条电源轨只能由一个器件供电']);
  // With only the switching regulator on the rail, it does not answer to the name. Binding the linear part and
  // leaving it elsewhere does not help: the regulator that carries the name is not the one that feeds the rail.
  const switched = { ...buckBoard, U9: { '1': 'VIN', '2': 'GND', '3': 'SPARE' }, SPARE: { '1': 'SPARE', '2': 'GND' } };
  const buckNamed = currentOf(named, supply(switched, parts, ['U9', 'U3', 'L1']));
  assert.deepEqual([buckNamed.ok, buckNamed.evidence], [false, '3V3：由 U3 供电，但需求点名的是“SOT-23-5”，这个器件的名称对不上']);
  const buckUnbound = currentOf(named, supply(switched, parts, ['U9']));
  assert.deepEqual([buckUnbound.ok, buckUnbound.evidence], [false, '3V3：由 U3 供电，但需求点名了“SOT-23-5”，U3 没有绑定到这条功能上']);
  // A function named after what sits on the rail, a module or a sensor, says nothing about what may feed it.
  const loaded = requirement({ power: { inputVoltageV: null, outputVoltageV: [3.3], outputCurrentA: 0.2 }, connections: [] }).requirements;
  const moduleBoard = checkRequirements(loaded, { ...CIRCUIT, netlist: fed, devices: { ...CIRCUIT.devices, U3: regulator }, bindings: { functions: [{ index: 0, refs: ['U1', 'U3'] }, { index: 1, refs: ['U2'] }], connections: [] } }).checks.at(-1);
  assert.deepEqual([moduleBoard.ok, moduleBoard.evidence], [true, '3V3：U3 的输出电流 500 mA']);
  // A linear part that does deliver the current under the name the user asked for passes.
  const bigLinear = { ...fed, U3: { '1': 'VIN', '2': 'GND', '3': '3V3' } };
  const rightPart = checkRequirements(named, supply(bigLinear, { ...CIRCUIT.devices, U3: { ...regulator, description: '3.3 V / 3 A 线性稳压器（SOT-23-5）', outputCurrentMA: 3000 } }, ['U3'])).checks;
  const rightCurrent = currentOf(named, supply(bigLinear, { ...CIRCUIT.devices, U3: { ...regulator, description: '3.3 V / 3 A 线性稳压器（SOT-23-5）', outputCurrentMA: 3000 } }, ['U3']));
  assert.deepEqual([rightPart[0].ok, rightCurrent.ok, rightCurrent.evidence], [true, true, '3V3：U3 的输出电流 3000 mA']);
});

// A real run delivered a 3.3 V power module whose output was a net with three capacitors on it: nothing on the board
// to connect anything to. A board whose job is to supply power has to get each output rail to a connector.
test('a board that supplies power has to bring every output rail out to a connector', () => {
  const module = { type: 'regulated_power_supply', count: 1, device: null };
  const wanted = requirement({ power: { inputVoltageV: null, outputVoltageV: [3.3], outputCurrentA: null }, connections: [], functions: [module] }).requirements;
  const fed = { ...CIRCUIT.netlist, U3: { '1': 'VIN', '2': 'GND', '3': '3V3' } };
  const regulator = { name: 'TLV75533PDBVR', description: null, pins: {}, pinKinds: { '3': 'output' }, category: 'power_supply', outputCurrentMA: 500, outputCurrentTopic: '输出电流' };
  const board = (netlist, devices, rails = CIRCUIT.rails) => ({ ...CIRCUIT, netlist: { ...fed, ...netlist }, devices: { ...CIRCUIT.devices, U3: regulator, ...devices }, rails });
  const out = (netlist, devices, requirements = wanted, rails = CIRCUIT.rails) => checkRequirements(requirements, board(netlist, devices, rails)).checks.find(check => check.id === 'power.输出引出');
  assert.deepEqual([out({}, {}).ok, out({}, {}).evidence], [false, '3V3：没有连到任何连接器，板外接不到']);
  // A connector the Agent learned with a category, and one it learned before it kept categories.
  assert.deepEqual([out({ J2: { '1': '3V3', '2': 'GND' } }, { J2: { name: 'PZ254V-11-02P', description: null, category: 'connector' } }).evidence, out({ J2: { '1': '3V3', '2': 'GND' } }, { J2: { name: 'B2B-PH-K-S', description: 'JST PH CONNECTOR' } }).ok], ['3V3：J2', true]);
  // A USB or Type-C port gives 5 V by standard, so it is no way to bring 3.3 V out: a real run put the output
  // on a Type-C socket to get past this check.
  const typeC = { name: 'LAIL-TYPE-C16PIN-02Y-ZC', description: 'Type-C 16P', category: 'connector' };
  const usbOnly = out({ J2: { '1': '3V3', '2': 'GND' } }, { J2: typeC });
  assert.deepEqual([usbOnly.ok, usbOnly.evidence], [false, '3V3：只连到了 USB 或 Type-C 口（J2），USB 口按标准只出 5 V，不能用来引出 3.3 V；请用排针、接线端子或普通插座引出']);
  const fiveVolt = requirement({ power: { inputVoltageV: null, outputVoltageV: [5], outputCurrentA: null }, connections: [], functions: [module] }).requirements;
  assert.equal(out({ J2: { '1': 'VBUS', '2': 'GND' }, U3: { '1': 'VBUS', '2': 'GND', '3': '3V3' } }, { J2: typeC }, fiveVolt, [{ net: 'VBUS', voltageV: 5 }, ...CIRCUIT.rails]).ok, true);
  // A part that merely sits on the rail is not a way out, and a rail that does not exist cannot be brought out.
  assert.equal(out({ J2: { '1': '3V3', '2': 'GND' } }, { J2: { name: 'CH340C', description: 'USB 转串口芯片', category: 'load' } }).ok, false);
  assert.match(out({}, {}, requirement({ power: { inputVoltageV: null, outputVoltageV: [5, 3.3], outputCurrentA: null }, connections: [], functions: [module] }).requirements).evidence, /^缺少 5 V 的电源轨；3V3：没有连到任何连接器/);
  // An LED board has a 3.3 V rail too, and has no reason to bring it out.
  const lamp = requirement({ power: { inputVoltageV: null, outputVoltageV: [3.3], outputCurrentA: null }, connections: [], functions: [{ type: 'indicator_led', count: 1, device: 'LED' }] }).requirements;
  assert.equal(checkRequirements(lamp, board({}, {})).checks.some(check => check.id === 'power.输出引出'), false);
});

// A real run of "wide input, with a Type-C socket on board" was told 24 V, recorded 24 V, and delivered a board whose
// only input was that socket, wired as a 5 V sink. The voltage the user named has to have a way in.
test('an input voltage the user named that is not 5 V has to reach the board through something other than a USB port', () => {
  const module = { type: 'step_down_voltage_regulator', count: 1, device: 'MP4560' };
  const wanted = input => requirement({ power: { inputVoltageV: input, outputVoltageV: [3.3], outputCurrentA: null }, connections: [], functions: [module] }).requirements;
  const fed = { ...CIRCUIT.netlist, U3: { '1': 'VIN', '2': 'GND', '3': '3V3' } };
  const rails = [{ net: 'VIN', voltageV: 24 }, { net: '3V3', voltageV: 3.3 }];
  const typeC = { name: 'LAIL-TYPE-C16PIN-02Y-ZC', description: 'Type-C 16P', category: 'connector' };
  const terminal = { name: 'KF128-5.08-2P-AA', description: null, category: 'connector' };
  const inCheck = (netlist, devices, input = 24) => checkRequirements(wanted(input), { ...CIRCUIT, netlist: { ...fed, ...netlist }, devices: { ...CIRCUIT.devices, ...devices }, rails }).checks.find(check => check.id === 'power.输入引出');
  const socketOnly = inCheck({ J1: { A4: 'VIN', A9: 'VIN', B4: 'VIN', B9: 'VIN', A1: 'GND' } }, { J1: typeC });
  assert.deepEqual([socketOnly.ok, socketOnly.evidence], [false, 'VIN：只连到了 USB 或 Type-C 口（J1），这样的口按标准只进 5 V，用户说的 24 V 输入接不进来；请加一个接线端子或排针，把这路输入接进来']);
  assert.equal(inCheck({ J1: { A4: 'VIN', A1: 'GND' }, J2: { '1': 'VIN', '2': 'GND' } }, { J1: typeC, J2: terminal }).evidence, 'VIN：J2');
  assert.equal(inCheck({}, {}).ok, false);
  // 5 V is what a USB or Type-C port gives, and a board whose input the user did not name is not held to one.
  assert.equal(inCheck({ J1: { A4: 'VIN', A1: 'GND' } }, { J1: typeC }, 5), undefined);
  assert.equal(inCheck({ J1: { A4: 'VIN', A1: 'GND' } }, { J1: typeC }, null), undefined);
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
