'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PARSE_INSTRUCTIONS, REQUIREMENTS_SCHEMA, createRequirementParser, createResponsesParser } = require('../src/openai-responses');

const PARSED = { schemaVersion: 4, description: 'x', power: { inputVoltageV: 5, outputVoltageV: [3.3], outputCurrentA: null }, functions: [{ type: 'indicator_led', count: 1, device: 'LED' }], connections: [], constraints: {} };
const okResponse = (requirements, extra = {}) => async () => new Response(JSON.stringify({ id: 'resp_test', model: 'test-model-2026-01', output_text: JSON.stringify(requirements), ...extra }), { status: 200, headers: { 'content-type': 'application/json' } });

test('Responses parser uses configured endpoint/model and retains returned model provenance', async () => {
  let request;
  const parse = createResponsesParser({ apiKey: 'test-key', model: 'test-model', baseUrl: 'https://example.test/v1/', fetchImpl: async (url, init) => {
    request = { url, init };
    return okResponse(PARSED)();
  } });
  const result = await parse('3.3V LED');
  assert.equal(request.url, 'https://example.test/v1/responses');
  assert.equal(request.init.headers.Authorization, 'Bearer test-key');
  const body = JSON.parse(request.init.body);
  assert.equal(body.model, 'test-model');
  assert.equal(body.instructions, PARSE_INSTRUCTIONS);
  assert.equal(result.model.version, 'test-model-2026-01');
  assert.equal(result.model.responseId, 'resp_test');
  assert.deepEqual(result.requirements.power.outputVoltageV, [3.3]);
});

test('Responses parser fails closed when credentials or model are missing', () => {
  assert.throws(() => createResponsesParser({ apiKey: '', model: 'm' }), /OPENAI_API_KEY/);
  assert.throws(() => createResponsesParser({ apiKey: 'k', model: '' }), /OPENAI_MODEL/);
});

test('Responses parser reports provider errors without inventing requirements', async () => {
  const parse = createResponsesParser({ apiKey: 'k', model: 'm', fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 }) });
  await assert.rejects(parse('anything'), /HTTP 401: bad key/);
});

test('Responses parser tells the model which lines are answers to the Agent when clarification answers exist', async () => {
  let input;
  const parse = createResponsesParser({ apiKey: 'k', model: 'm', fetchImpl: async (_url, init) => {
    input = JSON.parse(init.body).input;
    return okResponse(PARSED)();
  } });
  await parse('原始需求', { answers: ['ALERT 接 GPIO'] });
  assert.match(input, /之后每一行是用户对 Agent 提问的回答/);
  assert.ok(input.endsWith('原始需求\nALERT 接 GPIO'));
  // A user who agrees, when asked, to drop a package the Agent cannot deliver in has relaxed the requirement.
  assert.match(input, /明确同意更换或放宽第一行里为某个功能点名的器件、种类或封装时.*把该功能的 device 改成放宽后的名称，不再限定就改成 null/);
});

// The requirement has to be able to say "ALERT 接 GPIO", and it must not force a voltage the user never gave.
test('the schema offered to the model carries wiring requests and nullable voltages, and the instructions say when to fill them', () => {
  const { required, properties } = REQUIREMENTS_SCHEMA;
  assert.deepEqual(required, ['schemaVersion', 'description', 'power', 'functions', 'connections', 'constraints']);
  assert.deepEqual(properties.connections.items.required, ['from', 'to']);
  assert.deepEqual(properties.connections.items.properties.from.properties.device.type, ['string', 'null']);
  // A list: a user who answers "5V 和 3.3V 两路" has named two outputs, and both belong in the requirement.
  assert.deepEqual(properties.power.properties.outputVoltageV, { type: 'array', items: { type: 'number' } });
  assert.deepEqual(properties.power.properties.inputVoltageV.type, ['number', 'null']);
  assert.match(PARSE_INSTRUCTIONS, /“ALERT 接 GPIO”记为 from \{device:null, pin:"ALERT"\}、to \{device:null, pin:"GPIO"\}/);
  assert.match(PARSE_INSTRUCTIONS, /“5V 和 3.3V 两路”记为 \[5, 3\.3\]/);
  assert.match(PARSE_INSTRUCTIONS, /没有说的电压、电流填 null，没有说的输出电压列表填 \[\]，禁止猜测/);
  // A current the user asks for ("3.3V 2A") has to be in the requirement, or nothing can check the part against it.
  assert.deepEqual(properties.power.required, ['inputVoltageV', 'outputVoltageV', 'outputCurrentA']);
  assert.deepEqual(properties.power.properties.outputCurrentA.type, ['number', 'null']);
  assert.match(PARSE_INSTRUCTIONS, /“2A”记为 2，“500mA”记为 0\.5/);
});

// A real run ended with "invalid" because the model answered a power board with an empty list of functions.
// The check stands, but the model gets the errors back and one more chance before the run gives up.
test('a requirement the validator refuses is handed back to the model with the errors, before the run gives up', async () => {
  const requests = [];
  const answers = [{ ...PARSED, functions: [] }, { ...PARSED, functions: [], schemaVersion: 1 }, PARSED];
  const parse = createRequirementParser({ apiKey: 'k', model: 'm', fetchImpl: async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return okResponse(answers[requests.length - 1])();
  } });
  const result = await parse('USB-C 供电的稳压电源板');
  assert.equal(result.requirements.functions.length, 1);
  assert.equal(requests.length, 3);
  assert.equal(requests[0].instructions, PARSE_INSTRUCTIONS);
  assert.match(requests[1].instructions, /functions 必须是非空数组。请修正后重新输出/);
  assert.match(requests[2].instructions, /schemaVersion 必须为 4。 functions 必须是非空数组。请修正后重新输出/);

  // Still invalid after the last attempt: the last answer goes back and the caller reports it.
  const stuck = createRequirementParser({ apiKey: 'k', model: 'm', maxAttempts: 2, fetchImpl: async () => okResponse({ ...PARSED, functions: [] })() });
  assert.deepEqual((await stuck('x')).requirements.functions, []);
  assert.throws(() => createRequirementParser({ apiKey: 'k', model: 'm', maxAttempts: 0 }), /maxAttempts/);
});
