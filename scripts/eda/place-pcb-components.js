const args = __CLI__.args ?? {};
const { projectId, schematicUuid, pcbUuid, boardName, placements, expectedRefs } = args;
if (![projectId, schematicUuid, pcbUuid, boardName].every(value => typeof value === 'string' && value) || !placements || typeof placements !== 'object' || Array.isArray(placements)) throw new Error('projectId, schematicUuid, pcbUuid, boardName and placements are required');
if (expectedRefs !== undefined && (!Array.isArray(expectedRefs) || expectedRefs.some(ref => typeof ref !== 'string'))) throw new Error('expectedRefs must be an array of designators when given');
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (project?.uuid !== projectId) throw new Error('project identity mismatch');
const board = await eda.dmt_Board.getBoardInfo(boardName);
if (board?.schematic?.uuid !== schematicUuid || board?.pcb?.uuid !== pcbUuid) throw new Error('board association mismatch');
const tabId = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('PCB failed to open for placement update');
const components = await eda.pcb_PrimitiveComponent.getAll();
const byRef = Object.fromEntries(components.map(component => [component.getState_Designator(), component]));
if (Array.isArray(expectedRefs)) {
  const actual = Object.keys(byRef).sort();
  const expected = [...expectedRefs].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('unexpected PCB component set: ' + JSON.stringify(actual));
}
const snapshot = () => Object.fromEntries(components.map(component => [component.getState_Designator(), {
  supplierId: component.getState_SupplierId(), x: component.getState_X(), y: component.getState_Y(), rotation: component.getState_Rotation(),
}]));
const before = snapshot();
for (const [ref, target] of Object.entries(placements)) {
  if (!byRef[ref] || !Number.isFinite(target?.x) || !Number.isFinite(target?.y)) throw new Error('invalid placement request for ' + ref);
  const result = await eda.pcb_PrimitiveComponent.modify(byRef[ref].getState_PrimitiveId(), target);
  if (result === false) throw new Error('PCB placement update returned false for ' + ref);
}
const refreshed = await Promise.all(Object.keys(placements).map(ref => eda.pcb_PrimitiveComponent.get(byRef[ref].getState_PrimitiveId())));
const after = Object.fromEntries(refreshed.map(component => [component.getState_Designator(), {
  supplierId: component.getState_SupplierId(), x: component.getState_X(), y: component.getState_Y(), rotation: component.getState_Rotation(),
}]));
// The editor reads coordinates back with float noise (-470 may come back as -470.00000000000006), so compare with a tolerance.
const sameSpot = (actual, target) => Math.abs(actual.x - target.x) < 1e-6 && Math.abs(actual.y - target.y) < 1e-6 && Math.abs(actual.rotation - target.rotation) < 1e-6;
for (const [ref, target] of Object.entries(placements)) {
  if (!after[ref] || !sameSpot(after[ref], target)) throw new Error('placement readback mismatch for ' + ref + ': ' + JSON.stringify({ actual: after[ref] ?? null, target }));
}
const saved = await eda.pcb_Document.save();
if (!saved) throw new Error('PCB save after placement update returned false');
const drc = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
return { projectId, schematicUuid, pcbUuid, boardName, tabId, before, after, placements, drc, saved, freshDrcRequired: true };
