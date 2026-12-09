'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compareNetlists, finishFailedDrc, CASE_B } = require('../src/cases');
const { validateRequirements } = require('../src/requirements');

test('B: ESP32-C3 + I2C sensor requirement fixture validates structurally', () => {
  const result = validateRequirements(CASE_B);
  assert.equal(result.status, 'ready');
  assert.equal(result.requirements.functions.length, 2);
});

test('C: netlist diff accepts only declared LED component and net changes', () => {
  const before = { components: { U1: { value: 'LDO' }, D1: { value: 'LED' } }, nets: { VCC: ['U1.OUT', 'D1.A'] } };
  const after = { components: { U1: { value: 'LDO' }, D1: { value: 'LED' }, D2: { value: 'LED' }, R2: { value: '1k' } }, nets: { VCC: ['U1.OUT', 'D1.A', 'R2.1'] } };
  assert.equal(compareNetlists(before, after, ['D2', 'R2'], ['VCC']).status, 'within_scope');
  const badComponent = structuredClone(after); badComponent.components.U1.value = 'different';
  assert.equal(compareNetlists(before, badComponent, ['D2', 'R2'], ['VCC']).status, 'constraint_violation');
  const badNet = structuredClone(after); badNet.nets.GND = ['U1.GND'];
  assert.equal(compareNetlists(before, badNet, ['D2', 'R2'], ['VCC']).status, 'constraint_violation');
});

test('F: unresolved DRC violations are returned as failure and cannot claim success', () => {
  const result = finishFailedDrc({ status: 'failed', violations: [{ code: 'CLEARANCE' }] }, []);
  assert.equal(result.status, 'failed_unresolved');
  assert.equal(result.successClaimAllowed, false);
  assert.equal(result.violations[0].code, 'CLEARANCE');
});
