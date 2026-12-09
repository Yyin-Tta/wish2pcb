'use strict';

const REQUIRED_OUTPUT_VOLTAGE_QUESTION =
  '请确认需要的输出电压（例如 3.3V 或 5V）。';

/**
 * Validate a model-produced structured requirement before any EDA write.
 * This is deliberately not a natural-language parser or a circuit safety sign-off.
 */
function validateRequirements(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { status: 'invalid', errors: ['需求必须是 JSON 对象。'] };
  }

  const errors = [];
  if (input.schemaVersion !== 1) errors.push('schemaVersion 必须为 1。');
  if (typeof input.description !== 'string' || input.description.trim() === '') {
    errors.push('description 必须是非空字符串。');
  }
  if (!input.power || typeof input.power !== 'object' || Array.isArray(input.power)) {
    errors.push('power 必须是对象。');
  }
  if (!Array.isArray(input.functions) || input.functions.length === 0) {
    errors.push('functions 必须是非空数组。');
  }
  if (errors.length) return { status: 'invalid', errors };

  const outputVoltageV = input.power.outputVoltageV;
  if (outputVoltageV === undefined || outputVoltageV === null) {
    return {
      status: 'needs_clarification',
      questions: [REQUIRED_OUTPUT_VOLTAGE_QUESTION],
      missing: ['power.outputVoltageV'],
    };
  }
  if (!Number.isFinite(outputVoltageV) || outputVoltageV <= 0) {
    return {
      status: 'invalid',
      errors: ['power.outputVoltageV 必须是大于 0 的有限数值。'],
    };
  }

  const inputVoltageV = input.power.inputVoltageV;
  if (inputVoltageV !== undefined && inputVoltageV !== null &&
      (!Number.isFinite(inputVoltageV) || inputVoltageV <= 0)) {
    return {
      status: 'invalid',
      errors: ['power.inputVoltageV 必须是大于 0 的有限数值。'],
    };
  }

  for (const [index, fn] of input.functions.entries()) {
    if (!fn || typeof fn !== 'object' || typeof fn.type !== 'string' || fn.type.trim() === '') {
      errors.push(`functions[${index}].type 必须是非空字符串。`);
    }
    if (!Number.isInteger(fn?.count) || fn.count < 1) {
      errors.push(`functions[${index}].count 必须是正整数。`);
    }
  }
  if (errors.length) return { status: 'invalid', errors };

  return {
    status: 'ready',
    requirements: {
      schemaVersion: 1,
      description: input.description.trim(),
      power: {
        inputVoltageV: inputVoltageV ?? null,
        outputVoltageV,
      },
      functions: input.functions.map(({ type, count }) => ({ type: type.trim(), count })),
      constraints: input.constraints ?? {},
    },
  };
}

module.exports = { validateRequirements };
