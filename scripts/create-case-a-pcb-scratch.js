const expectedProject='428dffc97d9740a5bf231c1316a5a94b';
const schematicUuid='a6886891c3c67c8e';
const p=await eda.dmt_Project.getCurrentProjectInfo();
if(p?.uuid!==expectedProject) throw new Error('wrong project: '+JSON.stringify({uuid:p?.uuid,name:p?.friendlyName}));
const s=await eda.dmt_Schematic.getSchematicInfo(schematicUuid);
if(s?.parentProjectUuid!==expectedProject) throw new Error('target schematic is not in expected project');
const prior=await eda.dmt_Board.getAllBoardsInfo();
const linked=prior?.find(b=>b.schematic?.uuid===schematicUuid);
let boardName, pcbUuid, createdPcb=false;
if(linked){
  boardName=linked.name; pcbUuid=linked.pcb?.uuid;
  if(!pcbUuid) throw new Error('matching board exists but has no PCB');
} else {
  pcbUuid=await eda.dmt_Pcb.createPcb();
  if(!pcbUuid) throw new Error('PCB creation failed');
  createdPcb=true;
  if(!(await eda.dmt_Project.waitForReady())) throw new Error('project tree not ready after PCB creation');
  const orphan=await eda.dmt_Pcb.getPcbInfo(pcbUuid);
  if(!orphan || orphan.parentProjectUuid!==expectedProject) throw new Error('new PCB readback failed: '+JSON.stringify(orphan));
  boardName=await eda.dmt_Board.createBoard(schematicUuid,pcbUuid);
  if(!boardName) throw new Error('board association failed; PCB UUID='+pcbUuid);
  if(!(await eda.dmt_Project.waitForReady())) throw new Error('project tree not ready after board association');
}
const board=await eda.dmt_Board.getBoardInfo(boardName);
if(board?.schematic?.uuid!==schematicUuid || board?.pcb?.uuid!==pcbUuid) throw new Error('board association mismatch: '+JSON.stringify({boardName,board}));
const tabId=await eda.dmt_EditorControl.openDocument(pcbUuid);
if(!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId,60000))) throw new Error('PCB failed to open');
const before=await eda.pcb_PrimitiveComponent.getAll();
const imported=await eda.pcb_Document.importChanges(schematicUuid,true);
if(!imported) throw new Error('importChanges returned false');
const after=await eda.pcb_PrimitiveComponent.getAll();
const consistency=await eda.pcb_Document.waitForAllDocsConsistent?.({timeoutMs:120000});
const saved=await eda.pcb_Document.save();
if(!saved) throw new Error('PCB save returned false');
return {projectId:p.uuid,boardName,schematicUuid,pcbUuid,tabId,createdPcb,priorBoardCount:prior?.length??null,componentsBefore:before?.length??null,componentsAfter:after?.length??null,imported,consistency:consistency??'not exposed',saved};
