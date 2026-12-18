'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDeviceOnboarder, crossCheckPins, describesPart, onboardDevice } = require('../src/device-onboarding');
const { learnedCatalog } = require('../src/design-agent');
const { SHT30_DIS, knownEntries, listKnownDevices, verifyLandPattern } = require('../src/device-knowledge');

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

// The voltage a feedback pin is held at is read from the datasheet with the rest, for the divider on that pin to be
// checked against the rail. It is not looked up by part number anywhere in the Agent: a buck of one maker says 1.25 V
// where the original it is named after says 0.8 V.
test('the reference voltage of a feedback pin is extracted from the datasheet, with the formula the part follows', async t => {
  const world = fakeWorld();
  const plain = world.fetchImpl;
  world.fetchImpl = async (url, init = {}) => {
    const response = await plain(url, init);
    if (!String(url).endsWith('/responses')) return response;
    const body = await response.json();
    body.output_text = JSON.stringify({ ...JSON.parse(body.output_text), feedback: { pin: '5', referenceV: 0.6, byDivider: true, note: 'VOUT = 0.6 × (1 + R1/R2)' } });
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const { learnedDirectory, onboard } = workspace(t, world);
  assert.equal((await onboard({ lcsc: 'C77361' })).status, 'learned');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(learnedDirectory, 'C77361.json'), 'utf8')).knowledge.feedback, { pin: '5', referenceV: 0.6, byDivider: true, note: 'VOUT = 0.6 × (1 + R1/R2)' });
  // The extractor is told which voltage it is, and which ones it is not: enable and undervoltage thresholds sit in the same table.
  assert.match(world.modelRequests[0].body.instructions, /referenceV 是数据手册电气特性表里这个引脚被稳压到的基准电压（V，典型值），只填这个引脚的电压，不填使能、欠压锁定这类别的引脚的阈值/);
});

// A pin named GND is not always the ground of the board: on a protection chip with its own switch it takes the cell's
// negative terminal, and two charger modules of 2026-12-17 were delivered with that terminal on GND. The extractor is
// told to make such a pin a kind of its own, and the pack's negative terminal the ground.
test('a pin may be extracted as the cell negative terminal, and the extractor is told when a pin named GND is one', async t => {
  const world = fakeWorld({ pins: [...pins8.map(pin => (pin.name === 'VSS' ? { ...pin, kind: 'battery' } : pin)), { number: '9', name: 'EPAD', kind: 'ground', function: 'die pad' }] });
  const { learnedDirectory, onboard } = workspace(t, world);
  const result = await onboard({ lcsc: 'C77361' });
  assert.equal(result.status, 'learned');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(learnedDirectory, 'C77361.json'), 'utf8')).knowledge.pins.filter(pin => pin.kind === 'battery').map(pin => pin.name), ['VSS']);
  assert.match(world.modelRequests[0].body.instructions, /接电芯负极的 GND 脚记 battery（它经芯片内部的开关管才连到地，不是板子的地），对外的负极（VM、P−、PACK− 这类）才是板子的地，记 ground/);
});

// Where a datasheet came from other than the library is kept with the entry and said in the result. Such a document
// is this part's only when it says so itself: a search for one part number turns up its relatives as readily.
test('a datasheet found on the web or given by the user is recorded as where it came from, and is refused when it describes another part', async t => {
  const world = fakeWorld();
  const found = workspace(t, world);
  const result = await found.onboard({ lcsc: 'C77361', datasheet: 'https://maker.example.test/datasheet/sht30/page.html', datasheetOrigin: 'web' });
  assert.deepEqual([result.status, result.datasheet.origin, result.datasheet.url], ['learned', 'web', 'https://atta.example.test/sht30.pdf']);
  const entry = JSON.parse(fs.readFileSync(path.join(found.learnedDirectory, 'C77361.json'), 'utf8'));
  assert.deepEqual([entry.datasheet.origin, entry.datasheet.url, entry.library.datasheetUrl], ['web', 'https://atta.example.test/sht30.pdf', shtDevice.datasheet]);
  const given = workspace(t, fakeWorld());
  const uploaded = path.join(given.outputRoot, 'uploaded-by-user.pdf');
  fs.writeFileSync(uploaded, pdf);
  const handed = await given.onboard({ lcsc: 'C77361', datasheet: uploaded, datasheetOrigin: 'user' });
  assert.deepEqual([handed.status, handed.datasheet.origin, path.normalize(handed.datasheet.url)], ['learned', 'user', path.normalize(uploaded)]);
  // A page that links its PDF by a path of its own, as pages on the web do.
  const linked = fakeWorld();
  const base = linked.fetchImpl;
  linked.fetchImpl = async (url, init = {}) => (String(url) === 'https://maker.example.test/sht30/index.html'
    ? new Response('<html><a href="../files/sht30.pdf">Datasheet</a></html>', { status: 200, headers: { 'content-type': 'text/html' } })
    : base(url, init));
  const relative = await workspace(t, linked).onboard({ lcsc: 'C77361', datasheet: 'https://maker.example.test/sht30/index.html', datasheetOrigin: 'web' });
  assert.deepEqual([relative.status, relative.datasheet.url], ['learned', 'https://maker.example.test/files/sht30.pdf']);
  // A shop's page links its ISO certificate before the part's datasheet: the certificate is left alone. On
  // 2026-12-17 the Agent read one as the datasheet of a controller, and only the check on the document's own words
  // refused it, after a call to a model that was being rate-limited.
  const shop = fakeWorld();
  shop.fetchImpl = async (url, init = {}) => (String(url) === 'https://shop.example.test/item/758104.html'
    ? new Response('<html><a href="https://assets.example.test/szlcsc/iso-certificate.pdf">ISO</a><a href="https://assets.example.test/szlcsc/sht30.pdf">Datasheet</a></html>', { status: 200, headers: { 'content-type': 'text/html' } })
    : base(url, init));
  const sold = await workspace(t, shop).onboard({ lcsc: 'C77361', datasheet: 'https://shop.example.test/item/758104.html', datasheetOrigin: 'web' });
  // The certificate was never asked for.
  assert.deepEqual([sold.status, sold.datasheet.url, shop.net.filter(url => /certificate/.test(url)).length], ['learned', 'https://assets.example.test/szlcsc/sht30.pdf', 0]);
  // Another part's datasheet, offered as this one's.
  const other = fakeWorld();
  const plain = other.fetchImpl;
  other.fetchImpl = async (url, init = {}) => {
    if (!String(url).endsWith('/responses')) return plain(url, init);
    const value = { documentTitle: 'Datasheet SHT3x-DIS', manufacturerPart: 'SHT31-DIS', pins: [...pins8, { number: '9', name: 'EPAD', kind: 'ground', function: 'die pad' }], supplyV: null, peakCurrentMA: null, interfaces: [], facts: [] };
    return new Response(JSON.stringify({ id: 'resp', model: 'planner-v1', output_text: JSON.stringify(value) }), { status: 200 });
  };
  const refused = await workspace(t, other).onboard({ lcsc: 'C77361', datasheet: 'https://maker.example.test/datasheet/sht30/page.html', datasheetOrigin: 'web' });
  assert.deepEqual([refused.status, refused.reason], ['failed', '这份文档讲的是 SHT31-DIS，不是 SHT30-DIS-B2.5KS 的数据手册。']);
  // The library's own link is not second-guessed, and a part number is matched with its family and its variants.
  const trusted = workspace(t, other);
  assert.equal((await trusted.onboard({ lcsc: 'C77361' })).status, 'learned');
  const device = { manufacturerPart: 'XL6009E1', title: 'XL6009_C15831' };
  assert.deepEqual([
    describesPart({ manufacturerPart: 'XL6009', documentTitle: 'XL6009 400KHz 60V 4A Switching Current Boost' }, device),
    describesPart({ manufacturerPart: null, documentTitle: 'XL6009 Boost Converter' }, device),
    describesPart({ manufacturerPart: 'PW2163', documentTitle: 'PW2163/B SOT23-6' }, { manufacturerPart: 'PW2162', title: 'PW2162' }),
    // A library device with no part number to speak of is not judged: its title is a kind of part.
    describesPart({ manufacturerPart: 'TYPE-C-16P', documentTitle: null }, { manufacturerPart: null, title: 'CONNECTOR' }),
  ], [true, true, false, true]);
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

// A pin with several functions is named by some of them in the library's symbol and by others, or by more of them, in
// the datasheet. The third pin of an STC8G1K08 is "SDA_/P5.5" in the symbol, "SDA_2/SS/TxD_3/T0CLKO/T1/INT3/P5.5" in
// the maker's summary of the part and "P5.5/SCL_2" in its manual. On 2026-12-17 eight pin numbers lined up and three
// names were held apart, so a controller the Agent had just read from the maker's own document could not be used.
test('a pin named by more of its functions in the datasheet than in the symbol is the same pin', () => {
  const symbol = [{ pinNumber: '3', pinName: 'SDA_/P5.5' }, { pinNumber: '7', pinName: 'P3.2/SCLK/SCL' }, { pinNumber: '8', pinName: 'P3.3/MISO/SDA' }, { pinNumber: '6', pinName: 'P3.1/TxD' }];
  const summary = [{ number: '3', name: 'SDA_2/SS/TxD_3/T0CLKO/T1/INT3/P5.5' }, { number: '7', name: 'P3.2/RxD_2/INT0/SCLK/SCL' }, { number: '8', name: 'P3.3/RxD_3/INT1/MISO/SDA' }, { number: '6', name: 'P3.1/TxD' }];
  const manual = [{ number: '3', name: 'P5.5/SCL_2' }, { number: '7', name: 'P3.2/ADC10/INT0/SCLK_4/I2CSCL_4' }, { number: '8', name: 'P3.3/ADC11/INT1/MISO_4/I2CSDA_4' }, { number: '6', name: 'P3.1/ADC9/TxD' }];
  assert.deepEqual([crossCheckPins(summary, symbol).status, crossCheckPins(manual, symbol).status], ['match', 'match']);
  // Another pin is still another pin: the port pin next to it, or other functions on the same number.
  const withSixth = name => [...summary.filter(pin => pin.number !== '6'), { number: '6', name }];
  assert.equal(crossCheckPins(withSixth('P3.0/ADC8/RxD/INT4'), symbol).status, 'partial');
  assert.equal(crossCheckPins(withSixth('GPIO4/SDA'), symbol).status, 'partial');
  // A bare "IO" says nothing: every port pin has it.
  assert.equal(crossCheckPins(withSixth('P1.2/IO'), symbol).status, 'partial');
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

test('Known devices list audited entries first, then reviewed ones, then learned ones; a malformed learned file is skipped', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-learned-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'C80862.json'), JSON.stringify({ supplierPart: 'C80862', manufacturerPart: 'SHT31-DIS-B2.5kS', review: { status: 'auto' } }));
  fs.writeFileSync(path.join(directory, 'C77361.json'), JSON.stringify({ supplierPart: 'C77361', review: { status: 'auto' } }));
  // What the Agent makes at runtime of a part that ships reviewed does not stand next to the reviewed entry.
  fs.writeFileSync(path.join(directory, 'C15831.json'), JSON.stringify({ supplierPart: 'C15831', unverified: true, crossCheck: { status: 'match' }, review: { status: 'needs_review' }, knowledge: { pins: [] } }));
  fs.writeFileSync(path.join(directory, 'C123.json'), '{');
  assert.deepEqual(listKnownDevices(directory).map(device => [device.supplierPart, device.review]), [
    ['C41349510', 'audited'], ['C77361', 'audited'], ['C404027', 'audited'], ['C15831', 'reviewed'], ['C9900006107', 'reviewed'], ['C2681921', 'reviewed'], ['C80862', 'auto'],
  ]);
  const entries = knownEntries(directory);
  assert.equal(entries.filter(entry => entry.supplierPart === 'C15831').length, 1);
  assert.deepEqual([entries.map(entry => entry.supplierPart), entries.filter(entry => entry.supplierPart === 'C80862').map(entry => entry.review.status)], [['C15831', 'C9900006107', 'C2681921', 'C77361', 'C80862'], ['auto']]);
  const reviewed = learnedCatalog(entries).filter(device => ['C15831', 'C9900006107', 'C2681921'].includes(device.supplierPart));
  // XL6009 as the designer sees it: its six pins as the library symbol numbers them, 5–32 V, and no output current claimed.
  const [xl6009] = reviewed.filter(device => device.supplierPart === 'C15831');
  assert.deepEqual([xl6009.name, xl6009.unverified ?? false, xl6009.outputCurrentMA, xl6009.supplyV, xl6009.pins.map(pin => `${pin.number}:${pin.name}:${pin.kind}`)], ['XL6009E1', false, null, { min: 5, max: 32 }, ['1:GND:ground', '2:EN:input', '3:SW:output', '4:VIN:power', '5:FB:input', '6:EP:output']]);
  // PW2162 claims the 2 A its first page does, and its switch is the output pin a current is followed through the inductor from.
  const [pw2162] = reviewed.filter(device => device.supplierPart === 'C9900006107');
  assert.deepEqual([pw2162.name, pw2162.outputCurrentMA, pw2162.supplyV, pw2162.pins.map(pin => `${pin.number}:${pin.name}:${pin.kind}`)], ['PW2162', 2000, { min: 4.5, max: 16 }, ['1:BS:other', '2:GND:ground', '3:FB:input', '4:EN:input', '5:VIN:power', '6:SW:output']]);
  // The protection chip: the cell's negative terminal is a kind of its own, the pack's is the ground, and it is no power supply.
  const [xb7608] = reviewed.filter(device => device.supplierPart === 'C2681921');
  assert.deepEqual([xb7608.name, xb7608.category, xb7608.heats ?? false, xb7608.outputCurrentMA, xb7608.pins.map(pin => `${pin.number}:${pin.name}:${pin.kind}`)], ['XB7608AJ', 'other', false, null, ['1:VDD:power', '2:GND:battery', '3:GND:battery', '4:VM:ground', '5:VM:ground']]);
  // The two regulators reviewed from their datasheets say what voltage their feedback pin is held at, for the divider on it to be checked.
  assert.deepEqual(reviewed.filter(device => device.feedback).map(device => [device.name, device.feedback]), [
    ['XL6009E1', { pin: '5', referenceV: 1.25, byDivider: true }], ['PW2162', { pin: '3', referenceV: 0.6, byDivider: true }],
  ]);
  // A reference voltage is taken from a datasheet only: written from a symbol and the model's memory, it is not passed on.
  const [xl6009Entry] = structuredClone(entries);
  const fromSymbol = { ...xl6009Entry, unverified: true, knowledge: { ...xl6009Entry.knowledge, feedback: { pin: '5', referenceV: 1.25, byDivider: true } } };
  assert.equal('feedback' in learnedCatalog([fromSymbol])[0], false);
  assert.deepEqual(learnedCatalog([{ ...xl6009Entry, knowledge: { ...xl6009Entry.knowledge, feedback: { pin: '5', referenceV: 1.25, byDivider: false } } }])[0].feedback, { pin: '5', referenceV: 1.25, byDivider: false });
});

// The library lists XL6009 (C2961880, C15831) and gives no datasheet for it, while its symbol carries GND, EN, SW, VIN,
// FB and EP. On 2026-12-17 six runs of a boost module asked for it were talked into MT3608. The onboarder now takes
// the pins from the symbol and what the model knows of the part, and says that nothing was checked against a datasheet.
const xl6009 = {
  supplierPart: 'C15831', title: 'XL6009_C15831', manufacturer: null, manufacturerPart: 'XL6009', datasheet: '', libraryUuid: 'L', symbolUuid: 'S', footprintUuid: 'F',
  symbolPins: [['1', 'GND'], ['2', 'EN'], ['3', 'SW'], ['4', 'VIN'], ['5', 'FB'], ['6', 'EP']].map(([pinNumber, pinName]) => ({ pinNumber, pinName })),
  footprintPads: [['1', -195, 133.86], ['2', -195, 66.93], ['3', -195, 0], ['4', -195, -66.93], ['5', -195, -133.86], ['6', 195, 0]].map(([padNumber, x, y]) => ({ padNumber, x, y, width: 133.858, height: 43.307 })),
};
const xl6009Pins = (numbers = ['1', '2', '3', '4', '5', '6']) => [['1', 'GND', 'ground'], ['2', 'EN', 'input'], ['3', 'SW', 'output'], ['4', 'VIN', 'power'], ['5', 'FB', 'input'], ['6', 'EP', 'other']]
  .filter(([number]) => numbers.includes(number)).map(([number, name, kind]) => ({ number, name, kind, function: `${name} of XL6009` }));
/** The fake world with a model that answers the symbol schema from `written`, a list or a function of the ask count. */
function symbolWorld(written, device = xl6009) {
  const world = fakeWorld({ devices: [device] });
  let asks = 0;
  const fetchImpl = async (url, init = {}) => {
    if (!String(url).endsWith('/chat/completions') || JSON.parse(init.body).response_format.json_schema.name !== 'device_knowledge_from_symbol') return world.fetchImpl(url, init);
    asks += 1;
    world.modelRequests.push({ url: String(url), body: JSON.parse(init.body) });
    const pins = typeof written === 'function' ? written(asks) : written;
    const knowledge = { manufacturerPart: 'XL6009', category: 'power_supply', pins, supplyV: { min: 5, max: 32 }, peakCurrentMA: null, outputCurrent: null, interfaces: [], facts: [{ topic: '外围', value: 'SW 经电感和二极管到输出', source: '模型知识' }] };
    return new Response(JSON.stringify({ id: 'chatcmpl-1', model: 'planner-v1', choices: [{ message: { content: JSON.stringify(knowledge) }, finish_reason: 'stop' }] }), { status: 200 });
  };
  return { ...world, fetchImpl, asks: () => asks };
}

test('a part the library holds without a datasheet is learned from its symbol and what the model knows of it, marked unchecked', async t => {
  const world = symbolWorld(xl6009Pins());
  const { learnedDirectory, onboard } = workspace(t, world, { api: 'chat' });
  const result = await onboard({ lcsc: 'C15831', fromSymbol: true });
  assert.deepEqual([result.status, result.unverified, result.review, result.crossCheck.status, result.crossCheck.source, result.wroteToEda], ['learned', true, 'needs_review', 'match', 'library-symbol', false]);
  // No datasheet was looked for anywhere.
  assert.equal(world.net.some(url => String(url).includes('/datasheet/') || String(url).endsWith('.pdf')), false);
  const entry = JSON.parse(fs.readFileSync(path.join(learnedDirectory, 'C15831.json'), 'utf8'));
  assert.equal(entry.unverified, true);
  assert.equal(entry.datasheet, null);
  assert.equal(entry.provenance.method, 'library-symbol-model-knowledge');
  // The numbers and names are the symbol's; what each pin does is the model's.
  assert.deepEqual(entry.knowledge.pins.map(pin => `${pin.number}:${pin.name}:${pin.kind}`), ['1:GND:ground', '2:EN:input', '3:SW:output', '4:VIN:power', '5:FB:input', '6:EP:other']);
  assert.deepEqual([entry.knowledge.supplyV, entry.knowledge.facts[0].source], [{ min: 5, max: 32 }, '模型知识']);
  // The model was given the symbol's pins and told where its knowledge may stop.
  assert.deepEqual(JSON.parse(world.modelRequests[0].body.messages[1].content).librarySymbolPins, [{ number: '1', name: 'GND' }, { number: '2', name: 'EN' }, { number: '3', name: 'SW' }, { number: '4', name: 'VIN' }, { number: '5', name: 'FB' }, { number: '6', name: 'EP' }]);
  assert.match(world.modelRequests[0].body.messages[0].content, /没有把握的数值填 null，不要编造/);

  // Pins that do not line up with the symbol are asked about once more; a pin left out stays left out, and the part is refused.
  const corrected = symbolWorld(asks => xl6009Pins(asks === 1 ? ['1', '2', '3', '4', '5'] : undefined));
  const second = await workspace(t, corrected, { api: 'chat' }).onboard({ lcsc: 'C15831', fromSymbol: true });
  assert.deepEqual([second.status, second.crossCheck.retried, corrected.asks()], ['learned', true, 2]);
  assert.match(corrected.modelRequests[1].body.messages[0].content, /上一次输出没有通过确定性校验：库里有的引脚没有写：6。number 必须/);
  const stubborn = symbolWorld(() => xl6009Pins(['1', '2', '3', '4', '5']));
  const { learnedDirectory: refusedDirectory, onboard: refuse } = workspace(t, stubborn, { api: 'chat' });
  const refused = await refuse({ lcsc: 'C15831', fromSymbol: true });
  assert.deepEqual([refused.status, stubborn.asks(), fs.existsSync(path.join(refusedDirectory, 'C15831.json'))], ['failed', 2, false]);
  assert.match(refused.reason, /^写出的引脚与器件库符号对不上：库里有的引脚没有写：6。$/);

  // A symbol that names its pins by number alone gives the model nothing to work around.
  const nameless = symbolWorld(xl6009Pins(), { ...xl6009, symbolPins: xl6009.symbolPins.map(pin => ({ ...pin, pinName: pin.pinNumber })) });
  const blank = await workspace(t, nameless).onboard({ lcsc: 'C15831', fromSymbol: true });
  assert.deepEqual([blank.status, nameless.asks()], ['unsupported', 0]);

  // An entry learned from a datasheet is not pushed out by one that was not.
  const { learnedDirectory: standing, onboard: keep } = workspace(t, symbolWorld(xl6009Pins()));
  fs.mkdirSync(standing, { recursive: true });
  fs.writeFileSync(path.join(standing, 'C15831.json'), JSON.stringify({ supplierPart: 'C15831', datasheet: { url: 'https://example.test/x.pdf' }, crossCheck: { status: 'match' }, knowledge: { pins: [] }, review: { status: 'auto' } }));
  const kept = await keep({ lcsc: 'C15831', fromSymbol: true });
  assert.deepEqual([kept.status, kept.unverified ?? null, kept.review, JSON.parse(fs.readFileSync(path.join(standing, 'C15831.json'), 'utf8')).datasheet.url], ['learned', null, 'auto', 'https://example.test/x.pdf']);

  // The command line entry passes the request on.
  const passed = await onboardDevice({ sessionId: 'test-session', lcsc: 'C15831', fromSymbol: true }, { onboarder: async options => options });
  assert.deepEqual(passed, { lcsc: 'C15831', query: undefined, datasheet: undefined, datasheetOrigin: null, fromSymbol: true });
  // A datasheet given on the command line is the user's, and is recorded as that.
  assert.deepEqual(await onboardDevice({ sessionId: 'test-session', lcsc: 'C15831', datasheet: 'C:/docs/xl6009.pdf' }, { onboarder: async options => options }), { lcsc: 'C15831', query: undefined, datasheet: 'C:/docs/xl6009.pdf', datasheetOrigin: 'user', fromSymbol: false });
});
