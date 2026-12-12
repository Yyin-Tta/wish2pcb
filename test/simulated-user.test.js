'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { USER_INSTRUCTIONS, createDialogueReplay, createSimulatedUser } = require('../src/simulated-user');

const REQUEST = '做一个 USB-C 供电的小板';
// Each request's endpoint and body is kept, and the answer is given in the format that endpoint uses.
function capture(answer) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const payload = url.endsWith('/chat/completions')
      ? { model: 'test-model', choices: [{ message: { role: 'assistant', content: answer } }] }
      : { model: 'test-model', output_text: answer };
    return new Response(JSON.stringify(payload), { status: 200 });
  };
  return { calls, fetchImpl };
}
const ask = text => user => user({ status: 'needs_clarification', questions: [text] });

// The user role is separated from everything else by what reaches the model: the request, the questions, and the
// user's own earlier answers. Whatever else the Agent knows about the run stays out of it.
test('the simulated user is shown the request, the questions, and its own answers, and nothing about the run', async () => {
  const { calls, fetchImpl } = capture('3.3V 就行，板子小一点。');
  const user = createSimulatedUser({ requestText: REQUEST, api: 'responses', apiKey: 'k', model: 'm', fetchImpl });
  const first = await user({ status: 'needs_clarification', missing: ['design_info'], questions: ['这块板要输出多少伏？'], requirements: { secret: 'design details' }, design: { circuit: 'R1' } });
  const second = await user({ questions: ['要不要加稳压？'], internalState: { catalog: ['C41349510'] } });
  const requests = calls.map(call => call.body);
  assert.equal(first, '3.3V 就行，板子小一点。');
  assert.equal(second, '3.3V 就行，板子小一点。');
  assert.deepEqual(JSON.parse(requests[0].input), { request: REQUEST, dialogue: [], questions: ['这块板要输出多少伏？'] });
  assert.deepEqual(JSON.parse(requests[1].input), { request: REQUEST, dialogue: [{ questions: ['这块板要输出多少伏？'], answer: first }], questions: ['要不要加稳压？'] });
  assert.equal(requests[0].instructions, USER_INSTRUCTIONS);
  assert.match(USER_INSTRUCTIONS, /不要主动补充数据手册、引脚表、电路或器件方面的细节/);
  for (const request of requests) assert.ok(!request.input.includes('secret') && !request.input.includes('C41349510'), 'run details reached the user role');
  assert.deepEqual(user.dialogue(), { request: REQUEST, userModel: { provider: 'api.openai.com', name: 'm', api: 'responses' }, rounds: [{ questions: ['这块板要输出多少伏？'], answer: first }, { questions: ['要不要加稳压？'], answer: second }] });
});

// The user can be played by a model other than the one that asks the questions. It is configured for this role
// alone, is spoken to the way most compatible services understand, and is named in the record.
test('a separately configured model plays the user over chat completions, and is named in the dialogue', async () => {
  const names = ['SIMULATED_USER_API_KEY', 'SIMULATED_USER_MODEL', 'SIMULATED_USER_BASE_URL', 'SIMULATED_USER_API'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  process.env.SIMULATED_USER_API_KEY = 'other-key';
  process.env.SIMULATED_USER_MODEL = 'other-model';
  process.env.SIMULATED_USER_BASE_URL = 'https://user-model.example.test/v1/';
  delete process.env.SIMULATED_USER_API;
  try {
    const { calls, fetchImpl } = capture('随便，你定。');
    const user = createSimulatedUser({ requestText: REQUEST, fetchImpl });
    assert.equal(await ask('用哪颗芯片？')(user), '随便，你定。');
    assert.equal(calls[0].url, 'https://user-model.example.test/v1/chat/completions');
    assert.deepEqual(calls[0].body, { model: 'other-model', messages: [{ role: 'system', content: USER_INSTRUCTIONS }, { role: 'user', content: JSON.stringify({ request: REQUEST, dialogue: [], questions: ['用哪颗芯片？'] }) }], max_tokens: 400 });
    assert.deepEqual(user.dialogue().userModel, { provider: 'user-model.example.test', name: 'other-model', api: 'chat' });

    // The Responses API can be selected for a service that has it; anything else is refused before a request is made.
    process.env.SIMULATED_USER_API = 'responses';
    const responses = capture('好的。');
    await ask('输出多少伏？')(createSimulatedUser({ requestText: REQUEST, fetchImpl: responses.fetchImpl }));
    assert.equal(responses.calls[0].url, 'https://user-model.example.test/v1/responses');
    process.env.SIMULATED_USER_API = 'grpc';
    assert.throws(() => createSimulatedUser({ requestText: REQUEST }), /SIMULATED_USER_API 只能是 chat 或 responses/);
    process.env.SIMULATED_USER_API = 'chat';
    // An answer the service cut off at the length limit is refused, not spoken for the user as half a sentence.
    const cut = { fetchImpl: async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '我觉得应该' } }] }), { status: 200 }) };
    await assert.rejects(ask('输出多少伏？')(createSimulatedUser({ requestText: REQUEST, fetchImpl: cut.fetchImpl })), /被长度上限截断/);
    // Named for this role but without its key: refused, instead of quietly falling back to the Agent's model.
    delete process.env.SIMULATED_USER_API;
    delete process.env.SIMULATED_USER_API_KEY;
    assert.throws(() => createSimulatedUser({ requestText: REQUEST }), /扮演用户的模型需要配置 SIMULATED_USER_API_KEY 与 SIMULATED_USER_MODEL/);
  } finally {
    for (const name of names) { if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; }
  }
});

test('a recorded dialogue replays the same answers in order, and says so when the Agent asks something else or more', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-dialogue-')), 'dialogue.json');
  fs.writeFileSync(file, JSON.stringify({ request: REQUEST, rounds: [{ questions: ['这块板要输出多少伏？'], answer: '3.3V' }, { questions: ['板子多大？'], answer: '越小越好' }] }));
  const replay = createDialogueReplay(file);
  assert.equal(await replay({ questions: ['这块板要输出多少伏？'] }), '3.3V');
  assert.equal(await replay({ questions: ['要不要加稳压？'] }), '越小越好'); // same round, different wording
  assert.equal(await replay({ questions: ['还有一个问题？'] }), ''); // nothing recorded for this round
  assert.deepEqual(replay.dialogue().mismatches, [
    { round: 1, questions: ['要不要加稳压？'], recorded: ['板子多大？'] },
    { round: 2, questions: ['还有一个问题？'], problem: '对话记录里没有这一轮' },
  ]);
  // A dialogue recorded before the user's model was written down replays all the same.
  assert.equal(replay.dialogue().userModel, null);
  assert.throws(() => createDialogueReplay(path.join(path.dirname(file), 'missing.json')), /ENOENT/);
  const malformed = `${file}.bad.json`;
  fs.writeFileSync(malformed, JSON.stringify({ request: REQUEST }));
  assert.throws(() => createDialogueReplay(malformed), /没有 rounds 数组/);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});
