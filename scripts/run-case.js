'use strict';

const { validateRequirements } = require('../src/requirements');
const { mapEasyEdaDevice } = require('../src/easyeda-catalog');
const { selectDevice } = require('../src/devices');

const cases = {
  A() {
    const result = validateRequirements({
      schemaVersion: 1,
      description: 'USB-C 5V 输入，3.3V 输出，一个 LED',
      power: { inputVoltageV: 5, outputVoltageV: 3.3 },
      functions: [{ type: 'indicator_led', count: 1 }],
      constraints: { layers: 2 },
    });
    return {
      expected: 'ready（仅结构化需求校验，不代表电路或 EDA 验收）',
      result,
      passed: result.status === 'ready',
    };
  },
  D() {
    const result = validateRequirements({
      schemaVersion: 1,
      description: '需要一个输出电源',
      power: { inputVoltageV: 5 },
      functions: [{ type: 'power_output', count: 1 }],
    });
    return {
      expected: 'needs_clarification；询问输出电压',
      result,
      passed: result.status === 'needs_clarification' && result.missing.includes('power.outputVoltageV'),
    };
  },
  E() {
    // Fixed regression fixture based on the 2026-12-08 live probe recorded in
    // docs/device-catalog-probe.md. This runner does not call the EDA or claim
    // the catalog result is still current.
    const observedSearchShape = {
      uuid: 'fixture-from-recorded-probe',
      displayTitle: '单排直插排针 1*4P 2.54mm',
      attributes: {
        'Supplier Part': 'C2887121',
        'Supplier Footprint': 'TH-4P_2.54mm',
      },
      symbol: { displayTitle: '1*4P 2.54MM' },
      footprint: { displayTitle: 'TH-4P_2.54mm' },
    };
    const candidate = mapEasyEdaDevice(observedSearchShape);
    const result = selectDevice([candidate], { pinCount: 2 });
    return {
      expected: 'no_match；4 针候选不得满足 2 针硬约束',
      result,
      passed: result.status === 'no_match' && result.selected === null,
    };
  },
};

const name = (process.argv[2] ?? '').toUpperCase();
if (!Object.hasOwn(cases, name)) {
  console.error('用法：node scripts/run-case.js <A|D|E>');
  process.exit(1);
}
const report = { case: name, mode: 'offline-fixture', ...cases[name]() };
console.log(JSON.stringify(report, null, 2));
if (!report.passed) process.exitCode = 2;
