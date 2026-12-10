'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compareNetlists } = require('../src/netlist-diff');

test('netlist diff accepts only the components and nets on the allow-list', () => {
  const before = { components: { U1: { 1: 'VIN', 2: 'GND' }, D1: { A: 'N1', K: 'GND' } }, nets: { GND: ['U1.2', 'D1.K'] } };
  const after = { components: { U1: { 1: 'VIN', 2: 'GND' }, D1: { A: 'N1', K: 'GND' }, D2: { A: 'N2', K: 'GND' } }, nets: { GND: ['U1.2', 'D1.K', 'D2.K'] } };
  const allowed = compareNetlists(before, after, ['D2'], ['GND']);
  assert.equal(allowed.status, 'within_scope');
  assert.deepEqual(allowed.changedComponents.map(item => item.ref), ['D2']);
  assert.deepEqual(allowed.disallowedNets, []);

  const touched = structuredClone(after);
  touched.components.U1 = { 1: 'VIN', 2: 'GND', 3: 'EN' };
  assert.equal(compareNetlists(before, touched, ['D2'], ['GND']).status, 'constraint_violation');
  const strayNet = structuredClone(after);
  strayNet.nets.N2 = ['D2.A'];
  assert.equal(compareNetlists(before, strayNet, ['D2'], ['GND']).status, 'constraint_violation');
  assert.deepEqual(compareNetlists(before, structuredClone(before), [], []).changedComponents, []);
});
