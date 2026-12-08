const projectId='428dffc97d9740a5bf231c1316a5a94b', pcbUuid='b3ef3aa6bcb58b13';
const p=await eda.dmt_Project.getCurrentProjectInfo(); if(p?.uuid!==projectId) throw Error('wrong project');
const tab=await eda.dmt_EditorControl.openDocument(pcbUuid); if(!tab||!(await eda.dmt_EditorControl.waitForDocumentReady(tab,60000))) throw Error('not ready');
await eda.pcb_Document.zoomToBoardOutline();
await new Promise(resolve=>eda.sys_Timer.setTimeoutTimer('wish2pcb-screenshot',1500,resolve));
const image=await eda.dmt_EditorControl.getCurrentRenderedAreaImage(tab); if(!image) throw Error('screenshot unavailable');
const bytes=new Uint8Array(await image.arrayBuffer()); let binary=''; for(let i=0;i<bytes.length;i+=0x8000) binary+=String.fromCharCode(...bytes.subarray(i,Math.min(i+0x8000,bytes.length)));
return {date:'2026-12-08',projectId,pcbUuid,tabId:tab,mimeType:image.type,size:image.size,base64:btoa(binary)};
