'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mapEasyEdaDevice } = require('../src/easyeda-catalog');
const { selectDevice } = require('../src/devices');

test('live-shaped EasyEDA search result maps agreed title/symbol/footprint pin count', () => {
  const candidate = mapEasyEdaDevice({
    uuid: '0eff65726a5a4b7b92218883685538f1',
    displayTitle: '单排直插排针 1*4P 2.54mm',
    attributes: {
      'Supplier Part': 'C2887121',
      'Supplier Footprint': 'TH-4_2.5X10.5X2.54P',
    },
    symbol: { displayTitle: '1*4P 2.54MM' },
    footprint: { displayTitle: 'HDR-TH_4P-P2.54-V-C4_TH-4_2.5X10.5X2.54P' },
  });
  assert.equal(candidate.partNumber, 'C2887121');
  assert.equal(candidate.pinCount, 4);
  assert.equal(candidate.inStock, undefined);
  assert.equal(candidate.maxVoltageV, undefined);
  assert.deepEqual(candidate.evidence.warnings, []);
});

test('conflicting EasyEDA package evidence stays unknown rather than guessing pin count', () => {
  const candidate = mapEasyEdaDevice({
    name: 'Header 1*2P',
    otherProperty: { 'Supplier Part': 'C-UNKNOWN', 'Supplier Footprint': 'TH-4_2.54P' },
    symbolName: '1*2P',
    footprintName: 'TH-4_2.54P',
  });
  assert.equal(candidate.pinCount, null);
  assert.ok(candidate.evidence.warnings.some(warning => warning.includes('冲突')));
  const decision = selectDevice([candidate], { pinCount: 2 });
  assert.equal(decision.status, 'needs_verification');
});

test('missing live stock/spec data fails closed in part selection', () => {
  const candidate = mapEasyEdaDevice({
    displayTitle: 'Header 1*4P',
    attributes: { 'Supplier Part': 'C2887121', 'Supplier Footprint': 'TH-4_2.54P' },
    symbol: { displayTitle: '1*4P' },
    footprint: { displayTitle: 'TH-4_2.54P' },
  });
  const result = selectDevice([candidate], { pinCount: 4 });
  assert.equal(result.status, 'needs_verification');
  assert.ok(result.pending[0].unknowns.includes('库存未确认有货'));
});
