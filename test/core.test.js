'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateRequirements } = require('../src/requirements');
const { selectDevice } = require('../src/devices');

test('A: USB-C 5V input and 3.3V LED board requirements are ready', () => {
  const result = validateRequirements({
    schemaVersion: 1,
    description: 'USB-C 供电，3.3V，一个 LED',
    power: { inputVoltageV: 5, outputVoltageV: 3.3 },
    functions: [{ type: 'indicator_led', count: 1 }],
    constraints: { layers: 2 },
  });
  assert.equal(result.status, 'ready');
  assert.equal(result.requirements.power.outputVoltageV, 3.3);
  assert.deepEqual(result.requirements.functions, [{ type: 'indicator_led', count: 1 }]);
});

test('D: missing output voltage asks for clarification and does not produce requirements', () => {
  const result = validateRequirements({
    schemaVersion: 1,
    description: 'USB-C 供电的小板',
    power: { inputVoltageV: 5 },
    functions: [{ type: 'indicator_led', count: 1 }],
  });
  assert.equal(result.status, 'needs_clarification');
  assert.deepEqual(result.missing, ['power.outputVoltageV']);
  assert.match(result.questions[0], /输出电压/);
  assert.equal('requirements' in result, false);
});

test('E: exact pin-count constraints reject the first fuzzy-search 1x4 candidate', () => {
  const result = selectDevice([
    { partNumber: 'C-4PIN', description: '1x4P header', pinCount: 4, footprint: 'PinHeader_1x04_P2.54mm', inStock: true },
    { partNumber: 'C-2PIN', description: '1x2P header', pinCount: 2, footprint: 'PinHeader_1x02_P2.54mm', inStock: true },
  ], { pinCount: 2, footprints: ['PinHeader_1x02_P2.54mm'] });
  assert.equal(result.status, 'selected');
  assert.equal(result.selected.partNumber, 'C-2PIN');
  assert.equal(result.rejected[0].partNumber, 'C-4PIN');
  assert.match(result.rejected[0].reasons.join(' '), /针数不匹配/);
});

test('E: no qualified part returns alternatives instead of silently selecting one', () => {
  const result = selectDevice([
    { partNumber: 'C-LOW-V', description: 'low voltage part', pinCount: 2, footprint: 'SOT-23', maxVoltageV: 3, inStock: false },
  ], { pinCount: 2, footprints: ['SOT-23'], minVoltageV: 5 });
  assert.equal(result.status, 'no_match');
  assert.equal(result.selected, null);
  assert.ok(result.alternatives[0].differences.some(reason => reason.includes('耐压不足')));
  assert.ok(result.alternatives[0].differences.some(reason => reason.includes('库存已确认无货')));
});

test('case A USB-C official footprint geometry matches the supplier land-pattern dimensions', () => {
  const fs = require('node:fs');
  const audit = JSON.parse(fs.readFileSync(require('node:path').join(__dirname, '../docs/evidence/case-a-usbc-mechanical-audit-2026-12-08.json'), 'utf8'));
  assert.equal(audit.partNumber, 'C55111723');
  assert.equal(audit.totalChecks, 30);
  assert.equal(audit.passed, 30);
  assert.deepEqual(audit.failed, []);
});
