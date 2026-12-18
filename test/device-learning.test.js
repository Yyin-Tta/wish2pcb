'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createDeviceLearner, datasheetsOnTheWeb, notFoundMessage, searchTheWeb } = require('../src/device-learning');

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
    search: async (query, options) => { order.push(`search:${query}`); return search(query, options); },
    onboard: async options => { order.push(`onboard:${options.lcsc}`); return onboard(options); },
    // Offline: the web is only asked where a test says so.
    searchWeb: null,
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
  // The part the library holds no datasheet for was considered and reported, but not offered while a part with a
  // datasheet was there to learn from: nothing more was asked once one was learned.
  assert.deepEqual(requests[1].context.candidates.map(item => item.supplierPart), ['C382319', 'C999999']);
});

// The library lists XL6009 by name (C2961880, C15831) and gives no datasheet for it, while its symbol carries GND, EN,
// SW, VIN, FB and EP. Six runs of a boost module asked for it were talked into MT3608 (2026-12-14).
test('a part the library lists by name but holds no datasheet for is learned from its symbol, after the parts with datasheets', async () => {
  const requests = [];
  const order = [];
  const answers = [{ supplierPart: null, reason: '候选里没有 XL6009：都是 5 V 输入的小电流升压芯片' }, { supplierPart: 'C15831', reason: '正是 XL6009' }];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ name: body.text.format.name, context: JSON.parse(body.input) });
    return answer(body.text.format.name === 'device_search_queries' ? { queries: ['XL6009'] } : answers.shift())();
  };
  const run = createDeviceLearner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', fetchImpl, searchWeb: null,
    search: async () => [candidate('C97787', 'BL8531'), candidate('C15831', 'XL6009_C15831', 'XL6009', { datasheet: null }), candidate('C2908146', 'xl6009模块', 'xl6009模块', { datasheet: null })],
    onboard: async options => { order.push(`onboard:${options.lcsc}:${options.fromSymbol === true}`); return { status: 'learned', unverified: true, crossCheck: { status: 'match', source: 'library-symbol' }, entryPath: 'devices.local/C15831.json' }; },
  });
  const [outcome] = await run(['XL6009 升压芯片']);
  // The parts with datasheets are offered first, without the others; then the others, alone.
  assert.deepEqual(requests.map(request => [request.name, (request.context.candidates ?? []).map(item => item.supplierPart).join(',')]), [['device_search_queries', ''], ['device_choice', 'C97787'], ['device_choice', 'C15831,C2908146']]);
  assert.deepEqual(order, ['onboard:C15831:true']);
  assert.deepEqual([outcome.status, outcome.choice.supplierPart, outcome.onboarding.fromSymbol, outcome.onboarding.unverified, outcome.reason], ['learned', 'C15831', true, true, null]);

  // Taken only as the very part asked for: when the model that chooses will not vouch for any of them, both reasons
  // come back, and nothing is onboarded.
  const wary = learnerWith({ queries: { queries: ['XL6009'] }, choice: { supplierPart: null, reason: '候选里没有 XL6009' }, search: async () => [candidate('C15831', 'XL6009_C15831', 'XL6009', { datasheet: null })], onboard: async () => { throw new Error('must not be called'); } });
  const [none] = await wary.run(['XL6009 升压芯片']);
  assert.deepEqual([none.status, none.reason, wary.requests.map(request => request.name)], ['not_found', '器件库里搜到的候选都没有数据手册；候选里没有 XL6009', ['device_search_queries', 'device_choice']]);
});
const briefOf = (supplierPart, title) => ({ supplierPart, title, partName: null, manufacturer: 'ACME', manufacturerPart: title, pinCount: 8, footprint: 'SOP-8', parameters: {}, datasheet: true });

// Asked for a seven-segment display on 2026-12-11, the library showed user-contributed parts, none with a datasheet,
// and the model that chooses refused the real ones it did find: their titles were their numbers alone, and the
// catalog parameters that say what they is were not shown to it.
test('the search turns the page until something learnable turns up, and the model that chooses sees the catalog parameters', async () => {
  const pages = [];
  const display = { partName: '单数字数码显示屏', attributes: { 'Supplier Part': 'C7074701', 'JLCPCB Part Class': 'Extended Part', 'LED Polarity': '共阴', 'Number of Characters': '1位', '3D Model': 'abc123', 'Designator': 'LED?', 'Name': '={Manufacturer Part}' } };
  const { run, requests } = learnerWith({
    queries: { queries: ['数码管 共阴'] },
    choice: { supplierPart: 'C7074701', reason: '一位、0.56 英寸、共阴' },
    search: async (query, { offset } = {}) => { pages.push([query, offset]); return offset === 0 ? [candidate('C9900039509', '5461AS-1', '5461AS-1', { datasheet: null })] : [candidate('C7074701', 'SC56-11GWA', 'SC56-11GWA', display)]; },
    onboard: async () => ({ status: 'learned', crossCheck: { status: 'match' }, entryPath: 'never-written/C7074701.json' }),
  });
  const [outcome] = await run(['1 位共阴七段数码管']);
  // The second page is asked for, and the third is not: something learnable has turned up.
  assert.deepEqual(pages, [['数码管 共阴', 0], ['数码管 共阴', 20]]);
  assert.deepEqual(requests[1].context.candidates, [{ ...briefOf('C7074701', 'SC56-11GWA'), manufacturerPart: 'SC56-11GWA', partName: '单数字数码显示屏', parameters: { 'JLCPCB Part Class': 'Extended Part', 'LED Polarity': '共阴', 'Number of Characters': '1位' } }]);
  assert.equal(outcome.status, 'learned');

  // Nothing learnable on any page: all three pages of every search term are looked at, and what comes back lists at
  // most a dozen candidates, the learnable ones first.
  const looked = [];
  const dry = learnerWith({ queries: { queries: ['数码管', '5461AS'] }, choice: { supplierPart: null, reason: '' }, search: async (query, { offset } = {}) => { looked.push([query, offset]); return []; }, onboard: async () => { throw new Error('must not be called'); } });
  const [none] = await dry.run(['数码管']);
  assert.deepEqual([none.reason, looked], ['器件库里没有搜到候选。', [['数码管', 0], ['5461AS', 0], ['数码管', 20], ['5461AS', 20], ['数码管', 40], ['5461AS', 40]]]);
  const crowd = { candidates: [...Array.from({ length: 14 }, (_value, index) => ({ supplierPart: `C99000${index}`, title: `user part ${index}`, datasheet: false })), { supplierPart: 'C7074701', title: 'SC56-11GWA', datasheet: true }], reason: '没有数据手册' };
  assert.match(notFoundMessage(crowd), /^没有找到可用的“.+”：没有数据手册。考虑过的候选：C7074701 SC56-11GWA、C990000 user part 0、/);
  assert.equal(notFoundMessage(crowd).split('考虑过的候选：')[1].split('。这些候选')[0].split('、').length, 12);
});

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

  // What the onboarder would have asked a person for is the reason the circuit model gets, but without the request
  // for a datasheet: in a design the Agent never asks for one, and the model once put that very request to the user.
  const unlearnable = learnerWith({ queries: { queries: ['TP4054'] }, choice: { supplierPart: 'C5137090', reason: 'ok' }, search: async () => [candidate('C5137090', 'TP4054')], onboard: async () => ({ status: 'needs_clarification', missing: ['datasheet'], questions: ['没能自动拿到 TP4054 的数据手册（已尝试 …：器件库没有提供数据手册链接）。请回复数据手册 PDF 的链接或本地路径。'] }) });
  const [third] = await unlearnable.run(['充电 IC']);
  assert.deepEqual([third.status, third.reason], ['not_learned', '没能自动拿到 TP4054 的数据手册（已尝试 …：器件库没有提供数据手册链接）']);  assert.doesNotMatch(third.reason, /请回复/);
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
  // three rounds in a row; each had no datasheet, so nothing was learned from it the datasheet way. Such a part is
  // offered once more on its own terms, and only as the very part asked for; the need names no part here.
  const noDatasheets = learnerWith({ queries: { queries: ['TP4054'] }, choice: { supplierPart: null, reason: '拿不准是不是同一个型号' }, search: async () => [candidate('C9900017699', 'TP4054', 'TP4054', { datasheet: null })], onboard: async () => { throw new Error('must not be called'); } });
  const [unlearnable] = await noDatasheets.run(['充电 IC']);
  assert.deepEqual([unlearnable.status, unlearnable.reason, noDatasheets.requests.map(request => request.name)], ['not_found', '器件库里搜到的候选都没有数据手册；拿不准是不是同一个型号', ['device_search_queries', 'device_choice']]);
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

// The user gave a datasheet, with the request or in an answer. It comes before the library's own link and before the
// web, and only the very part is learned from it: never a stand-in the datasheet happens to fit.
test('a datasheet the user gave is used first, for the very part only, and where it came from is kept', async () => {
  const xl6009 = () => [candidate('C97787', 'BL8531'), candidate('C15831', 'XL6009_C15831', 'XL6009', { datasheet: null })];
  const build = (choices, onboard) => {
    const onboarded = [];
    const contexts = [];
    const run = createDeviceLearner({
      sessionId: 'session-1', apiKey: 'k', model: 'm',
      search: async () => xl6009(),
      onboard: async options => { onboarded.push(options); return onboard(options); },
      searchWeb: async () => { throw new Error('the web is not asked while the user gave a datasheet'); },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        if (body.text.format.name === 'device_search_queries') return answer({ queries: ['XL6009'] })();
        contexts.push(JSON.parse(body.input));
        return answer(choices.shift() ?? { supplierPart: null, reason: 'none left' })();
      },
    });
    return { run, onboarded, contexts };
  };
  const user = build([{ supplierPart: 'C15831', reason: '正是 XL6009' }], options => ({ status: 'learned', datasheet: { url: path.resolve(options.datasheet), origin: 'user' }, crossCheck: { status: 'match' }, entryPath: 'devices.local/C15831.json' }));
  const [outcome] = await user.run(['XL6009 升压芯片'], { datasheets: [' C:/docs/xl6009.pdf '] });
  assert.deepEqual([outcome.status, outcome.choice.supplierPart, outcome.onboarding.datasheetOrigin, outcome.onboarding.datasheet.origin, user.onboarded, user.contexts.length], ['learned', 'C15831', 'user', 'user', [{ lcsc: 'C15831', datasheet: 'C:/docs/xl6009.pdf', datasheetOrigin: 'user' }], 1]);
  // Every candidate was offered, the one the library has a datasheet for among them.
  assert.deepEqual(user.contexts[0].candidates.map(item => item.supplierPart), ['C97787', 'C15831']);
  // The chooser will not vouch that any candidate is the very part: the user's datasheet is not used for a stand-in,
  // and the part the library has a datasheet for is learned from it, as before.
  const standIn = build([{ supplierPart: null, reason: '候选里没有 XL6009' }, { supplierPart: 'C97787', reason: 'ok' }], () => ({ status: 'learned', crossCheck: { status: 'match' } }));
  const [instead] = await standIn.run(['XL6009 升压芯片'], { datasheets: ['C:/docs/xl6009.pdf'] });
  assert.deepEqual([instead.status, instead.choice.supplierPart, instead.givenDatasheet, standIn.onboarded], ['learned', 'C97787', undefined, [{ lcsc: 'C97787' }]]);
  // The document the user gave describes another part: that is said, and the part is looked for as if none was given.
  const wrong = build([{ supplierPart: 'C15831', reason: '正是 XL6009' }, { supplierPart: null, reason: '候选里没有 XL6009' }, { supplierPart: 'C15831', reason: '正是 XL6009' }], options => (options.datasheetOrigin === 'user' ? { status: 'failed', reason: '这份文档讲的是 XL6009 模块，不是 XL6009 的数据手册。' } : { status: 'learned', unverified: true, crossCheck: { status: 'match' } }));
  const [other] = await wrong.run(['XL6009 升压芯片'], { datasheets: ['C:/docs/module.pdf'] });
  assert.deepEqual([other.status, other.onboarding.fromSymbol, other.givenDatasheet, wrong.onboarded.map(options => options.datasheetOrigin ?? options.fromSymbol)], ['learned', true, '这份文档讲的是 XL6009 模块，不是 XL6009 的数据手册。', ['user', true]]);
});

// The library lists the part but links no datasheet, and nobody gave one: the datasheet is looked for on the web, and
// what is found is learned the datasheet way, with where it came from. A link straight to a PDF that names the part is
// tried first; hits that do not name it are left alone. With nothing found the part is learned from its symbol, as before.
test('a datasheet is looked for on the web for the very part, the likeliest link first; the symbol is the last resort', async () => {
  const hits = [
    { title: 'XL6009 datasheet - Alldatasheet', url: 'https://www.alldatasheet.com/view.jsp?Searchword=XL6009', snippet: '' },
    { title: 'XL6009 400KHz 60V 4A DC-DC converter', url: 'https://www.maker.example.test/datasheet/xl6009.pdf', snippet: '' },
    { title: 'XL6009 module', url: 'https://www.example.com/xl6009-module.pdf', snippet: '' },
    { title: 'MT3608 datasheet', url: 'https://www.other.example.test/mt3608.pdf', snippet: '' },
  ];
  const build = (searchWeb, onboard) => {
    const asked = [];
    const onboarded = [];
    const run = createDeviceLearner({
      sessionId: 'session-1', apiKey: 'k', model: 'm',
      search: async () => [candidate('C15831', 'XL6009_C15831', 'XL6009', { datasheet: null })],
      searchWeb: async query => { asked.push(query); return searchWeb(query); },
      onboard: async options => { onboarded.push(options); return onboard(options); },
      fetchImpl: async (_url, init) => { const body = JSON.parse(init.body); return answer(body.text.format.name === 'device_search_queries' ? { queries: ['XL6009'] } : { supplierPart: 'C15831', reason: '正是 XL6009' })(); },
    });
    return { run, asked, onboarded };
  };
  const maker = 'https://www.maker.example.test/datasheet/xl6009.pdf';
  // Found on the first query: one query was enough, and the PDF naming the part went first.
  const found = build(async () => hits, options => (options.datasheet === maker ? { status: 'learned', datasheet: { url: maker, origin: 'web' }, crossCheck: { status: 'match' }, entryPath: 'devices.local/C15831.json' } : { status: 'failed', reason: '这份文档讲的是 XL6009 升压模块，不是 XL6009 的数据手册。' }));
  const [first] = await found.run(['XL6009 升压芯片']);
  assert.deepEqual([first.status, first.onboarding.datasheetOrigin, first.onboarding.datasheet.origin, found.onboarded, found.asked], ['learned', 'web', 'web', [{ lcsc: 'C15831', datasheet: maker, datasheetOrigin: 'web' }], ['XL6009 datasheet pdf']]);
  assert.deepEqual(first.web, { part: 'XL6009', queries: ['XL6009 datasheet pdf'], links: [maker, 'https://www.example.com/xl6009-module.pdf', hits[0].url], note: null });
  // The first PDF was another board's: the next link is tried, and each failure is kept.
  const module = 'https://www.example.com/xl6009-module.pdf';
  const second = build(async () => hits, options => (options.datasheet === module ? { status: 'learned', datasheet: { url: module, origin: 'web' }, crossCheck: { status: 'match' } } : { status: 'failed', reason: 'HTTP 404' }));
  const [next] = await second.run(['XL6009 升压芯片']);
  assert.deepEqual([next.status, next.onboarding.datasheet.url, second.onboarded.map(options => options.datasheet), next.attempts.map(item => [item.datasheetOrigin, item.status, item.reason])], ['learned', module, [maker, module], [['web', 'failed', 'HTTP 404'], ['web', 'learned', null]]]);
  // Nothing on the web for it: both queries were asked, and the part is learned from its symbol.
  const dry = build(async () => [], async () => ({ status: 'learned', unverified: true, crossCheck: { status: 'match', source: 'library-symbol' } }));
  const [symbol] = await dry.run(['XL6009 升压芯片']);
  assert.deepEqual([symbol.status, symbol.onboarding.fromSymbol, symbol.onboarding.unverified, symbol.web, dry.onboarded, dry.asked], ['learned', true, true, { part: 'XL6009', queries: ['XL6009 datasheet pdf', 'XL6009 数据手册'], links: [], note: '网上没有搜到它的数据手册。' }, [{ lcsc: 'C15831', fromSymbol: true }], ['XL6009 datasheet pdf', 'XL6009 数据手册']]);
  // The search itself fails (Tavily's keyless search is rate-limited, and says so when it has had enough): said, and
  // the symbol is tried.
  const refused = build(async () => { throw new Error('HTTP 429 Your request has been blocked due to excessive requests. Please reduce the rate of requests.'); }, async () => ({ status: 'unsupported', reason: '器件库没有这个器件的数据手册，库里的符号也没有给引脚写名称，学不了。' }));
  const [neither] = await refused.run(['XL6009 升压芯片']);
  assert.deepEqual([neither.status, neither.web.queries, neither.web.note, neither.onboarding.fromSymbol], ['not_learned', ['XL6009 datasheet pdf'], '网上搜索没有成功：HTTP 429 Your request has been blocked due to excessive requests. Please reduce the rate of requests.', true]);
  assert.equal(neither.reason, '器件库里搜到的候选都没有数据手册；库里有 C15831 XL6009_C15831，但没有它的数据手册，网上搜索没有成功：HTTP 429 Your request has been blocked due to excessive requests. Please reduce the rate of requests，按库里的符号学没有成功：器件库没有这个器件的数据手册，库里的符号也没有给引脚写名称，学不了。');
});

// Nothing is configured and the model service is not the one the Agent was built against: the web is still asked, of
// Tavily, keyless. A run that must stay offline passes searchWeb: null, and that is said too.
test('with no key configured the learner asks Tavily keyless, whatever the model service', async () => {
  const previous = process.env.TAVILY_API_KEY;
  delete process.env.TAVILY_API_KEY;
  const asked = [];
  const bare = createDeviceLearner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', baseUrl: 'https://api.deepseek.test/v1',
    search: async () => [candidate('C15831', 'XL6009_C15831', 'XL6009', { datasheet: null })], onboard: async () => ({ status: 'learned', unverified: true }),
    fetchImpl: async (url, init = {}) => {
      if (String(url).startsWith('https://api.tavily.com/')) {
        asked.push({ headers: init.headers, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      const body = JSON.parse(init.body);
      return answer(body.text.format.name === 'device_search_queries' ? { queries: ['XL6009'] } : { supplierPart: 'C15831', reason: 'ok' })();
    },
  });
  const [keyless] = await bare(['XL6009 升压芯片']);
  if (previous === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = previous;
  assert.deepEqual([keyless.status, keyless.web.queries, keyless.web.note, asked.length], ['learned', ['XL6009 datasheet pdf', 'XL6009 数据手册'], '网上没有搜到它的数据手册。', 2]);
  assert.deepEqual(asked[0], { headers: { 'Content-Type': 'application/json', 'X-Tavily-Access-Mode': 'keyless' }, body: { query: 'XL6009 datasheet pdf', max_results: 10 } });
  const offline = createDeviceLearner({
    sessionId: 'session-1', apiKey: 'k', model: 'm', searchWeb: null,
    search: async () => [candidate('C15831', 'XL6009_C15831', 'XL6009', { datasheet: null })], onboard: async () => ({ status: 'learned', unverified: true }),
    fetchImpl: async (_url, init) => { const body = JSON.parse(init.body); return answer(body.text.format.name === 'device_search_queries' ? { queries: ['XL6009'] } : { supplierPart: 'C15831', reason: 'ok' })(); },
  });
  const [ashore] = await offline(['XL6009 升压芯片']);
  assert.deepEqual([ashore.status, ashore.web.queries, ashore.web.note], ['learned', [], '这次运行没有联网搜索，网上没有找。']);
});

// The library links a datasheet for the very part and that one cannot be read: its file for STC8G1K08 is the maker's
// 45 MB book, which is no datasheet. Seven lookups of a strip controller's wish failed on it on 2026-12-17 while the
// maker's own manual sits on its site. So the datasheet is looked for on the web, as it is for a part the library links
// none for, and what is found is checked like any other.
test('a part whose library datasheet cannot be read is looked for on the web, for the very part only', async () => {
  const manual = 'https://www.stcmicro.com/datasheet/stc8g1k08.pdf';
  const build = (choices, searchWeb, onboard) => {
    const onboarded = [];
    const asked = [];
    const run = createDeviceLearner({
      sessionId: 'session-1', apiKey: 'k', model: 'm', searchWeb,
      search: async () => [candidate('C2937290', 'STC8G1K08'), candidate('C84681', 'CH340C'), candidate('C915662', 'STC8G1K08-36I-DFN8', 'STC8G1K08', { datasheet: null })],
      onboard: async options => { onboarded.push(options); return onboard(options); },
      fetchImpl: async (_url, init) => { const body = JSON.parse(init.body); if (body.text.format.name === 'device_search_queries') return answer({ queries: ['STC8G1K08'] })(); asked.push(JSON.parse(body.input)); return answer(choices.shift() ?? { supplierPart: null, reason: 'none left' })(); },
    });
    return { run, onboarded, asked };
  };
  const unreadable = options => (options.datasheetOrigin === 'web' ? { status: 'learned', datasheet: { url: manual, origin: 'web' }, crossCheck: { status: 'match' } } : { status: 'failed', reason: '文件有 45 MB，不是数据手册' });
  // After the first refusal the other candidates the library has a datasheet for are offered in turn (CH340C here), then
  // the ones that were refused are asked about again, for the very part.
  const first = { supplierPart: 'C2937290', reason: '正是 STC8G1K08' };
  const noOther = { supplierPart: null, reason: '候选里没有 STC8G1K08' };
  const unsure = { supplierPart: null, reason: '拿不准' };
  // Found on the web: learned from it, with where it came from.
  const found = build([first, noOther, first], async query => (query.includes('datasheet pdf') ? [{ title: 'STC8G1K08', url: manual }] : []), unreadable);
  const [outcome] = await found.run(['STC8G1K08 单片机，SOP-8']);
  assert.deepEqual([outcome.status, outcome.choice.supplierPart, outcome.onboarding.datasheetOrigin, outcome.onboarding.datasheet.url, outcome.web.queries, outcome.web.links, outcome.web.note], ['learned', 'C2937290', 'web', manual, ['STC8G1K08 datasheet pdf'], [manual], null]);
  assert.deepEqual(found.onboarded, [{ lcsc: 'C2937290' }, { lcsc: 'C2937290', datasheet: manual, datasheetOrigin: 'web' }]);
  // The last question was put over the candidates that had been refused, and only the one that is the very part is taken.
  assert.deepEqual(found.asked.map(context => context.candidates.map(item => item.supplierPart)), [['C2937290', 'C84681'], ['C84681'], ['C2937290']]);
  // The chooser will not vouch that it is the very part: the web is not asked, and the library's reason stands.
  const notVouched = build([first, noOther, noOther, unsure], async () => { throw new Error('the web is not asked for a part that is not the very part'); }, unreadable);
  const [stranger] = await notVouched.run(['STC8G1K08 单片机，SOP-8']);
  assert.deepEqual([stranger.status, stranger.web, stranger.reason], ['not_learned', undefined, '候选里没有 STC8G1K08；拿不准']);
  // A part whose pins did not line up with the library symbol was read: it is not looked for again.
  const misaligned = build([first, noOther, unsure], async () => { throw new Error('the web is not asked for a part that was read'); }, async () => ({ status: 'learned_needs_review', crossCheck: { status: 'mismatch' } }));
  const [misread] = await misaligned.run(['STC8G1K08 单片机，SOP-8']);
  assert.deepEqual([misread.status, misread.onboarding.status, misread.reason], ['not_learned', 'learned_needs_review', '候选里没有 STC8G1K08；拿不准']);
  // The web has nothing either: what it came to is added after the library's reason.
  const dry = build([first, noOther, first, unsure], async () => [], unreadable);
  const [nothing] = await dry.run(['STC8G1K08 单片机，SOP-8']);
  assert.deepEqual([nothing.status, nothing.web.note, nothing.reason], ['not_learned', '网上没有搜到它的数据手册。', '候选里没有 STC8G1K08；库里的数据手册读不了（文件有 45 MB，不是数据手册），到网上找：网上没有搜到它的数据手册；拿不准']);
});

test('the web search is Tavily\'s, asked with its own key or keyless, and what it refuses is said', async () => {
  const calls = [];
  const replies = [
    { status: 200, body: { query: 'PW2162 datasheet pdf', results: [{ title: 'PW2162', url: 'https://www.maker.test/pw2162.pdf', content: 'sync buck', score: 0.9 }, { title: 'no url' }, { title: 'not http', url: 'javascript:alert(1)' }], response_time: 1.2 } },
    { status: 429, body: { detail: { error: 'Your request has been blocked due to excessive requests. Please reduce the rate of requests.' } } },
    { status: 422, body: { detail: [{ type: 'string_type', loc: ['body', 'query'], msg: 'Input should be a valid string' }] } },
    { status: 502, body: 'Bad Gateway', raw: true },
  ];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: JSON.parse(init.body) });
    const reply = replies[calls.length - 1];
    return new Response(reply.raw ? reply.body : JSON.stringify(reply.body), { status: reply.status });
  };
  assert.deepEqual(await searchTheWeb('PW2162 datasheet pdf', { apiKey: 'secret', fetchImpl }), [{ title: 'PW2162', url: 'https://www.maker.test/pw2162.pdf', snippet: 'sync buck' }]);
  assert.deepEqual(calls[0], { url: 'https://api.tavily.com/search', method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret' }, body: { query: 'PW2162 datasheet pdf', max_results: 10 } });
  // Keyless when no key is configured: Tavily rate-limits that, and says so when it has had enough.
  await assert.rejects(searchTheWeb('PW2162 datasheet pdf', { fetchImpl }), /HTTP 429 Your request has been blocked due to excessive requests\. Please reduce the rate of requests\./);
  assert.deepEqual([calls[1].headers.Authorization, calls[1].headers['X-Tavily-Access-Mode']], [undefined, 'keyless']);
  // A request Tavily will not parse names what was wrong with it; an answer that is not JSON leaves only the status.
  await assert.rejects(searchTheWeb('', { fetchImpl }), /HTTP 422 Input should be a valid string/);
  await assert.rejects(searchTheWeb('PW2162', { fetchImpl }), /^Error: HTTP 502$/);
  // Ranked for the part: a PDF naming it first, then a page naming it; a hit for another part is not a candidate.
  const ranked = await datasheetsOnTheWeb({ title: 'PW2162', manufacturerPart: 'PW2162' }, async () => [{ title: 'PW2162 on Alldatasheet', url: 'https://a.test/PW2162' }, { title: 'PW2162 datasheet', url: 'https://a.test/datasheet/PW2162.pdf' }, { title: 'PW2163 datasheet', url: 'https://a.test/PW2163.pdf' }]);
  assert.deepEqual([ranked.hits.map(hit => hit.url), ranked.queries, ranked.note], [['https://a.test/datasheet/PW2162.pdf', 'https://a.test/PW2162'], ['PW2162 datasheet pdf'], null]);
  // A run kept offline: nothing is looked for, and that is said.
  assert.deepEqual(await datasheetsOnTheWeb({ title: 'PW2162', manufacturerPart: 'PW2162' }, null), { part: 'PW2162', queries: [], hits: [], note: '这次运行没有联网搜索，网上没有找。' });
  // Under its family's name too. XL6009E1 is in the XL6009 datasheet: when its own number turns up no datasheet the
  // family is asked for, its own datasheet still goes first, and a near number (XL6019) is still another part's.
  const asked = [];
  const variant = await datasheetsOnTheWeb({ manufacturerPart: 'XL6009E1' }, async query => {
    asked.push(query);
    return query === 'XL6009E1 datasheet pdf' ? [{ title: 'MT3608 datasheet', url: 'https://a.test/mt3608.pdf' }]
      : [{ title: 'XL6009', url: 'https://a.test/datasheet/XL6009.pdf' }, { title: 'XL6009E1 datasheet', url: 'https://a.test/xl6009e1.pdf' }, { title: 'XL6019 datasheet', url: 'https://a.test/xl6019.pdf' }];
  });
  assert.deepEqual([variant.queries, variant.hits.map(hit => hit.url), variant.note], [['XL6009E1 datasheet pdf', 'XL6009 datasheet pdf'], ['https://a.test/xl6009e1.pdf', 'https://a.test/datasheet/XL6009.pdf'], null]);
  // An ordering code after the number is not part of the name; what it leaves (WS2812B) is not shortened further. A
  // PDF that names only the family is no reason to stop: the maker's own datasheet is asked for by the family's name.
  const ordered = await datasheetsOnTheWeb({ manufacturerPart: 'WS2812B-B-T' }, async query => (query.startsWith('WS2812B-B-T')
    ? [{ title: 'WS2812B', url: 'https://a.test/WS2812B.pdf' }, { title: 'WS2812', url: 'https://a.test/WS2812.pdf' }, { title: 'WS2812B datasheet', url: 'https://a.test/ws2812b-datasheet' }]
    : [{ title: 'WS2812B', url: 'https://www.maker.example.test/ws2812b.pdf' }]));
  assert.deepEqual([ordered.queries, ordered.hits.map(hit => hit.url)], [['WS2812B-B-T datasheet pdf', 'WS2812B datasheet pdf'], ['https://a.test/WS2812B.pdf', 'https://www.maker.example.test/ws2812b.pdf', 'https://a.test/ws2812b-datasheet']]);
  // A page alone is no datasheet: asked for HT7333-A on 2026-12-17 Tavily returned pages only, and the family's PDFs
  // to the family's name.
  const suffixed = await datasheetsOnTheWeb({ manufacturerPart: 'HT7333-A' }, async query => (query === 'HT7333-A datasheet pdf' ? [{ title: 'HT7333-A datasheet', url: 'https://a.test/ht7333-a-datasheet' }] : [{ title: 'HT7333', url: 'https://a.test/holtek/ht7333/datasheet.pdf' }]));
  assert.deepEqual([suffixed.queries, suffixed.hits.map(hit => hit.url)], [['HT7333-A datasheet pdf', 'HT7333 datasheet pdf'], ['https://a.test/holtek/ht7333/datasheet.pdf', 'https://a.test/ht7333-a-datasheet']]);
  // An ordering code whose last group is a package name (SOP16 is more than the short groups a code usually ends in):
  // its datasheet is found under the bare number.
  const coded = await datasheetsOnTheWeb({ manufacturerPart: 'STC8G1K08-36I-SOP16' }, async query => (query.startsWith('STC8G1K08-36I-SOP16') ? [{ title: 'STC8G1K08-36I-SOP16', url: 'https://a.test/item.szlcsc.com/758104.html' }] : [{ title: 'STC8G1K08', url: 'https://www.stcmicro.com/datasheet/STC8G1K08_Features.pdf' }]));
  assert.deepEqual([coded.queries, coded.hits.map(hit => hit.url)], [['STC8G1K08-36I-SOP16 datasheet pdf', 'STC8G1K08 datasheet pdf'], ['https://www.stcmicro.com/datasheet/STC8G1K08_Features.pdf', 'https://a.test/item.szlcsc.com/758104.html']]);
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
  assert.deepEqual(searches.map(search => [search.executable, search.script, search.input]), [['fake-lceda-pro', 'search-devices.js', { query: 'TP4056', limit: 20 }]]);
  assert.deepEqual(outcome.candidates, [{ supplierPart: 'C382319', title: 'TP4056 4.2V 锂电池充电 IC', partName: null, manufacturer: '南京拓微', manufacturerPart: 'TP4056', pinCount: null, footprint: 'SOP-8', parameters: {}, datasheet: true }]);
  assert.deepEqual([outcome.status, requests], ['learned', ['device_search_queries', 'device_choice']]);
});
