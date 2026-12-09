'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCaseBSht30Planner } = require('../src/case-b-sht30-planner');
const { runRequest } = require('../src/agent');
const { validateCaseBDesignPlan } = require('../src/case-b-design-plan');
const { ESP32C3_MODULE_PINS } = require('../src/case-b-esp32c3-pin-plan');
const { CASE_B } = require('../src/cases');
const model = { provider: 'test', name: 'planner', version: 'planner-v1' };

function responseFor(value) {
  return new Response(JSON.stringify({ id: 'resp_plan', model: 'planner-v1', output_text: JSON.stringify(value) }), { status: 200 });
}
const mcuPins = Object.fromEntries(Object.entries(ESP32C3_MODULE_PINS).map(([pin, signal]) => [pin,
  ['GND', '3V3', 'NC'].includes(signal) ? signal : (signal === 'EN' ? 'EN' : 'NC')]));
mcuPins['12'] = 'SDA';
mcuPins['13'] = 'SCL';
const incompletePlan = {
  schemaVersion: 1,
  mcu: { part: 'ESP32-C3-MINI-1-H4X', pinToNet: mcuPins },
  sensor: { part: 'SHT30-DIS', pinToNet: { '1': 'SDA', '2': 'VDD', '3': 'NC', '4': 'SCL', '5': 'VDD', '6': 'NC', '7': 'VSS', '8': 'VSS', '9': 'VSS' } },
  components: { C1: { kind: 'capacitor', valueNF: 100, between: ['VDD', 'VSS'], placement: 'near_sensor' } },
  decisions: {
    i2c: { sdaGpio: null, sclGpio: null, frequencyHz: null, busCapacitancePF: null, pullupOhm: null },
    sensor: { addrNet: null, alertStrategy: null, alertGpio: null, nresetStrategy: null },
    power: { regulatorPart: null, currentBudgetMA: null },
    programming: { interface: null },
    pcb: { layers: null, outline: null, sht30FootprintVerified: null },
  },
  assumptions: [],
};

test('Case B model planner sends strict schema request and returns plan for deterministic gate', async () => {
  let request;
  const planner = createCaseBSht30Planner({ apiKey: 'fake', model: 'test', baseUrl: 'https://example.test/v1', fetchImpl: async (url, init) => {
    request = JSON.parse(init.body);
    return responseFor({ status: 'planned', missing: [], questions: [], designPlan: incompletePlan });
  } });
  let calls = 0;
  const result = await runRequest({
    text: 'ESP32-C3 温湿度传感器板',
    parseRequest: async () => ({ model, requirements: CASE_B }),
    planDesign: planner,
    validateDesignPlan: validateCaseBDesignPlan,
    executeRequirements: async () => { calls += 1; return { status: 'manufacturing_exported' }; },
  });
  assert.equal(request.model, 'test');
  assert.equal(request.text.format.strict, true);
  assert.equal(request.text.format.schema.properties.status.enum.includes('needs_clarification'), true);
  assert.equal(result.status, 'needs_clarification');
  assert.equal(result.missing.includes('i2c.frequencyHz'), true);
  assert.equal(calls, 0);
  assert.equal(result.questions.some(question => /上拉/.test(question)), true);
});

test('Case B planner forwards explicit model clarification and never executes EDA', async () => {
  const planner = createCaseBSht30Planner({ apiKey: 'fake', model: 'test', fetchImpl: async () => responseFor({ status: 'needs_clarification', missing: ['i2c.frequency_hz'], questions: ['请确认 I2C 频率。'], designPlan: null }) });
  let calls = 0;
  const result = await runRequest({ text: 'sensor', parseRequest: async () => ({ model, requirements: CASE_B }), planDesign: planner, validateDesignPlan: validateCaseBDesignPlan, executeRequirements: async () => { calls += 1; } });
  assert.equal(result.status, 'needs_clarification');
  assert.deepEqual(result.missing, ['i2c.frequency_hz']);
  assert.equal(calls, 0);
});


test('Case B planner cannot mark a plan complete while missing fields remain', async () => {
  const planner = createCaseBSht30Planner({ apiKey: 'fake', model: 'test', fetchImpl: async () => responseFor({ status: 'planned', missing: ['i2c.frequency_hz'], questions: [], designPlan: incompletePlan }) });
  const result = await planner(CASE_B);
  assert.equal(result.status, 'needs_clarification');
  assert.deepEqual(result.missing, ['i2c.frequency_hz']);
});

test('Case B planner fails on provider error rather than inventing a plan', async () => {
  const planner = createCaseBSht30Planner({ apiKey: 'fake', model: 'test', fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'offline' } }), { status: 503 }) });
  await assert.rejects(planner(CASE_B), /HTTP 503: offline/);
});
