'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CASE_B_PART_NUMBERS, auditCaseBLibraryGeometry } = require('../src/case-b-library-geometry');

function sample() {
  return {
    readOnly: true,
    requestedPartNumbers: [...CASE_B_PART_NUMBERS],
    devices: CASE_B_PART_NUMBERS.map(partNumber => ({
      partNumber, libraryUuid: 'library', symbolUuid: 'symbol', footprintUuid: 'footprint',
      symbolPins: [{ pinNumber: '1' }, { pinNumber: '2' }],
      footprintPads: [{ padNumber: '1' }, { padNumber: '2' }],
    })),
  };
}

test('Case B library audit matches by identifier and records repeated physical pads', () => {
  const input = sample();
  input.devices[0].footprintPads.unshift({ padNumber: '2' });
  const report = auditCaseBLibraryGeometry(input);
  assert.equal(report.status, 'pin_pad_numbers_match');
  assert.equal(report.parts[0].logicalPinCount, 2);
  assert.equal(report.parts[0].physicalPadCount, 3);
  assert.equal(report.parts[0].uniquePadNumberCount, 2);
  assert.deepEqual(report.parts[0].repeatedPadNumbers, [{ number: '2', count: 2 }]);
});

test('Case B library audit rejects mismatched numbering even if counts agree', () => {
  const input = sample();
  input.devices[0].footprintPads[1].padNumber = '3';
  const report = auditCaseBLibraryGeometry(input);
  assert.equal(report.status, 'pin_pad_mismatch');
  assert.deepEqual(report.parts[0].missingPadNumbers, ['2']);
  assert.deepEqual(report.parts[0].unexpectedPadNumbers, ['3']);
});

test('Case B library audit distinguishes duplicate symbol IDs from repeated pad numbers', () => {
  const input = sample();
  input.devices[0].symbolPins.push({ pinNumber: '2' });
  const report = auditCaseBLibraryGeometry(input);
  assert.equal(report.status, 'pin_pad_mismatch');
  assert.deepEqual(report.parts[0].duplicateSymbolNumbers, [{ number: '2', count: 2 }]);
});

test('Case B library audit cannot pass with missing, ambiguous or malformed geometry', () => {
  for (const [change, reason] of [
    [input => input.devices.shift(), 'missing_device'],
    [input => input.devices.push(input.devices[0]), 'ambiguous_device'],
    [input => { input.devices[0].footprintPads[1].padNumber = ''; }, 'incomplete_geometry'],
    [input => { delete input.devices[0].footprintUuid; }, 'incomplete_geometry'],
  ]) {
    const input = sample();
    change(input);
    const report = auditCaseBLibraryGeometry(input);
    assert.equal(report.status, 'needs_verification');
    assert.equal(report.parts[0].reason, reason);
  }
  const input = sample();
  input.devices.push({ partNumber: 'C1' });
  assert.equal(auditCaseBLibraryGeometry(input).status, 'needs_verification');
  assert.throws(() => auditCaseBLibraryGeometry({ ...sample(), readOnly: false }), /Invalid Case B/);
});

test('Case B archived live audit can be recomputed from the CLI geometry response', () => {
  const report = require('../docs/evidence/case-b-library-geometry-2026-12-09.json');
  assert.equal(report.writesAttempted, false);
  assert.equal(report.productionReady, false);
  const result = auditCaseBLibraryGeometry(report.geometry);
  assert.deepEqual(result, report.audit);
  assert.equal(result.status, 'pin_pad_numbers_match');
  assert.deepEqual(result.parts.map(part => [part.logicalPinCount, part.physicalPadCount, part.uniquePadNumberCount]), [
    [53, 61, 53], [9, 9, 9],
  ]);
  assert.deepEqual(result.parts[0].repeatedPadNumbers, [{ number: '49', count: 9 }]);
});
