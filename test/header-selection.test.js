'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { HEADER_INSTEAD, HEADER_SERIES, headerAdvice, headerEntry, headerSpec, plainHeaderNeed, selectHeaders, selectHeadersFromLibrary } = require('../src/header-selection');

// Nothing here talks to the library: the parts below are shaped as the library returns them, with the attributes the
// selector reads. The names are the ones the real library answered with on 2026-12-18.
const header = (supplierPart, manufacturerPart, pins, extra = {}) => {
  const numbers = Array.from({ length: pins }, (_value, index) => String(index + 1));
  return {
    supplierPart, name: manufacturerPart, manufacturerPart, manufacturer: 'XKB',
    symbolPins: numbers.map(pinNumber => ({ pinNumber })), footprintPads: numbers.map(padNumber => ({ padNumber })),
    attributes: { Pitch: '2.54mm', 'Number of Rows': '单排', 'Number of Pins': `${pins}P`, 'Mounting Type': '直插', 'Current Rating': '3A', 'Pin Structure': `1x${pins}P`, 'JLCPCB Part Class': 'Extended Part', ...extra },
  };
};

// A pin header written to its size is chosen from the library the way a resistor is. Asked for it as a need, the
// model's search terms turned up the user-contributed entries the library lists first, and no 6-pin header could be
// had in the open-source batches of 2026-12-17: two wishes got other headers and five exported boards stood five or
// six 2-pin sockets in for one.
test('a pin header is written to its size, and anything that is not a plain 2.54 mm single-row header is refused', () => {
  const errors = [];
  const wanted = { kind: 'pin_header', pins: 6, pitch: 2.54 };
  assert.deepEqual([
    headerSpec({ value: '1x6P', package: '2.54mm' }, 'J1', errors), headerSpec({ value: '8P' }, 'J2', errors), headerSpec({ value: '6针' }, 'J3', errors),
    headerSpec({ value: '1*4P', package: '2.54' }, 'J4', errors), headerSpec({ value: '40 Pin' }, 'J5', errors),
  ], [{ ...wanted, pins: 6 }, { ...wanted, pins: 8 }, wanted, { ...wanted, pins: 4 }, { ...wanted, pins: 40 }]);
  assert.deepEqual(errors, []);
  assert.deepEqual([HEADER_SERIES(1), HEADER_SERIES(6), HEADER_SERIES(40)], ['PZ254V-11-01P', 'PZ254V-11-06P', 'PZ254V-11-40P']);
  const refused = [];
  for (const part of [{ value: '' }, { value: '2.54mm 排针' }, { value: '2x10P' }, { value: '0P' }, { value: '41P' }, { value: '6P', package: '5.08mm' }, { value: '6P', package: 'XH' }]) assert.equal(headerSpec(part, 'J9', refused), null);
  assert.deepEqual(refused, [
    'J9: 无法识别的排针规格 （空）；请写成 1x6P、8P 这样的形式（针数 1 到 40）。',
    'J9: 无法识别的排针规格 2.54mm 排针；请写成 1x6P、8P 这样的形式（针数 1 到 40）。',
    'J9: Agent 只按规格选单排排针（如 1x6P）；双排排针请写成 need，说明针数和间距，Agent 会到器件库里找。',
    'J9: 排针的针数要在 1 到 40 之间，现在是 0；针数更多时用两个排针，或写成 need。',
    'J9: 排针的针数要在 1 到 40 之间，现在是 41；针数更多时用两个排针，或写成 need。',
    'J9: Agent 只按规格选 2.54 mm 间距的排针，package 请填 2.54mm 或留空；别的间距请写成 need。',
    'J9: Agent 只按规格选 2.54 mm 间距的排针，package 请填 2.54mm 或留空；别的间距请写成 need。',
  ]);
  // A need that describes a plain header is better written to its size; one for anything else is a need still.
  assert.deepEqual([
    plainHeaderNeed('2.54mm 间距 6 针直插排针（pin header 1x6P）'), plainHeaderNeed('2.54 mm 单排排针 8P'), plainHeaderNeed('2.54 mm 排母 1x6P 直插'),
    plainHeaderNeed('双排排针 2x10P 2.54mm'), plainHeaderNeed('XH2.54 4P 插座'), plainHeaderNeed('5.08mm 接线端子 2P'), plainHeaderNeed('MP4560 降压稳压器'),
  ], [true, true, false, false, false, false, false]);
  assert.match(HEADER_INSTEAD('J1'), /^J1: 2\.54 mm 的单排直插排针请按规格写：kind 填 pin_header、value 填 1x6P 这样的规格、package 填 2\.54mm.*不要写成 need。$/);
});

test('a pin header is chosen from what the library returned: the plain part of its series, then a basic one, and nothing that is not the size asked for', () => {
  const plain = header('C492405', 'PZ254V-11-06P', 6);
  const coloured = header('C1', 'PZ254V-11-06P-RD', 6);
  const basicVariant = header('C2', 'PZ254V-11-06P-A40', 6, { 'JLCPCB Part Class': 'Basic Part' });
  const wrong = [
    header('C3', 'PZ254V-11-08P', 8),
    header('C4', 'PZ254V-11-06P', 6, { Pitch: '2.0mm' }),
    header('C5', 'PZ254V-11-06P', 6, { 'Number of Rows': '双排' }),
    header('C6', 'PZ254V-11-06P', 6, { 'Mounting Type': '弯插' }),
    { ...header('C7', 'PZ254V-11-06P', 6), manufacturer: null },
    header('C8', 'PZ254V-11-06P', 8, { 'Number of Pins': '6P' }),
  ];
  const [one, two] = selectHeaders([{ ref: 'J1', pins: 6, pitch: 2.54 }, { ref: 'J2', pins: 6, pitch: 2.54 }], [{ ref: 'J1', candidates: [...wrong, coloured, plain] }, { ref: 'J2', candidates: [coloured, basicVariant] }]);
  assert.deepEqual([one.status, one.supplierPart, one.name, one.partClass, one.currentRating, one.pinStructure], ['selected', 'C492405', 'PZ254V-11-06P', 'extended', '3A', '1x6P']);
  assert.deepEqual(one.considered.filter(item => item.reasons.length).map(item => item.supplierPart), ['C3', 'C4', 'C5', 'C6', 'C7', 'C8']);
  const why = supplierPart => one.considered.find(item => item.supplierPart === supplierPart).reasons;
  // The library says six of a part whose symbol has eight: the symbol is believed.
  assert.deepEqual([why('C4'), why('C5'), why('C8')], [['间距 2.0mm 不是 2.54 mm'], ['不是单排（双排）'], ['符号引脚或封装焊盘不是 1 到 6 的编号']]);
  // Without the plain part, a basic one goes before a variant from the extended library.
  assert.deepEqual([two.supplierPart, two.partClass], ['C2', 'basic']);
  const [none] = selectHeaders([{ ref: 'J1', pins: 21, pitch: 2.54 }], [{ ref: 'J1', candidates: [] }]);
  assert.deepEqual([none.status, none.supplierPart, none.name], ['no_match', null, null]);
  assert.match(headerAdvice({ pins: 21, pitch: 2.54 }), /^器件库里没有找到 2\.54 mm 单排直插排针 1×21P（基础库和扩展库都找了）。这个系列在库里实测有 1 到 20 针和 22、24、25、26、30、40 针，请换成其中的一种/);
});

test('what the Agent knows about a pin header it chose: a connector with numbered pins, named so that a requirement asking for 排针 knows it', () => {
  const entry = headerEntry({ pins: 6, supplierPart: 'C492405', name: 'PZ254V-11-06P', currentRating: '3A', pinStructure: '1x6P' });
  assert.deepEqual([entry.supplierPart, entry.name, entry.category, entry.supplyV, entry.facts, entry.outputCurrentMA, entry.outputCurrentTopic, entry.bySpec], ['C492405', 'PZ254V-11-06P', 'connector', null, [{ topic: '额定电流', value: '3A' }], null, null, true]);
  assert.deepEqual(entry.pins, Array.from({ length: 6 }, (_value, index) => ({ number: String(index + 1), name: String(index + 1), kind: 'io' })));
  assert.equal(entry.description, '2.54 mm 单排直插排针 1×6P（1x6P；按规格从器件库选的，引脚只有编号）');
  // A part the library says no current for claims none.
  assert.deepEqual(headerEntry({ pins: 2, supplierPart: 'C492401', name: 'PZ254V-11-02P' }).facts, []);
});

test('the library is asked by the name the series spells for each size, and a size that came back with nothing is asked for on its own', () => {
  const calls = [];
  const library = { 'PZ254V-11-06P': header('C492405', 'PZ254V-11-06P', 6), 'PZ254V-11-08P': header('C492407', 'PZ254V-11-08P', 8) };
  // Asked several names at once, the library answers the first and drops the rest; asked alone, the second answers and
  // the third never does.
  const invoke = (_executable, args) => {
    const input = JSON.parse(args[args.indexOf('--args') + 1]);
    calls.push(input.parts.map(part => part.candidates[0]));
    const answered = input.parts.length > 1 ? input.parts.slice(0, 1) : input.parts;
    const parts = input.parts.map(part => ({ ref: part.ref, candidates: answered.includes(part) ? (part.candidates ?? []).filter(term => library[term]).map(term => library[term]) : [] }));
    return { status: 0, stdout: Buffer.from(JSON.stringify({ ok: true, value: { readOnly: true, parts }, logs: [], durationMs: 1 })) };
  };
  const specs = [{ ref: 'J1', pins: 6, pitch: 2.54 }, { ref: 'J2', pins: 8, pitch: 2.54 }, { ref: 'J3', pins: 21, pitch: 2.54 }];
  const selection = selectHeadersFromLibrary(specs, { sessionId: 'session-1', executable: 'fake-lceda-pro', invoke });
  assert.deepEqual(calls, [['PZ254V-11-06P', 'PZ254V-11-08P', 'PZ254V-11-21P'], ['PZ254V-11-08P'], ['PZ254V-11-21P']]);
  assert.deepEqual(selection.parts.map(part => [part.ref, part.status, part.supplierPart]), [['J1', 'selected', 'C492405'], ['J2', 'selected', 'C492407'], ['J3', 'no_match', null]]);
  assert.equal(selection.status, 'no_match');
  // A size the library answered with a part that is not the one asked for is not asked again: it was looked at.
  calls.length = 0;
  const narrowed = selectHeadersFromLibrary([{ ref: 'J1', pins: 8, pitch: 2.54 }], { sessionId: 'session-1', executable: 'fake-lceda-pro', invoke: (_executable, args) => {
    const input = JSON.parse(args[args.indexOf('--args') + 1]);
    calls.push(input.parts[0].candidates[0]);
    const value = { readOnly: true, parts: [{ ref: 'J1', candidates: [library['PZ254V-11-06P']] }] };
    return { status: 0, stdout: Buffer.from(JSON.stringify({ ok: true, value, logs: [], durationMs: 1 })) };
  } }).parts[0];
  assert.deepEqual([narrowed.status, calls], ['no_match', ['PZ254V-11-08P']]);
  assert.deepEqual(selectHeadersFromLibrary([], { sessionId: 'session-1' }), { status: 'selected', parts: [] });
});
