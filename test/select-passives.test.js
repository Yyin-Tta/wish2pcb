'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// The library answers only about a dozen search terms per call and drops the rest without saying so. A board with
// fifteen passives asks more names than that at once, and the parts whose names were dropped then looked absent,
// which sent the model off to change values that were there all along.
test('passive names are put to the library ten at a time, so a board with many passives loses no candidate', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'eda', 'select-passives.js'), 'utf8');
  const parts = Array.from({ length: 14 }, (_, index) => ({ ref: `C${index + 1}`, candidates: [`${index + 1}A`, `${index + 1}B`, `${index + 1}C`] }));
  const batches = [];
  const pauses = [];
  const numbers = new Map(parts.flatMap(part => part.candidates).map((name, index) => [name, `C${1000 + index}`]));
  const eda = {
    lib_Device: {
      batchSearchDevices: async ({ queries }) => {
        batches.push(queries.map(query => query.wd));
        // What the library does: the first ten terms of a call are answered, the rest are dropped.
        return queries.slice(0, 10).map(query => ({ devices: [{ attributes: { 'Manufacturer Part': query.wd, 'Supplier Part': numbers.get(query.wd), Footprint: 'F', Symbol: 'S' } }] }));
      },
      getByLcscIds: async ids => ids.map(id => ({ name: `name-${id}`, libraryUuid: 'L', otherProperty: { 'Supplier Part': id, 'Manufacturer Part': [...numbers].find(([, number]) => number === id)[0], Symbol: 'S', Footprint: 'F' } })),
    },
    lib_Symbol: { getGeometry: async () => ({ pins: [] }) },
    lib_Footprint: { getGeometry: async () => ({ pads: [] }) },
    sys_Timer: { setTimeoutTimer: (name, ms, resolve) => { pauses.push(ms); resolve(); } },
  };
  const run = Function('eda', '__CLI__', `return (async function () {\n${source}\n})()`);
  const value = await run(eda, { args: { parts } });
  assert.deepEqual(batches.map(batch => batch.length), [10, 10, 10, 10, 2]);
  assert.deepEqual(batches[1].slice(0, 4), ['4B', '4C', '5A', '5B']); // the eleventh name on, in the order they were asked
  assert.deepEqual(pauses, [2500, 2500, 2500, 2500]);
  assert.equal(value.parts.filter(part => part.candidates.length === 3).length, 14);

  // Few names than that: one call, no pause.
  batches.length = 0;
  pauses.length = 0;
  await run(eda, { args: { parts: parts.slice(0, 3) } });
  assert.deepEqual([batches.length, pauses.length], [1, 0]);
});

// A real run got no candidate for any of its thirteen passives, ten kΩ and hundred nF included: the library answered
// nothing at all for that call. The model lost a round to values that were there. Such a call is asked again.
test('a library call that answers nothing is asked again, up to twice, and then stands as found', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'eda', 'select-passives.js'), 'utf8');
  const parts = Array.from({ length: 12 }, (_, index) => ({ ref: `R${index + 1}`, candidates: [`${index + 1}A`] }));
  const numbers = new Map(parts.map((part, index) => [part.candidates[0], `C${2000 + index}`]));
  const calls = []; // every first call comes back empty, every second one is answered
  const pauses = [];
  const eda = {
    lib_Device: {
      batchSearchDevices: async ({ queries }) => {
        calls.push(queries.map(query => query.wd));
        return calls.length % 2 === 1 ? [] : queries.map(query => ({ devices: [{ attributes: { 'Manufacturer Part': query.wd, 'Supplier Part': numbers.get(query.wd) } }] }));
      },
      getByLcscIds: async ids => ids.map(id => ({ name: `name-${id}`, libraryUuid: 'L', otherProperty: { 'Supplier Part': id, 'Manufacturer Part': [...numbers].find(([, number]) => number === id)[0] } })),
    },
    lib_Symbol: { getGeometry: async () => ({ pins: [] }) },
    lib_Footprint: { getGeometry: async () => ({ pads: [] }) },
    sys_Timer: { setTimeoutTimer: (_name, ms, resolve) => { pauses.push(ms); resolve(); } },
  };
  const run = Function('eda', '__CLI__', `return (async function () {\n${source}\n})()`);
  const value = await run(eda, { args: { parts } });
  // The first ten names: asked, empty, asked again and answered. The last two: the same.
  assert.deepEqual(calls.map(batch => batch.length), [10, 10, 2, 2]);
  assert.deepEqual(pauses, [2500, 2500, 2500]);
  assert.equal(value.parts.filter(part => part.candidates.length === 1).length, 12);

  // A library that stays silent is asked three times and then taken at its word: no waiting forever.
  const stubborn = [];
  const quiet = { ...eda, lib_Device: { ...eda.lib_Device, batchSearchDevices: async ({ queries }) => { stubborn.push(queries.length); return []; } }, sys_Timer: { setTimeoutTimer: (_name, _ms, resolve) => resolve() } };
  const empty = await run(quiet, { args: { parts: parts.slice(0, 4) } });
  assert.deepEqual([stubborn, empty.parts.map(part => part.candidates.length)], [[4, 4, 4], [0, 0, 0, 0]]);
});

// On 2026-12-11 the user let extended-library parts be used: a capacitor the series known to the Agent cannot cover
// (a higher voltage, another package) is searched for by keyword, and what comes back is checked attribute by
// attribute like a named part. A part may carry searches, candidate names, or both.
test('a part with keyword searches gets whatever the library returns for them, besides what its candidate names match', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'eda', 'select-passives.js'), 'utf8');
  const parts = [{ ref: 'C1', candidates: ['NAME-A'], queries: ['4.7uF 100V 0805', '4.7uF 200V 0805'] }, { ref: 'C2', candidates: [], queries: ['10uF 1206'] }, { ref: 'R3', candidates: ['NAME-B'] }];
  const batches = [];
  const found = {
    'NAME-A': [['NAME-A', 'C1']],
    '4.7UF 100V 0805': [['GRM21BR72A475KA35L', 'C2'], ['USER-UPLOAD', 'C3']],
    '4.7UF 200V 0805': [],
    '10UF 1206': [['CL31A106KAHNNNE', 'C4']],
    'NAME-B': [['NAME-B', 'C5']],
  };
  const asked = [];
  const mpnOf = Object.fromEntries(Object.values(found).flat().map(([manufacturerPart, supplierPart]) => [supplierPart, manufacturerPart]));
  const eda = {
    lib_Device: {
      batchSearchDevices: async ({ queries }) => {
        batches.push(queries.map(query => query.wd));
        return queries.map(query => ({ wd: query.wd, devices: (found[query.wd] ?? []).map(([manufacturerPart, supplierPart]) => ({ attributes: { 'Manufacturer Part': manufacturerPart, 'Supplier Part': supplierPart } })) }));
      },
      getByLcscIds: async ids => { asked.push(ids); return ids.map(id => ({ name: `name-${id}`, libraryUuid: 'L', otherProperty: { 'Supplier Part': id, 'Manufacturer Part': mpnOf[id] } })); },
    },
    lib_Symbol: { getGeometry: async () => ({ pins: [] }) },
    lib_Footprint: { getGeometry: async () => ({ pads: [] }) },
    sys_Timer: { setTimeoutTimer: (_name, _ms, resolve) => resolve() },
  };
  const run = Function('eda', '__CLI__', `return (async function () {\n${source}\n})()`);
  const value = await run(eda, { args: { parts } });
  // One call holds the ten or fewer terms there are, candidate names first and searches after them.
  assert.deepEqual(batches, [['NAME-A', 'NAME-B', '4.7UF 100V 0805', '4.7UF 200V 0805', '10UF 1206']]);
  assert.deepEqual([...asked[0]].sort(), ['C1', 'C2', 'C3', 'C4', 'C5']);
  // C1 is matched by name and by search; C2 only by search; R3 only by name.
  assert.deepEqual(value.parts.map(part => [part.ref, part.candidates.map(candidate => candidate.supplierPart).sort()]), [['C1', ['C1', 'C2', 'C3']], ['C2', ['C4']], ['R3', ['C5']]]);
});
