'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The editor script through which the Agent routes a board, run against a fake editor. The router is asked to finish
// before it is asked to be quick: three boards of 2026-12-11 each lost two to five connections in every one of their
// attempts without it. A job that is well along is waited on longer, because two boards were cancelled at 88 and 98
// percent; one that is not is cancelled, so that it lays no copper on a board the Agent is about to empty.
const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'eda', 'route-pcb.js'), 'utf8');
// The script tells time by Date.now alone; every call moves the fake clock on by half a minute.
const run = (eda, args) => { let clock = 0; return Function('eda', '__CLI__', 'Date', `return (async function () {\n${script}\n})()`)(eda, { args }, { now: () => (clock += 30000) }); };
const open = count => ({ state: count ? 'failed' : 'passed', totalCount: count, groups: [], violations: Array.from({ length: count }, (_value, index) => ({ ruleName: 'Common', errorType: 'No Connection', position: { x: index, y: index }, obj1: `pad-${index}`, obj1Type: 'SMD Pad', explanation: 'Common', globalIndex: `err${index}` })) });
const pre = { state: 'failed', totalCount: 7, groups: [{ name: 'Connection Error', count: 7 }], violations: [] };

/**
 * An editor whose router is polled as `progress` says: the first poll reads running at 2 percent, each later one
 * the next number of the list, and the last number is held; when the list's end is 100 the job ends completed and
 * leaves `open` connections open. Cancelling is remembered.
 */
const editor = ({ progress = [100], openAfter = 0, state = 'completed' } = {}) => {
  const starts = [];
  const cancels = [];
  let polls = 0;
  let drcReads = 0;
  let openNow = 7;
  return {
    starts, cancels,
    dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: 'project-1' }) },
    dmt_Board: { getBoardInfo: async () => ({ pcb: { uuid: 'pcb-1' } }) },
    dmt_EditorControl: { openDocument: async () => 'tab-1', waitForDocumentReady: async () => true },
    pcb_Drc: { checkDetailed: async () => { drcReads += 1; return drcReads === 1 ? pre : open(openNow); } },
    pcb_Net: { getAllNetsName: async () => ['A', 'GND'] },
    pcb_Layer: { getAllLayers: async () => [{ id: 1, type: 'SIGNAL', layerStatus: 1 }, { id: 2, type: 'SIGNAL', layerStatus: 1 }] },
    pcb_Document: {
      startAutoRouting: async props => { starts.push(props); return { jobId: 'job-1' }; },
      getAutoJobStatus: async () => {
        polls += 1;
        const percent = polls === 1 ? 2 : progress[Math.min(polls - 2, progress.length - 1)];
        if (percent >= 100) openNow = openAfter;
        return { state: percent >= 100 ? state : 'running', progress: percent };
      },
      cancelAutoJob: async jobId => { cancels.push(jobId); return true; },
      save: async () => true,
    },
    pcb_PrimitiveLine: { getAll: async () => [] },
    pcb_PrimitiveVia: { getAll: async () => [] },
    sys_Timer: { setTimeoutTimer: (_name, _ms, resolve) => resolve() },
  };
};
const args = { projectId: 'project-1', pcbUuid: 'pcb-1', boardName: 'Board1', nets: ['A', 'GND'], expectedConnectionGroups: 7, keepouts: [] };

test('the router is asked to finish every connection before it is asked to be quick, and a job that is not far along is cancelled', async () => {
  // Done at once: asked with completion first, nothing cancelled, the board verified.
  const plain = editor();
  const board = await run(plain, args);
  assert.deepEqual([board.routingCompleted, board.pcbVerified, board.postDrc.totalCount, board.saved, board.progress], [true, true, 0, true, 100]);
  assert.deepEqual([plain.starts, plain.cancels], [[{ RoutingNets: ['A', 'GND'], layers: [1, 2], optimization: 1 }], []]);
  // Connections the router could not close are on the board as they are, and the board is not verified.
  assert.equal((await run(editor({ openAfter: 2 }), args)).pcbVerified, false);

  // A job at 88 percent when the first wait is over is waited on, and the board is routed when it ends.
  const nearly = editor({ progress: [20, 40, 60, 80, 88, 94, 100] });
  const waited = await run(nearly, args);
  assert.deepEqual([waited.routingCompleted, waited.pcbVerified, waited.progress, nearly.starts.length, nearly.cancels], [true, true, 100, 1, []]);
  assert.ok(waited.elapsedMs > 150000);

  // A slow job is waited on when its rate says it will be done in time: a controller board was at 8 percent after
  // 150 seconds and done at 1514 seconds on 2026-12-13, with a clean DRC.
  const steady = editor({ progress: Array.from({ length: 60 }, (_value, index) => 2 * (index + 1)) });
  const slowButSure = await run(steady, args);
  assert.deepEqual([slowButSure.routingCompleted, slowButSure.pcbVerified, slowButSure.progress, slowButSure.cancelled, steady.cancels], [true, true, 100, undefined, []]);
  assert.ok(slowButSure.elapsedMs >= 1500000 && slowButSure.elapsedMs < 1620000, `${slowButSure.elapsedMs} ms`);

  // Up to an hour: 5 percent after 150 seconds is 50 minutes, and the board is routed when it ends.
  const plodding = editor({ progress: Array.from({ length: 110 }, (_value, index) => index + 2) });
  const hour = await run(plodding, args);
  assert.deepEqual([hour.routingCompleted, hour.pcbVerified, hour.progress, plodding.cancels], [true, true, 100, []]);
  assert.ok(hour.elapsedMs >= 3000000 && hour.elapsedMs < 3060000, `${hour.elapsedMs} ms`);

  // One whose rate says it would take longer than the Agent waits is cancelled when the first wait is over, and says
  // why and how long the board looked like it would take.
  const crawling = editor({ progress: [1, 2, 2, 2, 3, 3, 3] });
  const givenUp = await run(crawling, args);
  assert.deepEqual([givenUp.routingCompleted, givenUp.terminalState, givenUp.progress, givenUp.cancelled, givenUp.gaveUp, Math.round(givenUp.projectedMs / 1000), givenUp.limitMs, crawling.cancels], [false, 'running', 2, true, 'too slow', 7500, 3600000, ['job-1']]);
  assert.ok(givenUp.elapsedMs >= 150000 && givenUp.elapsedMs < 210000, `${givenUp.elapsedMs} ms`);

  // One that stops moving is cancelled after five minutes of standing still, whatever its rate was.
  const stalled = editor({ progress: [10, 20, 30, 40, 50, 60, 60, 60] });
  const stuck = await run(stalled, args);
  assert.deepEqual([stuck.routingCompleted, stuck.terminalState, stuck.progress, stuck.cancelled, stuck.gaveUp, stalled.cancels], [false, 'running', 60, true, 'stalled', ['job-1']]);
  assert.ok(stuck.elapsedMs >= 510000 && stuck.elapsedMs < 570000, `${stuck.elapsedMs} ms`);

  // A job that fails on its own is not cancelled.
  const broken = editor({ state: 'failed' });
  const failed = await run(broken, args);
  assert.deepEqual([failed.routingCompleted, failed.terminalState, failed.cancelled, broken.cancels], [false, 'failed', null, []]);
});

// Copper in a keepout is what the board says it is: a track the box really meets, or a via inside it. Three boards of
// 2026-12-17 were refused for 12 to 20 tracks in the antenna keepout where none was: stubs below it and 45-degree
// tracks far away lie on lines that cross it.
test('only a track that meets the keepout, or a via inside it, is copper in the keepout', async () => {
  const track = (id, net, x1, y1, x2, y2) => ({ getState_PrimitiveId: () => id, getState_Net: () => net, getState_StartX: () => x1, getState_StartY: () => y1, getState_EndX: () => x2, getState_EndY: () => y2, getState_Layer: () => 1, getState_LineWidth: () => 10 });
  const via = (id, net, x, y) => ({ getState_PrimitiveId: () => id, getState_Net: () => net, getState_X: () => x, getState_Y: () => y, getState_Diameter: () => 24, getState_Drill: () => 12 });
  const fake = editor();
  fake.pcb_PrimitiveLine.getAll = async () => [
    track('crossing', 'GND', 380, 1500, 620, 1500),        // through the box, left to right
    track('along-edge', 'SDA', 500, 1500, 500, 1300),      // ends on the box's lower edge
    track('stub-below', 'GND', 500, 1100, 500, 1180),      // climbs toward the box and stops 120 mil short of it
    track('far-diagonal', 'USB_DP', 1500, 900, 1480, 920), // its line would cross the box, the track ends 500 mil away
    track('above', '3V3', 500, 2200, 500, 2400),           // beyond the box
  ];
  fake.pcb_PrimitiveVia.getAll = async () => [via('inside', 'GND', 500, 1400), via('outside', 'SCL', 200, 1400), via('on-edge', 'SCL', 900, 1300)];
  const board = await run(fake, { ...args, keepouts: [{ name: 'antenna', left: 400, right: 900, bottom: 1300, top: 2100 }] });
  assert.deepEqual([board.pcbVerified, board.keepoutViolations.map(item => `${item.kind}:${item.net}`)], [false, ['track:GND', 'track:SDA', 'via:GND']]);
});
