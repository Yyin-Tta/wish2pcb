'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { describeKeepoutViolations, describePcbDrc, executionFeedback } = require('../src/eda-feedback');

// Pad ids and violation records in the shape the EDA returned in recorded runs: a pad's id is its component's
// primitive id followed by the pad's own short id (the short ids repeat on every two-pad part), and distances
// come in units of 10 mil.
const padSummary = [
  { designator: 'U1', primitiveId: 'f0adf8a8246c5a1e', pads: [{ number: '3', net: '3V3', primitiveId: 'e15' }, { number: '5', net: 'SDA', primitiveId: 'e16' }] },
  { designator: 'C2', primitiveId: 'bd824562bd501d0c', pads: [{ number: '1', net: '3V3', primitiveId: 'e14' }, { number: '2', net: 'GND', primitiveId: 'e15' }] },
];
const spacing = { ruleName: 'copperThickness1oz', errorType: 'Safe Spacing', position: { x: -402.85625, y: -226.58 }, obj1: 'f0adf8a8246c5a1ee15', obj1Type: 'SMD Pad', obj2: 'bd824562bd501d0ce14', obj2Type: 'SMD Pad', explanation: 'copperThickness1oz', minDistance: 0.003550000000004161, clearance: 0.59843, globalIndex: 'err376' };
const unrouted = { ruleName: 'Common', errorType: 'No Connection', position: { x: 890.472, y: -730.002 }, obj1: 'a03c0752219b438de15', obj1Type: 'SMD Pad', explanation: 'Common', globalIndex: 'err132' };

test('PCB DRC violations are reported as which pad of which component, how far apart, and where', () => {
  const [first, second] = describePcbDrc({ violations: [spacing, unrouted] }, { padSummary });
  assert.equal(first, 'PCB DRC 间距不足：U1.3（网络 3V3） 与 C2.1（网络 3V3） 只相隔 0.04 mil，规则要求 5.98 mil；位置 (-402.86, -226.58) mil');
  // C2's pad 2 also ends in e15; a pad of some other component is never confused with it.
  assert.equal(second, 'PCB DRC 未连接：贴片焊盘 a03c0752219b438de15 没有布通；位置 (890.47, -730) mil');
});

test('tracks and vias are named by the net they carry, when the routing step recorded it', () => {
  const [via, track] = describePcbDrc({ violations: [
    { ...spacing, obj2: '90faa28c941a2644', obj2Type: 'Via' },
    { ...spacing, obj1: '434ce5626ab61c27e17', obj1Type: 'Track', obj2: 'f0adf8a8246c5a1ee16', obj2Type: 'SMD Pad' },
  ] }, { padSummary, copperNets: { '434ce5626ab61c27e17': 'GND' } });
  assert.equal(via, 'PCB DRC 间距不足：U1.3（网络 3V3） 与 过孔 90faa28c941a2644 只相隔 0.04 mil，规则要求 5.98 mil；位置 (-402.86, -226.58) mil');
  assert.equal(track, 'PCB DRC 间距不足：走线（网络 GND） 与 U1.5（网络 SDA） 只相隔 0.04 mil，规则要求 5.98 mil；位置 (-402.86, -226.58) mil');
});

// The third real run failed three times on this violation, worded as two ids the model could do nothing about.
test('a keepout region in conflict with a component is named by the region and the component', () => {
  const [line] = describePcbDrc({ violations: [{ ruleName: 'otherClearance', errorType: 'Other Spacing', position: { x: 200.796, y: 1050 }, obj1: '99d93624226a810b', obj1Type: 'Prohibited Region', obj2: 'f0adf8a8246c5a1e', obj2Type: 'Device', minDistance: 0, clearance: 0 }] },
    { padSummary, outline: { keepoutRegions: [{ name: 'antenna', primitiveId: '99d93624226a810b', layer: 12, ruleType: [5, 6, 7, 8] }] } });
  assert.equal(line, 'PCB DRC 净空区冲突：净空区 antenna 与 U1 重叠或相距不足；位置 (200.8, 1050) mil。净空区里不能有铜，其他器件的本体也不能压在净空区上，请把它移开。');
});

test('a routing failure comes back as layout feedback that names the pads and the rule', () => {
  const result = {
    status: 'verification_failed', fault: 'design', failedStage: 'pcb_route',
    project: { uuid: 'p', friendlyName: 'wish2pcb design mxh000000' },
    pcb: { padSummary, keepoutViolations: [{ keepout: 'antenna', kind: 'track', id: 't1', net: 'GND' }], routing: { routingCompleted: true, terminalState: 'completed', postDrc: { state: 'failed', totalCount: 2, violations: [spacing] } } },
  };
  const feedback = executionFeedback(result);
  assert.equal(feedback.stage, 'layout');
  assert.deepEqual(feedback.errors, [
    'PCB DRC 间距不足：U1.3（网络 3V3） 与 C2.1（网络 3V3） 只相隔 0.04 mil，规则要求 5.98 mil；位置 (-402.86, -226.58) mil',
    '净空区 antenna 里有 1 条走线（网络：GND×1）；净空区内不能有铜。请调整摆放，让这些网络的走线不必经过这个区域，例如把相关器件移到板子的另一侧，或者加大板框。',
  ]);
  // The antenna-end ground pads drew 28 ground tracks through the keepout in a real run; that is one line, by net.
  const [line] = describeKeepoutViolations([
    ...Array.from({ length: 26 }, () => ({ keepout: 'antenna', kind: 'track', net: 'GND' })),
    { keepout: 'antenna', kind: 'track', net: '3V3' }, { keepout: 'antenna', kind: 'via', net: '3V3' },
    { keepout: 'usb', kind: 'via', net: 'D+' },
  ]);
  assert.equal(line, '净空区 antenna 里有 27 条走线、1 个过孔（网络：GND×26、3V3×2）；净空区内不能有铜。请调整摆放，让这些网络的走线不必经过这个区域，例如把相关器件移到板子的另一侧，或者加大板框。');
  assert.match(executionFeedback({ ...result, pcb: { ...result.pcb, routing: { routingCompleted: false, terminalState: 'failed', preDrc: { violations: [] } } } }).errors[0], /自动布线没有完成（状态 failed）/);

  // The Agent stops waiting for a router that will take longer than it waits, or that has stopped moving. How long a
  // board takes is a matter of its layout, and the model is the only one who can change that: a controller board was at
  // 3 percent after 150 seconds on one layout and at 10 on another (2026-12-13). So it is told how slow its layout was.
  const stopped = { ...result, pcb: { ...result.pcb, keepoutViolations: [], routing: { routingCompleted: false, terminalState: 'running', cancelled: true, preDrc: { violations: [] } } } };
  const tooSlow = executionFeedback({ ...stopped, pcb: { ...stopped.pcb, routing: { ...stopped.pcb.routing, gaveUp: 'too slow', progress: 3, elapsedMs: 151000, projectedMs: 5033000, limitMs: 3600000 } } });
  assert.equal(tooSlow.errors[0], '自动布线太慢，已取消：151 秒布完 3%，按这个速度整块板要 84 分钟，超过 Agent 最多等待的 60 分钟。请调整摆放让布线更快：加大板框，把器件拉开。');
  assert.match(executionFeedback({ ...stopped, pcb: { ...stopped.pcb, routing: { ...stopped.pcb.routing, gaveUp: 'stalled', progress: 60, elapsedMs: 510000, projectedMs: 850000, limitMs: 3600000 } } }).errors[0], /^自动布线停住了，已取消：进度停在 60%，5 分钟没有前进。/);
});

test('a schematic that does not read back comes back as circuit feedback with every mismatch and DRC item', () => {
  const feedback = executionFeedback({
    status: 'verification_failed', fault: 'design', failedStage: 'verify',
    verification: {
      componentSetCheck: { ok: false, expected: ['R1', 'U1'], actual: ['R1', 'R2'] },
      failures: [{ ref: 'R1', pin: '2', expected: 'SDA', actual: '' }],
      schematicDrcViolations: [{ type: 'error', rule: 'CHECKFLOATPIN', primitives: [{ name: '2', designator: 'R1', primitiveId: 'x', sheet: 's' }], net: 'SDA' }],
    },
  });
  assert.equal(feedback.stage, 'schematic');
  assert.deepEqual(feedback.errors, [
    '原理图回读：R1 引脚 2 按设计应在网络 SDA，EDA 里实际是 （未连接）。',
    '原理图里的器件与设计不一致：设计是 R1、U1，EDA 里是 R1、R2。',
    '原理图 DRC [error] CHECKFLOATPIN：R1.2（网络 SDA）',
  ]);
});

test('failures that are not about the design give the model nothing to redo, and a silent design failure still says where', () => {
  assert.equal(executionFeedback({ status: 'failed', fault: 'agent', failedStage: 'populate', error: 'createProject returned no project UUID' }), null);
  assert.equal(executionFeedback({ status: 'manufacturing_exported' }), null);
  assert.deepEqual(executionFeedback({ status: 'failed_partial_write', fault: 'design', failedStage: 'pcb_outline', error: 'components outside the requested outline: U1, C2' }),
    { stage: 'layout', errors: ['EDA 的板框和净空区检查没有通过：components outside the requested outline: U1, C2。'] });
  assert.deepEqual(executionFeedback({ status: 'verification_failed', fault: 'design', failedStage: 'verify', verification: null }),
    { stage: 'schematic', errors: ['EDA 的原理图回读和 DRC 检查没有通过，但没有可读的明细。'] });
  const precheck = executionFeedback({ status: 'failed', fault: 'design', failedStage: 'placement_precheck', placementPrecheck: [{ kind: 'pad_clearance', refs: ['C1', 'U1'], gapMil: 8, pads: 'C1.1 / U1.3' }, { kind: 'pad_outside_outline', ref: 'U1', pad: '36', side: 'top', marginMil: 4 }] });
  assert.equal(precheck.stage, 'layout');
  assert.match(precheck.errors[0], /C1 与 U1 的焊盘只相隔 8 mil（C1\.1 \/ U1\.3）/);
  assert.match(precheck.errors[1], /U1 的焊盘 36 离板框上边只有 4 mil，至少需要 20 mil/);
});
