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
function fakeWorld({ devices = [shtDevice], pins = [...pins8, { number: '9', name: 'EPAD', kind: 'ground', function: 'die pad' }], reconcile = [], pageReachable = true } = {}) {
  const cli = [];
  const net = [];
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
  const fetchImpl = async (url, init = {}) => {
    net.push(String(url));
    if (String(url).endsWith('/files')) return new Response(JSON.stringify({ id: 'file-1' }), { status: 200 });
    if (String(url).endsWith('/responses')) {
      const value = JSON.parse(init.body).text.format.name === 'device_pins_reconcile' ? { pins: reconcile }
        : { documentTitle: 'Datasheet SHT3x-DIS', manufacturerPart: 'SHT30-DIS', pins, supplyV: { min: 2.15, max: 5.5 }, peakCurrentMA: null, interfaces: ['I2C'], facts: [{ topic: '去耦', value: '100 nF', source: '§3.1' }] };
      return new Response(JSON.stringify({ id: 'resp', model: 'planner-v1', output_text: JSON.stringify(value) }), { status: 200 });
    }
    if (String(url).includes('/datasheet/')) {
      if (!pageReachable) throw new Error('fetch failed');
      return new Response('<html><iframe src="https://atta.example.test/sht30.pdf#page=1&amp;view=fitH"></iframe></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (String(url).endsWith('.pdf')) return new Response(pdf, { status: 200, headers: { 'content-type': 'application/pdf' } });
    throw new Error(`unexpected request ${url}`);
  };
  return { cli, net, invoke, fetchImpl };
}

function workspace(t, world) {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-onboarding-'));
  t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
  const onboard = createDeviceOnboarder({ sessionId: 'test-session', outputRoot, learnedDirectory: path.join(outputRoot, 'devices.local'), invoke: world.invoke, fetchImpl: world.fetchImpl, apiKey: 'k', model: 'm', baseUrl: 'https://model.example.test/v1' });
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
