'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createDeviceLearner, notFoundMessage } = require('../src/device-learning');

// Nothing here talks to a model, the library or the EDA: the two model answers, the library search and the
// onboarder are fakes, so these tests pin how a device a design needs is looked for and what is reported.
const candidate = (partNumber, title, manufacturerPartNumber = title, extra = {}) => ({ partNumber, description: title, manufacturer: 'ACME', manufacturerPartNumber, pinCount: 8, footprint: 'SOP-8', datasheet: 'https://example.test/datasheet.pdf', ...extra });
const answer = value => async (_url, init) => new Response(JSON.stringify({ model: 'test-model', output_text: JSON.stringify(value) }), { status: 200 });

function learnerWith({ queries, choice, search, onboard }) {
  const requests = [];
  const order = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ name: body.text.format.name, context: JSON.parse(body.input) });
    return body.text.format.name === 'device_search_queries' ? answer(queries)() : answer(choice)();
  };
  const run = createDeviceLearner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl,
    search: async query => { order.push(`search:${query}`); return search(query); },
    onboard: async options => { order.push(`onboard:${options.lcsc}`); return onboard(options); },
  });
  return { run, requests, order };
}

test('a device the catalog lacks is searched for in the library, picked from what the library returned, and learned', async () => {
  const { run, requests, order } = learnerWith({
    queries: { queries: ['TP4056', '锂电池充电 IC SOP-8'] },
    choice: { supplierPart: 'C382319', reason: '正是需要的单节锂电池充电 IC' },
    search: async query => (query === 'TP4056' ? [candidate('C382319', 'TP4056 4.2V 锂电池充电 IC')] : [candidate('C999999', 'another charger', 'X'), candidate('C382319', 'TP4056 4.2V 锂电池充电 IC'), candidate('C9900000001', 'TP4056', 'TP4056', { datasheet: '' })]),
    onboard: async () => ({ status: 'learned', crossCheck: { status: 'match' }, entryPath: 'devices.local/C382319.json' }),
  });
  const [outcome] = await run([' 单节锂电池充电 IC，4.2V，SOP-8 ', ' 单节锂电池充电 IC，4.2V，SOP-8 ']);
  assert.deepEqual(outcome, {
    need: '单节锂电池充电 IC，4.2V，SOP-8', queries: ['TP4056', '锂电池充电 IC SOP-8'],
    candidates: [briefOf('C382319', 'TP4056 4.2V 锂电池充电 IC'), { ...briefOf('C999999', 'another charger'), manufacturerPart: 'X' }, { ...briefOf('C9900000001', 'TP4056'), datasheet: false }],
    choice: briefOf('C382319', 'TP4056 4.2V 锂电池充电 IC'),
    onboarding: { status: 'learned', reason: null, crossCheck: { status: 'match' }, entryPath: 'devices.local/C382319.json', runId: null },
    status: 'learned', reason: null,
  });
  assert.deepEqual(order, ['search:TP4056', 'search:锂电池充电 IC SOP-8', 'onboard:C382319']);
  assert.deepEqual(requests.map(request => request.name), ['device_search_queries', 'device_choice']);
  // The part the library holds no datasheet for was considered and reported, but never offered: it cannot be learned.
  assert.deepEqual(requests[1].context.candidates.map(item => item.supplierPart), ['C382319', 'C999999']);
});
const briefOf = (supplierPart, title) => ({ supplierPart, title, manufacturer: 'ACME', manufacturerPart: title, pinCount: 8, footprint: 'SOP-8', datasheet: true });

test('a part that is not among the candidates can never be chosen, and a choice that is not usable is not used', async () => {
  const invented = learnerWith({ queries: { queries: ['TP4056'] }, choice: { supplierPart: 'C111111', reason: 'invented' }, search: async () => [candidate('C382319', 'TP4056')], onboard: async () => { throw new Error('must not be called'); } });
  const [first] = await invented.run(['充电 IC']);
  assert.equal(first.status, 'not_found');
  assert.match(first.reason, /invented/);
  assert.deepEqual(invented.order, ['search:TP4056']);

  // The datasheet's pins did not line up with the library symbol: the entry is not one the Agent can design with.
  const mismatched = learnerWith({ queries: { queries: ['TP4056'] }, choice: { supplierPart: 'C382319', reason: 'ok' }, search: async () => [candidate('C382319', 'TP4056')], onboard: async () => ({ status: 'learned_needs_review', crossCheck: { status: 'mismatch' } }) });
  const [second] = await mismatched.run(['充电 IC']);
  assert.equal(second.status, 'not_learned');
  assert.equal(second.onboarding.status, 'learned_needs_review');
  assert.match(second.reason, /引脚与器件库符号没有对上/);
  assert.match(notFoundMessage(second), /没有找到可用的“充电 IC”：数据手册提取的引脚与器件库符号没有对上（learned_needs_review）。考虑过的候选：C382319 TP4056。这些候选 Agent 都没有学会，不能把它们的编号直接填进 supplierPart/);

  // What the onboarder would have asked a person for is the reason the circuit model gets.
  const unlearnable = learnerWith({ queries: { queries: ['TP4054'] }, choice: { supplierPart: 'C5137090', reason: 'ok' }, search: async () => [candidate('C5137090', 'TP4054')], onboard: async () => ({ status: 'needs_clarification', missing: ['datasheet'], questions: ['没能自动拿到 TP4054 的数据手册（已尝试 …：器件库没有提供数据手册链接）。请回复数据手册 PDF 的链接或本地路径。'] }) });
  const [third] = await unlearnable.run(['充电 IC']);
  assert.deepEqual([third.status, third.reason], ['not_learned', '没能自动拿到 TP4054 的数据手册（已尝试 …：器件库没有提供数据手册链接）。请回复数据手册 PDF 的链接或本地路径。']);
});

test('when nothing satisfies the need, what was considered comes back for the model and the report', async () => {
  const { run } = learnerWith({ queries: { queries: ['98% 效率降压'] }, choice: { supplierPart: null, reason: '候选的效率最高 95%' }, search: async () => [candidate('C1', 'buck A'), candidate('C2', 'buck B')], onboard: async () => { throw new Error('must not be called'); } });
  const [outcome] = await run(['效率高于 98% 的同步降压']);
  assert.equal(outcome.status, 'not_found');
  assert.deepEqual(outcome.candidates.map(item => item.supplierPart), ['C1', 'C2']);
  const message = notFoundMessage(outcome);
  assert.match(message, /效率高于 98% 的同步降压.*候选的效率最高 95%/);
  assert.match(message, /考虑过的候选：C1 buck A、C2 buck B/);

  // Nothing came back from the library at all, a search that fails is one fewer place looked, and no answer is no choice.
  const empty = learnerWith({ queries: { queries: ['X'] }, choice: { supplierPart: null, reason: '' }, search: async () => [], onboard: async () => { throw new Error('must not be called'); } });
  const [nothing] = await empty.run(['a device']);
  assert.equal(nothing.status, 'not_found');
  assert.equal(nothing.reason, '器件库里没有搜到候选。');

  // The first real run of case E: the library listed user-contributed parts first and the model picked one of them
  // three rounds in a row; each had no datasheet, so nothing could be learned from it.
  const noDatasheets = learnerWith({ queries: { queries: ['TP4054'] }, choice: { supplierPart: 'C9900017699', reason: 'first in the list' }, search: async () => [candidate('C9900017699', 'TP4054', 'TP4054', { datasheet: null })], onboard: async () => { throw new Error('must not be called'); } });
  const [unlearnable] = await noDatasheets.run(['充电 IC']);
  assert.deepEqual([unlearnable.status, unlearnable.reason, noDatasheets.requests.map(request => request.name)], ['not_found', '器件库里搜到的候选都没有数据手册。', ['device_search_queries']]);
  assert.match(notFoundMessage(unlearnable), /考虑过的候选：C9900017699 TP4054/);
  const failing = learnerWith({ queries: { queries: ['X'] }, choice: { supplierPart: 'C5', reason: '' }, search: async () => { throw new Error('EDA said no'); }, onboard: async () => { throw new Error('must not be called'); } });
  const [lost] = await failing.run(['a device']);
  assert.equal(lost.searchError, 'EDA said no');
  const broken = learnerWith({ queries: { queries: ['X'] }, choice: { supplierPart: 'C5', reason: '' }, search: async () => [candidate('C5', 'part')], onboard: async () => { throw new Error('datasheet download failed'); } });
  const [crashed] = await broken.run(['a device']);
  assert.equal(crashed.status, 'failed');
  assert.equal(crashed.reason, 'datasheet download failed');
  assert.throws(() => createDeviceLearner({}), /sessionId is required/);
});

test('model output the Agent cannot read is one failed lookup, not a crash', async () => {
  let calls = 0;
  const run = createDeviceLearner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', search: async () => [],
    fetchImpl: async () => { calls += 1; return new Response(JSON.stringify({ output_text: 'not json at all' }), { status: 200 }); },
  });
  const [outcome] = await run(['a device']);
  assert.equal(outcome.status, 'not_found');
  assert.equal(outcome.reason, '没有想出可用的搜索词。');
  assert.equal(calls, 1);
});

// A real run of an LED lamp was refused its 1 W LED: the first candidate it picked turned out to be an addressable
// colour LED once its datasheet was read, and nothing else was tried. The model then lit the lamp with a red
// indicator LED. A candidate that could not be learned is set aside and the next one is picked.
test('a candidate that could not be learned is set aside and another is picked, three tries at most', async () => {
  const picks = [{ supplierPart: 'C1', reason: 'first' }, { supplierPart: 'C2', reason: 'second' }];
  const onboarded = [];
  const contexts = [];
  const run = createDeviceLearner({
    sessionId: 'session-1', apiKey: 'k', model: 'm',
    search: async () => [candidate('C1', 'LED A'), candidate('C2', 'LED B')],
    onboard: async ({ lcsc }) => {
      onboarded.push(lcsc);
      return lcsc === 'C2' ? { status: 'learned', crossCheck: { status: 'match' }, entryPath: 'devices.local/C2.json', runId: 'run-2' } : { status: 'learned_needs_review', crossCheck: { status: 'mismatch' } };
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.text.format.name === 'device_search_queries') return answer({ queries: ['LED 1W 3535'] })();
      contexts.push(JSON.parse(body.input));
      return answer(picks.shift())();
    },
  });
  const [outcome] = await run(['1 W 白光 LED']);
  assert.deepEqual([outcome.status, outcome.choice.supplierPart, outcome.onboarding.status, outcome.reason], ['learned', 'C2', 'learned', null]);
  assert.deepEqual(onboarded, ['C1', 'C2']);
  // The second pick was not offered the first candidate again, and was told why it was refused.
  assert.deepEqual(contexts.map(context => [context.candidates.map(item => item.supplierPart), context.rejected.map(item => item.supplierPart)]), [[['C1', 'C2'], []], [['C2'], ['C1']]]);
  assert.match(contexts[1].rejected[0].reason, /引脚与器件库符号没有对上/);
  assert.deepEqual(outcome.attempts, [{ supplierPart: 'C1', status: 'learned_needs_review', reason: '数据手册提取的引脚与器件库符号没有对上（learned_needs_review）。' }, { supplierPart: 'C2', status: 'learned', reason: null }]);

  // Three candidates that all fail are three tries; the need is then reported as not learned, by the last failure.
  const stubborn = createDeviceLearner({
    sessionId: 'session-1', apiKey: 'k', model: 'm',
    search: async () => [candidate('C1', 'A'), candidate('C2', 'B'), candidate('C3', 'C'), candidate('C4', 'D')],
    onboard: async ({ lcsc }) => { onboarded.push(lcsc); return { status: 'learned_needs_review', crossCheck: { status: 'mismatch' } }; },
    fetchImpl: async (_url, init) => { const body = JSON.parse(init.body); return answer(body.text.format.name === 'device_search_queries' ? { queries: ['X'] } : { supplierPart: `C${onboarded.length + 1}`, reason: 'next' })(); },
  });
  onboarded.length = 0;
  const [exhausted] = await stubborn(['a device']);
  assert.deepEqual([exhausted.status, onboarded, exhausted.choice.supplierPart, exhausted.attempts.length], ['not_learned', ['C1', 'C2', 'C3'], 'C3', 3]);
  assert.match(exhausted.reason, /没有对上（learned_needs_review）/);
});

// The library search the learner uses when nothing is injected, against a fake lceda-pro. The first real run of
// case E failed here: the learner called the search without the object it requires, the search threw, and every
// device came back "nothing found" although the model had written good search terms.
test('the library search the learner really uses is called as it requires, and what it returns reaches the model', async () => {
  const searches = [];
  const libraryDevice = { uuid: 'dev-1', displayTitle: 'TP4056 4.2V 锂电池充电 IC', attributes: { 'Supplier Part': 'C382319', 'Manufacturer': '南京拓微', 'Manufacturer Part': 'TP4056', 'Supplier Footprint': 'SOP-8', Datasheet: 'https://example.test/tp4056.pdf' }, symbol: { displayTitle: 'TP4056' } };
  const requests = [];
  const run = createDeviceLearner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', executable: 'fake-lceda-pro',
    invoke: (executable, args) => {
      searches.push({ executable, script: path.basename(args[args.indexOf('--code-file') + 1]), input: JSON.parse(args[args.indexOf('--args') + 1]) });
      const value = [{ query: searches.at(-1).input.query, total: 1, devices: [libraryDevice] }];
      return { status: 0, stdout: Buffer.from(JSON.stringify({ ok: true, value, logs: [], durationMs: 1 })) };
    },
    onboard: async () => ({ status: 'learned', crossCheck: { status: 'match' }, entryPath: 'devices.local/C382319.json' }),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body.text.format.name);
      return answer(body.text.format.name === 'device_search_queries' ? { queries: ['TP4056'] } : { supplierPart: 'C382319', reason: '正是需要的充电 IC' })();
    },
  });
  const [outcome] = await run(['单节锂电池充电 IC']);
  assert.deepEqual(searches.map(search => [search.executable, search.script, search.input]), [['fake-lceda-pro', 'search-devices.js', { query: 'TP4056', limit: 5 }]]);
  assert.deepEqual(outcome.candidates, [{ supplierPart: 'C382319', title: 'TP4056 4.2V 锂电池充电 IC', manufacturer: '南京拓微', manufacturerPart: 'TP4056', pinCount: null, footprint: 'SOP-8', datasheet: true }]);
  assert.deepEqual([outcome.status, requests], ['learned', ['device_search_queries', 'device_choice']]);
});
