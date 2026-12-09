'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ESP32C3_MODULE_PINS, validateEsp32C3ModulePlan } = require('../src/case-b-esp32c3-pin-plan');

function validPlan() {
  const pinToNet = Object.fromEntries(Object.entries(ESP32C3_MODULE_PINS).map(([pin, signal]) => [pin,
    ['GND', '3V3', 'NC'].includes(signal) ? signal : (signal === 'EN' ? 'EN' : 'NC')]));
  return { schemaVersion: 1, part: 'ESP32-C3-MINI-1-H4X', pinToNet };
}

test('ESP32-C3-MINI-1-H4X full pad declaration passes structural check but remains review-gated', () => {
  const result = validateEsp32C3ModulePlan(validPlan());
  assert.equal(result.status, 'structurally_valid_needs_review');
  assert.equal(result.errors.length, 0);
  assert.equal(result.reviewItems.length >= 4, true);
  assert.equal(Object.keys(ESP32C3_MODULE_PINS).length, 53);
});

test('ESP32-C3 module plan rejects missing pads, wrong supply/ground, connected NC pads, and floating EN', () => {
  const plan = validPlan();
  delete plan.pinToNet['12'];
  plan.pinToNet['1'] = 'GND_A';
  plan.pinToNet['3'] = '5V';
  plan.pinToNet['4'] = 'I2C_SDA';
  plan.pinToNet['8'] = 'NC';
  const result = validateEsp32C3ModulePlan(plan);
  assert.equal(result.status, 'invalid');
  assert.match(result.errors.join('\n'), /pin 12/);
  assert.match(result.errors.join('\n'), /pin 1/);
  assert.match(result.errors.join('\n'), /pin 3/);
  assert.match(result.errors.join('\n'), /pin 4/);
  assert.match(result.errors.join('\n'), /EN pin 8/);
});

test('ESP32-C3 module plan rejects wrong variant and unknown pad numbers', () => {
  const plan = validPlan();
  plan.part = 'ESP32-C3-MINI-1-N4X';
  plan.pinToNet['54'] = 'GND';
  const result = validateEsp32C3ModulePlan(plan);
  assert.equal(result.status, 'invalid');
  assert.match(result.errors.join('\n'), /H4X/);
  assert.match(result.errors.join('\n'), /焊盘 54/);
  const placeholder = validPlan();
  placeholder.pinToNet['5'] = 'UNASSIGNED_GPIO2';
  assert.match(validateEsp32C3ModulePlan(placeholder).errors.join('\n'), /占位网络名/);
});

