'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDesignLoop } = require('../src/design-loop');

const PROJECT = { uuid: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', friendlyName: 'wish2pcb design mxh000000' };
const REQUIREMENTS = {
  schemaVersion: 4, description: 'ESP32-C3 + SHT30 温湿度板，ALERT 接 GPIO', power: { inputVoltageV: null, outputVoltageV: [], outputCurrentA: null }, constraints: {},
  functions: [{ type: 'mcu_esp32c3', count: 1, device: 'ESP32-C3' }, { type: 'i2c_temperature_humidity_sensor', count: 1, device: 'SHT30' }],
  connections: [{ from: { device: null, pin: 'ALERT' }, to: { device: null, pin: 'GPIO' } }],
};
const DEVICES = {
  U1: { name: 'ESP32-C3-MINI-1-H4X', description: 'ESP32-C3 Wi-Fi / 蓝牙模组', pins: { '12': 'GPIO0' } },
  U2: { name: 'SHT30-DIS-B2.5KS', description: 'SHT30 I2C 温湿度传感器', pins: { '3': 'ALERT' } },
};
const DESIGN = { summary: 'ALERT 接 GPIO0', bindings: { functions: [{ index: 0, refs: ['U1'] }, { index: 1, refs: ['U2'] }], connections: [{ index: 0, from: 'U2.3', to: 'U1.12' }] }, devices: DEVICES, rails: [{ net: '3V3', voltageV: 3.3 }], passives: [], catalogUsed: ['C41349510', 'C77361'], history: [] };
const netlistWith = alertNet => ({ U1: { '12': alertNet ? 'ALERT' : '' }, U2: { '3': alertNet ? 'ALERT' : '' } });

function setup({ executions, designs = [], maxEdaAttempts = 3, scratch }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wish2pcb-loop-'));
  const scratchProjectFile = path.join(directory, 'scratch-project.json');
  if (scratch) fs.writeFileSync(scratchProjectFile, JSON.stringify(scratch));
  const calls = { executions: [], designs: [] };
  const executor = async (requirements, context) => {
    calls.executions.push(context);
    const [status, extra] = executions[Math.min(calls.executions.length - 1, executions.length - 1)];
    return { status, project: PROJECT, runId: `run-${calls.executions.length}`, ...extra };
  };
  const designer = async (requirements, context) => {
    calls.designs.push(context);
    const design = designs[Math.min(calls.designs.length - 1, designs.length - 1)];
    return design ? { status: 'planned', designPlan: {}, design } : { status: 'design_failed', stage: 'layout', errors: ['U1: 没有可用封装数据。'] };
  };
  const loop = createDesignLoop({ designer, executor, maxEdaAttempts, scratchProjectFile });
  return { loop, calls, scratchProjectFile, cleanup: () => fs.rmSync(directory, { recursive: true, force: true }) };
}
const routingFailure = { fault: 'design', failedStage: 'pcb_route', netlist: netlistWith(true), pcb: { padSummary: [], keepoutViolations: [], routing: { routingCompleted: false, terminalState: 'failed', preDrc: { violations: [] } } }, cleanup: { emptied: true, deleted: false } };
const exported = { fault: undefined, netlist: netlistWith(true) };

test('the loop runs the next design in the same scratch project until the board is exported, then checks the requirements on the readback', async () => {
  const run = setup({ executions: [['verification_failed', routingFailure], ['manufacturing_exported', exported]], designs: [{ ...DESIGN, summary: 'ALERT 接 GPIO1' }], scratch: { projectUuid: 'old0c3d4e5f60718293a4b5c6d7e8f90', friendlyName: 'wish2pcb design old00000' } });
  try {
    const result = await run.loop(REQUIREMENTS, { requestText: 'ESP32-C3 + SHT30 温湿度板，ALERT 接 GPIO', dialogue: [], designPlan: {}, design: DESIGN, model: { name: 'm' } });
    assert.equal(result.status, 'manufacturing_exported');
    assert.deepEqual(result.attempts.map(attempt => [attempt.status, attempt.runId]), [['verification_failed', 'run-1'], ['manufacturing_exported', 'run-2']]);
    // The remembered scratch project is used by the first attempt and left behind by the successful run.
    assert.deepEqual(run.calls.executions.map(context => [context.attempt, context.finalAttempt, context.reuseProjectUuid]), [[1, false, 'old0c3d4e5f60718293a4b5c6d7e8f90'], [2, false, PROJECT.uuid]]);
    assert.equal(fs.existsSync(run.scratchProjectFile), false);
    // The model was told what the EDA rejected, and it worked from the design that was rejected.
    assert.equal(run.calls.designs.length, 1);
    assert.equal(run.calls.designs[0].feedback.stage, 'layout');
    assert.match(run.calls.designs[0].feedback.errors[0], /自动布线没有完成/);
    assert.equal(run.calls.designs[0].previous, DESIGN);
    assert.equal(run.calls.designs[0].requestText, 'ESP32-C3 + SHT30 温湿度板，ALERT 接 GPIO');
    assert.equal(result.design.summary, 'ALERT 接 GPIO1');
    assert.deepEqual(result.requirementChecks.checks.map(check => check.ok), [true, true, true]);
  } finally { run.cleanup(); }
});

test('a board that passes DRC but does not have the requested connection in its netlist is not a success', async () => {
  // The sensor's ALERT is on its net, but the module pin the design named reads back unconnected.
  const run = setup({ executions: [['manufacturing_exported', { netlist: { U1: { '12': '' }, U2: { '3': 'ALERT' } } }], ['manufacturing_exported', exported]], designs: [DESIGN] });
  try {
    const result = await run.loop(REQUIREMENTS, { designPlan: {}, design: DESIGN });
    assert.equal(result.status, 'manufacturing_exported');
    assert.equal(result.attempts[0].status, 'verification_failed');
    assert.match(run.calls.designs[0].feedback.errors.join('\n'), /需求“连接 0：ALERT 接到 GPIO”在 EDA 回读的网表里没有满足：U2\.3 在网络 ALERT，U1\.12 在网络 （未连接），不在同一个网络/);
    assert.equal(run.calls.designs[0].feedback.stage, 'schematic');
  } finally { run.cleanup(); }
});

test('giving up after the last attempt reports that attempt as it is, remembers the empty scratch project, and never blames the tooling on the model', async () => {
  const exhausted = setup({ executions: [['verification_failed', routingFailure]], designs: [DESIGN] });
  try {
    const result = await exhausted.loop(REQUIREMENTS, { designPlan: {}, design: DESIGN });
    assert.equal(result.status, 'verification_failed');
    assert.equal(result.attempts.length, 3);
    assert.equal(exhausted.calls.designs.length, 2);
    assert.equal(result.feedback.stage, 'layout');
    assert.deepEqual(JSON.parse(fs.readFileSync(exhausted.scratchProjectFile, 'utf8')), { projectUuid: PROJECT.uuid, friendlyName: PROJECT.friendlyName });
  } finally { exhausted.cleanup(); }

  const tool = setup({ executions: [['failed_partial_write', { fault: 'agent', failedStage: 'populate', error: 'createProject returned no project UUID', cleanup: { emptied: true, deleted: false } }]] });
  try {
    const result = await tool.loop(REQUIREMENTS, { designPlan: {}, design: DESIGN });
    assert.equal(result.status, 'failed_partial_write');
    assert.equal(tool.calls.designs.length, 0);
    assert.equal(result.feedback, null);
    assert.equal(fs.existsSync(tool.scratchProjectFile), true); // an emptied project is remembered even when the run gives up early
  } finally { tool.cleanup(); }

  // A project the client did delete is not something the next run can use.
  const deleted = setup({ executions: [['verification_failed', { ...routingFailure, cleanup: { emptied: true, deleted: true } }]] });
  try {
    await deleted.loop(REQUIREMENTS, { designPlan: {}, design: DESIGN });
    assert.equal(fs.existsSync(deleted.scratchProjectFile), false);
  } finally { deleted.cleanup(); }
});

test('a question the model raises while redesigning goes to the user, and the emptied project waits for the run that follows', async () => {
  const run = setup({ executions: [['verification_failed', routingFailure]] });
  try {
    const asking = async () => ({ status: 'needs_clarification', missing: ['design_info'], questions: ['板子有尺寸限制吗？'] });
    const result = await createDesignLoop({ designer: asking, executor: async () => ({ ...routingFailure, status: 'verification_failed', project: PROJECT, runId: 'run-1' }), scratchProjectFile: run.scratchProjectFile })(REQUIREMENTS, { designPlan: {}, design: DESIGN });
    assert.equal(result.status, 'needs_clarification');
    assert.deepEqual([result.missing, result.questions], [['design_info'], ['板子有尺寸限制吗？']]);
    assert.equal(result.attempts.length, 1);
    assert.equal(result.attempts[0].cleanup.emptied, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(run.scratchProjectFile, 'utf8')), { projectUuid: PROJECT.uuid, friendlyName: PROJECT.friendlyName });
  } finally { run.cleanup(); }
});

test('a model that cannot produce a better design ends the run with the EDA failure and what the model got stuck on', async () => {
  const run = setup({ executions: [['verification_failed', routingFailure]], designs: [] });
  try {
    const result = await run.loop(REQUIREMENTS, { designPlan: {}, design: DESIGN });
    assert.equal(result.status, 'verification_failed');
    assert.deepEqual(result.redesign, { status: 'design_failed', stage: 'layout', errors: ['U1: 没有可用封装数据。'], questions: undefined, changePlan: null });
    assert.equal(result.attempts.length, 1);
  } finally { run.cleanup(); }
});

// A revision is written into the board that was delivered: no scratch project, the change plan is the allow-list,
// and the netlist read before the first attempt is the baseline for every later one.
const REVISION_IR = {
  schema: 'wish2pcb.design-ir', version: 1, designId: 'test', templateId: 'test',
  blocks: [{ id: 'b', type: 't', componentRefs: ['U1'], ports: {} }],
  rails: [{ name: 'A', kind: 'power', nominalVoltageV: 3.3 }], nets: [{ name: 'A', kind: 'power' }],
  components: [{ ref: 'U1', supplierPart: 'C77361', placement: { x: 100, y: 100 }, connections: [{ symbolPin: '1', netlistPins: ['1'], type: 'net', net: 'A' }] }],
  pcb: { units: 'mil', outline: { left: 0, right: 400, bottom: 0, top: 400 }, placements: { U1: { x: 200, y: 200, rotation: 0 } }, routeNets: [] },
};

test('a revision runs in the delivered board with the change plan as its allow-list, and reads the baseline once', async () => {
  const baseline = netlistWith(true);
  const first = { ...routingFailure, baseline };
  const run = setup({ executions: [['verification_failed', first], ['manufacturing_exported', { ...exported, baseline }]], designs: [{ ...DESIGN, changePlan: { touchedRefs: ['U1'], touchedNets: ['A'] } }] });
  try {
    const revision = { text: '把 LED 换成两个', design: { project: PROJECT, pcb: { pcbUuid: 'pcb1', boardName: 'BOARD' }, designPlan: REVISION_IR } };
    const result = await run.loop(REQUIREMENTS, { designPlan: REVISION_IR, design: { ...DESIGN, changePlan: { touchedRefs: ['U1'], touchedNets: ['A'] } }, revision });
    assert.equal(result.status, 'manufacturing_exported');
    assert.deepEqual(run.calls.executions.map(context => [context.reuseProjectUuid, context.inPlace.projectUuid, context.inPlace.allowedRefs, context.inPlace.allowedNets, context.inPlace.baselineNetlist]), [
      [undefined, PROJECT.uuid, ['U1'], ['A'], null],
      [undefined, PROJECT.uuid, ['U1'], ['A'], baseline],
    ]);
    assert.equal(run.calls.designs[0].revision, revision); // a redesign is still a revision of the same board
    assert.deepEqual(result.designPlan, {}); // the plan of the design that was exported, as the last redesign returned it
    assert.equal(fs.existsSync(run.scratchProjectFile), false); // nothing to remember or reuse
  } finally { run.cleanup(); }
  // Without a change plan there is nothing to hold the revision to.
  const bare = setup({ executions: [] });
  try {
    await assert.rejects(bare.loop(REQUIREMENTS, { designPlan: REVISION_IR, design: DESIGN, revision: { text: 'x', design: { project: PROJECT, pcb: { pcbUuid: 'pcb1', boardName: 'BOARD' }, designPlan: REVISION_IR } } }), /change plan/);
  } finally { bare.cleanup(); }
});
