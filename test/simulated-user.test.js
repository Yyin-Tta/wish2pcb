'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { USER_INSTRUCTIONS, createDialogueReplay, createSimulatedUser } = require('../src/simulated-user');

const REQUEST = '做一个 USB-C 供电的小板';
function capture(answer) {
  const requests = [];
  const fetchImpl = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ model: 'test-model', output_text: answer }), { status: 200 });
  };
  return { requests, fetchImpl };
}

// The user role is separated from everything else by what reaches the model: the request, the questions, and
// the user's own earlier answers. Whatever else the Agent knows about the run stays out of it.
test('the simulated user is shown the request, the questions, and its own answers, and nothing about the run', async () => {
  const { requests, fetchImpl } = capture('3.3V 就行，板子小一点。');
  const user = createSimulatedUser({ requestText: REQUEST, apiKey: 'k', model: 'm', fetchImpl });
  const first = await user({ status: 'needs_clarification', missing: ['design_info'], questions: ['这块板要输出多少伏？'], requirements: { secret: 'design details' }, design: { circuit: 'R1' } });
  const second = await user({ questions: ['要不要加稳压？'], internalState: { catalog: ['C41349510'] } });

  assert.equal(first, '3.3V 就行，板子小一点。');
  assert.equal(second, '3.3V 就行，板子小一点。');
  assert.deepEqual(JSON.parse(requests[0].input), { request: REQUEST, dialogue: [], questions: ['这块板要输出多少伏？'] });
  assert.deepEqual(JSON.parse(requests[1].input), { request: REQUEST, dialogue: [{ questions: ['这块板要输出多少伏？'], answer: first }], questions: ['要不要加稳压？'] });
  assert.equal(requests[0].instructions, USER_INSTRUCTIONS);
  assert.match(USER_INSTRUCTIONS, /不要主动补充数据手册、引脚表、电路或器件方面的细节/);
  for (const request of requests) assert.ok(!request.input.includes('secret') && !request.input.includes('C41349510'), 'run details reached the user role');
  assert.deepEqual(user.dialogue(), { request: REQUEST, rounds: [{ questions: ['这块板要输出多少伏？'], answer: first }, { questions: ['要不要加稳压？'], answer: second }] });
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
  assert.throws(() => createDialogueReplay(path.join(path.dirname(file), 'missing.json')), /ENOENT/);
  const malformed = `${file}.bad.json`;
  fs.writeFileSync(malformed, JSON.stringify({ request: REQUEST }));
  assert.throws(() => createDialogueReplay(malformed), /没有 rounds 数组/);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});
