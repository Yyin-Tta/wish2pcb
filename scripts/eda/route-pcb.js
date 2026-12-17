const args = __CLI__.args ?? {};
const { projectId, pcbUuid, boardName } = args;
if (![projectId, pcbUuid, boardName].every(value => typeof value === 'string' && value)) throw new Error('projectId, pcbUuid and boardName are required');
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (project?.uuid !== projectId) throw new Error('current project identity mismatch');
const board = await eda.dmt_Board.getBoardInfo(boardName);
if (board?.pcb?.uuid !== pcbUuid) throw new Error('PCB/board association mismatch');
const tabId = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('PCB failed to open');
const before = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
const connectionCount = before.groups?.find(group => group.name === 'Connection Error')?.count;
// The design IR supplies the nets to route and the number of unrouted connection groups expected before routing.
const expectedNets = args.nets;
const expectedConnectionGroups = args.expectedConnectionGroups;
if (!Array.isArray(expectedNets) || !expectedNets.length || !Number.isInteger(expectedConnectionGroups) || expectedConnectionGroups < 0) throw new Error('args.nets and args.expectedConnectionGroups are required');
const netNames = await eda.pcb_Net.getAllNetsName();
for (const net of expectedNets) if (!netNames.includes(net)) throw new Error('expected net missing before routing: ' + net);
if (connectionCount !== expectedConnectionGroups) throw new Error('unexpected pre-route connection group count: ' + connectionCount + ' (expected ' + expectedConnectionGroups + ')');
const layers = (await eda.pcb_Layer.getAllLayers()).filter(layer => layer.type === 'SIGNAL' && layer.layerStatus === 1);
if (layers.length < 2) throw new Error('expected at least two enabled signal layers');
const signalLayers = layers.map(layer => layer.id);

// One job of the router that puts completion before speed (optimization 1 is EPCB_AutoRoutingOptimization.COMPLETION):
// without it three boards of 2026-12-11 each lost two to five connections in all three of their attempts.
// It is waited on for WAIT_FIRST_MS. Its progress moves at a steady rate, so by then it says how long the whole board
// takes: a job that will be done within WAIT_TOTAL_MS is waited on to the end. One that will not, or that has stopped
// moving for STALL_MS, is cancelled, so that it lays no copper on a board the Agent is about to empty, and the model
// is told how slow its layout was. How long a board takes is a matter of its layout: a controller board with ten
// headers was at 10 percent after 150 seconds on one layout and done, DRC clean, at 1514 seconds, and at 3, 5 and 6
// percent on three others (2026-12-13). Two other boards were cancelled at 88 and 98 percent by a flat 150 seconds
// (2026-12-12).
// The editor's fast engine (ULTRA_FAST) was tried for such a board and dropped. It routed every board in a minute or
// less, and left 6 to 615 spacing errors every time, tracks and vias too close to through-hole pads, with the board's
// own rules passed to it and without them. Starting this router again on the copper it had laid closed nothing either,
// and asking it for one net at a time made no difference: a job's time is the board's, not the nets'.
const WAIT_FIRST_MS = 150000;
const WAIT_TOTAL_MS = 3600000;
const STALL_MS = 300000;
const ENDED = ['completed', 'failed', 'cancelled', 'canceled'];
const job = await eda.pcb_Document.startAutoRouting({ RoutingNets: expectedNets, layers: signalLayers, optimization: 1 });
if (!job?.jobId) throw new Error('autorouter returned no job ID');
const statuses = [];
let status;
const startedAt = Date.now();
let lastProgress;
let movedAt = startedAt;
let now = startedAt;
let projectedMs = null;
let gaveUp = null;
for (;;) {
  status = await eda.pcb_Document.getAutoJobStatus(job.jobId);
  statuses.push(status);
  now = Date.now();
  const elapsed = now - startedAt;
  if (ENDED.includes(String(status?.state ?? status?.status ?? '').toLowerCase())) break;
  if (status?.progress !== lastProgress) { lastProgress = status?.progress; movedAt = now; }
  // How long the whole board takes at the rate it has gone so far.
  const percent = Number(status?.progress);
  projectedMs = percent > 0 ? elapsed / (percent / 100) : Infinity;
  if (elapsed >= WAIT_FIRST_MS) {
    if (now - movedAt > STALL_MS) { gaveUp = 'stalled'; break; }
    if (projectedMs > WAIT_TOTAL_MS || elapsed >= WAIT_TOTAL_MS) { gaveUp = 'too slow'; break; }
  }
  await new Promise(resolve => eda.sys_Timer.setTimeoutTimer('wish2pcb-agent-pcb-route-poll', 3000, resolve));
}
const terminalState = String(status?.state ?? status?.status ?? 'timeout').toLowerCase();
const progress = status?.progress ?? null;
const elapsedMs = now - startedAt;
if (terminalState !== 'completed') {
  // A job that ended on its own needs no cancel; one still running does.
  const cancelled = ENDED.includes(terminalState) ? null : Boolean(await Promise.resolve(eda.pcb_Document.cancelAutoJob(job.jobId)).catch(() => false));
  return { projectId, pcbUuid, boardName, tabId, jobId: job.jobId, terminalState, progress, cancelled, gaveUp, projectedMs: Number.isFinite(projectedMs) ? projectedMs : null, limitMs: WAIT_TOTAL_MS, statuses, elapsedMs, layers, requestedNets: expectedNets, preDrc: before, routingCompleted: false };
}
const saved = await eda.pcb_Document.save();
if (!saved) throw new Error('autoroute completed but PCB save returned false');
const postDrc = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
const tracks = await eda.pcb_PrimitiveLine.getAll();
const vias = await eda.pcb_PrimitiveVia.getAll();
// Keepouts are verified on the routed copper: any track that touches the box or via inside it is a violation.
const keepouts = Array.isArray(args.keepouts) ? args.keepouts : [];
// Does the segment itself meet the box? (Liang-Barsky.) The part of the segment inside the box is [t0, t1] over the
// segment, and has to meet [0, 1]. Without that last condition the infinite line was tested: on 2026-12-17 every
// board of three attempts was refused for copper in the antenna keepout where none was, because stubs below the
// keepout and 45-degree tracks elsewhere lay on lines that cross it.
const segmentHitsBox = (x1, y1, x2, y2, box) => {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  for (const [p, q] of [[-dx, x1 - box.left], [dx, box.right - x1], [-dy, y1 - box.bottom], [dy, box.top - y1]]) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
      if (t0 > t1) return false;
    }
  }
  return t0 <= 1 && t1 >= 0;
};
const keepoutViolations = [];
for (const box of keepouts) {
  for (const track of tracks) {
    if (segmentHitsBox(track.getState_StartX(), track.getState_StartY(), track.getState_EndX(), track.getState_EndY(), box)) keepoutViolations.push({ keepout: box.name, kind: 'track', id: track.getState_PrimitiveId(), net: track.getState_Net() });
  }
  for (const via of vias) {
    if (via.getState_X() > box.left && via.getState_X() < box.right && via.getState_Y() > box.bottom && via.getState_Y() < box.top) keepoutViolations.push({ keepout: box.name, kind: 'via', id: via.getState_PrimitiveId(), net: via.getState_Net() });
  }
}
return {
  projectId, pcbUuid, boardName, tabId, jobId: job.jobId, terminalState, progress, statuses, elapsedMs: Date.now() - startedAt,
  layers, requestedNets: expectedNets, preDrc: before, postDrc, keepouts, keepoutViolations,
  trackCount: tracks.length,
  tracks: tracks.map(track => ({ id: track.getState_PrimitiveId(), net: track.getState_Net(), layer: track.getState_Layer(), x1: track.getState_StartX(), y1: track.getState_StartY(), x2: track.getState_EndX(), y2: track.getState_EndY(), width: track.getState_LineWidth() })),
  viaCount: vias.length,
  vias: vias.map(via => ({ id: via.getState_PrimitiveId(), net: via.getState_Net(), x: via.getState_X(), y: via.getState_Y(), diameter: via.getState_Diameter?.(), drill: via.getState_Drill?.() })),
  saved,
  routingCompleted: true,
  // A board with copper inside a keepout is not verified, whatever the DRC says about it.
  pcbVerified: postDrc?.state === 'passed' && postDrc?.totalCount === 0 && keepoutViolations.length === 0,
  scope: { routingComplete: true, freshPcbDrc: postDrc?.state === 'passed' && postDrc?.totalCount === 0 && keepoutViolations.length === 0, manufacturingExports: false, productionReady: false },
};
