const args = __CLI__.args ?? {};
const { projectId, schematicUuid, pcbUuid, boardName } = args;
if (![projectId, schematicUuid, pcbUuid, boardName].every(value => typeof value === 'string' && value)) throw new Error('projectId, schematicUuid, pcbUuid and boardName are required');
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (project?.uuid !== projectId) throw new Error('project identity mismatch');
const board = await eda.dmt_Board.getBoardInfo(boardName);
if (board?.schematic?.uuid !== schematicUuid || board?.pcb?.uuid !== pcbUuid) throw new Error('board association mismatch');
const tabId = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('PCB failed to open');
const beforeObjects = await eda.pcb_PrimitiveComponent.getAll();
const before = Object.fromEntries(beforeObjects.map(component => [component.getState_Designator(), {
  supplierId: component.getState_SupplierId(), x: component.getState_X(), y: component.getState_Y(), rotation: component.getState_Rotation(),
  pads: (component.getState_Pads() ?? []).map(pad => ({ number: pad.padNumber, net: pad.net })),
}]));
const baseRefs = ['C1', 'C2', 'D1', 'J1', 'R1', 'R2', 'R3', 'U1'];
if (JSON.stringify(Object.keys(before).sort()) !== JSON.stringify(baseRefs)) throw new Error('unexpected baseline PCB component set');
const importResult = await eda.pcb_Document.importChanges(schematicUuid, true);
if (!importResult) throw new Error('importChanges returned false');
const afterImport = await eda.pcb_PrimitiveComponent.getAll();
const expectedRefs = [...baseRefs, 'R4', 'D2'].sort();
const refs = afterImport.map(component => component.getState_Designator()).sort();
if (JSON.stringify(refs) !== JSON.stringify(expectedRefs)) throw new Error('updated PCB component set mismatch: ' + JSON.stringify(refs));
const plan = {
  J1: { x: 500, y: -180, rotation: 0 }, R2: { x: 360, y: -340, rotation: 0 }, R3: { x: 640, y: -340, rotation: 0 },
  U1: { x: 500, y: -500, rotation: 0 }, C1: { x: 490, y: -590, rotation: 0 }, C2: { x: 670, y: -500, rotation: 0 },
  R1: { x: 680, y: -630, rotation: 0 }, D1: { x: 800, y: -630, rotation: 0 },
  R4: { x: 810, y: -730, rotation: 0 }, D2: { x: 920, y: -730, rotation: 0 },
};
const byRef = Object.fromEntries(afterImport.map(component => [component.getState_Designator(), component]));
for (const [ref, target] of Object.entries(plan)) {
  const result = await eda.pcb_PrimitiveComponent.modify(byRef[ref].getState_PrimitiveId(), target);
  if (result === false) throw new Error('PCB placement update returned false for ' + ref);
}
const rereadObjects = await eda.pcb_PrimitiveComponent.getAll();
const after = Object.fromEntries(rereadObjects.map(component => [component.getState_Designator(), {
  supplierId: component.getState_SupplierId(), x: component.getState_X(), y: component.getState_Y(), rotation: component.getState_Rotation(),
  pads: (component.getState_Pads() ?? []).map(pad => ({ number: pad.padNumber, net: pad.net })),
}]));
for (const [ref, target] of Object.entries(plan)) if (after[ref]?.x !== target.x || after[ref]?.y !== target.y || after[ref]?.rotation !== target.rotation) throw new Error('placement readback mismatch for ' + ref);
for (const ref of baseRefs) if (before[ref]?.supplierId !== after[ref]?.supplierId) throw new Error('existing component identity changed for ' + ref);
const expectedNewPads = { R4: { '1': '+3V3', '2': 'LED_B' }, D2: { '1': 'LED_B', '2': 'GND' } };
for (const [ref, pins] of Object.entries(expectedNewPads)) {
  const actual = Object.fromEntries((after[ref]?.pads ?? []).map(pad => [String(pad.number), pad.net]));
  for (const [pin, net] of Object.entries(pins)) if (actual[pin] !== net) throw new Error('new PCB pad net mismatch: ' + ref + '.' + pin);
}
const saved = await eda.pcb_Document.save();
if (!saved) throw new Error('PCB save returned false');
const drc = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
return { projectId, schematicUuid, pcbUuid, boardName, tabId, importResult, before, plan, after, drc, saved, scope: { existingComponentsPreserved: true, secondLedImported: true, newPadsMatchedSchematic: true, routingUpdated: false, productionReady: false } };