'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The two editor scripts through which the Agent reads a library part's symbol and footprint, run against a fake
// editor. A symbol can be made of several sub-parts: LM393DR-HXY (C7427369) is "LM393DR-HXY.1" (OUT1, IN1-, IN1+,
// V+, GND) and "LM393DR-HXY.2" (IN2+, IN2-, OUT2). The geometry call gives one sub-part at a time, the first when
// none is named, while a component placed from the symbol carries every sub-part's pins: a real run of an LM393
// board was given five pins to connect and met eight on the sheet.
const script = name => fs.readFileSync(path.join(__dirname, '..', 'scripts', 'eda', name), 'utf8');
const run = (name, eda, args) => Function('eda', '__CLI__', `return (async function () {\n${script(name)}\n})()`)(eda, { args });
const PIN = (pinNumber, pinName, x, y, side) => ({ pinNumber, pinName, x, y, side, length: 20 });
const PART_A = [PIN('1', 'OUT1', 40, 0, 'right'), PIN('2', 'IN1-', -40, 10, 'left'), PIN('3', 'IN1+', -40, -10, 'left'), PIN('8', 'V+', 0, 40, 'top'), PIN('4', 'GND', 0, -40, 'bottom')];
const PART_B = [PIN('5', 'IN2+', -40, -10, 'left'), PIN('6', 'IN2-', -40, 10, 'left'), PIN('7', 'OUT2', 40, 0, 'right')];
const SINGLE = [PIN('1', 'A', -40, 0, 'left'), PIN('2', 'K', 40, 0, 'right')];
const library = (symbols, { listThrows = false } = {}) => {
  const asked = [];
  return {
    asked,
    lib_Device: {
      getByLcscIds: async partNumbers => partNumbers.map(partNumber => ({
        name: `part ${partNumber}`, libraryUuid: 'lib-1', displayTitle: `part ${partNumber}`,
        otherProperty: { 'Supplier Part': partNumber, 'Manufacturer Part': `part ${partNumber}`, Symbol: `sym-${partNumber}`, Footprint: `fp-${partNumber}`, Datasheet: 'https://example.test/datasheet.pdf' },
      })),
      batchSearchDevices: async ({ queries }) => queries.map(query => ({ wd: query.wd, total: 1, devices: [{ attributes: { 'Supplier Part': 'C7427369', Symbol: 'sym-C7427369', Footprint: 'fp-C7427369' }, displayTitle: 'LM393DR-HXY', libraryUuid: 'lib-1' }] })),
    },
    lib_Symbol: {
      get: async (uuid, _libraryUuid) => { asked.push(`get ${uuid}`); if (listThrows) throw new Error('not supported'); return symbols[uuid].subPartNames ? { subPartNames: symbols[uuid].subPartNames } : undefined; },
      getGeometry: async (uuid, _libraryUuid, subPartName) => { asked.push(`geometry ${uuid} ${subPartName ?? ''}`.trim()); return { pins: (symbols[uuid].parts[subPartName] ?? (subPartName ? [] : symbols[uuid].parts.default)) ?? [] }; },
    },
    lib_Footprint: { getGeometry: async () => ({ pads: [{ padNumber: '1', x: -30, y: 0, width: 32, height: 34 }, { padNumber: '2', x: 30, y: 0, width: 32, height: 34 }] }) },
  };
};
const symbols = {
  'sym-C7427369': { subPartNames: ['LM393DR-HXY.1', 'LM393DR-HXY.2'], parts: { 'LM393DR-HXY.1': PART_A, 'LM393DR-HXY.2': PART_B, default: PART_A } },
  'sym-C94193': { parts: { default: SINGLE } },
};

test('the pins of every sub-part of a library symbol are read, as the editor reads the client, through the installed calls', async () => {
  const eda = library(symbols);
  const read = await run('read-library-geometry.js', eda, { partNumbers: ['C7427369', 'C94193'] });
  // The dual comparator comes back with all eight pins, the first sub-part's first; a one-part symbol as before.
  assert.deepEqual(read.devices[0].symbolPins.map(pin => `${pin.pinNumber}:${pin.pinName}`), ['1:OUT1', '2:IN1-', '3:IN1+', '8:V+', '4:GND', '5:IN2+', '6:IN2-', '7:OUT2']);
  assert.deepEqual(read.devices[0].symbolPins[5], { pinNumber: '5', pinName: 'IN2+', side: 'left', x: -40, y: -10, subPart: 1 });
  // Each pin says which sub-part it is on, so the Agent can tell the model that only the first one is ever placed.
  assert.deepEqual(read.devices.map(device => device.symbolPins.map(pin => pin.subPart)), [[0, 0, 0, 0, 0, 1, 1, 1], [0, 0]]);
  assert.deepEqual(read.devices[1].symbolPins.map(pin => pin.pinNumber), ['1', '2']);
  assert.deepEqual(read.devices.map(device => device.footprintPads.map(pad => pad.padNumber)), [['1', '2'], ['1', '2']]);
  assert.deepEqual(read.devices.map(device => device.warnings), [[], []]);
  assert.deepEqual(eda.asked, ['get sym-C7427369', 'geometry sym-C7427369 LM393DR-HXY.1', 'geometry sym-C7427369 LM393DR-HXY.2', 'get sym-C94193', 'geometry sym-C94193']);

  // The same through the call the onboarder uses to resolve a part, by number and through a search.
  const resolved = await run('resolve-library-device.js', library(symbols), { lcsc: 'C7427369' });
  assert.deepEqual(resolved.devices[0].symbolPins.map(pin => `${pin.pinNumber}:${pin.pinName}`), ['1:OUT1', '2:IN1-', '3:IN1+', '8:V+', '4:GND', '5:IN2+', '6:IN2-', '7:OUT2']);
  const searched = await run('resolve-library-device.js', library(symbols), { query: 'LM393' });
  assert.deepEqual(searched.search.partNumbers, ['C7427369']);
  assert.equal(searched.devices[0].symbolPins.length, 8);
});

test('a symbol whose sub-parts cannot be listed is read as one part', async () => {
  const eda = library(symbols, { listThrows: true });
  const read = await run('read-library-geometry.js', eda, { partNumbers: ['C7427369'] });
  assert.deepEqual([read.devices[0].symbolPins.map(pin => pin.pinNumber), read.devices[0].warnings], [['1', '2', '3', '8', '4'], []]);
  assert.deepEqual((await run('resolve-library-device.js', eda, { lcsc: 'C7427369' })).devices[0].symbolPins.length, 5);
  // A symbol whose geometry does not read at all is still reported, not invented.
  const empty = await run('read-library-geometry.js', library({ 'sym-C1': { parts: {} } }), { partNumbers: ['C1'] });
  assert.deepEqual([empty.devices[0].symbolPins, empty.devices[0].warnings], [null, ['symbol geometry unavailable']]);
});

// The library leaves an id out of an answer that did come: asked for together with C2937625, a pin header, C14663 was
// left out three times out of three (2026-12-18), while either alone was answered at once. A thermometer board lost
// its layout to it and then its write. What is left out is asked for on its own.
test('an id the library leaves out of an answer is asked for on its own until every part is had', async () => {
  const eda = library(symbols);
  const answer = eda.lib_Device.getByLcscIds;
  const asked = [];
  eda.lib_Device.getByLcscIds = async partNumbers => {
    asked.push(partNumbers);
    // Together with the comparator, the diode is left out; the diode asked for with anything else, or alone, is answered.
    return answer(partNumbers.includes('C7427369') ? partNumbers.filter(partNumber => partNumber !== 'C94193') : partNumbers);
  };
  const read = await run('read-library-geometry.js', eda, { partNumbers: ['C7427369', 'C94193'] });
  assert.deepEqual([read.devices.map(device => device.partNumber), asked], [['C7427369', 'C94193'], [['C7427369', 'C94193'], ['C94193']]]);
  asked.length = 0;
  eda.lib_Device.batchSearchDevices = async () => [{ wd: 'LM393', total: 2, devices: [{ attributes: { 'Supplier Part': 'C7427369' } }, { attributes: { 'Supplier Part': 'C94193' } }] }];
  const resolved = await run('resolve-library-device.js', eda, { query: 'LM393' });
  assert.deepEqual([resolved.devices.map(device => device.supplierPart), asked], [['C7427369', 'C94193'], [['C7427369', 'C94193'], ['C94193']]]);
});
