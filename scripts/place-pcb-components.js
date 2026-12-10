const args = __CLI__.args ?? {};
const { projectId, schematicUuid, pcbUuid, boardName, placements } = args;
if (![projectId, schematicUuid, pcbUuid, boardName].every(value => typeof value === 'string' && value) || !placements || typeof placements !== 'object' || Array.isArray(placements)) throw new Error('projectId, schematicUuid, pcbUuid, boardName and placements are required');
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (project?.uuid !== projectId) throw new Error('project identity mismatch');
const board = await eda.dmt_Board.getBoardInfo(boardName);
if (board?.schematic?.uuid !== schematicUuid || board?.pcb?.uuid !== pcbUuid) throw new Error('board association mismatch');
const tabId = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('PCB failed to open for placement update');
const components = await eda.pcb_PrimitiveComponent.getAll();
const byRef = Object.fromEntries(components.map(component => [component.getState_Designator(), component]));
const before = {};
for (const [ref, target] of Object.entries(placements)) {
  if (!byRef[ref] || !Number.isFinite(target?.x) || !Number.isFinite(target?.y)) throw new Error('invalid placement request for ' + ref);
  before[ref] = { x: byRef[ref].getState_X(), y: byRef[ref].getState_Y(), rotation: byRef[ref].getState_Rotation() };
  const result = await eda.pcb_PrimitiveComponent.modify(byRef[ref].getState_PrimitiveId(), target);
  if (result === false) throw new Error('PCB placement update returned false for ' + ref);
}
const refreshed = await Promise.all(Object.keys(placements).map(ref => eda.pcb_PrimitiveComponent.get(byRef[ref].getState_PrimitiveId())));
const after = Object.fromEntries(refreshed.map(component => [component.getState_Designator(), { x: component.getState_X(), y: component.getState_Y(), rotation: component.getState_Rotation() }]));
for (const [ref, target] of Object.entries(placements)) {
  if (after[ref]?.x !== target.x || after[ref].y !== target.y || after[ref].rotation !== target.rotation) throw new Error('placement readback mismatch for ' + ref);
}
const saved = await eda.pcb_Document.save();
if (!saved) throw new Error('PCB save after placement update returned false');
return { projectId, schematicUuid, pcbUuid, boardName, tabId, before, after, saved, freshDrcRequired: true };
