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
