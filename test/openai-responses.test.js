'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PARSE_INSTRUCTIONS, REQUIREMENTS_SCHEMA, createRequirementParser, createResponsesParser } = require('../src/openai-responses');
const { spareFirstFor } = require('../src/openai-responses');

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
  assert.throws(() => createResponsesParser({ apiKey: 'k', model: 'm', api: 'grpc' }), /OPENAI_API 只能是 responses 或 chat/);
  assert.throws(() => createResponsesParser({ apiKey: 'k', model: 'm', thinking: 'maybe' }), /OPENAI_THINKING 只能是 enabled 或 disabled/);
});

// The GLM service answered only chat completions on 2026-12-11: its /responses route was a 404. In this style the
// instructions and the schema are asked for the way that call takes them, and the answer is read from the choices.
const chatAnswer = (requirements, { content = JSON.stringify(requirements), finish = 'stop', reasoning } = {}) => async () => new Response(JSON.stringify({ id: 'chatcmpl_test', model: 'glm-test-2026-01', choices: [{ message: { content, ...(reasoning ? { reasoning_content: reasoning } : {}) }, finish_reason: finish }] }), { status: 200 });

test('a chat-completions service gets the instructions, the input and the schema in its own call style', async () => {
  let request;
  const parse = createResponsesParser({ apiKey: 'test-key', model: 'glm-test', baseUrl: 'https://example.test/v4/', api: 'chat', thinking: 'disabled', fetchImpl: async (url, init) => {
    request = { url, init };
    return chatAnswer(PARSED)();
  } });
  const result = await parse('3.3V LED', { answers: ['要 2A'] });
  assert.equal(request.url, 'https://example.test/v4/chat/completions');
  const body = JSON.parse(request.init.body);
  assert.deepEqual([body.model, body.thinking, request.init.headers.Authorization], ['glm-test', { type: 'disabled' }, 'Bearer test-key']);
  // The system message carries the instructions; the user message is the input, with the note on the answers.
  assert.deepEqual(body.messages[0], { role: 'system', content: PARSE_INSTRUCTIONS });
  assert.deepEqual([body.messages[1].role, body.messages.length], ['user', 2]);
  assert.match(body.messages[1].content, /用户对 Agent 提问的回答/);
  assert.ok(body.messages[1].content.endsWith('3.3V LED\n要 2A'));
  assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'hardware_requirements', strict: true, schema: REQUIREMENTS_SCHEMA } });
  assert.deepEqual([result.model.provider, result.model.name, result.model.version, result.model.responseId], ['example.test', 'glm-test-2026-01', 'glm-test-2026-01', 'chatcmpl_test']);
  assert.deepEqual(result.requirements.power.outputVoltageV, [3.3]);
});

test('a datasheet put to a chat-completions service travels as the PDF itself in the user turn', async () => {
  let body;
  const parse = createResponsesParser({ apiKey: 'k', model: 'glm-test', baseUrl: 'https://example.test/v4', api: 'chat', fetchImpl: async (_url, init) => { body = JSON.parse(init.body); return chatAnswer({ pins: [] })(); },
    schema: { type: 'object' }, schemaName: 'device_knowledge', instructions: 'x',
    // The way the onboarder writes it: a user turn holding an uploaded file, or the file itself when none was uploaded.
    input: () => [{ role: 'user', content: [{ type: 'input_file', file_data: 'data:application/pdf;base64,QUJD', filename: 'datasheet.pdf' }, { type: 'input_text', text: 'the question' }] }] });
  await parse('');
  // One user message, not a message nested in a message: the GLM service refused that with "content[0].type is empty".
  assert.deepEqual(body.messages[1], { role: 'user', content: [{ type: 'file_url', file_url: { url: 'data:application/pdf;base64,QUJD' } }, { type: 'text', text: 'the question' }] });
});

test('a chat answer with no content in it is reported as such, not read as a requirement', async () => {
  const silent = createResponsesParser({ apiKey: 'k', model: 'glm-test', api: 'chat', fetchImpl: chatAnswer(PARSED, { content: null, finish: 'length', reasoning: 'thinking about it' }) });
  await assert.rejects(silent('x'), /模型响应缺少 output_text（finish_reason length，只有思考内容；没有 content）。/);
  const blank = createResponsesParser({ apiKey: 'k', model: 'glm-test', api: 'chat', fetchImpl: chatAnswer(PARSED, { content: '   ' }) });
  await assert.rejects(blank('x'), /模型响应缺少 output_text（finish_reason stop；没有 content）。/);
});

// The primary service ran out of balance in the middle of a batch on 2026-12-11, and the one that replaced it may be
// rate-limited: a second service answers when the first cannot, and stays first for a while.
const limited = async () => new Response(JSON.stringify({ error: { message: 'Insufficient Balance' } }), { status: 402 });

test('a second model service answers when the first cannot, and stays first for a while', async () => {
  const calls = [];
  const notes = [];
  let primaryUp = false;
  const services = { apiKey: 'k', model: 'glm-test', baseUrl: 'https://primary.test/v1', api: 'chat', fallback: { apiKey: 'k2', model: 'deepseek-test', baseUrl: 'https://spare.test/v1', api: 'responses', thinking: null }, note: message => notes.push(message) };
  const parse = createResponsesParser({ ...services, fetchImpl: async (url, init) => {
    calls.push(url);
    if (url.startsWith('https://primary.test')) return primaryUp ? chatAnswer(PARSED)() : limited();
    return okResponse(PARSED)();
  } });

  const first = await parse('x');
  assert.equal(first.model.provider, 'spare.test');
  assert.deepEqual(calls, ['https://primary.test/v1/chat/completions', 'https://spare.test/v1/responses']);
  assert.match(notes[0], /主模型 glm-test 没能应答（模型 API HTTP 402: Insufficient Balance），hardware_requirements 这次由备用模型 deepseek-test 应答；接下来十分钟先用备用模型。$/);
  // Within the hold the spare is asked first, and the primary is not tried at all.
  calls.length = 0;
  await parse('x');
  assert.deepEqual(calls, ['https://spare.test/v1/responses']);
  // The hold ends once the primary answers again.
  primaryUp = true;
  spareFirstFor(0);
  calls.length = 0;
  await parse('x');
  assert.deepEqual(calls, ['https://primary.test/v1/chat/completions']);
  spareFirstFor(0);
});

// A failure that passes by itself is waited out where it happened, before any other service is asked: on 2026-12-12
// the primary service was rate-limited whenever much was asked of it at once, and every such failure ended a run that
// had been going for minutes. The waits are the Agent's own; the pauses are the test's.
test('a failure that passes by itself is tried again after a wait, and one that will not pass is not', async () => {
  const calls = [];
  const notes = [];
  const waits = [];
  let failures = 1;
  const services = { apiKey: 'k', model: 'glm-test', baseUrl: 'https://primary.test/v1', api: 'chat', fallback: { apiKey: 'k2', model: 'deepseek-test', baseUrl: 'https://spare.test/v1', api: 'responses', thinking: null }, note: message => notes.push(message), retryDelays: [15000, 30000], pause: async milliseconds => { waits.push(milliseconds); } };
  const retrying = createResponsesParser({ ...services, fetchImpl: async url => {
    calls.push(url);
    if (failures-- > 0) return new Response(JSON.stringify({ error: { message: '请求频率已受到限制' } }), { status: 429 });
    return chatAnswer(PARSED)();
  } });
  const parsed = await retrying('x');
  // Asked again after the first wait and answered by the primary; the spare was not asked, and the record says how many tries it took.
  assert.deepEqual([parsed.model.provider, parsed.model.retried ?? null, calls, waits], ['primary.test', 1, ['https://primary.test/v1/chat/completions', 'https://primary.test/v1/chat/completions'], [15000]]);
  assert.match(notes[0], /^主模型 glm-test 这次没能应答（模型 API HTTP 429: 请求频率已受到限制），15 秒后重试。$/);
  // Out of waits, the failure stands: one call per wait and the last one.
  calls.length = 0;
  waits.length = 0;
  await assert.rejects(createResponsesParser({ ...services, fallback: null, fetchImpl: async url => { calls.push(url); return new Response(JSON.stringify({ error: { message: '请求频率已受到限制' } }), { status: 429 }); } })('x'), error => error.message === '模型 API HTTP 429: 请求频率已受到限制');
  assert.deepEqual([calls.length, waits], [3, [15000, 30000]]);
  // A balance is not a failure that passes: one try, then the spare.
  calls.length = 0;
  await assert.rejects(createResponsesParser({ ...services, fetchImpl: async url => { calls.push(url); return limited(); } })('x'), /Insufficient Balance；备用模型也没能应答：模型 API HTTP 402: Insufficient Balance/);
  assert.equal(calls.length, 2);
  // A spare that cannot be reached at all is not knocked at six times over five minutes: one try, and the primary's
  // failure stands with the spare's behind it. On 2026-12-17 the spare answered "fetch failed" all evening, and each
  // rate limit of the primary cost its run those five minutes. The primary itself is still waited for.
  calls.length = 0;
  notes.length = 0;
  const unReached = createResponsesParser({ ...services, retryDelays: [15000, 30000], fetchImpl: async url => {
    calls.push(url);
    if (url.startsWith('https://spare.test')) throw new Error('fetch failed');
    return new Response(JSON.stringify({ error: { message: '请求频率已受到限制' } }), { status: 429 });
  } });
  await assert.rejects(unReached('x'), error => error.message === '模型 API HTTP 429: 请求频率已受到限制；备用模型也没能应答：fetch failed');
  assert.deepEqual([calls, waits.slice(2), notes.filter(message => message.includes('备用模型'))], [
    ['https://primary.test/v1/chat/completions', 'https://primary.test/v1/chat/completions', 'https://primary.test/v1/chat/completions', 'https://spare.test/v1/responses'],
    [15000, 30000],
    [],
  ]);
});

// A primary that timed out on every try is not known to be down: the spare answers that one call and nothing more.
// Ten minutes of the spare after each timeout used up the spare's balance on the night of 2026-12-11.
test('a timeout of the primary hands one call to the spare and does not make the spare first', async () => {
  const calls = [];
  const notes = [];
  let slow = true;
  const parse = createResponsesParser({ apiKey: 'k', model: 'glm-test', baseUrl: 'https://primary.test/v1', api: 'chat', fallback: { apiKey: 'k2', model: 'deepseek-test', baseUrl: 'https://spare.test/v1', api: 'responses', thinking: null }, note: message => notes.push(message), schemaName: 'wish2pcb_circuit', retryDelays: [],
    fetchImpl: async url => { calls.push(url); if (url.startsWith('https://primary.test')) { if (slow) throw new Error('The operation was aborted due to timeout'); return chatAnswer(PARSED)(); } return okResponse(PARSED)(); } });
  assert.equal((await parse('x')).model.provider, 'spare.test');
  assert.deepEqual(calls, ['https://primary.test/v1/chat/completions', 'https://spare.test/v1/responses']);
  assert.match(notes[0], /主模型 glm-test 没能应答（The operation was aborted due to timeout），wish2pcb_circuit 这次由备用模型 deepseek-test 应答。$/);
  // The next call goes to the primary first, and when it answers the spare is not asked.
  slow = false;
  calls.length = 0;
  assert.equal((await parse('x')).model.provider, 'primary.test');
  assert.deepEqual(calls, ['https://primary.test/v1/chat/completions']);
});

test('when both services fail the primary failure leads and the spare one is named behind it', async () => {
  const calls = [];
  const both = createResponsesParser({ apiKey: 'k', model: 'glm-test', baseUrl: 'https://primary.test/v1', api: 'chat', fallback: { apiKey: 'k2', model: 'deepseek-test', baseUrl: 'https://spare.test/v1', api: 'responses', thinking: null }, note: () => {},
    fetchImpl: async url => { calls.push(url); return limited(); } });
  await assert.rejects(both('x'), error => error.message === '模型 API HTTP 402: Insufficient Balance；备用模型也没能应答：模型 API HTTP 402: Insufficient Balance');
  assert.equal(calls.length, 2);

  // A spare that is the primary under another name is no spare.
  const once = createResponsesParser({ apiKey: 'k', model: 'glm-test', baseUrl: 'https://primary.test/v1', api: 'chat', fallback: { apiKey: 'k2', model: 'glm-test-alias', baseUrl: 'https://primary.test/v1/', api: 'responses', thinking: null }, note: () => {}, fetchImpl: async url => { calls.push(url); return limited(); } });
  calls.length = 0;
  await assert.rejects(once('x'), error => error.message === '模型 API HTTP 402: Insufficient Balance');
  assert.equal(calls.length, 1);

  // A datasheet the primary holds only as an uploaded file is not handed to the spare without it: answering without
  // the datasheet would invent pins. The spare keeps getting the call when the primary carries the datasheet itself.
  const uploaded = createResponsesParser({ apiKey: 'k', model: 'deepseek-test', baseUrl: 'https://primary.test/v1', fallback: { apiKey: 'k2', model: 'glm-test', baseUrl: 'https://spare.test/v1', api: 'chat', thinking: null }, note: () => {},
    schema: { type: 'object' }, schemaName: 'device_knowledge', instructions: 'x',
    input: () => [{ role: 'user', content: [{ type: 'input_file', file_id: 'file-1' }, { type: 'input_text', text: 'the question' }] }],
    fetchImpl: async url => { calls.push(url); return limited(); } });
  await assert.rejects(uploaded(''), /Insufficient Balance；备用模型也没能应答：附件只以已上传文件的形式存在，这个模型服务取不到它/);
});

// On 2026-12-11 the primary was rate-limited while a run read a datasheet, and the spare, a Responses-API service,
// refused the PDF sent as its bytes: "file_data only accepts images; upload documents ... through the Files API".
test('a datasheet carried as its bytes is uploaded to a Responses-API spare and handed over by its id', async () => {
  const calls = [];
  const uploads = [];
  let body;
  const services = { apiKey: 'k', model: 'glm-test', baseUrl: 'https://primary.test/v1', api: 'chat', fallback: { apiKey: 'k2', model: 'deepseek-test', baseUrl: 'https://spare.test/v1', api: 'responses', thinking: null }, note: () => {},
    schema: { type: 'object' }, schemaName: 'device_knowledge', instructions: 'x',
    input: () => [{ role: 'user', content: [{ type: 'input_file', file_data: 'data:application/pdf;base64,QUJD', filename: 'datasheet.pdf' }, { type: 'input_text', text: 'the question' }] }] };
  const parse = createResponsesParser({ ...services, fetchImpl: async (url, init) => {
    calls.push(url);
    if (url.startsWith('https://primary.test')) return limited();
    if (url.endsWith('/files')) {
      uploads.push([init.method, init.headers.Authorization, init.body.get('purpose'), await init.body.get('file').text()]);
      return new Response(JSON.stringify({ id: 'file-9' }), { status: 200 });
    }
    body = JSON.parse(init.body);
    return okResponse({ pins: [] })();
  } });
  const parsed = await parse('');
  // Which service answered is on record, and so is that it got the datasheet as an upload.
  assert.deepEqual([parsed.model.provider, parsed.model.fileBy], ['spare.test', 'upload']);
  assert.deepEqual(calls, ['https://primary.test/v1/chat/completions', 'https://spare.test/v1/files', 'https://spare.test/v1/responses']);
  assert.deepEqual(uploads, [['POST', 'Bearer k2', 'rich_layout_recognition', 'ABC']]);
  assert.deepEqual(body.input, [{ role: 'user', content: [{ type: 'input_file', file_id: 'file-9', filename: 'datasheet.pdf' }, { type: 'input_text', text: 'the question' }] }]);

  // A spare that takes no upload does not get to answer without the datasheet.
  spareFirstFor(0);
  const refused = createResponsesParser({ ...services, note: () => {}, fetchImpl: async url => url.startsWith('https://primary.test') ? limited() : new Response(JSON.stringify({ error: { message: 'unsupported purpose' } }), { status: 400 }) });
  await assert.rejects(refused(''), /Insufficient Balance；备用模型也没能应答：文件上传失败（rich_layout_recognition: HTTP 400 unsupported purpose；user_data: HTTP 400 unsupported purpose）/);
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
  // "宽电压输入" says a range and no top: the top is what the parts are rated for, and it is the user's to give.
  assert.match(PARSE_INSTRUCTIONS, /用户说的是一个范围时取最高值（“12–24 V”记为 24）/);
  assert.match(PARSE_INSTRUCTIONS, /没有说的电压、电流填 null，没有说的输出电压列表填 \[\]，禁止猜测/);
  // A current the user asks for ("3.3V 2A") has to be in the requirement, or nothing can check the part against it.
  assert.deepEqual(properties.power.required, ['inputVoltageV', 'outputVoltageV', 'outputCurrentA', 'adjustableOutputV']);
  // "5–24 V 可调" is one adjustable output, not two fixed ones.
  assert.match(PARSE_INSTRUCTIONS, /“输出 5–24 V 可调”），adjustableOutputV 记 \{ min, max \}/);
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
