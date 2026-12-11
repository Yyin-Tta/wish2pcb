'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runRequest } = require('../src/agent');
const { createDesignExecutor } = require('../src/design-executor');
const { validateDesignIr } = require('../src/design-ir');

const model = { provider: 'fixture', name: 'test-parser', version: '1' };
const REQUEST = 'ESP32-C3 + SHT30 温湿度板，输入 5V 输出 3.3V';
const REQUIREMENTS = {
  schemaVersion: 4,
  description: 'ESP32-C3 最小系统加 I2C 温度传感器',
  power: { inputVoltageV: 5, outputVoltageV: [3.3], outputCurrentA: 0.2 },
  functions: [{ type: 'mcu_esp32c3', count: 1, device: 'ESP32-C3' }, { type: 'i2c_temperature_sensor', count: 1, device: null }],
  connections: [],
  constraints: { interfaces: ['I2C'], layers: 2, usbProgramming: true },
};
// A minimal valid IR with a PCB section: one resistor between two rails.
const IR = {
  schema: 'wish2pcb.design-ir', version: 1, designId: 'test', templateId: 'test',
  blocks: [{ id: 'b', type: 't', componentRefs: ['R1'], ports: {} }],
  rails: [{ name: 'A', kind: 'power', nominalVoltageV: 3.3 }, { name: 'GND', kind: 'ground', nominalVoltageV: 0 }],
  nets: [{ name: 'A', kind: 'power' }, { name: 'GND', kind: 'ground' }],
  components: [{ ref: 'R1', supplierPart: 'C21190', placement: { x: 100, y: 100 }, connections: [
    { symbolPin: '1', netlistPins: ['1'], type: 'net', net: 'A' },
    { symbolPin: '2', netlistPins: ['2'], type: 'net', net: 'GND' },
  ] }],
  pcb: { units: 'mil', outline: { left: 0, right: 400, bottom: 0, top: 400 }, placements: { R1: { x: 200, y: 200, rotation: 0 } }, routeNets: ['A', 'GND'] },
};
const askingPlanner = questions => async (_requirements, { dialogue = [] }) => (dialogue.length
  ? { status: 'planned', designPlan: IR }
  : { status: 'needs_clarification', missing: ['design_info'], questions });

test('D: a request that leaves the designer unable to settle the design stops before any EDA call', async () => {
  let executeCalls = 0;
  const result = await runRequest({
    text: 'USB-C 供电的稳压电源板',
    parseRequest: async () => ({ model, requirements: { ...REQUIREMENTS, power: { inputVoltageV: null, outputVoltageV: [] } } }),
    planDesign: askingPlanner(['这块板要输出多少伏？']),
    validateDesignPlan: validateDesignIr,
    executeRequirements: async () => { executeCalls += 1; },
  });
  assert.equal(result.status, 'needs_clarification');
  assert.equal(result.model.name, 'test-parser');
  assert.match(result.questions[0], /输出多少伏/);
  assert.deepEqual(result.missing, ['design_info']);
  assert.equal(executeCalls, 0);
});

test('valid parsed requirements reach the injected executor only after validation', async () => {
  let received;
  const result = await runRequest({
    text: REQUEST,
    parseRequest: async text => ({ model, requirements: { ...REQUIREMENTS, description: text } }),
    executeRequirements: async requirements => {
      received = requirements;
      return { adapter: 'test-only', wroteToEda: false };
    },
  });
  assert.equal(result.status, 'failed');
  assert.deepEqual(received.power.outputVoltageV, [3.3]);
  assert.equal(received.power.outputCurrentA, 0.2);
  assert.equal(result.execution.wroteToEda, false);
  assert.match(result.executionContractError, /终态 status/);
});

test('model provenance is mandatory for auditable runs', async () => {
  const result = await runRequest({ text: 'hello', parseRequest: async () => ({ requirements: {} }) });
  assert.equal(result.status, 'invalid');
  assert.match(result.errors[0], /provider、name 和 version/);
});

test('Agent passes the original request, the plan validation, and the designer output to whoever needs them', async () => {
  let validationContext;
  let executorContext;
  const design = { summary: 'R1 from A to GND', bindings: { functions: [], connections: [] } };
  const result = await runRequest({
    text: '  原始设计请求：SDA 使用 GPIO4  ',
    parseRequest: async () => ({ model, requirements: REQUIREMENTS }),
    planDesign: async () => ({ status: 'planned', designPlan: IR, design }),
    validateDesignPlan: (plan, _requirements, context) => {
      validationContext = context;
      return { status: 'ready', reviewItems: ['需人工复核'] };
    },
    executeRequirements: async (_requirements, context) => {
      executorContext = context;
      return { status: 'schematic_verified', wroteToEda: true };
    },
  });
  assert.equal(result.status, 'schematic_verified');
  assert.equal(validationContext.requestText, '原始设计请求：SDA 使用 GPIO4');
  assert.equal(executorContext.designPlan, IR);
  assert.equal(executorContext.design, design);
  assert.equal(executorContext.planValidation.status, 'ready');
});

test('Agent planning stage can ask the user before the EDA executor is reachable', async () => {
  let executeCalls = 0;
  const result = await runRequest({
    text: REQUEST,
    parseRequest: async () => ({ model, requirements: REQUIREMENTS }),
    planDesign: askingPlanner(['请确认 I2C 频率和总线电容预算。']),
    validateDesignPlan: validateDesignIr,
    executeRequirements: async () => { executeCalls += 1; return { status: 'manufacturing_exported' }; },
  });
  assert.equal(result.status, 'needs_clarification');
  assert.match(result.questions[0], /频率和总线电容/);
  assert.equal(executeCalls, 0);
});

test('a planner that refuses, or no plan at all, never reaches the executor', async () => {
  let executeCalls = 0;
  const executeRequirements = async () => { executeCalls += 1; return { status: 'manufacturing_exported' }; };
  const refused = await runRequest({ text: REQUEST, parseRequest: async () => ({ model, requirements: REQUIREMENTS }), planDesign: async () => ({ status: 'unsupported', reason: '当前无法设计。' }), validateDesignPlan: validateDesignIr, executeRequirements });
  assert.equal(refused.status, 'unsupported');
  assert.match(refused.reason, /无法设计/);
  const missing = await runRequest({ text: REQUEST, parseRequest: async () => ({ model, requirements: REQUIREMENTS }), validateDesignPlan: validateDesignIr, executeRequirements });
  assert.equal(missing.status, 'needs_clarification');
  assert.equal(executeCalls, 0);
});

test('the EDA executor starts no CLI call without a valid design IR that carries a PCB section', async () => {
  let cliInvocations = 0;
  const executor = createDesignExecutor({ sessionId: 'test-session', invoke: () => { cliInvocations += 1; } });
  assert.equal((await executor(REQUIREMENTS, {})).status, 'failed');
  const { pcb, ...withoutPcb } = IR;
  assert.equal((await executor(REQUIREMENTS, { designPlan: withoutPcb })).status, 'failed');
  assert.equal((await executor(REQUIREMENTS, { designPlan: { ...IR, components: [] } })).status, 'failed');
  assert.equal(cliInvocations, 0);
});

test('a design the validators never accepted is the run\'s outcome, with what was wrong and nothing written', async () => {
  let executeCalls = 0;
  const history = [{ stage: 'circuit', attempt: 1, errors: ['C1: 基础库里找不到 0603 X5R 1 µF 的无源器件'] }];
  const result = await runRequest({
    text: REQUEST,
    parseRequest: async () => ({ model, requirements: REQUIREMENTS }),
    planDesign: async () => ({ status: 'design_failed', stage: 'circuit', errors: history[0].errors, history }),
    validateDesignPlan: validateDesignIr,
    executeRequirements: async () => { executeCalls += 1; return { status: 'manufacturing_exported' }; },
  });
  assert.equal(result.status, 'design_failed');
  assert.equal(result.stage, 'circuit');
  assert.deepEqual(result.errors, history[0].errors);
  assert.deepEqual(result.designHistory, history);
  assert.equal(executeCalls, 0);
});

test('a question that only comes up while the design is being executed is asked all the same', async () => {
  const asked = [];
  let executions = 0;
  const result = await runRequest({
    text: REQUEST,
    parseRequest: async () => ({ model, requirements: REQUIREMENTS }),
    planDesign: async () => ({ status: 'planned', designPlan: IR }),
    validateDesignPlan: validateDesignIr,
    executeRequirements: async (_requirements, { dialogue }) => {
      executions += 1;
      return dialogue.length ? { status: 'manufacturing_exported' } : { status: 'needs_clarification', missing: ['design_info'], questions: ['板子有尺寸限制吗？'] };
    },
    askClarification: async clarification => { asked.push(clarification.questions); return '越小越好'; },
  });
  assert.equal(result.status, 'manufacturing_exported');
  assert.deepEqual(asked, [['板子有尺寸限制吗？']]);
  assert.equal(executions, 2);
});

test('the designer asks the user itself, and the answers come back to it as a dialogue', async () => {
  const asked = [];
  const seen = [];
  let executorContext;
  const result = await runRequest({
    text: 'USB-C 供电的稳压电源板',
    parseRequest: async text => ({ model, requirements: { ...REQUIREMENTS, description: text, power: { inputVoltageV: 5, outputVoltageV: /3\.3/.test(text) ? [3.3] : [] } } }),
    planDesign: async (_requirements, context) => {
      seen.push(context.dialogue);
      return askingPlanner(['这块板要输出多少伏？'])(_requirements, context);
    },
    validateDesignPlan: validateDesignIr,
    executeRequirements: async (_requirements, context) => {
      executorContext = context;
      return { status: 'manufacturing_exported', wroteToEda: true };
    },
    askClarification: async clarification => { asked.push(clarification.questions); return '输出 3.3V'; },
  });
  assert.equal(result.status, 'manufacturing_exported');
  assert.equal(asked.length, 1);
  assert.match(asked[0][0], /输出多少伏/);
  assert.deepEqual(result.clarifications, [{ questions: asked[0], missing: ['design_info'], answer: '输出 3.3V' }]);
  assert.equal(executorContext.requestText, 'USB-C 供电的稳压电源板\n输出 3.3V');
  assert.deepEqual(seen, [[], [{ questions: asked[0], answer: '输出 3.3V' }]]);
  assert.deepEqual(executorContext.dialogue, [{ questions: asked[0], answer: '输出 3.3V' }]);
});

test('Clarification ends without writing when the user gives no answer or repeats unhelpful answers', async () => {
  let executeCalls = 0;
  const executeRequirements = async () => { executeCalls += 1; return { status: 'manufacturing_exported' }; };
  const alwaysAsking = async () => ({ status: 'needs_clarification', missing: ['design_info'], questions: ['这块板要输出多少伏？'] });
  const silent = await runRequest({ text: '稳压电源板', parseRequest: async () => ({ model, requirements: REQUIREMENTS }), planDesign: alwaysAsking, validateDesignPlan: validateDesignIr, executeRequirements, askClarification: async () => '  ' });
  assert.equal(silent.status, 'needs_clarification');
  assert.deepEqual(silent.clarifications, []);
  let asked = 0;
  const exhausted = await runRequest({ text: '稳压电源板', parseRequest: async () => ({ model, requirements: REQUIREMENTS }), planDesign: alwaysAsking, validateDesignPlan: validateDesignIr, executeRequirements, askClarification: async () => { asked += 1; return '不知道'; } });
  assert.equal(exhausted.status, 'needs_clarification');
  assert.equal(asked, 3);
  assert.equal(exhausted.clarifications.length, 3);
  assert.equal(executeCalls, 0);
});

test('Clarification answers are presented to the parser as answers, so details in them do not become new functions', async () => {
  const inputs = [];
  const result = await runRequest({
    text: 'USB-C 供电，驱动一个 LED',
    parseRequest: async (text, { answers }) => {
      inputs.push({ text, answers });
      return { model, requirements: REQUIREMENTS };
    },
    planDesign: askingPlanner(['灯要什么颜色？']),
    validateDesignPlan: validateDesignIr,
    askClarification: async () => '红色，输出 3.3V',
  });
  assert.equal(result.status, 'validated');
  assert.deepEqual(inputs[0], { text: 'USB-C 供电，驱动一个 LED', answers: [] });
  assert.deepEqual(inputs[1].answers, ['红色，输出 3.3V']);
});
