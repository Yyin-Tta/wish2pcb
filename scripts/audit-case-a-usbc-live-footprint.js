const projectId='428dffc97d9740a5bf231c1316a5a94b';
if((await eda.dmt_Project.getCurrentProjectInfo())?.uuid!==projectId) throw Error('wrong project');
const footprintUuid='78346209df0442d0bd889d134722a6dc', libraryUuid='0819f05c4eef4c71ace90d822a990e87';
const geometry=await eda.lib_Footprint.getGeometry(footprintUuid,libraryUuid);
const source=await eda.lib_Footprint.getDocumentSource(footprintUuid,libraryUuid);
const image=await eda.lib_Footprint.getRenderImage({footprintUuid,libraryUuid});
let base64=''; if(image){const b=new Uint8Array(await image.arrayBuffer());let s='';for(let i=0;i<b.length;i+=0x8000)s+=String.fromCharCode(...b.subarray(i,Math.min(i+0x8000,b.length)));base64=btoa(s)}
return {date:'2026-12-08',projectId,partNumber:'C55111723',footprintUuid,libraryUuid,geometry,source,image:{type:image?.type,size:image?.size,base64}};
