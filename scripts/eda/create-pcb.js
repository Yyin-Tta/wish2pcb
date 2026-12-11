const args = __CLI__.args ?? {};
const { projectId, schematicUuid } = args;
if (![projectId, schematicUuid].every(value => typeof value === 'string' && value)) {
  throw new Error('projectId and schematicUuid are required');
}
const current = await eda.dmt_Project.getCurrentProjectInfo();
if (current?.uuid !== projectId) throw new Error('current project does not match the requested verified schematic');
const schematic = await eda.dmt_Schematic.getSchematicInfo(schematicUuid);
if (schematic?.parentProjectUuid !== projectId || !schematic.page?.length) {
  throw new Error('target schematic is missing or belongs to another project');
}

const priorBoards = await eda.dmt_Board.getAllBoardsInfo();
let board = priorBoards?.find(item => item.schematic?.uuid === schematicUuid);
let createdPcb = false;
let createdBoard = false;
if (!board) {
  const priorPcbs = await eda.dmt_Pcb.getAllPcbsInfo();
  const priorPcbIds = new Set((priorPcbs ?? []).map(item => item.uuid));
  let pcbUuid = await eda.dmt_Pcb.createPcb();
  if (!pcbUuid) {
    await new Promise(resolve => eda.sys_Timer.setTimeoutTimer('wish2pcb-pcb-create-reconcile-' + Date.now().toString(36), 1500, resolve));
    const afterPcbs = await eda.dmt_Pcb.getAllPcbsInfo();
    const added = (afterPcbs ?? []).filter(item => !priorPcbIds.has(item.uuid));
    if (added.length !== 1) throw new Error('createPcb returned no UUID; project tree reconciliation found ' + added.length + ' new PCBs');
    pcbUuid = added[0].uuid;
  }
  createdPcb = true;
  // The project tree updates on its own schedule. Read back at once, a new PCB now and then is not there yet
  // (seen once in about 80 runs), so the read is tried a few times before it counts.
  let pcbInfo = null;
  for (let attempt = 0; attempt < 5 && !(pcbInfo && pcbInfo.parentProjectUuid === projectId); attempt += 1) {
    if (attempt) await new Promise(resolve => eda.sys_Timer.setTimeoutTimer('wish2pcb-pcb-readback-' + Date.now().toString(36), 1500, resolve));
    if (!(await eda.dmt_Project.waitForReady())) throw new Error('project tree did not become ready after PCB creation');
    pcbInfo = await eda.dmt_Pcb.getPcbInfo(pcbUuid);
  }
  if (!pcbInfo || pcbInfo.parentProjectUuid !== projectId) throw new Error('new PCB failed project readback');
  const boardName = await eda.dmt_Board.createBoard(schematicUuid, pcbUuid);
  if (!boardName) {
    await eda.dmt_Project.waitForReady();
    const afterBoards = await eda.dmt_Board.getAllBoardsInfo();
    board = afterBoards?.find(item => item.schematic?.uuid === schematicUuid && item.pcb?.uuid === pcbUuid);
    if (!board) throw new Error('createBoard returned no name and exact board reconciliation found no result');
  } else {
    createdBoard = true;
    if (!(await eda.dmt_Project.waitForReady())) throw new Error('project tree did not become ready after board association');
    board = await eda.dmt_Board.getBoardInfo(boardName);
    if (board?.schematic?.uuid !== schematicUuid || board?.pcb?.uuid !== pcbUuid) {
      // getBoardInfo may lag the project tree immediately after createBoard.
      // Reconcile by the exact schematic/PCB UUID pair before failing closed.
      const reconciledBoards = await eda.dmt_Board.getAllBoardsInfo();
      board = (reconciledBoards ?? []).find(item =>
        item.schematic?.uuid === schematicUuid && item.pcb?.uuid === pcbUuid,
      );
    }
  }
  if (board?.schematic?.uuid !== schematicUuid || board?.pcb?.uuid !== pcbUuid) {
    throw new Error('new board association did not read back correctly: ' + JSON.stringify({
      expected: { schematicUuid, pcbUuid },
      observedBoard: board ?? null,
    }));
  }
}
if (!board?.pcb?.uuid) throw new Error('verified schematic has a board without an associated PCB');
const pcbUuid = board.pcb.uuid;
const tabId = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('PCB document failed to open');
const componentsBefore = await eda.pcb_PrimitiveComponent.getAll();
const imported = await eda.pcb_Document.importChanges(schematicUuid, true);
if (!imported) throw new Error('PCB importChanges returned false');
const components = await eda.pcb_PrimitiveComponent.getAll();
const refs = components.map(component => component.getState_Designator()).sort();
const expectedRefs = Array.isArray(args.expectedRefs) ? [...args.expectedRefs].sort() : ['C1', 'C2', 'D1', 'J1', 'R1', 'R2', 'R3', 'U1'];
if (JSON.stringify(refs) !== JSON.stringify(expectedRefs)) {
  throw new Error('PCB component set mismatch after schematic import: ' + JSON.stringify(refs));
}
const padSummary = components.map(component => ({
  designator: component.getState_Designator(),
  supplierId: component.getState_SupplierId(),
  x: component.getState_X(),
  y: component.getState_Y(),
  rotation: component.getState_Rotation(),
  padCount: (component.getState_Pads() ?? []).length,
  // A DRC violation names a pad by the component's primitive id followed by the pad's own short id, so both are kept.
  primitiveId: component.getState_PrimitiveId(),
  pads: (component.getState_Pads() ?? []).map(pad => ({ number: pad.padNumber, net: pad.net, primitiveId: pad.primitiveId ?? null })),
})).sort((a, b) => a.designator.localeCompare(b.designator));
const saved = await eda.pcb_Document.save();
if (!saved) throw new Error('PCB save returned false');
const drc = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
return {
  projectId,
  schematicUuid,
  boardName: board.name,
  pcbUuid,
  tabId,
  createdPcb,
  createdBoard,
  imported,
  componentsBefore: componentsBefore?.length ?? null,
  componentCount: components.length,
  componentRefs: refs,
  padSummary,
  saved,
  importDrc: drc,
  scope: { schematicToPcbImport: true, layoutComplete: false, routingComplete: false, manufacturingExports: false, productionReady: false },
};