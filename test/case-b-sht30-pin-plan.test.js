'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateSht30PinPlan } = require('../src/case-b-sht30-pin-plan');

function validPlan() {
  return {
    schemaVersion: 1,
    sensor: { part: 'SHT30-DIS', pinToNet: { '1': 'SDA', '2': 'VSS', '3': 'NC', '4': 'SCL', '5': 'VDD', '6': 'NC', '7': 'VSS', '8': 'VSS', '9': 'VSS' } },
    components: { C1: { kind: 'capacitor', valueNF: 100, between: ['VDD', 'VSS'], placement: 'near_sensor' } },
  };
}

test('Case B SHT30 pin plan accepts required mappings but leaves pullups/physical checks explicit', () => {
  const result = validateSht30PinPlan(validPlan());
  assert.equal(result.status, 'structurally_valid_needs_review');
  assert.match(result.reviewItems.join(' '), /上拉尚未/);
  assert.match(result.reviewItems.join(' '), /实际 PCB 距离尚未/);
});

test('Case B SHT30 pin plan rejects omitted pins, floating ADDR, wrong R pin, or missing decoupling', () => {
  for (const mutate of [
    p => { delete p.sensor.pinToNet['4']; },
    p => { p.sensor.pinToNet['2'] = 'NC'; },
    p => { p.sensor.pinToNet['7'] = 'NC'; },
    p => { p.components.C1.valueNF = 10; },
    p => { p.sensor.pinToNet['9'] = 'NC'; },
  ]) {
    const plan = validPlan(); mutate(plan);
    assert.equal(validateSht30PinPlan(plan).status, 'invalid');
  }
});

test('Case B SHT30 ALERT may be NC and nRESET supports NC or a compliant resistor pullup, but invalid nets are rejected', () => {
  const plan = validPlan(); plan.sensor.pinToNet['3'] = 'ALERT'; plan.sensor.pinToNet['6'] = 'RESET_PULLUP'; plan.components.R1 = { kind: 'resistor', role: 'nreset_pullup', from: 'nRESET', to: 'VDD', resistanceOhm: 2200 };
  assert.notEqual(validateSht30PinPlan(plan).status, 'invalid');
  plan.components.R1.resistanceOhm = 1000;
  assert.equal(validateSht30PinPlan(plan).status, 'invalid');
  plan.components.R1.resistanceOhm = 2200;
  delete plan.components.R1;
  assert.equal(validateSht30PinPlan(plan).status, 'invalid');
  plan.sensor.pinToNet['6'] = 'NC';
  plan.sensor.pinToNet['3'] = 'FLOAT';
  assert.equal(validateSht30PinPlan(plan).status, 'invalid');
});




