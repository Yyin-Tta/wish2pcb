'use strict';

const SUPPORTED_CASE_A = Object.freeze({
  inputVoltageV: 5,
  outputVoltageV: 3.3,
  function: { type: 'indicator_led', count: 1 },
  descriptionPattern: /usb\s*[- ]?c|type\s*[- ]?c/i,
});
/** Highest LED count the template can build; from-scratch execution stays at 1 until its PCB plan covers more. */
const MAX_LED_COUNT = 2;

/** The design a Case C revision starts from: the single-LED template expressed as validated requirements. */
const CASE_A_BASELINE_REQUIREMENTS = Object.freeze({
  schemaVersion: 1,
  description: 'USB-C 5V 输入，3.3V 输出，一个 LED',
  power: { inputVoltageV: 5, outputVoltageV: 3.3 },
  functions: [{ type: 'indicator_led', count: 1 }],
  constraints: { layers: 2 },
});

function matchCaseA(requirements, maxLedCount = 1) {
  if (!requirements || typeof requirements !== 'object') {
    return { supported: false, reason: '需求对象缺失。' };
  }
  if (!SUPPORTED_CASE_A.descriptionPattern.test(requirements.description ?? '')) {
    return { supported: false, reason: '当前模板只接受明确描述 USB-C / Type-C 输入的需求。' };
  }
  // A missing value is a question, a different value is a refusal.
  if (requirements.power?.inputVoltageV == null) {
    return { supported: false, missing: ['power.inputVoltageV'], questions: ['请确认输入电压（回复“输入 5V”或给出其他电压）：当前 USB-C 模板按 5V 输入设计。'] };
  }
  if (requirements.power?.inputVoltageV !== SUPPORTED_CASE_A.inputVoltageV ||
      requirements.power?.outputVoltageV !== SUPPORTED_CASE_A.outputVoltageV) {
    return { supported: false, reason: '当前模板只支持 5V 输入、3.3V 输出。' };
  }
  const functions = requirements.functions ?? [];
  if (functions.length !== 1 || functions[0]?.type !== SUPPORTED_CASE_A.function.type) {
    return { supported: false, reason: '当前模板只支持一个 indicator_led 功能。' };
  }
  if (functions[0].count < 1 || functions[0].count > maxLedCount) {
    return { supported: false, reason: `当前模板只验证过 ${maxLedCount === 1 ? '1' : `1 到 ${maxLedCount}`} 个 LED；无法满足 ${functions[0].count} 个的要求。` };
  }

  const constraints = requirements.constraints ?? {};
  if (constraints.layers != null && constraints.layers !== 2) {
    return { supported: false, reason: '当前模板只验证过 2 层板；无法满足其他层数约束。' };
  }
  if (constraints.interfaces != null) {
    if (!Array.isArray(constraints.interfaces)) {
      return { supported: false, reason: 'interfaces 必须是数组；当前模板无法解释该接口约束。' };
    }
    const normalizedInterfaces = constraints.interfaces.map(value =>
      String(value).toLowerCase().replace(/[\s_-]+/g, ''),
    );
    const unsupportedInterfaces = normalizedInterfaces.filter(value =>
      !['usbc', 'typec'].includes(value),
    );
    if (unsupportedInterfaces.length) {
      return { supported: false, reason: `当前模板未实现这些接口约束：${unsupportedInterfaces.join(', ')}。` };
    }
  }
  if (constraints.usbProgramming === true) {
    return { supported: false, reason: '当前模板不包含 USB 数据或编程功能。' };
  }

  return {
    supported: true,
    templateId: 'case-a-usbc-5v-3v3-single-led-schematic-v1',
    scope: 'schematic_only',
  };
}

module.exports = { CASE_A_BASELINE_REQUIREMENTS, MAX_LED_COUNT, matchCaseA };
