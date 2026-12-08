const projectId='428dffc97d9740a5bf231c1316a5a94b', pcbUuid='b3ef3aa6bcb58b13', boardName='Board1_1';
const project=await eda.dmt_Project.getCurrentProjectInfo(); if(project?.uuid!==projectId) throw Error('wrong project');
const bi=await eda.dmt_Board.getBoardInfo(boardName); if(bi?.pcb?.uuid!==pcbUuid) throw Error('wrong board');
const tab=await eda.dmt_EditorControl.openDocument(pcbUuid); if(!tab||!(await eda.dmt_EditorControl.waitForDocumentReady(tab,60000))) throw Error('PCB not ready');
const before=await eda.pcb_Drc.checkDetailed({includeGroups:true});
const cc=before.groups?.find(g=>g.name==='Connection Error')?.count;
if(cc!==6) throw Error('unexpected pre-route connection group count: '+cc);
const layers=(await eda.pcb_Layer.getAllLayers()).filter(l=>l.type==='SIGNAL'&&l.layerStatus===1);
const netNames=await eda.pcb_Net.getAllNetsName();
const expected=['GND','VBUS','CC1','CC2','+3V3','LED_A'];
for(const n of expected) if(!netNames.includes(n)) throw Error('missing expected net '+n);
const job=await eda.pcb_Document.startAutoRouting({RoutingNets:expected,layers:layers.map(l=>l.id)});
if(!job?.jobId) throw Error('autoroute did not return job id');
const statuses=[]; let status; const started=Date.now();
while(Date.now()-started<135000){
 status=await eda.pcb_Document.getAutoJobStatus(job.jobId); statuses.push(status);
 if(['completed','failed','cancelled','canceled'].includes(String(status?.status??status?.state).toLowerCase())) break;
 await new Promise(resolve=>eda.sys_Timer.setTimeoutTimer('wish2pcb-route-poll',3000,resolve));
}
const terminal=String(status?.status??status?.state??'').toLowerCase();
if(terminal==='completed'){
 const saved=await eda.pcb_Document.save(); if(!saved) throw Error('autoroute completed but save failed');
 const after=await eda.pcb_Drc.checkDetailed({includeGroups:true});
 const tracks=await eda.pcb_PrimitiveLine.getAll(); const vias=await eda.pcb_PrimitiveVia.getAll();
 return {date:'2026-12-08',projectId,boardName,pcbUuid,tabId:tab,jobId:job.jobId,jobStatus:status,pollCount:statuses.length,elapsedMs:Date.now()-started,layers,requestedNets:expected,preDrc:before,postDrc:after,trackCount:tracks.length,viaCount:vias.length,saved,scope:{autoroutingCompleted:true,manufacturingExports:false,productionReady:false}};
}
return {date:'2026-12-08',projectId,boardName,pcbUuid,tabId:tab,jobId:job.jobId,jobStatus:status,pollCount:statuses.length,elapsedMs:Date.now()-started,layers,requestedNets:expected,preDrc:before,scope:{autoroutingCompleted:false,manufacturingExports:false,productionReady:false}};
