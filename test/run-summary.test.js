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

// On 2026-12-11 the user put the loading fee and the stock of extended-library parts last: the requirement comes
// first. Such a passive is used when no basic one satisfies the spec, and is reported instead of being avoided.
test('the run summary names the passives that come from the extended library, and says nothing when there are none', () => {
  const of = passives => summarizeRun({ status: 'manufacturing_exported', execution: { status: 'manufacturing_exported', design: { passives } } }, { request: 'x' });
  assert.match(of([{ ref: 'C1', partClass: 'basic' }, { ref: 'C2', partClass: 'extended' }, { ref: 'R1', partClass: 'extended' }]).caveats.join('\n'), /无源器件里有 2 个来自扩展库（C2、R1）：贴片时可能有上料费，也可能缺货，投板前请核对。/);
  assert.ok(!of([{ ref: 'C1', partClass: 'basic' }]).caveats.some(line => /扩展库/.test(line)));
});
