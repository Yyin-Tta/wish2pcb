'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDeviceOnboarder, crossCheckPins, onboardDevice } = require('../src/device-onboarding');
const { SHT30_DIS, listKnownDevices, verifyLandPattern } = require('../src/device-knowledge');

// Real library geometry recorded on 2026-12-09 (mil).
const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'library-geometry-2026-12-09.json'), 'utf8')).geometry.devices;
const sht30 = recorded.find(device => device.partNumber === 'C77361');
const pins8 = ['SDA', 'ADDR', 'ALERT', 'SCL', 'VDD', 'nRESET', 'R', 'VSS'].map((name, index) => ({ number: String(index + 1), name, kind: 'io', function: `${name} pin` }));
const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2000, 0x41)]);

const shtDevice = {
  supplierPart: 'C77361', title: 'SHT30-DIS-B2.5KS', manufacturer: 'Sensirion', manufacturerPart: 'SHT30-DIS-B2.5KS',
  datasheet: 'https://lcsc.example.test/datasheet/sht30/1.html', libraryUuid: 'L', symbolUuid: 'S', footprintUuid: 'F',
  symbolPins: sht30.symbolPins.map(pin => ({ pinNumber: pin.pinNumber, pinName: pin.pinName })), footprintPads: sht30.footprintPads,
};

/** A fake EDA CLI (read-only answers) and a fake network: LCSC datasheet page, PDF, provider file upload, model responses. */
function fakeWorld({ devices = [shtDevice], pins = [...pins8, { number: '9', name: 'EPAD', kind: 'ground', function: 'die pad' }], reconcile = [], pageReachable = true, blankPages = 0 } = {}) {
  const cli = [];
  const net = [];
  let blanks = blankPages; // how many times the datasheet page comes back without its PDF
  const invoke = (_executable, args) => {
    const script = args.find(arg => arg.endsWith('.js'));
    const name = script ? path.basename(script) : args.join(' ');
    cli.push(name);
    const value = name === 'resolve-library-device.js' ? { readOnly: true, lcsc: null, search: null, devices }
      : name === 'doctor' ? { connected: true, versionMatch: true }
      : name === 'mode query' ? { mode: 'ONLINE' }
      : [{ sessionId: 'test-session', status: 'alive', origin: 'user' }];
    return { status: 0, stdout: Buffer.from(JSON.stringify({ ok: true, value })) };
  };
  const modelRequests = []; // what was put to the model, whichever call style
  const fetchImpl = async (url, init = {}) => {
    net.push(String(url));
    if (String(url).endsWith('/files')) return new Response(JSON.stringify({ id: 'file-1' }), { status: 200 });
    const knowledgeFor = name => (name === 'device_pins_reconcile' ? { pins: reconcile }
      : { documentTitle: 'Datasheet SHT3x-DIS', manufacturerPart: 'SHT30-DIS', pins, supplyV: { min: 2.15, max: 5.5 }, peakCurrentMA: null, interfaces: ['I2C'], facts: [{ topic: '去耦', value: '100 nF', source: '§3.1' }] });
    if (String(url).endsWith('/responses')) {
      modelRequests.push({ url: String(url), body: JSON.parse(init.body) });
      const value = knowledgeFor(JSON.parse(init.body).text.format.name);
      return new Response(JSON.stringify({ id: 'resp', model: 'planner-v1', output_text: JSON.stringify(value) }), { status: 200 });
    }
    // A chat-completions service: the same answers in its shape.
    if (String(url).endsWith('/chat/completions')) {
      modelRequests.push({ url: String(url), body: JSON.parse(init.body) });
      const value = knowledgeFor(JSON.parse(init.body).response_format.json_schema.name);
      return new Response(JSON.stringify({ id: 'chatcmpl-1', model: 'planner-v1', choices: [{ message: { content: JSON.stringify(value) }, finish_reason: 'stop' }] }), { status: 200 });
    }
    if (String(url).includes('/datasheet/')) {
      if (!pageReachable) throw new Error('fetch failed');
      if (blanks > 0) { blanks -= 1; return new Response('<html><body>loading</body></html>', { status: 200, headers: { 'content-type': 'text/html' } }); }
      return new Response('<html><iframe src="https://atta.example.test/sht30.pdf#page=1&amp;view=fitH"></iframe></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (String(url).endsWith('.pdf')) return new Response(pdf, { status: 200, headers: { 'content-type': 'application/pdf' } });
    throw new Error(`unexpected request ${url}`);
  };
  return { cli, net, modelRequests, invoke, fetchImpl };
}

function workspace(t, world, extra = {}) {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-onboarding-'));
  t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
  const onboard = createDeviceOnboarder({ sessionId: 'test-session', outputRoot, learnedDirectory: path.join(outputRoot, 'devices.local'), invoke: world.invoke, fetchImpl: world.fetchImpl, apiKey: 'k', model: 'm', baseUrl: 'https://model.example.test/v1', datasheetPause: async () => {}, ...extra });
  return { outputRoot, learnedDirectory: path.join(outputRoot, 'devices.local'), onboard };
}

test('Agent learns a device end to end: library lookup, datasheet download, extraction, cross-check, saved entry', async t => {
  const world = fakeWorld();
  const { learnedDirectory, onboard } = workspace(t, world);
  const result = await onboard({ lcsc: 'C77361' });
  assert.equal(result.status, 'learned');
  assert.equal(result.crossCheck.status, 'match');
  assert.ok(world.cli.includes('resolve-library-device.js'));
  assert.ok(world.net.some(url => url.endsWith('/files')) && world.net.some(url => url.endsWith('/responses')));
  assert.equal(result.wroteToEda, false);
  assert.equal(fs.readFileSync(path.join(result.runDirectory, 'datasheet.pdf')).subarray(0, 5).toString(), '%PDF-');
  const entry = JSON.parse(fs.readFileSync(path.join(learnedDirectory, 'C77361.json'), 'utf8'));
  assert.equal(entry.schema, 'wish2pcb.device-knowledge');
  assert.equal(entry.review.status, 'auto');
  assert.equal(entry.datasheet.sha256, result.datasheet.sha256);
  assert.equal(entry.knowledge.pins.length, 9);
});

// The GLM service has no /responses route and no working file upload: asked on 2026-12-11, it read a datasheet PDF
// from a data URL in the message. With a chat-completions service nothing is uploaded; the datasheet travels itself.
test('a chat-completions model service is sent the datasheet itself, and nothing is uploaded', async t => {
  const world = fakeWorld();
  const { learnedDirectory, onboard } = workspace(t, world, { api: 'chat' });
  const result = await onboard({ lcsc: 'C77361' });
  assert.deepEqual([result.status, result.crossCheck.status, result.extraction.method, result.extraction.model.provider], ['learned', 'match', 'provider-file-in-message', 'model.example.test']);
  assert.equal(world.net.some(url => url.endsWith('/files')), false);
  const [extraction] = world.modelRequests;
  assert.equal(extraction.url, 'https://model.example.test/v1/chat/completions');
  const parts = extraction.body.messages[1].content;
  assert.deepEqual(parts.map(part => part.type), ['file_url', 'text']);
  assert.match(parts[0].file_url.url, /^data:application\/pdf;base64,/);
  assert.equal(extraction.body.messages[0].role, 'system');
  assert.equal(extraction.body.response_format.json_schema.name, 'device_knowledge');
  assert.equal('thinking' in extraction.body, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(learnedDirectory, 'C77361.json'), 'utf8')).knowledge.pins.length, 9);

  // The second ask about a pin the first extraction left out carries the datasheet again.
  const missing = fakeWorld({ pins: pins8, reconcile: [{ number: '9', name: 'Die Pad', kind: 'ground', function: 'center pad' }] });
  const second = await workspace(t, missing, { api: 'chat', thinking: 'disabled' }).onboard({ lcsc: 'C77361' });
  assert.deepEqual([second.status, second.crossCheck.reconciled, missing.net.some(url => url.endsWith('/files'))], ['learned', ['9'], false]);
  assert.deepEqual(missing.modelRequests.map(request => [request.url.slice(request.url.lastIndexOf('/v1')), request.body.messages[1].content[0].type, request.body.thinking]), [['/v1/chat/completions', 'file_url', { type: 'disabled' }], ['/v1/chat/completions', 'file_url', { type: 'disabled' }]]);
});

// A real extraction (2026-12-11, GLM) numbered all sixteen pins of a CD4511 "name"; the entry passed the cross-check
// through its alias rule, and the board designed on it could not be written. Two pins with one number are asked about again.
test('an extraction that gives several pins one number is asked about again, and refused when it insists', async t => {
  const nine = [...pins8, { number: '9', name: 'EPAD', kind: 'ground', function: 'die pad' }];
  const build = pinsFor => {
    const world = fakeWorld();
    let asked = 0;
    const fetchImpl = async (url, init = {}) => {
      if (!String(url).endsWith('/chat/completions')) return world.fetchImpl(url, init);
      asked += 1;
      world.modelRequests.push({ url: String(url), body: JSON.parse(init.body) });
      const knowledge = { documentTitle: 'Datasheet', manufacturerPart: 'part', pins: pinsFor(asked), supplyV: null, peakCurrentMA: null, interfaces: [], facts: [] };
      return new Response(JSON.stringify({ id: 'chatcmpl-1', model: 'planner-v1', choices: [{ message: { content: JSON.stringify(knowledge) }, finish_reason: 'stop' }] }), { status: 200 });
    };
    return { ...world, fetchImpl, asked: () => asked };
  };
  const alike = nine.map(pin => ({ ...pin, number: 'name' }));

  const corrected = build(count => (count === 1 ? alike : nine));
  const { learnedDirectory, onboard } = workspace(t, corrected, { api: 'chat' });
  const result = await onboard({ lcsc: 'C77361' });
  assert.deepEqual([result.status, result.crossCheck.status, corrected.asked()], ['learned', 'match', 2]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(learnedDirectory, 'C77361.json'), 'utf8')).knowledge.pins.map(pin => pin.number), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  // The second ask says what was wrong with the first.
  assert.match(corrected.modelRequests[1].body.messages[0].content, /上一次输出没有通过确定性校验：引脚编号重复（name）；number 必须是数据手册里每个引脚自己的编号/);

  const stubborn = build(() => alike);
  const refused = await workspace(t, stubborn, { api: 'chat' }).onboard({ lcsc: 'C77361' });
  assert.deepEqual([refused.status, stubborn.asked()], ['failed', 2]);
  assert.match(refused.reason, /^数据手册解析失败：数据手册提取出的引脚编号重复（name），Agent 不能用它做器件知识$/);
});

test('Agent asks which library device to learn when the model name is ambiguous', async t => {
  const world = fakeWorld({ devices: [
    { ...shtDevice, supplierPart: 'C80862', manufacturerPart: 'SHT31-DIS-B2.5kS' },
    { ...shtDevice, supplierPart: 'C7461836', manufacturerPart: 'SHT31-DIS-B10kS' },
  ] });
  const { onboard } = workspace(t, world);
  const result = await onboard({ query: 'SHT31-DIS' });
  assert.equal(result.status, 'needs_clarification');
  assert.deepEqual(result.missing, ['device']);
  assert.match(result.questions[0], /C80862/);
  assert.match(result.questions[0], /C7461836/);
  assert.equal((await onboard({ lcsc: 'C999999999' })).status, 'unsupported');
});

test('Agent asks for the datasheet when it cannot be fetched, and the answer outranks the command line on retry', async t => {
  const world = fakeWorld({ pageReachable: false });
  const { learnedDirectory, outputRoot, onboard } = workspace(t, world);
  const local = path.join(outputRoot, 'user-datasheet.pdf');
  fs.writeFileSync(local, pdf);
  const asked = [];
  const result = await onboardDevice({ sessionId: 'test-session', lcsc: 'C77361', datasheet: 'https://lcsc.example.test/datasheet/old.html' }, {
    onboarder: onboard,
    askClarification: async clarification => { asked.push(clarification.missing); return local; },
  });
  assert.deepEqual(asked, [['datasheet']]);
  assert.equal(result.status, 'learned');
  assert.equal(result.datasheet.url, path.resolve(local));
  assert.equal(result.clarifications[0].answer, local);
  assert.ok(fs.existsSync(path.join(learnedDirectory, 'C77361.json')));
});

test('Agent asks once about a pad missing from the first extraction instead of reporting a mismatch', async t => {
  const world = fakeWorld({ pins: pins8, reconcile: [{ number: '9', name: 'Die Pad', kind: 'ground', function: 'center pad' }] });
  const { onboard } = workspace(t, world);
  const result = await onboard({ lcsc: 'C77361' });
  assert.equal(result.status, 'learned');
  assert.deepEqual(result.crossCheck.reconciled, ['9']);
  assert.equal(result.crossCheck.datasheetPinCount, 9);
});

// The datasheet page now and then comes back without its PDF: a real run of an LED lamp was refused PT4115B89E's
// datasheet at one address and got it from the same address a few minutes later.
test('a datasheet page that comes back without its PDF is asked for again, twice at most', async t => {
  const world = fakeWorld({ blankPages: 1 });
  const { onboard } = workspace(t, world);
  const result = await onboard({ lcsc: 'C77361' });
  assert.deepEqual([result.status, world.net.filter(url => String(url).includes('/datasheet/')).length], ['learned', 2]);
  // A page that never shows its PDF is the answer, and the user is asked for the datasheet as before.
  const stubborn = fakeWorld({ blankPages: 9 });
  const givenUp = await workspace(t, stubborn).onboard({ lcsc: 'C77361' });
  assert.deepEqual([givenUp.status, givenUp.missing, stubborn.net.filter(url => String(url).includes('/datasheet/')).length], ['needs_clarification', ['datasheet'], 3]);
  assert.match(givenUp.questions[0], /页面里没有找到 PDF/);
});

test('Agent keeps the entry as needs_review when datasheet pins do not line up with the library symbol', async t => {
  const world = fakeWorld({ pins: [...pins8.slice(0, 7), { number: '8', name: 'VDD', kind: 'power', function: 'wrong name' }] });
  const { learnedDirectory, onboard } = workspace(t, world);
  const result = await onboard({ lcsc: 'C77361' });
  assert.equal(result.status, 'learned_needs_review');
  assert.equal(result.crossCheck.missingInDatasheet.join(), '9');
  assert.equal(result.crossCheck.nameMismatches[0].number, '8');
  assert.equal(JSON.parse(fs.readFileSync(path.join(learnedDirectory, 'C77361.json'), 'utf8')).review.status, 'needs_review');
});

test('A datasheet entry for the die pad is an alias of the pad number the footprint repeats', () => {
  const esp32 = recorded.find(device => device.partNumber === 'C41349510');
  const pins = [...esp32.symbolPins.map(pin => ({ number: pin.pinNumber, name: pin.pinName })), { number: 'EPAD', name: 'EPAD' }];
  const check = crossCheckPins(pins, esp32.symbolPins, esp32.footprintPads);
  assert.equal(check.status, 'match');
  assert.deepEqual(check.aliases, [{ datasheet: 'EPAD', library: '49' }]);
  assert.equal(crossCheckPins(pins, esp32.symbolPins).status, 'mismatch'); // without the footprint the alias is not assumed
});

// MP4560 is the main part of the first wish from the open-source set that named one. Its nine datasheet pins
// lined up with the library symbol, except that the symbol calls the exposed pad "9". That was counted as a
// name mismatch, so a common part could not be learned and the Agent asked the user to replace it.
test('A symbol pin named only by its number is not a name mismatch: the datasheet name stands for it', () => {
  const pins = [...Array.from({ length: 8 }, (_, index) => ({ number: String(index + 1), name: `PIN${index + 1}`, kind: 'io', function: '' })), { number: '9', name: 'EXPOSED PAD', kind: 'ground', function: 'die pad' }];
  const symbol = [...Array.from({ length: 8 }, (_, index) => ({ pinNumber: String(index + 1), pinName: `PIN${index + 1}` })), { pinNumber: '9', pinName: '9' }];
  const check = crossCheckPins(pins, symbol);
  assert.deepEqual([check.status, check.unnamedInLibrary, check.nameMismatches], ['match', ['9'], []]);
  // Where the symbol does give a name, a different name is still a mismatch.
  assert.equal(crossCheckPins(pins, symbol.map(pin => (pin.pinNumber === '9' ? { ...pin, pinName: 'NC' } : pin))).status, 'partial');
});

// The Type-C receptacle the Agent had already learned was learned a second time, to add the category it lacked.
// The datasheet lists the positions a 16-pin symbol does not have, as connected to nothing; the fuller extraction
// was refused and the part dropped out of what the Agent knows.
test('A datasheet pin that is connected to nothing need not be on the symbol, and is left out of what is learned', async t => {
  const pins = [{ number: 'A1', name: 'GND', kind: 'ground', function: '' }, { number: 'A2', name: 'NC', kind: 'nc', function: '' }, { number: 'B12', name: 'N.C.', kind: 'other', function: '' }];
  const symbol = [{ pinNumber: 'A1', pinName: 'GND' }];
  const fuller = crossCheckPins(pins, symbol);
  assert.deepEqual([fuller.status, fuller.missingInLibrary, fuller.unconnectedOnlyInDatasheet], ['match', [], ['A2', 'B12']]);
  // A pin that carries something is still missing from the symbol.
  assert.deepEqual(crossCheckPins([{ number: 'A2', name: 'SBU3', kind: 'io', function: '' }], symbol).missingInLibrary, ['A2']);

  const world = fakeWorld({ pins: [...pins8, { number: '9', name: 'EPAD', kind: 'ground', function: 'die pad' }, { number: '10', name: 'NC', kind: 'nc', function: '' }] });
  const { learnedDirectory, onboard } = workspace(t, world);
  const result = await onboard({ lcsc: 'C77361' });
  assert.deepEqual([result.status, result.crossCheck.status, result.crossCheck.unconnectedOnlyInDatasheet], ['learned', 'match', ['10']]);
  // The record keeps what the model extracted; the entry holds what the symbol has.
  assert.equal(result.extraction.knowledge.pins.length, 10);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(learnedDirectory, 'C77361.json'), 'utf8')).knowledge.pins.map(pin => pin.number), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
});

// Extraction is not the same twice. The second time the Type-C receptacle was learned, the pins did not line up
// with the symbol, and writing that over the first entry took the part out of what the Agent knows.
test('A second extraction that does not line up with the symbol leaves the entry that does in place', async t => {
  const { outputRoot, learnedDirectory, onboard } = workspace(t, fakeWorld());
  assert.equal((await onboard({ lcsc: 'C77361' })).status, 'learned');
  const before = fs.readFileSync(path.join(learnedDirectory, 'C77361.json'), 'utf8');
  const worse = fakeWorld({ pins: [...pins8.slice(0, 7), { number: '8', name: 'VDD', kind: 'power', function: 'wrong name' }] });
  const again = await createDeviceOnboarder({ sessionId: 'test-session', outputRoot, learnedDirectory, invoke: worse.invoke, fetchImpl: worse.fetchImpl, apiKey: 'k', model: 'm', baseUrl: 'https://model.example.test/v1' })({ lcsc: 'C77361' });
  // The part stays usable, the record says the second extraction failed and the first entry was kept, and the file is untouched.
  assert.deepEqual([again.status, again.crossCheck.status], ['learned', 'mismatch']);
  assert.ok(again.entryPath.endsWith('devices.local/C77361.json'), again.entryPath);
  assert.match(again.kept, /已有的条目是对得上的，原样保留/);
  assert.equal(fs.readFileSync(path.join(learnedDirectory, 'C77361.json'), 'utf8'), before);
  // With no entry that lines up, a bad extraction is still stored for review, as before.
  const fresh = workspace(t, fakeWorld({ pins: [...pins8.slice(0, 7), { number: '8', name: 'VDD', kind: 'power', function: 'wrong name' }] }));
  const reviewed = await fresh.onboard({ lcsc: 'C77361' });
  assert.deepEqual([reviewed.status, reviewed.kept ?? null], ['learned_needs_review', null]);
});

test('Footprint rule: the SHT30 library footprint covers the datasheet land pattern; a shortened pad does not', () => {
  assert.equal(verifyLandPattern(SHT30_DIS.landPattern, sht30.footprintPads).status, 'covered');
  const shortened = sht30.footprintPads.map(pad => (String(pad.padNumber) === '1' ? { ...pad, height: pad.height * 0.4 } : pad));
  const result = verifyLandPattern(SHT30_DIS.landPattern, shortened);
  assert.equal(result.status, 'mismatch');
  assert.ok(result.failed.some(check => /intrude/.test(check.name)));
});

test('Known devices list audited entries first, then learned ones; a malformed learned file is skipped', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-learned-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'C80862.json'), JSON.stringify({ supplierPart: 'C80862', manufacturerPart: 'SHT31-DIS-B2.5kS', review: { status: 'auto' } }));
  fs.writeFileSync(path.join(directory, 'C77361.json'), JSON.stringify({ supplierPart: 'C77361', review: { status: 'auto' } }));
  fs.writeFileSync(path.join(directory, 'C123.json'), '{');
  assert.deepEqual(listKnownDevices(directory).map(device => [device.supplierPart, device.review]), [
    ['C41349510', 'audited'], ['C77361', 'audited'], ['C404027', 'audited'], ['C80862', 'auto'],
  ]);
});
