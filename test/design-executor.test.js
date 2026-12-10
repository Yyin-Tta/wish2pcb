'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDesignExecutor } = require('../src/design-executor');

// The executor drives eleven editor scripts through lceda-pro. These tests replace lceda-pro with a fake that
// answers each script the way its action contract requires, so they pin the order of the pipeline and the
// run's terminal state without an EDA. They say nothing about the real editor's behaviour.
const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'library-geometry-2026-12-09.json'), 'utf8')).geometry.devices;
const footprints = Object.fromEntries([recorded.find(device => device.partNumber === 'C77361'),
  { partNumber: 'C25804', footprintPads: [{ padNumber: '1', x: -30, y: 0, width: 32, height: 34 }, { padNumber: '2', x: 30, y: 0, width: 32, height: 34 }] }]
  .map(device => [device.partNumber, device.footprintPads]));

const pin = (symbolPin, net) => ({ symbolPin, netlistPins: [symbolPin], ...(net === null ? { type: 'no_connect' } : { type: 'net', net }) });
const pullUp = () => ({
  schema: 'wish2pcb.design-ir', version: 1, designId: 'test', templateId: 'test',
  blocks: [{ id: 'sensor', type: 'i2c_sensor', componentRefs: ['U1', 'R1'], ports: {} }],
  rails: [{ name: '3V3', kind: 'power', nominalVoltageV: 3.3 }],
  nets: [{ name: '3V3', kind: 'power' }, { name: 'GND', kind: 'ground' }, { name: 'SDA', kind: 'signal' }],
  components: [
    { ref: 'U1', supplierPart: 'C77361', placement: { x: 100, y: 100 }, connections: [pin('1', 'SDA'), pin('2', 'GND'), pin('3', null), pin('5', '3V3'), pin('8', 'GND'), pin('9', 'GND')] },
    { ref: 'R1', supplierPart: 'C25804', placement: { x: 400, y: 100 }, connections: [pin('1', '3V3'), pin('2', 'SDA')] },
  ],
  pcb: {
    units: 'mil', outline: { left: 0, right: 2000, bottom: 0, top: 2000 },
    placements: { U1: { x: 600, y: 600, rotation: 0 }, R1: { x: 1200, y: 1200, rotation: 0 } },
    routeNets: ['3V3', 'GND', 'SDA'], keepouts: [],
  },
});

const exportFile = name => ({ name, type: 'application/octet-stream', base64: Buffer.from(`${name}\n`).toString('base64') });

/** A stand-in for lceda-pro: records every call and answers from the script or command named in it. */
function fakeEda(sessionId, { failingSchematicPins = 0 } = {}) {
  const calls = [];
  const identity = { projectId: 'p1', pcbUuid: 'pcb1', boardName: 'BOARD' };
  const answer = args => {
    if (args[0] === 'doctor') return { connected: true, versionMatch: true, bridgeVersion: '4.1.126.test', endpoint: 'test' };
    if (args[0] === 'mode') return { mode: 'ONLINE' };
    if (args[0] === 'session') return [{ sessionId, status: 'alive', origin: 'user' }];
    const script = path.basename(args[args.indexOf('--code-file') + 1]);
    const input = args.includes('--args') ? JSON.parse(args[args.indexOf('--args') + 1]) : {};
    switch (script) {
      case 'read-library-geometry.js': return { readOnly: true, devices: input.partNumbers.map(partNumber => ({ partNumber, footprintPads: footprints[partNumber] })) };
      case 'bootstrap-scratch-schematic.js': return { projectUuid: 'p1', schematicUuid: 's1', schematicName: 'SCH', page: { name: 'PAGE', uuid: 'pg1' }, friendlyName: 'wish2pcb test' };
      case 'populate-schematic.js': return { projectId: 'p1', persisted: true, placed: Object.fromEntries(input.design.map(item => [item.ref, `id-${item.ref}`])), standardizations: [] };
      case 'verify-schematic.js': {
        const pins = Object.values(input.expectedNetlist).flatMap(nets => Object.keys(nets));
        return { projectId: 'p1', schematicUuid: 's1', componentSetCheck: { ok: true }, connectionChecks: { total: pins.length, passed: pins.length - failingSchematicPins, failed: failingSchematicPins }, failures: failingSchematicPins ? [{ ref: 'R1', pin: '2' }] : [], drc: { count: 0 }, saved: true, persisted: { ok: true } };
      }
      case 'create-pcb.js': return { projectId: 'p1', schematicUuid: 's1', ...identity, imported: true, componentCount: input.expectedRefs.length, componentRefs: [...input.expectedRefs].sort(), saved: true };
      case 'place-pcb-components.js': return { ...identity, saved: true, after: input.placements, placements: input.placements, drc: { state: 'passed', totalCount: 0, groups: [] } };
      case 'create-pcb-outline.js': return { ...identity, outline: { bounds: input.bounds, layerId: 11, layerName: 'Board Outline Layer', units: 'mil' }, keepouts: [], limitations: [], saved: true };
      case 'route-pcb.js': return { ...identity, routingCompleted: true, terminalState: 'finished', pcbVerified: true, saved: true, keepoutViolations: [], postDrc: { state: 'passed', totalCount: 0, groups: [] }, requestedNets: input.nets };
      case 'export-manufacturing.js': return { ...identity, drc: { state: 'passed', totalCount: 0 }, files: { gerber: exportFile('wish2pcb-provisional-gerber.zip'), bom: exportFile('wish2pcb-provisional-bom.csv'), pickAndPlace: exportFile('wish2pcb-provisional-pick-and-place.csv') } };
      default: throw new Error(`the executor ran an unexpected script: ${script}`);
    }
  };
  return { calls, invoke: (executable, args) => { calls.push(args); return { status: 0, stdout: Buffer.from(JSON.stringify({ ok: true, value: answer(args), logs: [], durationMs: 1 })) }; } };
}

const editorScripts = calls => calls.filter(args => args.includes('--code-file')).map(args => path.basename(args[args.indexOf('--code-file') + 1]));
function runWith(fake) {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-run-'));
  return createDesignExecutor({ sessionId: 'session-1', invoke: fake.invoke, outputRoot })(pullUp(), { designPlan: pullUp(), requestText: 'test' })
    .then(result => ({ result, outputRoot }));
}

test('one design IR runs the whole pipeline in order and ends as manufacturing_exported', async () => {
  const fake = fakeEda('session-1');
  const { result, outputRoot } = await runWith(fake);
  try {
    assert.equal(result.status, 'manufacturing_exported');
    assert.equal(result.writeAttempted, true);
    assert.equal(result.wroteToEda, true);
    assert.deepEqual(editorScripts(fake.calls), [
      'read-library-geometry.js', 'bootstrap-scratch-schematic.js', 'populate-schematic.js', 'verify-schematic.js', 'create-pcb.js',
      'place-pcb-components.js', 'create-pcb-outline.js', 'route-pcb.js', 'export-manufacturing.js',
    ]);
    assert.deepEqual(Object.keys(result.manufacturing.files).sort(), ['bom', 'gerber', 'pickAndPlace']);
    assert.equal(result.manufacturing.validatedForManufacture, false);
    const run = JSON.parse(fs.readFileSync(path.join(outputRoot, result.runId, 'run.json'), 'utf8'));
    assert.equal(run.actions.filter(action => action.status === 'completed').length, fake.calls.length);
    assert.equal(run.scope.productionReady, false);
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
});

test('a schematic that fails pin readback stops the run before any PCB work and is reported as such', async () => {
  const fake = fakeEda('session-1', { failingSchematicPins: 1 });
  const { result, outputRoot } = await runWith(fake);
  try {
    assert.equal(result.status, 'verification_failed');
    assert.equal(result.wroteToEda, true);
    assert.equal(result.verification.connectionChecks.failed, 1);
    assert.deepEqual(editorScripts(fake.calls), ['read-library-geometry.js', 'bootstrap-scratch-schematic.js', 'populate-schematic.js', 'verify-schematic.js']);
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
});
