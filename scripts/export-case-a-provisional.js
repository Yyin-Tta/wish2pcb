const projectId='428dffc97d9740a5bf231c1316a5a94b', pcbUuid='b3ef3aa6bcb58b13';
const p=await eda.dmt_Project.getCurrentProjectInfo(); if(p?.uuid!==projectId) throw Error('wrong project');
const tab=await eda.dmt_EditorControl.openDocument(pcbUuid); if(!tab||!(await eda.dmt_EditorControl.waitForDocumentReady(tab,60000))) throw Error('PCB not ready');
const drc=await eda.pcb_Drc.checkDetailed({includeGroups:true}); if(drc.state!=='passed'||drc.totalCount!==0) throw Error('refusing manufacturing-data export because fresh DRC is not clean');
const enc=async file=>{if(!file) throw Error('export returned no file'); const b=new Uint8Array(await file.arrayBuffer());let s='';for(let i=0;i<b.length;i+=0x8000)s+=String.fromCharCode(...b.subarray(i,Math.min(i+0x8000,b.length)));return {name:file.name??'',type:file.type??'',size:file.size,base64:btoa(s)}};
const gerber=await enc(await eda.pcb_ManufactureData.getGerberFile('wish2pcb-case-a-provisional',false,ESYS_Unit.MILLIMETER,{integerNumber:4,decimalNumber:6},{metallicDrillingInformation:true,nonMetallicDrillingInformation:true,drillTable:true,flyingProbeTestingFile:true}));
const bom=await enc(await eda.pcb_ManufactureData.getBomFile('wish2pcb-case-a-provisional-bom','csv'));
const pnp=await enc(await eda.pcb_ManufactureData.getPickAndPlaceFile('wish2pcb-case-a-provisional-pnp','csv',ESYS_Unit.MILLIMETER));
return {date:'2026-12-08',projectId,pcbUuid,tabId:tab,edaVersion:eda.sys_Environment.getEditorCurrentVersion(),drc,gerber,bom,pickAndPlace:pnp,scope:{exportsGenerated:true,validatedForManufacture:false,connectorEdgeFitVerified:false}};
