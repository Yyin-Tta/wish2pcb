'use strict';

const SUPPORTED_CASE_A = Object.freeze({
  inputVoltageV: 5,
  outputVoltageV: 3.3,
  function: { type: 'indicator_led', count: 1 },
  descriptionPattern: /usb\s*[- ]?c|type\s*[- ]?c/i,
});

function matchCaseA(requirements) {
  if (!requirements || typeof requirements !== 'object') {
    return { supported: false, reason: '需求对象缺失。' };
  }
  if (!SUPPORTED_CASE_A.descriptionPattern.test(requirements.description ?? '')) {
    return { supported: false, reason: '当前模板只接受明确描述 USB-C / Type-C 输入的需求。' };
  }
  if (requirements.power?.inputVoltageV !== SUPPORTED_CASE_A.inputVoltageV ||
      requirements.power?.outputVoltageV !== SUPPORTED_CASE_A.outputVoltageV) {
    return { supported: false, reason: '当前模板只支持 5V 输入、3.3V 输出。' };
  }
  const functions = requirements.functions ?? [];
  if (functions.length !== 1 || functions[0]?.type !== SUPPORTED_CASE_A.function.type ||
      functions[0]?.count !== SUPPORTED_CASE_A.function.count) {
    return { supported: false, reason: '当前模板只支持一个 indicator_led 功能。' };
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

module.exports = { matchCaseA };
