'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { runRequest } = require('../src/agent');
const { AGENT_VERIFIED_FIELDS, createCaseBPlanner, compileCaseBPlan } = require('../src/case-b-planner');
const { ESP32_C3_MINI_1_H4X, sizeI2cPullup, withDeviceKnowledge } = require('../src/device-knowledge');
const { validateCaseBDesignPlan } = require('../src/case-b-design-plan');
const { CASE_B } = require('../src/cases');

const model = { provider: 'test', name: 'planner', version: 'planner-v1' };
const request = 'ESP32-C3 + SHT30 温湿度板，USB-C 5V 供电';
const accepted = { field: 'proposalAccepted', value: true, quote: '按建议' };
const responseFor = facts => new Response(JSON.stringify({ id: 'resp_intent', model: 'planner-v1', output_text: JSON.stringify({ facts }) }), { status: 200 });
const netsOf = plan => Object.entries(plan.mcu.pinToNet).filter(([, net]) => !['GND', 'NC', '3V3'].includes(net)).map(([pad, net]) => `${pad}=${net}`);

test('I2C pull-up sizing stays inside both bus limits and admits no value when the bus is too slow', () => {
  assert.equal(sizeI2cPullup({ vddV: 3.3, frequencyHz: 100000, busCapacitancePF: 100 }).chosenOhm, 4700);
  assert.equal(sizeI2cPullup({ vddV: 3.3, frequencyHz: 400000, busCapacitancePF: 100 }).chosenOhm, 2200);
  assert.equal(sizeI2cPullup({ vddV: 3.3, frequencyHz: 1000000, busCapacitancePF: 100 }).chosenOhm, 1000);
  assert.equal(sizeI2cPullup({ vddV: 3.3, frequencyHz: 1000000, busCapacitancePF: 1000 }).chosenOhm, null);
});

test('device knowledge knows the module pads and only fills a requirement the device itself determines', () => {
  assert.equal(ESP32_C3_MINI_1_H4X.gpioPads.GPIO0, '12');
  assert.equal(ESP32_C3_MINI_1_H4X.gpioPads.GPIO18, '26');
  for (const gpio of ['GPIO2', 'GPIO8', 'GPIO9', 'GPIO18', 'GPIO19', 'GPIO20', 'GPIO21']) assert.ok(!ESP32_C3_MINI_1_H4X.freeGpios.includes(gpio));
  const inferred = withDeviceKnowledge({ ...CASE_B, power: { inputVoltageV: 5, outputVoltageV: null } });
  assert.equal(inferred.power.outputVoltageV, 3.3);
  const untouched = { ...CASE_B, functions: [{ type: 'indicator_led', count: 1 }], power: { inputVoltageV: 5, outputVoltageV: null } };
  assert.equal(withDeviceKnowledge(untouched), untouched);
});

test('Case B planner proposes datasheet-backed defaults in one question instead of asking the user to engineer', () => {
  const proposal = compileCaseBPlan([], request);
  assert.equal(proposal.status, 'needs_clarification');
  assert.deepEqual(proposal.missing, ['proposal']);
  assert.equal(proposal.questions.length, 1);
  assert.match(proposal.questions[0], /SDA=GPIO0 .*表 3-1/);
  assert.match(proposal.questions[0], /上拉=4\.7 kΩ .*UM10204/);
  assert.equal(proposal.proposal.length, 13);
});

test('Case B plan is compiled from device knowledge once the user accepts the proposal', () => {
  const text = `${request}\n按建议`;
  const { status, designPlan: plan } = compileCaseBPlan([accepted], text);
  assert.equal(status, 'planned');
  assert.equal(Object.keys(plan.mcu.pinToNet).length, 53);
  assert.deepEqual(netsOf(plan), ['8=EN', '12=SDA', '13=SCL', '26=USB_D-', '27=USB_D+']);
  assert.deepEqual(plan.sensor.pinToNet, { '1': 'SDA', '2': 'VSS', '3': 'NC', '4': 'SCL', '5': 'VDD', '6': 'NC', '7': 'VSS', '8': 'VSS', '9': 'VSS' });
  assert.deepEqual(plan.components.R1, { kind: 'pullup', line: 'SDA', to: 'VDD', resistanceOhm: 4700 });
  assert.deepEqual(plan.components.C3.between, ['3V3', 'GND']);
  const gate = validateCaseBDesignPlan(plan, CASE_B, { requestText: text });
  assert.equal(gate.status, 'structurally_valid_needs_review');
  assert.deepEqual(gate.errors, []);
  assert.deepEqual(gate.missing, ['pcb.sht30FootprintVerified']);
});

test('User-stated decisions override defaults, and a quote the user never typed proves nothing', () => {
  const text = 'ESP32-C3 + SHT30 板，SDA 使用 IO4，用 UART 下载\n按建议';
  const { designPlan: plan } = compileCaseBPlan([
    { field: 'i2c.sdaGpio', value: 'IO4', quote: 'SDA 使用 IO4' },
    { field: 'programming.interface', value: 'UART', quote: '用 UART 下载' },
    { field: 'i2c.frequencyHz', value: 400000, quote: '不存在的原文' },
    accepted,
  ], text);
  assert.deepEqual(netsOf(plan), ['8=EN', '13=SCL', '18=SDA', '30=UART_RX', '31=UART_TX']);
  assert.equal(plan.decisions.i2c.frequencyHz, 100000);
  assert.equal(plan.provenance.find(item => item.field === 'i2c.sdaGpio').source, 'user');
  assert.equal(plan.provenance.find(item => item.field === 'i2c.sclGpio').source, 'confirmed default');
  assert.equal(compileCaseBPlan([{ field: 'proposalAccepted', value: true, quote: '可以' }], request).status, 'needs_clarification');
});

test('Case B planner refuses a pin assignment that collides with the programming interface', () => {
  const text = 'SDA 使用 GPIO18\n按建议';
  const result = compileCaseBPlan([{ field: 'i2c.sdaGpio', value: 'GPIO18', quote: 'SDA 使用 GPIO18' }, accepted], text);
  assert.equal(result.status, 'invalid');
  assert.match(result.reason, /焊盘 26/);
});

test('Agent asks the single proposal question, then compiles a plan without ever calling an EDA executor', async () => {
  let sent;
  const planner = createCaseBPlanner({ apiKey: 'fake', model: 'test', baseUrl: 'https://example.test/v1', fetchImpl: async (_url, init) => {
    sent = JSON.parse(init.body);
    return responseFor(JSON.parse(sent.input).userRequest.includes('按建议') ? [accepted] : []);
  } });
  const asked = [];
  let executeCalls = 0;
  const result = await runRequest({
    text: request,
    parseRequest: async () => ({ model, requirements: CASE_B }),
    planDesign: planner,
    validateDesignPlan: validateCaseBDesignPlan,
    executeRequirements: async () => { executeCalls += 1; return { status: 'manufacturing_exported' }; },
    // Same rule as the CLI entry: the user is not asked for what the Agent must verify itself.
    askClarification: async clarification => {
      if (clarification.missing.every(field => AGENT_VERIFIED_FIELDS.has(field))) return '';
      asked.push(clarification.questions);
      return '按建议';
    },
  });
  assert.equal(sent.text.format.schema.properties.facts.items.properties.field.enum.includes('proposalAccepted'), true);
  assert.equal(Object.keys(sent.text.format.schema.properties).join(), 'facts'); // the model never writes a pin map
  assert.equal(asked.length, 1);
  assert.equal(result.status, 'needs_clarification');
  assert.deepEqual(result.planValidation.errors, []);
  assert.deepEqual(result.missing, ['pcb.sht30FootprintVerified']);
  assert.equal(result.clarifications[0].answer, '按建议');
  assert.equal(executeCalls, 0);
});

test('Case B planner fails on provider error rather than inventing intent', async () => {
  const planner = createCaseBPlanner({ apiKey: 'fake', model: 'test', fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'offline' } }), { status: 503 }) });
  await assert.rejects(planner(CASE_B, { requestText: request }), /HTTP 503: offline/);
});
