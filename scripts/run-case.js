'use strict';

const { validateRequirements } = require('../src/requirements');
const { mapEasyEdaDevice } = require('../src/easyeda-catalog');
const { selectDevice } = require('../src/devices');
const { CASE_B, compareNetlists, finishFailedDrc } = require('../src/cases');
const { validateSht30PinPlan } = require('../src/case-b-sht30-pin-plan');

const cases = {
  A() {
    const result = validateRequirements({ schemaVersion: 1, description: 'USB-C 5V 输入，3.3V 输出，一个 LED', power: { inputVoltageV: 5, outputVoltageV: 3.3 }, functions: [{ type: 'indicator_led', count: 1 }], constraints: { layers: 2 } });
    return { expected: 'ready（仅结构化需求校验，不代表电路或 EDA 验收）', result, passed: result.status === 'ready' };
  },
  B() {
    const result = validateRequirements(CASE_B);
    const pinPlan = validateSht30PinPlan({ schemaVersion: 1, sensor: { part: 'SHT30-DIS', pinToNet: { '1': 'SDA', '2': 'VSS', '3': 'NC', '4': 'SCL', '5': 'VDD', '6': 'NC', '7': 'VSS', '8': 'VSS', '9': 'VSS' } }, components: { C1: { kind: 'capacitor', valueNF: 100, between: ['VDD', 'VSS'], placement: 'near_sensor' } } });
    return { expected: '需求结构通过；SHT30 pin-to-net 与去耦声明结构检查通过，但上拉/布局仍需审查（不代表器件已选或 EDA 验收）', result, pinPlan, passed: result.status === 'ready' && result.requirements.functions.length === 2 && pinPlan.status === 'structurally_valid_needs_review' };
  },  C() {
    const before = { components: { U1: { value: 'TLV75533' }, D1: { value: 'LED_RED' }, R1: { value: '1k' } }, nets: { '+3V3': ['U1.OUT', 'R1.1'], LED_A: ['R1.2', 'D1.1'] } };
    const after = { components: { U1: { value: 'TLV75533' }, D1: { value: 'LED_RED' }, D2: { value: 'LED_RED' }, R1: { value: '1k' }, R4: { value: '1k' } }, nets: { '+3V3': ['U1.OUT', 'R1.1', 'R4.1'], LED_A: ['R1.2', 'D1.1'], LED_B: ['R4.2', 'D2.1'] } };
    const result = compareNetlists(before, after, ['D2', 'R4'], ['+3V3', 'LED_B']);
    return { expected: 'only LED-related additions are allowed; unchanged components stay byte-identical', result, passed: result.status === 'within_scope' && result.changedComponents.every(x => x.allowed) };
  },
  D() {
    const result = validateRequirements({ schemaVersion: 1, description: '需要一个输出电源', power: { inputVoltageV: 5 }, functions: [{ type: 'power_output', count: 1 }] });
    return { expected: 'needs_clarification；询问输出电压', result, passed: result.status === 'needs_clarification' && result.missing.includes('power.outputVoltageV') };
  },
  E() {
    const fixture = { uuid: 'recorded-probe-fixture', displayTitle: '单排直插排针 1*4P 2.54mm', attributes: { 'Supplier Part': 'C2887121', 'Supplier Footprint': 'TH-4P_2.54mm' }, symbol: { displayTitle: '1*4P 2.54MM' }, footprint: { displayTitle: 'TH-4P_2.54mm' } };
    const result = selectDevice([mapEasyEdaDevice(fixture)], { pinCount: 2 });
    return { expected: 'no_match；4 针候选不得满足 2 针硬约束', result, passed: result.status === 'no_match' && result.selected === null };
  },
  F() {
    const result = finishFailedDrc({ status: 'failed', violations: [{ code: 'CLEARANCE', ref: 'U1', message: 'fixture: clearance below required threshold' }] }, [{ rule: 'auto-fix', result: 'unsupported violation' }]);
    return { expected: '保留违规并返回失败，绝不报告生成成功（固定策略夹具，不调用 EDA）', result, passed: result.status === 'failed_unresolved' && result.successClaimAllowed === false && result.violations.length === 1 };
  },
};

const name = (process.argv[2] ?? '').toUpperCase();
if (!Object.hasOwn(cases, name)) { console.error('用法：node scripts/run-case.js <A|B|C|D|E|F>'); process.exit(1); }
const report = { case: name, mode: 'offline-fixture', ...cases[name]() };
console.log(JSON.stringify(report, null, 2));
if (!report.passed) process.exitCode = 2;
