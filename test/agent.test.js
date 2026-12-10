'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runRequest } = require('../src/agent');
const { validateSht30PinPlan } = require('../src/case-b-sht30-pin-plan');
const { CASE_B } = require('../src/cases');
const { buildCaseAIr, planCaseA, validateDesignIr } = require('../src/case-a-design-ir');
const { matchCaseA } = require('../src/case-a-template');
const { createCaseAExecutor } = require('../src/case-a-eda-executor');

const model = { provider: 'fixture', name: 'test-parser', version: '1' };

test('D: orchestration stops before EDA execution when model output needs clarification', async () => {
  let executeCalls = 0;
  const result = await runRequest({
    text: '做一个 USB-C 供电小板',
    parseRequest: async () => ({
      model,
      requirements: {
        schemaVersion: 1,
        description: 'USB-C 供电小板',
        power: { inputVoltageV: 5 },
        functions: [{ type: 'indicator_led', count: 1 }],
      },
    }),
    executeRequirements: async () => { executeCalls += 1; },
  });
  assert.equal(result.status, 'needs_clarification');
  assert.equal(result.model.name, 'test-parser');
  assert.equal(executeCalls, 0);
});

test('Agent asks the user about missing input and continues with the answer', async () => {
  const asked = [];
  let executorContext;
  const result = await runRequest({
    text: 'USB-C 供电，驱动一个 LED',
    parseRequest: async text => ({ model, requirements: {
      schemaVersion: 1,
      description: text,
      power: { inputVoltageV: 5, outputVoltageV: /3\.3/.test(text) ? 3.3 : null },
      functions: [{ type: 'indicator_led', count: 1 }],
    } }),
    executeRequirements: async (_requirements, context) => {
      executorContext = context;
      return { status: 'manufacturing_exported', wroteToEda: true };
    },
    askClarification: async clarification => { asked.push(clarification.questions); return '输出 3.3V'; },
  });
  assert.equal(result.status, 'manufacturing_exported');
  assert.equal(asked.length, 1);
  assert.match(asked[0][0], /输出电压/);
  assert.deepEqual(result.clarifications, [{ questions: asked[0], missing: ['power.outputVoltageV'], answer: '输出 3.3V' }]);
  assert.equal(executorContext.requestText, 'USB-C 供电，驱动一个 LED\n输出 3.3V');
});

test('Case A template asks for an unspecified input voltage instead of refusing the request', async () => {
  const asked = [];
  const result = await runRequest({
    text: 'USB-C 供电，驱动一个 LED',
    parseRequest: async text => ({ model, requirements: {
      schemaVersion: 1,
      description: text,
      power: { inputVoltageV: /输入 5V/.test(text) ? 5 : null, outputVoltageV: 3.3 },
      functions: [{ type: 'indicator_led', count: 1 }],
    } }),
    planDesign: planCaseA,
    validateDesignPlan: validateDesignIr,
    executeRequirements: async () => ({ status: 'manufacturing_exported' }),
    askClarification: async ({ questions }) => { asked.push(questions); return '输入 5V'; },
  });
  assert.equal(result.status, 'manufacturing_exported');
  assert.match(asked[0][0], /输入电压/);
  assert.equal(planCaseA({ ...CASE_B, description: 'USB-C 供电', power: { inputVoltageV: 12, outputVoltageV: 3.3 }, functions: [{ type: 'indicator_led', count: 1 }] }).status, 'unsupported');
});

test('Clarification ends without writing when the user gives no answer or repeats unhelpful answers', async () => {
  let executeCalls = 0;
  const parseRequest = async text => ({ model, requirements: { schemaVersion: 1, description: text, power: { inputVoltageV: 5 }, functions: [{ type: 'indicator_led', count: 1 }] } });
  const executeRequirements = async () => { executeCalls += 1; return { status: 'manufacturing_exported' }; };
  const silent = await runRequest({ text: 'USB-C 供电小板', parseRequest, executeRequirements, askClarification: async () => '  ' });
  assert.equal(silent.status, 'needs_clarification');
  assert.deepEqual(silent.clarifications, []);
  let asked = 0;
  const exhausted = await runRequest({ text: 'USB-C 供电小板', parseRequest, executeRequirements, askClarification: async () => { asked += 1; return '不知道'; } });
  assert.equal(exhausted.status, 'needs_clarification');
  assert.equal(asked, 3);
  assert.equal(exhausted.clarifications.length, 3);
  assert.equal(executeCalls, 0);
});

test('valid parsed requirements reach the injected executor only after validation', async () => {
  let received;
  const result = await runRequest({
    text: 'USB-C 供电，3.3V，一个 LED',
    parseRequest: async text => ({
      model,
      requirements: {
        schemaVersion: 1,
        description: text,
        power: { inputVoltageV: 5, outputVoltageV: 3.3 },
        functions: [{ type: 'indicator_led', count: 1 }],
      },
    }),
    executeRequirements: async requirements => {
      received = requirements;
      return { adapter: 'test-only', wroteToEda: false };
    },
  });
  assert.equal(result.status, 'failed');
  assert.equal(received.power.outputVoltageV, 3.3);
  assert.equal(result.execution.wroteToEda, false);
  assert.match(result.executionContractError, /终态 status/);
});

test('model provenance is mandatory for auditable runs', async () => {
  const result = await runRequest({
    text: 'hello',
    parseRequest: async () => ({ requirements: {} }),
  });
  assert.equal(result.status, 'invalid');
  assert.match(result.errors[0], /provider、name 和 version/);
});

test('Agent passes the original request to decision provenance validation', async () => {
  let validationContext;
  const result = await runRequest({
    text: '  原始设计请求：SDA 使用 GPIO4  ',
    parseRequest: async () => ({ model, requirements: CASE_B }),
    planDesign: async () => ({ status: 'planned', designPlan: { marker: true } }),
    validateDesignPlan: (_plan, _requirements, context) => {
      validationContext = context;
      return { status: 'structurally_valid', errors: [], reviewItems: [], missing: [] };
    },
  });
  assert.equal(result.status, 'validated');
  assert.equal(validationContext.requestText, '原始设计请求：SDA 使用 GPIO4');
});

test('Case B Agent blocks EDA when the SHT30 plan still has unresolved review items', async () => {
  let executeCalls = 0;
  const result = await runRequest({
    text: 'ESP32-C3 最小系统加 I2C 温度传感器',
    parseRequest: async () => ({ model, requirements: CASE_B, designPlan: {
      schemaVersion: 1,
      sensor: { part: 'SHT30-DIS', pinToNet: { '1': 'SDA', '2': 'VSS', '3': 'NC', '4': 'SCL', '5': 'VDD', '6': 'NC', '7': 'VSS', '8': 'VSS', '9': 'VSS' } },
      components: { C1: { kind: 'capacitor', valueNF: 100, between: ['VDD', 'VSS'], placement: 'near_sensor' } },
    } }),
    validateDesignPlan: validateSht30PinPlan,
    executeRequirements: async () => { executeCalls += 1; return { status: 'manufacturing_exported' }; },
  });
  assert.equal(result.status, 'needs_clarification');
  assert.ok(result.questions.some(question => question.includes('上拉')));
  assert.equal(executeCalls, 0);
});

test('Case B Agent rejects invalid SHT30 plans before the CLI executor', async () => {
  let executeCalls = 0;
  const result = await runRequest({
    text: 'ESP32-C3 最小系统加 I2C 温度传感器',
    parseRequest: async () => ({ model, requirements: CASE_B, designPlan: {
      schemaVersion: 1,
      sensor: { part: 'SHT30-DIS', pinToNet: { '1': 'SDA', '2': 'NC', '3': 'NC', '4': 'SCL', '5': 'VDD', '6': 'NC', '7': 'VSS', '8': 'VSS', '9': 'VSS' } },
      components: { C1: { kind: 'capacitor', valueNF: 100, between: ['VDD', 'VSS'], placement: 'near_sensor' } },
    } }),
    validateDesignPlan: validateSht30PinPlan,
    executeRequirements: async () => { executeCalls += 1; return { status: 'manufacturing_exported' }; },
  });
  assert.equal(result.status, 'design_plan_invalid');
  assert.ok(result.planValidation.errors.some(error => error.includes('ADDR')));
  assert.equal(executeCalls, 0);
});
test('Agent planning stage can ask the user before the EDA executor is reachable', async () => {
  let executeCalls = 0;
  let plannedRequirements;
  const result = await runRequest({
    text: 'ESP32-C3 最小系统加 I2C 温度传感器',
    parseRequest: async () => ({ model, requirements: CASE_B }),
    planDesign: async (requirements, context) => {
      plannedRequirements = { requirements, context };
      return { status: 'needs_clarification', missing: ['i2c.pullupCalculation'], questions: ['请确认 I2C 频率和总线电容预算。'] };
    },
    validateDesignPlan: validateSht30PinPlan,
    executeRequirements: async () => { executeCalls += 1; return { status: 'manufacturing_exported' }; },
  });
  assert.equal(result.status, 'needs_clarification');
  assert.match(result.questions[0], /频率和总线电容/);
  assert.equal(plannedRequirements.requirements.functions[0].type, 'mcu_esp32c3');
  assert.equal(plannedRequirements.context.model.name, model.name);
  assert.equal(executeCalls, 0);
});
test('Case A Agent validates and passes the exact structured plan to its executor', async () => {
  let executorContext;
  const result = await runRequest({
    text: 'USB-C 供电，5V 输入，3.3V 输出，一个 LED',
    parseRequest: async () => ({ model, requirements: {
      schemaVersion: 1,
      description: 'USB-C 供电单 LED',
      power: { inputVoltageV: 5, outputVoltageV: 3.3 },
      functions: [{ type: 'indicator_led', count: 1 }],
      constraints: { layers: 2 },
    } }),
    planDesign: async requirements => {
      assert.equal(matchCaseA(requirements).supported, true);
      return { status: 'planned', designPlan: buildCaseAIr(requirements) };
    },
    validateDesignPlan: validateDesignIr,
    executeRequirements: async (_requirements, context) => {
      executorContext = context;
      return { status: 'schematic_verified', wroteToEda: false, testDouble: true };
    },
  });
  assert.equal(result.status, 'schematic_verified');
  assert.equal(validateDesignIr(executorContext.designPlan).status, 'ready');
  assert.equal(executorContext.designPlan.schema, 'wish2pcb.design-ir');
  assert.equal(executorContext.designPlan.source.requirements.power.outputVoltageV, 3.3);
});

test('Case A planning returns unsupported without entering the executor for out-of-template requests', async () => {
  let executeCalls = 0;
  const result = await runRequest({
    text: 'USB-C 供电，给 ESP32-C3 供电',
    parseRequest: async () => ({ model, requirements: CASE_B }),
    planDesign: async () => ({ status: 'unsupported', reason: '仅支持固定单 LED 模板。' }),
    validateDesignPlan: validateDesignIr,
    executeRequirements: async () => { executeCalls += 1; return { status: 'manufacturing_exported' }; },
  });
  assert.equal(result.status, 'unsupported');
  assert.match(result.reason, /固定单 LED/);
  assert.equal(executeCalls, 0);
});
test('Case A executor refuses to start CLI unless the Agent provides its validated plan', async () => {
  let cliInvocations = 0;
  const executor = createCaseAExecutor({ sessionId: 'test-session', invoke: () => { cliInvocations += 1; } });
  const result = await executor({
    schemaVersion: 1,
    description: 'USB-C 供电单 LED',
    power: { inputVoltageV: 5, outputVoltageV: 3.3 },
    functions: [{ type: 'indicator_led', count: 1 }],
    constraints: { layers: 2 },
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.writeAttempted, false);
  assert.equal(result.wroteToEda, false);
  assert.equal(cliInvocations, 0);
});