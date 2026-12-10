'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runRequest } = require('../src/agent');
const { CASE_A_BASELINE_REQUIREMENTS, planRevision, validateRevisionPlan } = require('../src/case-c-revision-plan');
const { SECOND_LED_PCB_PLACEMENT } = require('../src/case-c-actions');
const { createCaseCExecutor } = require('../src/case-c-eda-executor');
const { buildCaseAIr } = require('../src/case-a-design-ir');
const { matchCaseA } = require('../src/case-a-template');

const model = { provider: 'fixture', name: 'test-parser', version: '1' };
const SET_TWO_LEDS = { schemaVersion: 1, operations: [{ type: 'set_function_count', function: 'indicator_led', count: 2 }] };

// Real lceda-pro envelopes recorded by the 2026-12-09 Case C run; the executor is replayed against them.
const recorded = name => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs/evidence/case-c-normal-path-2026-12-09/actions', name), 'utf8'));
const baselineReadback = recorded('01-readback-case-c-incremental-led.json');
const { project, schematic, pcb } = baselineReadback.value;
const target = {
  projectId: project.uuid,
  schematicUuid: schematic.uuid,
  pcbUuid: pcb.uuid,
  boardName: pcb.boardName,
};

test('Case C revision planning turns "two LEDs" into the untouched baseline plus one LED branch', () => {
  const plan = planRevision(CASE_A_BASELINE_REQUIREMENTS, SET_TWO_LEDS);
  assert.equal(plan.status, 'planned');
  const baseline = buildCaseAIr(CASE_A_BASELINE_REQUIREMENTS);
  for (const component of baseline.components) assert.deepEqual(plan.designPlan.components.find(c => c.ref === component.ref), component);
  assert.deepEqual(plan.designPlan.components.filter(c => !baseline.components.some(b => b.ref === c.ref)).map(c => c.ref), ['R4', 'D2']);
  const gate = validateRevisionPlan(plan.designPlan, CASE_A_BASELINE_REQUIREMENTS);
  assert.equal(gate.status, 'ready');
  assert.deepEqual(gate.diff, { addedComponents: ['R4', 'D2'], addedNets: ['LED_B'], affectedNets: ['+3V3', 'GND', 'LED_B'] });
});

test('Case C revision planning refuses what the incremental template cannot build', () => {
  const three = planRevision(CASE_A_BASELINE_REQUIREMENTS, { schemaVersion: 1, operations: [{ type: 'set_function_count', function: 'indicator_led', count: 3 }] });
  assert.equal(three.status, 'unsupported');
  assert.match(three.reason, /1 到 2 个 LED/);
  assert.equal(planRevision(CASE_A_BASELINE_REQUIREMENTS, { schemaVersion: 1, operations: [{ type: 'replace_component', function: 'indicator_led', count: 1 }] }).status, 'unsupported');
  assert.equal(planRevision(CASE_A_BASELINE_REQUIREMENTS, { schemaVersion: 1, operations: [] }).status, 'needs_clarification');
});

test('Case C gate rejects a plan that edits the protected design or changes nothing', () => {
  const tampered = planRevision(CASE_A_BASELINE_REQUIREMENTS, SET_TWO_LEDS).designPlan;
  tampered.components.find(component => component.ref === 'R1').connections[0].net = 'VBUS';
  assert.match(validateRevisionPlan(tampered, CASE_A_BASELINE_REQUIREMENTS).errors.join(' '), /R1/);
  const unchanged = validateRevisionPlan(buildCaseAIr(CASE_A_BASELINE_REQUIREMENTS), CASE_A_BASELINE_REQUIREMENTS);
  assert.equal(unchanged.status, 'invalid');
  assert.match(unchanged.errors.join(' '), /没有任何新增器件/);
  assert.equal(matchCaseA({ ...CASE_A_BASELINE_REQUIREMENTS, functions: [{ type: 'indicator_led', count: 2 }] }).supported, false);
});

test('Agent hands the model revision to the planner and never reaches the executor for unsupported revisions', async () => {
  let executeCalls = 0;
  let executorContext;
  const send = (text, revision) => runRequest({
    text,
    parseRequest: async () => ({ model, requirements: CASE_A_BASELINE_REQUIREMENTS, revision }),
    planDesign: (requirements, { revision }) => planRevision(requirements, revision),
    validateDesignPlan: validateRevisionPlan,
    executeRequirements: async (requirements, context) => { executeCalls += 1; executorContext = context; return { status: 'manufacturing_exported' }; },
  });
  const refused = await send('把 LED 换成三个', { schemaVersion: 1, operations: [{ type: 'set_function_count', function: 'indicator_led', count: 3 }] });
  assert.equal(refused.status, 'unsupported');
  assert.equal(executeCalls, 0);
  const accepted = await send('把 LED 换成两个', SET_TWO_LEDS);
  assert.equal(accepted.status, 'manufacturing_exported');
  assert.equal(executorContext.revision.operations[0].count, 2);
  assert.equal(executorContext.designPlan.components.length, 10);
});

function fakeCli(overrides = {}) {
  const calls = [];
  const exportEnvelope = recorded('07-export-agent-case-a-manufacturing.json');
  for (const [key, text] of [['gerber', 'ger'], ['bom', 'bom'], ['pickAndPlace', 'pnp']]) {
    exportEnvelope.value.files[key] = { ...exportEnvelope.value.files[key], size: 3, base64: Buffer.from(text).toString('base64') };
  }
  const scripts = {
    'readback-case-c-incremental-led.js': i => overrides.readbacks?.[i] ?? [baselineReadback, recorded('06-readback-case-c-incremental-led.json')][i],
    'add-case-a-second-led.js': () => recorded('02-add-case-a-second-led.json'),
    'apply-case-a-second-led-to-pcb.js': () => recorded('03-apply-case-a-second-led-to-pcb.json'),
    'place-pcb-components.js': () => ({ ok: true, value: { ...target, before: {}, after: {}, saved: true, freshDrcRequired: true } }),
    'verify-case-c-pre-route-drc.js': i => overrides.preRouteDrc?.[i] ?? recorded('04-verify-case-c-pre-route-drc.json'),
    'route-case-a-second-led-update.js': () => recorded('05-route-case-a-second-led-update.json'),
    'export-agent-case-a-manufacturing.js': () => exportEnvelope,
  };
  const seen = new Map();
  const invoke = (_executable, args) => {
    const script = args.find(arg => arg.endsWith('.js'));
    const name = script ? path.basename(script) : args.join(' ');
    const envelope = script ? scripts[name](seen.get(name) ?? 0)
      : { ok: true, value: name === 'doctor' ? { connected: true, versionMatch: true } : name === 'mode query' ? { mode: 'ONLINE' } : [{ sessionId: 'test-session', status: 'alive', origin: 'user' }] };
    seen.set(name, (seen.get(name) ?? 0) + 1);
    const argsIndex = args.indexOf('--args');
    calls.push({ name, input: argsIndex < 0 ? null : JSON.parse(args[argsIndex + 1]) });
    return { status: 0, stdout: Buffer.from(JSON.stringify(envelope)) };
  };
  return { calls, invoke };
}

function executor(t, overrides = {}, options = {}) {
  const cli = fakeCli(overrides);
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-case-c-'));
  t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
  return { cli, run: createCaseCExecutor({ sessionId: 'test-session', target, outputRoot, invoke: cli.invoke, ...options }) };
}

const context = () => ({
  model,
  requestText: '把 LED 换成两个',
  revision: SET_TWO_LEDS,
  designPlan: planRevision(CASE_A_BASELINE_REQUIREMENTS, SET_TWO_LEDS).designPlan,
});
const conflictingPreRoute = () => {
  const envelope = recorded('04-verify-case-c-pre-route-drc.json');
  envelope.value.drc.groups.find(group => group.name === 'Clearance Error').count = 2;
  return envelope;
};

test('Case C executor reaches manufacturing_exported against recorded EDA output', async t => {
  const { cli, run } = executor(t);
  const result = await run(CASE_A_BASELINE_REQUIREMENTS, context());
  assert.equal(result.status, 'manufacturing_exported', result.error);
  assert.equal(result.writeAttempted, true);
  assert.equal(result.revision.netlistDiff.status, 'within_scope');
  assert.deepEqual(cli.calls.map(call => call.name), [
    'doctor', 'mode query', 'session list',
    'readback-case-c-incremental-led.js', 'add-case-a-second-led.js', 'apply-case-a-second-led-to-pcb.js',
    'verify-case-c-pre-route-drc.js', 'route-case-a-second-led-update.js',
    'readback-case-c-incremental-led.js', 'export-agent-case-a-manufacturing.js',
  ]);
  const record = JSON.parse(fs.readFileSync(path.join(result.runDirectory, 'run.json'), 'utf8'));
  assert.equal(record.baseline.pinConnections.total, 37);
  assert.equal(record.final.pinConnections.total, 41);
  assert.equal(record.final.pinConnections.failed, 0);
  assert.equal(record.final.protectedPlacementsPreserved, true);
});

test('Case C executor writes nothing when the target project is not the verified baseline', async t => {
  const final = recorded('06-readback-case-c-incremental-led.json');
  const { cli, run } = executor(t, { readbacks: [final, final] });
  const result = await run(CASE_A_BASELINE_REQUIREMENTS, context());
  assert.equal(result.status, 'failed', result.error);
  assert.equal(result.writeAttempted, false);
  assert.equal(result.failedStage, 'baseline_readback');
  assert.match(result.error, /not the verified single-LED Case A baseline/);
  assert.ok(!cli.calls.some(call => call.name === 'add-case-a-second-led.js'));
});

test('Case C executor restores the verified branch placement once and re-checks DRC before routing', async t => {
  const { cli, run } = executor(t, { preRouteDrc: [conflictingPreRoute(), recorded('04-verify-case-c-pre-route-drc.json')] }, { fault: 'placement-conflict' });
  const result = await run(CASE_A_BASELINE_REQUIREMENTS, context());
  assert.equal(result.status, 'manufacturing_exported', result.error);
  assert.deepEqual(cli.calls.filter(call => call.name === 'place-pcb-components.js').map(call => call.input.placements), [
    { R4: { x: 500, y: -500, rotation: 0 } },
    SECOND_LED_PCB_PLACEMENT,
  ]);
  assert.equal(cli.calls.filter(call => call.name === 'verify-case-c-pre-route-drc.js').length, 2);
  const record = JSON.parse(fs.readFileSync(path.join(result.runDirectory, 'run.json'), 'utf8'));
  assert.equal(record.revision.faultInjection.description.includes('R4'), true);
  assert.equal(record.pcb.preRouteGate.clearanceErrors, 0);
});

test('Case C executor reports honest failure with real violations when recovery cannot clear the gate', async t => {
  const { cli, run } = executor(t, { preRouteDrc: [conflictingPreRoute(), conflictingPreRoute()] });
  const result = await run(CASE_A_BASELINE_REQUIREMENTS, context());
  assert.equal(result.status, 'failed_partial_write', result.error);
  assert.equal(result.failedStage, 'pre_route_drc');
  assert.equal(result.pcb.preRouteGate.clearanceErrors, 2);
  assert.equal(result.pcb.preRouteDrc.groups.find(group => group.name === 'Clearance Error').count, 2);
  assert.ok(!cli.calls.some(call => call.name === 'route-case-a-second-led-update.js'));
});
