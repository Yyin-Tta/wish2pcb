const args = __CLI__.args ?? {};
const { projectId, pcbUuid, boardName } = args;
if (![projectId, pcbUuid, boardName].every(value => typeof value === 'string' && value)) throw new Error('projectId, pcbUuid and boardName are required');
const plan = {
  units: 'mil',
  coordinateSystem: 'x-right,y-up; component x/y are footprint anchors',
  rationale: 'Provisional two-layer low-voltage layout; board edge and enclosure fit remain unsigned.',
  placements: {
    J1: { x: 500, y: -180, rotation: 0 }, R2: { x: 360, y: -340, rotation: 0 }, R3: { x: 640, y: -340, rotation: 0 },
    U1: { x: 500, y: -500, rotation: 0 }, C1: { x: 490, y: -590, rotation: 0 }, C2: { x: 670, y: -500, rotation: 0 },
    R1: { x: 680, y: -630, rotation: 0 }, D1: { x: 800, y: -630, rotation: 0 },
  },
};
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (project?.uuid !== projectId) throw new Error('current project identity mismatch');
const pcb = await eda.dmt_Pcb.getPcbInfo(pcbUuid);
if (pcb?.parentProjectUuid !== projectId || pcb?.parentBoardName !== boardName) throw new Error('PCB/board association mismatch');
const tabId = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('PCB failed to open');
const beforeObjects = await eda.pcb_PrimitiveComponent.getAll();
const expectedRefs = Object.keys(plan.placements).sort();
const beforeRefs = beforeObjects.map(item => item.getState_Designator()).sort();
if (JSON.stringify(beforeRefs) !== JSON.stringify(expectedRefs)) throw new Error('unexpected imported component set: ' + JSON.stringify(beforeRefs));
const before = beforeObjects.map(item => ({ ref: item.getState_Designator(), x: item.getState_X(), y: item.getState_Y(), rotation: item.getState_Rotation() }));
const byRef = Object.fromEntries(beforeObjects.map(item => [item.getState_Designator(), item]));
for (const [ref, target] of Object.entries(plan.placements)) {
  const result = await eda.pcb_PrimitiveComponent.modify(byRef[ref].getState_PrimitiveId(), target);
  if (result === false) throw new Error('placement modify returned false for ' + ref);
}
const afterObjects = await eda.pcb_PrimitiveComponent.getAll();
const after = Object.fromEntries(afterObjects.map(item => [item.getState_Designator(), {
  primitiveId: item.getState_PrimitiveId(), x: item.getState_X(), y: item.getState_Y(), rotation: item.getState_Rotation(),
  layer: item.getState_Layer(), pads: (item.getState_Pads() ?? []).map(pad => ({ number: pad.padNumber, net: pad.net })),
}]));
for (const [ref, target] of Object.entries(plan.placements)) {
  const actual = after[ref];
  if (!actual || actual.x !== target.x || actual.y !== target.y || actual.rotation !== target.rotation) throw new Error('placement readback mismatch for ' + ref);
}
const drc = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
const saved = await eda.pcb_Document.save();
if (!saved) throw new Error('PCB save returned false');
return { projectId, pcbUuid, boardName, tabId, plan, before, after, drc, saved, scope: { placementApplied: true, outlineDefined: false, routingComplete: false, manufacturingExports: false, productionReady: false } };