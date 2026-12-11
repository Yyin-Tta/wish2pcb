'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeRun } = require('../src/run-summary');

// A run that looked for a device the catalog lacked says what it looked for, what the library had, and whether the
// Agent learned one, both when the board was delivered and when the design was given up.
const lookup = { need: '单节锂电池充电 IC', queries: ['TP4056'], candidates: [{ supplierPart: 'C382319', title: 'TP4056' }, { supplierPart: 'C999999', title: 'other' }], choice: null, onboarding: null, status: 'not_found', reason: '候选的效率最高 95%' };
const expectedLookups = [{ need: '单节锂电池充电 IC', status: 'not_found', queries: ['TP4056'], supplierPart: null, candidates: ['C382319 TP4056', 'C999999 other'], reason: '候选的效率最高 95%' }];

test('the run summary names the devices that were looked up and what became of them', () => {
  const delivered = summarizeRun({ status: 'manufacturing_exported', execution: { status: 'manufacturing_exported', design: { learned: [lookup] } } }, { request: 'x' });
  assert.deepEqual(delivered.deviceLookups, expectedLookups);
  const givenUp = summarizeRun({ status: 'design_failed', stage: 'circuit', errors: ['U3: 没有找到可用的“单节锂电池充电 IC”'], learned: [lookup] }, { request: 'x' });
  assert.deepEqual(givenUp.designFailure.errors, ['U3: 没有找到可用的“单节锂电池充电 IC”']);
  assert.deepEqual(givenUp.deviceLookups, expectedLookups);
  // A run that looked for nothing does not carry an empty list.
  assert.equal('deviceLookups' in summarizeRun({ status: 'manufacturing_exported', execution: { status: 'manufacturing_exported', design: { learned: [] } } }, { request: 'x' }), false);
});
