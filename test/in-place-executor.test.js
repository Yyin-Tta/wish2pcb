'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInPlaceExecutor } = require('../src/in-place-executor');
const { compileExpectedNetlist } = require('../src/design-ir');

// The in-place executor drives the editor scripts through lceda-pro. These tests replace lceda-pro with a fake
// that answers each script as its action contract requires, so they pin the order of a revision, the scope check
// and the restoring pass. They say nothing about the real editor's behaviour.
const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'library-geometry-2026-12-09.json'), 'utf8')).geometry.devices;
const footprints = Object.fromEntries([recorded.find(device => device.partNumber === 'C77361'),
  { partNumber: 'C25804', footprintPads: [{ padNumber: '1', x: -30, y: 0, width: 32, height: 34 }, { padNumber: '2', x: 30, y: 0, width: 32, height: 34 }] }]
  .map(device => [device.partNumber, device.footprintPads]));
const PROJECT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const identity = { projectId: PROJECT, pcbUuid: 'pcb1', boardName: 'BOARD' };
const exportFile = name => ({ name, type: 'application/octet-stream', base64: Buffer.from(`${name}\n`).toString('base64') });

const pin = (symbolPin, net) => ({ symbolPin, netlistPins: [symbolPin], ...(net === null ? { type: 'no_connect' } : { type: 'net', net }) });
// The delivered board (v1), and the revision (v2): the sensor's ALERT pin is grounded and a pull-up joins 3V3 to ALERT.
const design = connections => ({
  schema: 'wish2pcb.design-ir', version: 1, designId: 'test', templateId: 'test',
  blocks: [{ id: 'design', type: 'model_designed', componentRefs: ['U1', 'R1', 'R2'].slice(0, connections.length), ports: {} }],
  rails: [{ name: '3V3', kind: 'power', nominalVoltageV: 3.3 }],
  nets: [{ name: '3V3', kind: 'power' }, { name: 'GND', kind: 'ground' }, { name: 'SDA', kind: 'signal' }, { name: 'ALERT', kind: 'signal' }],
  components: connections,
  pcb: {
    units: 'mil', outline: { left: 0, right: 2000, bottom: 0, top: 2000 }, keepouts: [],
    placements: Object.fromEntries(connections.map((component, index) => [component.ref, [{ x: 600, y: 600, rotation: 0 }, { x: 1200, y: 1200, rotation: 0 }, { x: 1600, y: 1200, rotation: 0 }][index]])),
    routeNets: ['3V3', 'GND', 'SDA'],
  },
});
const v1 = () => design([
  { ref: 'U1', supplierPart: 'C77361', placement: { x: 100, y: 100 }, connections: [pin('1', 'SDA'), pin('2', 'GND'), pin('3', null), pin('5', '3V3'), pin('8', 'GND'), pin('9', 'GND')] },
  { ref: 'R1', supplierPart: 'C25804', placement: { x: 400, y: 100 }, connections: [pin('1', '3V3'), pin('2', 'SDA')] },
]);
const v2 = () => {
  const ir = design([
    v1().components[0],
    v1().components[1],
    { ref: 'R2', supplierPart: 'C25804', placement: { x: 600, y: 100 }, connections: [pin('1', '3V3'), pin('2', 'ALERT')] },
  ]);
  ir.components[0].connections[2] = pin('3', 'GND');
  ir.pcb.routeNets.push('ALERT');
  return ir;
};

/** A stand-in for lceda-pro: records every call and answers from the script named in it. */
function fakeEda(sessionId, { strayChange = false, unroutedOnAlert = false } = {}) {
  const calls = [];
  const answer = args => {
    if (args[0] === 'doctor') return { connected: true, versionMatch: true, bridgeVersion: '4.1.126.test', endpoint: 'test' };
    if (args[0] === 'mode') return { mode: 'ONLINE' };
    if (args[0] === 'session') return [{ sessionId, status: 'alive', origin: 'user' }];
    const input = args.includes('--args') ? JSON.parse(args[args.indexOf('--args') + 1]) : {};
    switch (path.basename(args[args.indexOf('--code-file') + 1])) {
      case 'read-library-geometry.js': return { readOnly: true, devices: input.partNumbers.map(partNumber => ({ partNumber, footprintPads: footprints[partNumber] })) };
      // The schematic reads as what it was told to expect, or as the previous design when it is trusted.
      case 'populate-schematic.js': {
        const before = input.converge.expectBefore ?? compileExpectedNetlist(v1());
        const same = item => before[item.ref] && Object.keys(before[item.ref]).length === Object.keys(item.nets).length && Object.entries(item.nets).every(([pinNumber, net]) => String(before[item.ref][pinNumber] ?? '') === String(net ?? ''));
        const kept = input.design.filter(same).map(item => item.ref);
        return { projectId: input.projectId, persisted: true, placed: Object.fromEntries(input.design.filter(item => !kept.includes(item.ref)).map(item => [item.ref, `id-${item.ref}`])), standardizations: [], wiresDrawn: 0, revision: { kept, removed: Object.keys(before).filter(ref => !kept.includes(ref)), before, previousProjectUuid: 'f1e2d3c4b5a69788796a5b4c3d2e1f00' } };
      }
      case 'verify-schematic.js': {
        const pins = Object.values(input.expectedNetlist).flatMap(nets => Object.keys(nets));
        const netlist = structuredClone(input.expectedNetlist);
        // The revision pass comes back with one connection changed that nobody asked for.
        if (strayChange && netlist.R2) netlist.R1['2'] = 'OTHER';
        return { projectId: PROJECT, schematicUuid: 's1', componentSetCheck: { ok: true }, netlist, connectionChecks: { total: pins.length, passed: pins.length, failed: 0 }, failures: [], drc: { count: 0 }, saved: true, persisted: { ok: true } };
      }
      case 'reset-pcb.js': return { ...identity, removed: { tracks: 70, vias: 2, outlines: 1, regions: 0 }, remaining: { tracks: 0, vias: 0, outlines: 0, regions: 0 }, components: 2, saved: true };
      case 'create-pcb.js': return { projectId: PROJECT, schematicUuid: 's1', ...identity, imported: true, createdPcb: false, createdBoard: false, componentCount: input.expectedRefs.length, componentRefs: [...input.expectedRefs].sort(), saved: true, padSummary: [] };
      case 'place-pcb-components.js': return { ...identity, saved: true, after: input.placements, placements: input.placements, drc: { state: 'passed', totalCount: 0, groups: [] } };
      case 'create-pcb-outline.js': return { ...identity, outline: { bounds: input.bounds, layerId: 11, layerName: 'Board Outline Layer', units: 'mil' }, keepouts: [], keepoutRegions: [], limitations: [], saved: true };
      case 'route-pcb.js': {
        const unrouted = unroutedOnAlert && input.nets.includes('ALERT');
        return { ...identity, routingCompleted: !unrouted, terminalState: unrouted ? 'failed' : 'completed', pcbVerified: !unrouted, saved: true, keepoutViolations: [], tracks: [], vias: [], postDrc: { state: unrouted ? 'failed' : 'passed', totalCount: unrouted ? 2 : 0, groups: [], violations: [] }, requestedNets: input.nets };
      }
      case 'export-manufacturing.js': return { ...identity, drc: { state: 'passed', totalCount: 0 }, files: { gerber: exportFile('wish2pcb-provisional-gerber'), bom: exportFile('wish2pcb-provisional-bom.csv'), pickAndPlace: exportFile('wish2pcb-provisional-pick-and-place.csv') } };
      case 'reopen-readback.js': {
        const pins = Object.entries(input.expectedNetlist).flatMap(([ref, nets]) => Object.keys(nets).map(pin => ({ ref, pin, expected: nets[pin] })));
        return { projectId: input.projectId, schematicUuid: 's1', reloaded: Boolean(input.viaProjectUuid), componentSetCheck: { ok: true }, connectionChecks: { total: pins.length, passed: pins.length, failed: 0 }, failures: [], drc: { count: 0 }, pcbDrc: { state: 'passed', totalCount: 0, groups: [], violations: [] } };
      }
      default: throw new Error(`the in-place executor ran an unexpected script: ${args.join(' ')}`);
    }
  };
  return { calls, invoke: (executable, args) => { calls.push(args); return { status: 0, stdout: Buffer.from(JSON.stringify({ ok: true, value: answer(args), logs: [], durationMs: 1 })) }; } };
}
const scriptOf = args => path.basename(args[args.indexOf('--code-file') + 1]);
const editorScripts = calls => calls.filter(args => args.includes('--code-file')).map(scriptOf);
const inputsOf = (calls, script) => calls.filter(args => scriptOf(args) === script).map(args => JSON.parse(args[args.indexOf('--args') + 1]));

const target = (overrides = {}) => ({
  projectUuid: PROJECT, friendlyName: 'wish2pcb design mxh000000', schematicUuid: 's1', schematicName: 'SCH', pageName: 'P1', pcbUuid: 'pcb1', boardName: 'BOARD',
  previousDesignPlan: v1(), previousNetlist: compileExpectedNetlist(v1()), baselineNetlist: null,
  allowedRefs: ['R2', 'U1'], allowedNets: ['3V3', 'ALERT', 'GND'], ...overrides,
});
const REQUIREMENTS = { functions: [{ type: 't', count: 1, device: null }], connections: [], power: {} };
async function runWith(fake, context = {}, designPlan = v2()) {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-revise-'));
  const result = await createInPlaceExecutor({ sessionId: 'session-1', invoke: fake.invoke, outputRoot })(REQUIREMENTS, { designPlan, inPlace: target(), ...context });
  return { result, outputRoot };
}
const read = (directory, result, file) => JSON.parse(fs.readFileSync(path.join(directory, result.runId, file), 'utf8'));

test('a revision is written into the delivered board: the schematic is converged and read back, the readback is held to the change plan, and the PCB is cleared and built again', async () => {
  const fake = fakeEda('session-1');
  const { result, outputRoot } = await runWith(fake);
  try {
    assert.equal(result.status, 'manufacturing_exported', JSON.stringify({ error: result.error, failedStage: result.failedStage }));
    assert.deepEqual(editorScripts(fake.calls), [
      'read-library-geometry.js', 'populate-schematic.js', 'verify-schematic.js', 'reset-pcb.js', 'create-pcb.js',
      'place-pcb-components.js', 'create-pcb-outline.js', 'route-pcb.js', 'export-manufacturing.js', 'reopen-readback.js',
    ]);
    // The first pass expects the delivered design in the schematic and keeps what it read as the baseline.
    const [populate] = inputsOf(fake.calls, 'populate-schematic.js');
    assert.equal(populate.projectId, PROJECT);
    assert.equal(populate.schematicUuid, 's1');
    assert.deepEqual(populate.converge.expectBefore, compileExpectedNetlist(v1()));
    assert.deepEqual(populate.design.map(item => item.ref), ['U1', 'R1', 'R2']);
    assert.equal(result.scopeCheck.ok, true);
    assert.deepEqual(result.scopeCheck.changedComponents.map(item => item.ref), ['R2', 'U1']);
    assert.deepEqual(result.baseline, compileExpectedNetlist(v1()));
    assert.equal(result.rollback, undefined);
    assert.equal(result.project.uuid, PROJECT);
    assert.equal(result.pcb.createdPcb, false);
    assert.deepEqual(result.pcb.reset, { tracks: 70, vias: 2, outlines: 1, regions: 0 });
    const run = read(outputRoot, result, 'run.json');
    assert.equal(run.source.kind, 'revision');
    assert.equal(run.source.sessionId, '[redacted]');
    assert.deepEqual(run.allowedChanges, { refs: ['R2', 'U1'], nets: ['3V3', 'ALERT', 'GND'] });
    assert.deepEqual(run.revision, { kept: ['R1'], removed: ['U1'] });
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
});

test('a readback that strays outside the change plan is refused, nothing is exported, and the previous design is put back', async () => {
  const fake = fakeEda('session-1', { strayChange: true });
  const { result, outputRoot } = await runWith(fake);
  try {
    assert.equal(result.status, 'verification_failed');
    assert.equal(result.fault, 'agent');
    assert.equal(result.scopeCheck.ok, false);
    assert.match(result.scopeCheck.errors.join('\n'), /器件 R1 不在改动清单里，但回读的网表变了/);
    assert.equal(editorScripts(fake.calls).includes('export-manufacturing.js'), false);
    // The refused pass stopped before the PCB; the PCB is cleared once, by the restoring pass.
    assert.equal(editorScripts(fake.calls).filter(script => script === 'reset-pcb.js').length, 1);
    // The restoring pass goes through the same steps towards the previous design and stops short of exporting.
    assert.deepEqual(editorScripts(fake.calls).slice(-8), ['read-library-geometry.js', 'populate-schematic.js', 'verify-schematic.js', 'reset-pcb.js', 'create-pcb.js', 'place-pcb-components.js', 'create-pcb-outline.js', 'route-pcb.js']);
    assert.deepEqual(result.rollback, { attempted: true, status: 'pcb_verified', failedStage: null, error: null });
    const [revision, restoring] = inputsOf(fake.calls, 'populate-schematic.js');
    assert.equal(restoring.converge.expectBefore, null);
    assert.deepEqual(restoring.design.map(item => item.ref), ['U1', 'R1']);
    const run = read(outputRoot, result, 'run.json');
    assert.equal(run.status, 'verification_failed');
    assert.equal(run.revisionEvidence.scopeCheck.ok, false); // what went wrong stays in the record
    assert.equal(run.scope.pcbVerified, true); // and so does the fact that the board was put back
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
});

test('a design failure the loop will retry leaves the board alone; the last attempt restores the previous design', async () => {
  const earlier = fakeEda('session-1', { unroutedOnAlert: true });
  const first = await runWith(earlier, { finalAttempt: false });
  const last = await runWith(fakeEda('session-1', { unroutedOnAlert: true }));
  try {
    assert.equal(first.result.status, 'verification_failed');
    assert.equal(first.result.fault, 'design');
    assert.equal(first.result.failedStage, 'pcb_route');
    assert.equal(first.result.rollback, undefined);
    assert.equal(inputsOf(earlier.calls, 'populate-schematic.js').length, 1);
    // The netlist read before anything was touched is handed back for the attempts that follow.
    assert.deepEqual(first.result.baseline, compileExpectedNetlist(v1()));
    assert.equal(last.result.rollback.attempted, true);
    assert.equal(last.result.rollback.status, 'pcb_verified');
    assert.equal(last.result.scope.manufacturingExports, false);
  } finally {
    fs.rmSync(first.outputRoot, { recursive: true, force: true });
    fs.rmSync(last.outputRoot, { recursive: true, force: true });
  }
  // A later attempt trusts what is on the board and still compares against the baseline read at the start.
  const later = fakeEda('session-1');
  const third = await runWith(later, {}, v2());
  try {
    const laterFake = fakeEda('session-1', { strayChange: true });
    const stray = await createInPlaceExecutor({ sessionId: 'session-1', invoke: laterFake.invoke, outputRoot: third.outputRoot })(REQUIREMENTS, { designPlan: v2(), inPlace: target({ baselineNetlist: compileExpectedNetlist(v1()) }) });
    assert.equal(inputsOf(laterFake.calls, 'populate-schematic.js')[0].converge.expectBefore, null);
    assert.equal(stray.scopeCheck.ok, false);
    assert.deepEqual(stray.baseline, compileExpectedNetlist(v1()));
    assert.equal(stray.rollback.status, 'pcb_verified');
  } finally {
    fs.rmSync(third.outputRoot, { recursive: true, force: true });
  }
});

test('a revision without the identity or the previous design of the board never reaches the EDA', async () => {
  let cliInvocations = 0;
  const executor = createInPlaceExecutor({ sessionId: 'session-1', invoke: () => { cliInvocations += 1; } });
  assert.equal((await executor(REQUIREMENTS, { designPlan: v2(), inPlace: target({ previousDesignPlan: { schema: 'nope' } }) })).fault, 'agent');
  assert.equal((await executor(REQUIREMENTS, { designPlan: v2(), inPlace: target({ pcbUuid: undefined }) })).status, 'failed');
  assert.equal((await executor(REQUIREMENTS, { designPlan: { ...v2(), pcb: undefined }, inPlace: target() })).status, 'failed');
  assert.equal(cliInvocations, 0);
});
