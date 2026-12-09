'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateCaseBDesignPlan } = require('../src/case-b-design-plan');
const { ESP32C3_MODULE_PINS } = require('../src/case-b-esp32c3-pin-plan');

function plan() {
  const pinToNet = Object.fromEntries(Object.entries(ESP32C3_MODULE_PINS).map(([pin, signal]) => [pin,
    ['GND', '3V3', 'NC'].includes(signal) ? signal : (signal === 'EN' ? 'EN' : 'NC')]));
  pinToNet['12'] = 'SDA';
  pinToNet['13'] = 'SCL';
  return {
    schemaVersion: 1,
    mcu: { part: 'ESP32-C3-MINI-1-H4X', pinToNet },
    sensor: { part: 'SHT30-DIS', pinToNet: { '1': 'SDA', '2': 'VSS', '3': 'NC', '4': 'SCL', '5': 'VDD', '6': 'NC', '7': 'VSS', '8': 'VSS', '9': 'VSS' } },
    components: { C1: { kind: 'capacitor', valueNF: 100, between: ['VDD', 'VSS'], placement: 'near_sensor' } },
    decisions: {
      i2c: { sdaGpio: null, sclGpio: null, frequencyHz: null, busCapacitancePF: null, pullupOhm: null },
      sensor: { addrNet: null, alertStrategy: null, alertGpio: null, nresetStrategy: null },
      power: { regulatorPart: null, currentBudgetMA: null },
      programming: { interface: null },
      pcb: { layers: null, outline: null, sht30FootprintVerified: null },
    },
    confirmations: [],
    assumptions: [],
  };
}

test('composite Case B validator checks both MCU and SHT30 and preserves all review gates', () => {
  const result = validateCaseBDesignPlan(plan());
  assert.equal(result.status, 'structurally_valid_needs_review');
  assert.equal(result.reviewItems.some(item => item.startsWith('MCU:')), true);
  assert.equal(result.reviewItems.some(item => item.startsWith('SHT30:') && /上拉/.test(item)), true);
});

test('composite Case B validator rejects invalid MCU mapping even when sensor mapping is valid', () => {
  const candidate = plan();
  candidate.mcu.pinToNet['3'] = '5V';
  const result = validateCaseBDesignPlan(candidate);
  assert.equal(result.status, 'invalid');
  assert.equal(result.errors.some(error => /MCU:.*pin 3/.test(error)), true);
});

test('composite Case B validator rejects I2C nets not connected to MCU GPIO pads', () => {
  const candidate = plan();
  candidate.mcu.pinToNet['12'] = 'OTHER';
  const result = validateCaseBDesignPlan(candidate);
  assert.equal(result.status, 'invalid');
  assert.equal(result.errors.some(error => /SHT30 SDA.*未连接/.test(error)), true);
});


test('composite Case B validator rejects contradictory sensor control and decision fields', () => {
  const candidate = plan();
  candidate.decisions.sensor.addrNet = 'VDD';
  candidate.decisions.sensor.alertStrategy = 'NC';
  candidate.sensor.pinToNet['3'] = 'ALERT';
  candidate.decisions.sensor.nresetStrategy = 'RESET_PULLUP';
  const result = validateCaseBDesignPlan(candidate);
  assert.equal(result.status, 'invalid');
  assert.equal(result.errors.some(error => /ADDR 决策/.test(error)), true);
  assert.equal(result.errors.some(error => /ALERT 决策为 NC/.test(error)), true);
  assert.equal(result.errors.some(error => /nRESET 决策/i.test(error)), true);
});


test('composite Case B validator requires declared pullups and a regulator instance to match decisions', () => {
  const candidate = plan();
  candidate.decisions.i2c.pullupOhm = 4700;
  candidate.components.R_SDA = { kind: 'pullup', line: 'SDA', to: 'VDD', resistanceOhm: 4700 };
  candidate.components.R_SCL = { kind: 'pullup', line: 'SCL', to: 'VDD', resistanceOhm: 10000 };
  candidate.decisions.power.regulatorPart = 'REG-123';
  candidate.components.U_REG = { kind: 'regulator', partNumber: 'REG-456' };
  const result = validateCaseBDesignPlan(candidate);
  assert.equal(result.status, 'invalid');
  assert.equal(result.errors.some(error => /SCL.*匹配的上拉/.test(error)), true);
  assert.equal(result.errors.some(error => /partNumber/.test(error)), true);
});

test('composite Case B validator requires exact user-request quote for each populated decision', () => {
  const candidate = plan();
  candidate.decisions.pcb.outline = '50mm x 30mm';
  candidate.confirmations = [{ field: 'pcb.outline', quote: 'PCB外形 50mm x 30mm' }];
  const valid = validateCaseBDesignPlan(candidate, undefined, { requestText: '请将 PCB外形 50mm x 30mm' });
  assert.equal(valid.errors.some(error => /原始用户请求/.test(error)), false);
  assert.equal(valid.missing.includes('confirmation.pcb.outline'), false);

  const fabricated = validateCaseBDesignPlan(candidate, undefined, { requestText: '请做一个小型温湿度板' });
  assert.equal(fabricated.status, 'invalid');
  assert.equal(fabricated.errors.some(error => /原始用户请求/.test(error)), true);
});

test('composite Case B validator blocks populated decisions without a matching confirmation', () => {
  const candidate = plan();
  candidate.decisions.pcb.outline = '50mm x 30mm';
  const result = validateCaseBDesignPlan(candidate, undefined, { requestText: 'PCB外形 50mm x 30mm' });
  assert.equal(result.status, 'structurally_valid_needs_review');
  assert.equal(result.missing.includes('confirmation.pcb.outline'), true);
});


test('composite Case B validator rejects shared I2C nets and GPIOs', () => {
  const candidate = plan();
  candidate.sensor.pinToNet['4'] = 'SDA';
  candidate.decisions.i2c.sdaGpio = 'GPIO0';
  candidate.decisions.i2c.sclGpio = 'GPIO0';
  const result = validateCaseBDesignPlan(candidate);
  assert.equal(result.status, 'invalid');
  assert.equal(result.errors.some(error => /SDA 与 SCL 不得连接到同一网络/.test(error)), true);
  assert.equal(result.errors.some(error => /必须使用不同的 ESP32-C3 GPIO/.test(error)), true);
});

test('composite Case B validator protects programming GPIOs from application-signal reuse', () => {
  const candidate = plan();
  candidate.decisions.i2c.sdaGpio = 'GPIO18_USB_D-';
  candidate.decisions.i2c.sclGpio = 'GPIO1';
  candidate.decisions.programming.interface = 'USB';
  candidate.mcu.pinToNet['12'] = 'NC';
  candidate.mcu.pinToNet['26'] = 'SDA';
  const result = validateCaseBDesignPlan(candidate);
  assert.equal(result.status, 'invalid');
  assert.equal(result.errors.some(error => /GPIO18_USB_D-.*与 programming.interface=USB 冲突/.test(error)), true);

  const uartCandidate = plan();
  uartCandidate.decisions.i2c.sdaGpio = 'GPIO20_U0RXD';
  uartCandidate.decisions.i2c.sclGpio = 'GPIO1';
  uartCandidate.decisions.programming.interface = 'UART';
  uartCandidate.mcu.pinToNet['12'] = 'NC';
  uartCandidate.mcu.pinToNet['30'] = 'SDA';
  const uartResult = validateCaseBDesignPlan(uartCandidate);
  assert.equal(uartResult.errors.some(error => /GPIO20_U0RXD.*与 programming.interface=UART 冲突/.test(error)), true);
});


test('composite Case B validator requires programming interface pins to match its declared nets', () => {
  const usb = plan();
  usb.decisions.programming.interface = 'USB';
  const usbResult = validateCaseBDesignPlan(usb);
  assert.equal(usbResult.errors.some(error => /interface=USB 要求 ESP32-C3 pad 26 连接到 USB_D-/.test(error)), true);
  assert.equal(usbResult.errors.some(error => /interface=USB 要求 ESP32-C3 pad 27 连接到 USB_D\+/.test(error)), true);

  const uart = plan();
  uart.decisions.programming.interface = 'UART';
  uart.mcu.pinToNet['30'] = 'UART_RX';
  uart.mcu.pinToNet['31'] = 'UART_TX';
  const uartResult = validateCaseBDesignPlan(uart);
  assert.equal(uartResult.errors.some(error => /interface=UART 要求 ESP32-C3 pad 30/.test(error)), false);
  assert.equal(uartResult.errors.some(error => /interface=UART 要求 ESP32-C3 pad 31/.test(error)), false);
});


test('composite Case B validator names assigned ESP32-C3 strap pins in review output', () => {
  const candidate = plan();
  candidate.mcu.pinToNet['5'] = 'SDA';
  candidate.decisions.i2c.sdaGpio = 'GPIO2';
  candidate.decisions.i2c.sclGpio = 'GPIO1';
  const result = validateCaseBDesignPlan(candidate);
  assert.equal(result.status, 'structurally_valid_needs_review');
  assert.equal(result.reviewItems.some(item => /GPIO2 \(pad 5\).*SDA.*复位采样电平/.test(item)), true);
});


test('composite Case B validator enforces explicit layer and USB-programming requirements', () => {
  const candidate = plan();
  candidate.decisions.pcb.layers = 2;
  candidate.decisions.programming.interface = 'UART';
  const result = validateCaseBDesignPlan(candidate, {
    constraints: { layers: 4, usbProgramming: true },
  });
  assert.equal(result.status, 'invalid');
  assert.equal(result.errors.some(error => /pcb.layers=2.*constraints.layers=4/.test(error)), true);
  assert.equal(result.errors.some(error => /用户要求 USB 编程/.test(error)), true);

  const deniedUsb = plan();
  deniedUsb.decisions.programming.interface = 'USB';
  const negative = validateCaseBDesignPlan(deniedUsb, { constraints: { usbProgramming: false } });
  assert.equal(negative.errors.some(error => /未要求 USB 编程/.test(error)), true);
});
