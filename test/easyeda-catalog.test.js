'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mapEasyEdaDevice, numericRange } = require('../src/easyeda-catalog');
const { selectDevice } = require('../src/devices');

test('live-shaped catalog result maps identity and agreed pin count', () => {
  const candidate = mapEasyEdaDevice({
    uuid: 'device-uuid', displayTitle: '单排直插排针 1*4P 2.54mm',
    attributes: { 'Supplier Part': 'C2887121', 'Supplier Footprint': 'TH-4_2.5X10.5X2.54P' },
    symbol: { displayTitle: '1*4P 2.54MM' }, footprint: { displayTitle: 'HDR-TH_4P-P2.54' },
  });
  assert.equal(candidate.partNumber, 'C2887121');
  assert.equal(candidate.pinCount, 4);
  assert.equal(candidate.inStock, undefined);
  assert.equal(candidate.maxVoltageV, undefined);
  assert.deepEqual(candidate.evidence.warnings, []);
});

test('catalog maps explicit supply, interface, temperature and datasheet properties', () => {
  const candidate = mapEasyEdaDevice({
    displayTitle: 'SHT30-DIS-B2.5KS',
    attributes: {
      'Supplier Part': 'C77361', 'Supplier Footprint': 'DFN-8-EP(2.5x2.5)',
      'Interface Type': 'I2C', 'Voltage - Supply': '2.15V ~ 5.5V',
      'Temperature Range': '-40℃ ~ +125℃', 'Temperature Tolerance': '±0.2℃',
      'Datasheet': 'https://example.invalid/datasheet.pdf', Manufacturer: 'Sensirion',
      'LCSC Part Name': ' 温湿度传感器 ', 'Operating Temperature': '-40℃ ~ 125℃', '3D Model': '',
    },
  });
  // What the catalog calls the part and the parameters it lists come through as they are; an empty one is left out.
  assert.equal(candidate.partName, '温湿度传感器');
  assert.deepEqual([candidate.attributes['Operating Temperature'], candidate.attributes['Interface Type'], '3D Model' in candidate.attributes], ['-40℃ ~ 125℃', 'I2C', false]);
  assert.deepEqual(candidate.interfaces, ['I2C']);
  assert.deepEqual(candidate.supplyVoltageV, { min: 2.15, max: 5.5 });
  assert.deepEqual(candidate.operatingTemperatureC, { min: -40, max: 125 });
  assert.equal(candidate.temperatureAccuracyC, null);
  assert.equal(candidate.catalogTemperatureToleranceC, 0.2);
  assert.equal(candidate.temperatureAccuracyRangeC, null);
  assert.equal(candidate.manufacturer, 'Sensirion');
  assert.equal(candidate.datasheet, 'https://example.invalid/datasheet.pdf');
  assert.equal(candidate.inStock, undefined);
});

test('numeric range parser handles unicode minus, reversed bounds and missing range', () => {
  assert.deepEqual(numericRange('3.6V – 3.0V'), { min: 3, max: 3.6 });
  assert.equal(numericRange('3.3V'), null);
  assert.equal(numericRange(null), null);
});

test('catalog field absence remains unknown; it never invents stock or datasheet', () => {
  const candidate = mapEasyEdaDevice({ displayTitle: 'ESP32-C3-MINI-1-H4X', otherProperty: { 'Supplier Part': 'C41349510' } });
  assert.deepEqual(candidate.interfaces, []);
  assert.equal(candidate.supplyVoltageV, null);
  assert.equal(candidate.datasheet, null);
  assert.equal(candidate.inStock, undefined);
  const decision = selectDevice([candidate], { interfaces: ['I2C'], supplyVoltageV: 3.3, datasheetRequired: true });
  assert.equal(decision.status, 'needs_verification');
  assert.ok(decision.pending[0].unknowns.includes('库存未确认有货'));
  assert.ok(decision.pending[0].unknowns.includes('供电电压范围未知'));
});

test('hard constraints reject a known mismatch but keep stock unknown separate', () => {
  const candidate = {
    partNumber: 'C77361', description: 'SHT30-DIS-B2.5KS', interfaces: ['I2C'],
    supplyVoltageV: { min: 2.15, max: 5.5 }, operatingTemperatureC: { min: -40, max: 125 },
    temperatureAccuracyC: 0.2, temperatureAccuracyRangeC: { min: -40, max: 85 }, datasheet: 'datasheet.pdf', inStock: undefined,
  };
  const acceptedButPending = selectDevice([candidate], {
    interfaces: ['I2C'], supplyVoltageV: 3.3,
    operatingTemperatureC: { min: -40, max: 85 }, maxTemperatureAccuracyC: 0.5, temperatureAccuracyRangeC: { min: -40, max: 85 },
    descriptionIncludes: 'SHT30', datasheetRequired: true,
  });
  assert.equal(acceptedButPending.status, 'needs_verification');
  assert.equal(acceptedButPending.pending[0].unknowns.length, 1);
  assert.equal(acceptedButPending.pending[0].unknowns[0], '库存未确认有货');

  const mismatch = selectDevice([{ ...candidate, interfaces: ['SPI'] }], { interfaces: ['I2C'], supplyVoltageV: 3.3 });
  assert.equal(mismatch.status, 'no_match');
  assert.ok(mismatch.rejected[0].reasons.some(reason => reason.includes('I2C')));
});

test('known out-of-range voltage and temperature accuracy are rejected', () => {
  const result = selectDevice([{
    partNumber: 'C1', description: 'Sensor', interfaces: ['I2C'],
    supplyVoltageV: { min: 3.4, max: 5 }, temperatureAccuracyC: 1,
    inStock: true,
  }], { interfaces: ['I2C'], supplyVoltageV: 3.3, maxTemperatureAccuracyC: 0.5 });
  assert.equal(result.status, 'no_match');
  assert.ok(result.rejected[0].reasons.some(reason => reason.includes('供电范围')));
  assert.ok(result.rejected[0].reasons.some(reason => reason.includes('精度')));
});


test('an accuracy value without its valid temperature range cannot satisfy a ranged accuracy requirement', () => {
  const candidate = {
    partNumber: 'C77361', description: 'SHT30', interfaces: ['I2C'],
    supplyVoltageV: { min: 2.15, max: 5.5 }, operatingTemperatureC: { min: -40, max: 125 },
    temperatureAccuracyC: 0.2, temperatureAccuracyRangeC: null, datasheet: 'datasheet.pdf', inStock: true,
  };
  const result = selectDevice([candidate], {
    maxTemperatureAccuracyC: 0.5, temperatureAccuracyRangeC: { min: -40, max: 85 },
  });
  assert.equal(result.status, 'needs_verification');
  assert.ok(result.pending[0].unknowns.includes('温度精度适用范围未知'));
});

test('a specified accuracy range must cover the whole requested temperature range', () => {
  const candidate = {
    partNumber: 'C77361', temperatureAccuracyC: 0.2,
    temperatureAccuracyRangeC: { min: 0, max: 65 }, inStock: true,
  };
  const result = selectDevice([candidate], {
    maxTemperatureAccuracyC: 0.5, temperatureAccuracyRangeC: { min: -40, max: 85 },
  });
  assert.equal(result.status, 'no_match');
  assert.ok(result.rejected[0].reasons.includes('温度精度适用范围未覆盖要求'));
});


test('a precision threshold without a requested temperature range remains unverified', () => {
  const result = selectDevice([{
    partNumber: 'C1', temperatureAccuracyC: 0.2, temperatureAccuracyRangeC: { min: 0, max: 65 }, inStock: true,
  }], { maxTemperatureAccuracyC: 0.5 });
  assert.equal(result.status, 'needs_verification');
  assert.ok(result.pending[0].unknowns.includes('温度精度要求未指定适用温区'));
});
