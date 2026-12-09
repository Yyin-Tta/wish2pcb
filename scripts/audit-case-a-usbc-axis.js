const projectId='428dffc97d9740a5bf231c1316a5a94b', pcbUuid='b3ef3aa6bcb58b13', boardName='Board1_1';
if((await eda.dmt_Project.getCurrentProjectInfo())?.uuid!==projectId) throw Error('wrong project');
if((await eda.dmt_Board.getBoardInfo(boardName))?.pcb?.uuid!==pcbUuid) throw Error('wrong PCB');
const tab=await eda.dmt_EditorControl.openDocument(pcbUuid); if(!tab||!(await eda.dmt_EditorControl.waitForDocumentReady(tab,60000))) throw Error('PCB not ready');
const c=(await eda.pcb_PrimitiveComponent.getAll()).find(x=>x.getState_Designator()==='J1'); if(!c) throw Error('J1 missing');
const f=c.getState_Footprint(), g=await eda.lib_Footprint.getGeometry(f.uuid,'project');
return {projectId,pcbUuid,boardName,component:{ref:'J1',x:c.getState_X(),y:c.getState_Y(),rotation:c.getState_Rotation(),footprint:f},geometry:g};
