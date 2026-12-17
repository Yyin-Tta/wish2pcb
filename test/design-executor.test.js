'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDesignExecutor } = require('../src/design-executor');

// The executor drives the editor scripts through lceda-pro. These tests replace lceda-pro with a fake that
// answers each script the way its action contract requires, so they pin the order of the pipeline, the cleanup
// after a failure, and the run's terminal state without an EDA. They say nothing about the real editor's behaviour.
const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'library-geometry-2026-12-09.json'), 'utf8')).geometry.devices;
const footprints = Object.fromEntries([recorded.find(device => device.partNumber === 'C77361'),
  { partNumber: 'C25804', footprintPads: [{ padNumber: '1', x: -30, y: 0, width: 32, height: 34 }, { padNumber: '2', x: 30, y: 0, width: 32, height: 34 }] }]
  .map(device => [device.partNumber, device.footprintPads]));
const PROJECT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
// The project the window was on before the run, which a delivered board is reopened through.
const BEFORE = 'f1e2d3c4b5a69788796a5b4c3d2e1f00';

const pin = (symbolPin, net) => ({ symbolPin, netlistPins: [symbolPin], ...(net === null ? { type: 'no_connect' } : { type: 'net', net }) });
const pullUp = (placements = { U1: { x: 600, y: 600, rotation: 0 }, R1: { x: 1200, y: 1200, rotation: 0 } }) => ({
  schema: 'wish2pcb.design-ir', version: 1, designId: 'test', templateId: 'test',
  blocks: [{ id: 'sensor', type: 'i2c_sensor', componentRefs: ['U1', 'R1'], ports: {} }],
  rails: [{ name: '3V3', kind: 'power', nominalVoltageV: 3.3 }],
  nets: [{ name: '3V3', kind: 'power' }, { name: 'GND', kind: 'ground' }, { name: 'SDA', kind: 'signal' }],
  components: [
    { ref: 'U1', supplierPart: 'C77361', placement: { x: 100, y: 100 }, connections: [pin('1', 'SDA'), pin('2', 'GND'), pin('3', null), pin('5', '3V3'), pin('8', 'GND'), pin('9', 'GND')] },
    { ref: 'R1', supplierPart: 'C25804', placement: { x: 400, y: 100 }, connections: [pin('1', '3V3'), pin('2', 'SDA')] },
  ],
  pcb: { units: 'mil', outline: { left: 0, right: 2000, bottom: 0, top: 2000 }, placements, routeNets: ['3V3', 'GND', 'SDA'], keepouts: [] },
});

const exportFile = name => ({ name, type: 'application/octet-stream', base64: Buffer.from(`${name}\n`).toString('base64') });

/** A stand-in for lceda-pro: records every call and answers from the script or command named in it. */
function fakeEda(sessionId, { failingSchematicPins = 0, unrouted = false, canDelete = false, sheetDrc = false, copperInKeepout = false, loseOnReopen = false, exportsWithoutFile = 0 } = {}) {
  const calls = [];
  const identity = { projectId: PROJECT, pcbUuid: 'pcb1', boardName: 'BOARD' };
  const answer = args => {
    if (args[0] === 'doctor') return { connected: true, versionMatch: true, bridgeVersion: '4.1.126.test', endpoint: 'test' };
    if (args[0] === 'mode') return { mode: 'ONLINE' };
    if (args[0] === 'session') return [{ sessionId, status: 'alive', origin: 'user' }];
    const script = path.basename(args[args.indexOf('--code-file') + 1]);
    const input = args.includes('--args') ? JSON.parse(args[args.indexOf('--args') + 1]) : {};
    switch (script) {
      case 'read-library-geometry.js': return { readOnly: true, devices: input.partNumbers.map(partNumber => ({ partNumber, footprintPads: footprints[partNumber] })) };
      case 'bootstrap-scratch-schematic.js': return { projectUuid: PROJECT, schematicUuid: 's1', schematicName: 'SCH', page: { name: 'PAGE', uuid: 'pg1' }, friendlyName: 'wish2pcb test mxh000000', reused: Boolean(input.reuseProjectUuid), reuseSkipped: null, previousProjectUuid: BEFORE };
      case 'populate-schematic.js': return { projectId: PROJECT, persisted: true, placed: Object.fromEntries(input.design.map(item => [item.ref, `id-${item.ref}`])), standardizations: [], wiresDrawn: input.design.reduce((sum, item) => sum + Object.values(item.nets).filter(Boolean).length, 0) };
      case 'reopen-readback.js': {
        // The board reads back as it was left, unless what the run wrote did not survive the save.
        const pins = Object.entries(input.expectedNetlist).flatMap(([ref, nets]) => Object.keys(nets).map(pin => ({ ref, pin, expected: nets[pin], actual: loseOnReopen ? '' : nets[pin] })));
        const failures = pins.filter(pin => pin.expected !== pin.actual);
        return { projectId: input.projectId, schematicUuid: 's1', reloaded: Boolean(input.viaProjectUuid), componentSetCheck: { ok: true }, connectionChecks: { total: pins.length, passed: pins.length - failures.length, failed: failures.length }, failures, drc: { count: 0 }, pcbDrc: { state: 'passed', totalCount: 0, groups: [], violations: [] } };
      }
      case 'verify-schematic.js': {
        const pins = Object.values(input.expectedNetlist).flatMap(nets => Object.keys(nets));
        return { projectId: PROJECT, schematicUuid: 's1', componentSetCheck: { ok: true }, netlist: input.expectedNetlist, connectionChecks: { total: pins.length, passed: pins.length - failingSchematicPins, failed: failingSchematicPins }, failures: failingSchematicPins ? [{ ref: 'R1', pin: '2', expected: 'SDA', actual: '' }] : [], drc: { count: sheetDrc ? 1 : 0, ...(sheetDrc ? { violations: [{ type: 'warn', rule: 'OBJECTOUTSIDESHEET', primitives: [{ designator: 'U1', name: 'U1', primitiveId: 'c1', sheet: 'pg1' }] }] } : {}) }, saved: true, persisted: { ok: true } };
      }
      case 'create-pcb.js': return { projectId: PROJECT, schematicUuid: 's1', ...identity, imported: true, createdPcb: true, createdBoard: true, componentCount: input.expectedRefs.length, componentRefs: [...input.expectedRefs].sort(), saved: true, padSummary: [] };
      case 'place-pcb-components.js': return { ...identity, saved: true, after: input.placements, placements: input.placements, drc: { state: 'passed', totalCount: 0, groups: [] } };
      case 'create-pcb-outline.js': return { ...identity, outline: { bounds: input.bounds, layerId: 11, layerName: 'Board Outline Layer', units: 'mil' }, keepouts: input.keepouts, keepoutRegions: input.keepouts.map(box => ({ name: box.name, primitiveId: `region-${box.name}`, layer: 12, ruleType: [5, 6, 7, 8] })), limitations: [], saved: true };
      case 'route-pcb.js': return { ...identity, routingCompleted: !unrouted, terminalState: unrouted ? 'failed' : 'completed', pcbVerified: !unrouted && !copperInKeepout, saved: true, keepoutViolations: copperInKeepout ? [{ keepout: 'antenna', kind: 'track', net: 'GND' }] : [], postDrc: { state: unrouted ? 'failed' : 'passed', totalCount: unrouted ? 2 : 0, groups: [], violations: [] }, requestedNets: input.nets };
      case 'export-manufacturing.js': return { ...identity, drc: { state: 'passed', totalCount: 0 }, files: { gerber: exportFile('wish2pcb-provisional-gerber.zip'), bom: exportFile('wish2pcb-provisional-bom.csv'), pickAndPlace: exportFile('wish2pcb-provisional-pick-and-place.csv') } };
      case 'wipe-project-documents.js': return { projectId: input.projectId, remaining: { boards: [], pcbs: [], schematics: [] }, empty: true, windowRestoredTo: input.thenOpenProjectUuid ?? null };
      case 'delete-project.js': return { projectUuid: input.projectUuid, friendlyName: 'wish2pcb test mxh000000', deleteReturned: canDelete, deleted: canDelete };
      default: throw new Error(`the executor ran an unexpected script: ${script}`);
    }
  };
  return { calls, invoke: (executable, args) => {
    calls.push(args);
    // The editor's export coming back without a file: the script exits 1 and says so.
    if (path.basename(args[args.indexOf('--code-file') + 1]) === 'export-manufacturing.js' && exportsWithoutFile > 0) {
      exportsWithoutFile -= 1;
      return { status: 1, stdout: Buffer.from(''), stderr: Buffer.from('EXECUTION_ERROR: manufacturing export returned no file') };
    }
    return { status: 0, stdout: Buffer.from(JSON.stringify({ ok: true, value: answer(args), logs: [], durationMs: 1 })) };
  } };
}

const scriptOf = args => path.basename(args[args.indexOf('--code-file') + 1]);
const editorScripts = calls => calls.filter(args => args.includes('--code-file')).map(scriptOf);
const inputOf = (calls, script) => { const args = calls.find(item => scriptOf(item) === script); return JSON.parse(args[args.indexOf('--args') + 1]); };
async function runWith(fake, context = {}, design = pullUp(), pause) {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-run-'));
  const result = await createDesignExecutor({ sessionId: 'session-1', invoke: fake.invoke, outputRoot, ...(pause ? { pause } : {}) })(design, { designPlan: design, requestText: 'test', ...context });
  return { result, outputRoot };
}
const removed = { projectUuid: PROJECT, friendlyName: 'wish2pcb test mxh000000', emptied: true, deleteAttempted: true, deleted: false };

test('one design IR runs the whole pipeline in order and ends as manufacturing_exported, keeping its project', async () => {
  const fake = fakeEda('session-1');
  const { result, outputRoot } = await runWith(fake);
  try {
    assert.equal(result.status, 'manufacturing_exported');
    assert.equal(result.writeAttempted, true);
    assert.equal(result.wroteToEda, true);
    assert.deepEqual(editorScripts(fake.calls), [
      'read-library-geometry.js', 'bootstrap-scratch-schematic.js', 'populate-schematic.js', 'verify-schematic.js', 'create-pcb.js',
      'place-pcb-components.js', 'create-pcb-outline.js', 'route-pcb.js', 'export-manufacturing.js', 'reopen-readback.js',
    ]);
    // The board is delivered only after it was reopened through the project the window was on before the run.
    assert.deepEqual(inputOf(fake.calls, 'reopen-readback.js').viaProjectUuid, BEFORE);
    assert.deepEqual(result.reopenCheck, { performed: true, ok: true, connectionChecks: { total: 8, passed: 8, failed: 0 }, componentSetCheck: { ok: true }, drc: { count: 0 }, pcbDrc: { state: 'passed', totalCount: 0 }, failures: [] });
    assert.equal(inputOf(fake.calls, 'reopen-readback.js').pcbUuid, 'pcb1');
    assert.equal(inputOf(fake.calls, 'populate-schematic.js').schematicUuid, 's1');
    assert.equal(result.cleanup, undefined);
    assert.deepEqual(Object.keys(result.manufacturing.files).sort(), ['bom', 'gerber', 'pickAndPlace']);
    assert.equal(result.manufacturing.validatedForManufacture, false);
    assert.equal(result.netlist.R1['2'], 'SDA'); // the readback the requirements are checked against
    const run = JSON.parse(fs.readFileSync(path.join(outputRoot, result.runId, 'run.json'), 'utf8'));
    assert.equal(run.actions.filter(action => action.status === 'completed').length, fake.calls.length);
    assert.equal(run.scope.productionReady, false);
    assert.equal(run.source.sessionId, '[redacted]');
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
});

test('a schematic that fails pin readback stops before any PCB work, hands its documents back, and asks for the project to be deleted', async () => {
  const fake = fakeEda('session-1', { failingSchematicPins: 1 });
  const { result, outputRoot } = await runWith(fake);
  try {
    assert.equal(result.status, 'verification_failed');
    assert.equal(result.fault, 'design');
    assert.equal(result.verification.connectionChecks.failed, 1);
    assert.deepEqual(editorScripts(fake.calls), ['read-library-geometry.js', 'bootstrap-scratch-schematic.js', 'populate-schematic.js', 'verify-schematic.js', 'wipe-project-documents.js', 'delete-project.js']);
    // Only the documents this run created are named for removal: the schematic, and no PCB yet. The window goes
    // back to the project it was on before the run.
    assert.deepEqual(inputOf(fake.calls, 'wipe-project-documents.js'), { projectId: PROJECT, schematicUuids: ['s1'], pcbUuids: [], boardNames: [], thenOpenProjectUuid: BEFORE });
    assert.equal(inputOf(fake.calls, 'delete-project.js').projectUuid, PROJECT);
    assert.deepEqual(result.cleanup, removed);
    const run = JSON.parse(fs.readFileSync(path.join(outputRoot, result.runId, 'run.json'), 'utf8'));
    assert.equal(run.cleanup.deleted, false); // the record says the project is still there
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
});

test('copper inside a keepout fails the board even with a clean DRC, and the outline has to confirm a rule region per keepout', async () => {
  const keepout = { name: 'antenna', left: 1000, right: 1500, bottom: 1300, top: 1500 };
  const design = pullUp();
  design.pcb.keepouts = [keepout];
  const fake = fakeEda('session-1', { copperInKeepout: true });
  const run = await runWith(fake, {}, design);
  try {
    assert.equal(run.result.status, 'verification_failed');
    assert.equal(run.result.fault, 'design');
    assert.equal(run.result.scope.keepoutClean, false);
    assert.equal(run.result.scope.pcbVerified, false);
    assert.deepEqual(run.result.pcb.outline.keepoutRegions, [{ name: 'antenna', primitiveId: 'region-antenna', layer: 12, ruleType: [5, 6, 7, 8] }]);
    assert.equal(editorScripts(fake.calls).includes('export-manufacturing.js'), false);
  } finally {
    fs.rmSync(run.outputRoot, { recursive: true, force: true });
  }
  // An outline result that does not bring a region for every keepout is not accepted.
  const base = fakeEda('session-1');
  const noRegion = { invoke: (executable, args) => (scriptOf(args) === 'create-pcb-outline.js')
    ? { status: 0, stdout: Buffer.from(JSON.stringify({ ok: true, value: { projectId: PROJECT, pcbUuid: 'pcb1', boardName: 'BOARD', outline: { bounds: { left: 0, right: 2000, bottom: 0, top: 2000 }, layerId: 11, layerName: 'Board Outline Layer', units: 'mil' }, keepouts: [keepout], keepoutRegions: [], saved: true }, logs: [], durationMs: 1 })) }
    : base.invoke(executable, args) };
  const refused = await runWith(noRegion, {}, design);
  try {
    assert.equal(refused.result.status, 'failed_partial_write');
    assert.match(refused.result.error, /did not confirm a rule region for every keepout/);
  } finally {
    fs.rmSync(refused.outputRoot, { recursive: true, force: true });
  }
});

// On 2026-12-10 every board the Agent had delivered read back as designed inside the run and had not one wire
// left once its project was reopened: what a run writes is not necessarily what the project keeps.
test('a board that does not read back as designed after its project was reopened is not delivered', async () => {
  const fake = fakeEda('session-1', { loseOnReopen: true });
  const { result, outputRoot } = await runWith(fake);
  try {
    assert.equal(result.status, 'verification_failed');
    assert.equal(result.fault, 'agent');
    assert.equal(result.failedStage, 'reopen_check');
    assert.equal(result.reopenCheck.performed, true);
    assert.equal(result.reopenCheck.ok, false);
    assert.equal(result.reopenCheck.connectionChecks.failed, 7); // the eighth pin is a no-connect, which reads '' either way
    // The files had been exported; the scratch project is handed back like after any other failure.
    assert.equal(result.scope.manufacturingExports, true);
    assert.equal(result.cleanup.emptied, true);
    assert.equal(editorScripts(fake.calls).includes('wipe-project-documents.js'), true);
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }

  // Without another project to leave for, the board is read again without being reloaded, and the run says so.
  const lone = fakeEda('session-1');
  const plain = lone.invoke;
  lone.invoke = (executable, args) => {
    const child = plain(executable, args);
    if (scriptOf(args) !== 'bootstrap-scratch-schematic.js') return child;
    const envelope = JSON.parse(child.stdout.toString('utf8'));
    envelope.value.previousProjectUuid = null;
    return { ...child, stdout: Buffer.from(JSON.stringify(envelope)) };
  };
  const alone = await runWith(lone);
  try {
    assert.equal(alone.result.status, 'manufacturing_exported');
    assert.deepEqual(inputOf(lone.calls, 'reopen-readback.js').viaProjectUuid, null);
    assert.deepEqual(alone.result.reopenCheck, { performed: false, ok: false, reason: 'There was no other project to leave for, so the board was read again without being reloaded.' });
    assert.equal(alone.result.scope.reopenReadback, false);
  } finally {
    fs.rmSync(alone.outputRoot, { recursive: true, force: true });
  }
});

test('a sheet the Agent drew wrongly is not held against the circuit: every pin read back, only the drawing was flagged', async () => {
  const run = await runWith(fakeEda('session-1', { sheetDrc: true }));
  try {
    assert.equal(run.result.status, 'verification_failed');
    assert.equal(run.result.fault, 'agent');
    assert.equal(run.result.verification.connectionChecks.failed, 0);
    assert.deepEqual(run.result.cleanup, removed);
  } finally {
    fs.rmSync(run.outputRoot, { recursive: true, force: true });
  }
});

test('an attempt the design loop will follow up reuses the scratch project and only asks for it to be deleted on the last one', async () => {
  const earlier = fakeEda('session-1', { unrouted: true });
  const first = await runWith(earlier, { finalAttempt: false, reuseProjectUuid: PROJECT });
  const last = await runWith(fakeEda('session-1', { unrouted: true }));
  try {
    assert.equal(inputOf(earlier.calls, 'bootstrap-scratch-schematic.js').reuseProjectUuid, PROJECT);
    assert.equal(editorScripts(earlier.calls).includes('delete-project.js'), false);
    // Once the PCB stage ran, the PCB and the board this run created are removed with the schematic.
    assert.deepEqual(inputOf(earlier.calls, 'wipe-project-documents.js'), { projectId: PROJECT, schematicUuids: ['s1'], pcbUuids: ['pcb1'], boardNames: ['BOARD'], thenOpenProjectUuid: BEFORE });
    assert.deepEqual(first.result.cleanup, { ...removed, deleteAttempted: false });
    assert.equal(first.result.fault, 'design');
    assert.deepEqual(last.result.cleanup, removed);
  } finally {
    fs.rmSync(first.outputRoot, { recursive: true, force: true });
    fs.rmSync(last.outputRoot, { recursive: true, force: true });
  }
  // On a client that can delete projects the run reports the project as gone.
  const gone = await runWith(fakeEda('session-1', { failingSchematicPins: 1, canDelete: true }));
  try { assert.equal(gone.result.cleanup.deleted, true); } finally { fs.rmSync(gone.outputRoot, { recursive: true, force: true }); }
});

// The editor's export came back without a file once in about 150 runs (2026-12-14), after 23 minutes of routing on a
// board whose DRC was clean: it is asked again before the board is given up.
test('an export that comes back without a file is asked again, twice at most, before the board is handed back', async () => {
  const exportCount = calls => calls.filter(args => scriptOf(args) === 'export-manufacturing.js').length;
  const pauses = [];
  const flaky = fakeEda('session-1', { exportsWithoutFile: 2 });
  const first = await runWith(flaky, {}, pullUp(), async milliseconds => { pauses.push(milliseconds); });
  try {
    assert.equal(first.result.status, 'manufacturing_exported');
    assert.equal(first.result.cleanup, undefined);
    assert.equal(exportCount(flaky.calls), 3);
    // The run's record says how often the export had to be asked again.
    assert.equal(JSON.parse(fs.readFileSync(path.join(first.outputRoot, first.result.runId, 'run.json'), 'utf8')).exportRetries, 2);
  } finally { fs.rmSync(first.outputRoot, { recursive: true, force: true }); }
  assert.deepEqual(pauses, [2500, 2500]);
  const stubborn = fakeEda('session-1', { exportsWithoutFile: 9 });
  const last = await runWith(stubborn, {}, pullUp(), async () => {});
  try {
    assert.equal(last.result.status, 'failed_partial_write');
    assert.equal(last.result.fault, 'agent');
    assert.match(last.result.error, /manufacturing export returned no file/);
    assert.equal(last.result.cleanup.emptied, true);
  } finally { fs.rmSync(last.outputRoot, { recursive: true, force: true }); }
  assert.equal(exportCount(stubborn.calls), 3);
});

test('a placement the library footprints cannot take fails before any project exists, and a tool failure is not blamed on the design', async () => {
  const tightFake = fakeEda('session-1');
  // Inside the outline as far as the IR can tell, but the sensor's pads sit on the resistor's.
  const tight = await runWith(tightFake, {}, pullUp({ U1: { x: 600, y: 600, rotation: 0 }, R1: { x: 600, y: 640, rotation: 0 } }));
  try {
    assert.equal(tight.result.status, 'failed');
    assert.equal(tight.result.fault, 'design');
    assert.equal(tight.result.placementPrecheck[0].kind, 'pad_clearance');
    assert.deepEqual(editorScripts(tightFake.calls), ['read-library-geometry.js']);
    assert.equal(tight.result.cleanup, undefined); // nothing was created, so there is nothing to hand back
  } finally {
    fs.rmSync(tight.outputRoot, { recursive: true, force: true });
  }
  const base = fakeEda('session-1');
  const failing = { invoke: (executable, args) => (scriptOf(args) === 'populate-schematic.js')
    ? { status: 0, stdout: Buffer.from(JSON.stringify({ ok: false, error: { code: 'EXECUTION_ERROR', message: 'place U1 failed' }, logs: [], durationMs: 1 })) }
    : base.invoke(executable, args) };
  const failed = await runWith(failing);
  try {
    assert.equal(failed.result.status, 'failed_partial_write');
    assert.equal(failed.result.fault, 'agent');
    assert.match(failed.result.error, /place U1 failed/);
    assert.deepEqual(failed.result.cleanup, removed); // the project it created is still handed back
  } finally {
    fs.rmSync(failed.outputRoot, { recursive: true, force: true });
  }
});
