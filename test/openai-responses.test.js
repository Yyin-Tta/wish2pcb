'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createResponsesParser } = require('../src/openai-responses');

test('Responses parser uses configured endpoint/model and retains returned model provenance', async () => {
  let request;
  const parse = createResponsesParser({ apiKey: 'test-key', model: 'test-model', baseUrl: 'https://example.test/v1/', fetchImpl: async (url, init) => {
    request = { url, init };
    return new Response(JSON.stringify({ id: 'resp_test', model: 'test-model-2026-01', output_text: JSON.stringify({ schemaVersion: 1, description: 'x', power: { inputVoltageV: 5, outputVoltageV: 3.3 }, functions: [{ type: 'indicator_led', count: 1 }], constraints: {} }) }), { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  const result = await parse('3.3V LED');
  assert.equal(request.url, 'https://example.test/v1/responses');
  assert.equal(request.init.headers.Authorization, 'Bearer test-key');
  assert.equal(JSON.parse(request.init.body).model, 'test-model');
  assert.equal(result.model.version, 'test-model-2026-01');
  assert.equal(result.model.responseId, 'resp_test');
  assert.equal(result.requirements.power.outputVoltageV, 3.3);
});

test('Responses parser fails closed when credentials or model are missing', () => {
  assert.throws(() => createResponsesParser({ apiKey: '', model: 'm' }), /OPENAI_API_KEY/);
  assert.throws(() => createResponsesParser({ apiKey: 'k', model: '' }), /OPENAI_MODEL/);
});

test('Responses parser reports provider errors without inventing requirements', async () => {
  const parse = createResponsesParser({ apiKey: 'k', model: 'm', fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 }) });
  await assert.rejects(parse('anything'), /HTTP 401: bad key/);
});

const { validateRequirements } = require('../src/requirements');
test('nullable input voltage is treated as unspecified while output remains a clarification gate', () => {
  const missing = validateRequirements({ schemaVersion: 1, description: 'board', power: { inputVoltageV: null, outputVoltageV: null }, functions: [{ type: 'indicator_led', count: 1 }] });
  assert.equal(missing.status, 'needs_clarification');
  const specified = validateRequirements({ schemaVersion: 1, description: 'board', power: { inputVoltageV: null, outputVoltageV: 3.3 }, functions: [{ type: 'indicator_led', count: 1 }] });
  assert.equal(specified.status, 'ready');
  assert.equal(specified.requirements.power.inputVoltageV, null);
});

test('Responses parser tells the model which lines are answers to the Agent when clarification answers exist', async () => {
  let input;
  const parse = createResponsesParser({ apiKey: 'k', model: 'm', fetchImpl: async (_url, init) => {
    input = JSON.parse(init.body).input;
    return new Response(JSON.stringify({ model: 'm', output_text: JSON.stringify({ schemaVersion: 1, description: 'x', power: { inputVoltageV: 5, outputVoltageV: 3.3 }, functions: [], constraints: {} }) }), { status: 200 });
  } });
  await parse('原始需求', { answers: ['ALERT 接 GPIO'] });
  assert.match(input, /之后每一行是用户对 Agent 提问的回答/);
  assert.ok(input.endsWith('原始需求\nALERT 接 GPIO'));
});
