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
const job = await eda.pcb_Document.startAutoRouting({ RoutingNets: expectedNets, layers: layers.map(layer => layer.id) });
if (!job?.jobId) throw new Error('autorouter returned no job ID');
const statuses = [];
let status;
const startedAt = Date.now();
while (Date.now() - startedAt < 135000) {
  status = await eda.pcb_Document.getAutoJobStatus(job.jobId);
  statuses.push(status);
  const state = String(status?.status ?? status?.state ?? '').toLowerCase();
  if (['completed', 'failed', 'cancelled', 'canceled'].includes(state)) break;
  await new Promise(resolve => eda.sys_Timer.setTimeoutTimer('wish2pcb-agent-pcb-route-poll', 3000, resolve));
}
const terminalState = String(status?.status ?? status?.state ?? 'timeout').toLowerCase();
if (terminalState !== 'completed') {
  return { projectId, pcbUuid, boardName, tabId, jobId: job.jobId, terminalState, statuses, elapsedMs: Date.now() - startedAt, layers, requestedNets: expectedNets, preDrc: before, routingCompleted: false };
}
const saved = await eda.pcb_Document.save();
if (!saved) throw new Error('autoroute completed but PCB save returned false');
const postDrc = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
const tracks = await eda.pcb_PrimitiveLine.getAll();
const vias = await eda.pcb_PrimitiveVia.getAll();
// Keepouts are verified on the routed copper: any track that touches the box or via inside it is a violation.
const keepouts = Array.isArray(args.keepouts) ? args.keepouts : [];
const segmentHitsBox = (x1, y1, x2, y2, box) => {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
    return true;
  };
  return clip(-dx, x1 - box.left) && clip(dx, box.right - x1) && clip(-dy, y1 - box.bottom) && clip(dy, box.top - y1);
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
  projectId, pcbUuid, boardName, tabId, jobId: job.jobId, terminalState, statuses, elapsedMs: Date.now() - startedAt,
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