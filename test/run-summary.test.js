'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeRun } = require('../src/run-summary');

// A run that looked for a device the catalog lacked says what it looked for, what the library had, and whether the
// Agent learned one, both when the board was delivered and when the design was given up.
const lookup = { need: '单节锂电池充电 IC', queries: ['TP4056'], candidates: [{ supplierPart: 'C382319', title: 'TP4056' }, { supplierPart: 'C999999', title: 'other' }], choice: null, onboarding: null, status: 'not_found', reason: '候选的效率最高 95%' };
const expectedLookups = [{ need: '单节锂电池充电 IC', status: 'not_found', queries: ['TP4056'], supplierPart: null, candidates: ['C382319 TP4056', 'C999999 other'], reason: '候选的效率最高 95%' }];

test('the run summary names the devices that were looked up and what became of them', () => {
  const delivered = summarizeRun({ status: 'manufacturing_exported', execution: { status: 'manufacturing_exported', design: { learned: [lookup] } } }, { request: 'x' });
  assert.deepEqual(delivered.deviceLookups, expectedLookups);
  const givenUp = summarizeRun({ status: 'design_failed', stage: 'circuit', errors: ['U3: 没有找到可用的“单节锂电池充电 IC”'], learned: [lookup] }, { request: 'x' });
  assert.deepEqual(givenUp.designFailure.errors, ['U3: 没有找到可用的“单节锂电池充电 IC”']);
  assert.deepEqual(givenUp.deviceLookups, expectedLookups);
  // A run that looked for nothing does not carry an empty list.
  assert.equal('deviceLookups' in summarizeRun({ status: 'manufacturing_exported', execution: { status: 'manufacturing_exported', design: { learned: [] } } }, { request: 'x' }), false);
});

// On 2026-12-11 the user put the loading fee and the stock of extended-library parts last: the requirement comes
// first. Such a passive is used when no basic one satisfies the spec, and is reported instead of being avoided.
test('the run summary names the passives that come from the extended library, and says nothing when there are none', () => {
  const of = passives => summarizeRun({ status: 'manufacturing_exported', execution: { status: 'manufacturing_exported', design: { passives } } }, { request: 'x' });
  assert.match(of([{ ref: 'C1', partClass: 'basic' }, { ref: 'C2', partClass: 'extended' }, { ref: 'R1', partClass: 'extended' }]).caveats.join('\n'), /无源器件里有 2 个来自扩展库（C2、R1）：贴片时可能有上料费，也可能缺货，投板前请核对。/);
  assert.ok(!of([{ ref: 'C1', partClass: 'basic' }]).caveats.some(line => /扩展库/.test(line)));
});

// A datasheet the library does not link is had from the user or found on the web: the summary says which, and from
// where. What has to sit next to what, and the layout taken does not, is said as well.
test('the run summary says where a datasheet was had from when the library links none, and which relations the layout let through', () => {
  const learned = outcome => ({ ...lookup, need: outcome.need, status: 'learned', reason: null, choice: { supplierPart: outcome.part }, onboarding: { status: 'learned', datasheetOrigin: outcome.origin, datasheet: { url: outcome.url, origin: outcome.origin } }, ...(outcome.web ? { web: outcome.web } : {}) });
  const summary = summarizeRun({ status: 'manufacturing_exported', execution: { status: 'manufacturing_exported', design: { learned: [
    learned({ need: 'XL6009 升压芯片', part: 'C15831', origin: 'web', url: 'https://www.maker.example.test/docs/xl6009.pdf', web: { part: 'XL6009', queries: ['XL6009 datasheet pdf'], links: ['https://www.maker.example.test/docs/xl6009.pdf'], note: null } }),
    learned({ need: 'PW2162', part: 'C9900006107', origin: 'user', url: 'C:/docs/pw2162.pdf' }),
    { ...lookup, need: 'WS2812B' },
  ], unmetProximity: ['J2 要远离 U2（接插件避开天线区）：现在只相隔 308 mil，至少要隔开 400 mil。'] } } }, { request: 'x' });
  assert.deepEqual(summary.caveats.filter(line => /网上找来|用户给出|远近关系/.test(line)), [
    '这个器件的数据手册是 Agent 从网上找来的，不是立创器件库给的，来源请核对：C15831（www.maker.example.test）。',
    '这个器件是按用户给出的数据手册学会的：C9900006107（C:/docs/pw2162.pdf）。',
    '摆放里有 1 组远近关系没有做到，布局没有因此重做：J2 要远离 U2（接插件避开天线区）：现在只相隔 308 mil，至少要隔开 400 mil。',
  ]);
  assert.deepEqual(summary.deviceLookups.map(row => [row.datasheetFrom ?? null, row.web?.links ?? null]), [['web', ['https://www.maker.example.test/docs/xl6009.pdf']], ['user', null], [null, null]]);
});

// A revision may declare a component and change its part: the netlist comparison cannot tell afterwards, so the user
// is told. On 2026-12-18 a revision that was to take one LED back replaced the output header with a socket.
test('the run summary names the components whose part a revision replaced', () => {
  const of = replaced => summarizeRun({ status: 'manufacturing_exported', execution: { status: 'manufacturing_exported', design: { changePlan: { components: { added: [], removed: ['D2'], replaced, rewired: [], unchanged: ['J2'] } } } } }, { request: { original: 'a board', revision: 'one LED' }, revision: { project: {}, request: 'a board', record: 'design-run.json' } });
  assert.deepEqual(of(['J2']).caveats.filter(line => /换了器件/.test(line)), ['这次改版换了器件：J2（位号没变，用的器件变了）。请确认这是修改要求要的。']);
  assert.deepEqual(of([]).caveats.filter(line => /换了器件/.test(line)), []);
});
