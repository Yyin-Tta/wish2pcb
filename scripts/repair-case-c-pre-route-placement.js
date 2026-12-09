const args = __CLI__.args ?? {};
const { projectId, schematicUuid, pcbUuid, boardName } = args;
if (![projectId, schematicUuid, pcbUuid, boardName].every(value => typeof value === 'string' && value)) throw new Error('projectId, schematicUuid, pcbUuid and boardName are required');
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (project?.uuid !== projectId) throw new Error('project identity mismatch');
const board = await eda.dmt_Board.getBoardInfo(boardName);
if (board?.schematic?.uuid !== schematicUuid || board?.pcb?.uuid !== pcbUuid) throw new Error('board association mismatch');
const tabId = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('PCB failed to open for placement recovery');
const components = await eda.pcb_PrimitiveComponent.getAll();
const byRef = Object.fromEntries(components.map(component => [component.getState_Designator(), component]));
const before = Object.fromEntries(['R4', 'D2'].map(ref => [ref, { x: byRef[ref]?.getState_X(), y: byRef[ref]?.getState_Y(), rotation: byRef[ref]?.getState_Rotation() }]));
const verifiedFallback = { R4: { x: 810, y: -730, rotation: 0 }, D2: { x: 920, y: -730, rotation: 0 } };
for (const [ref, target] of Object.entries(verifiedFallback)) {
  if (!byRef[ref]) throw new Error('Missing new LED component ' + ref);
  const result = await eda.pcb_PrimitiveComponent.modify(byRef[ref].getState_PrimitiveId(), target);
  if (result === false) throw new Error('DRC placement recovery failed for ' + ref);
}
const refreshed = await Promise.all(Object.keys(verifiedFallback).map(ref => eda.pcb_PrimitiveComponent.get(byRef[ref].getState_PrimitiveId())));
const positions = Object.fromEntries(refreshed.map(component => [component.getState_Designator(), { x: component.getState_X(), y: component.getState_Y(), rotation: component.getState_Rotation() }]));
for (const [ref, target] of Object.entries(verifiedFallback)) if (positions[ref]?.x !== target.x || positions[ref]?.y !== target.y || positions[ref]?.rotation !== target.rotation) throw new Error('DRC placement recovery readback mismatch for ' + ref);
const saved = await eda.pcb_Document.save();
if (!saved) throw new Error('PCB save after DRC placement recovery returned false');
return { projectId, schematicUuid, pcbUuid, boardName, tabId, before, positions, saved, strategy: 'restore previously DRC-clean Case C LED coordinates', freshDrcRequired: true };
