const expectedProjectId='428dffc97d9740a5bf231c1316a5a94b';
const project=await eda.dmt_Project.getCurrentProjectInfo();
if(project?.uuid!==expectedProjectId) throw Error(`wrong project: ${project?.uuid ?? 'none'}`);
const partNumbers=['C2649810','C3662799'];
const devices=await eda.lib_Device.getByLcscIds(partNumbers);
const rows=[];
for(const device of devices ?? []) {
  const p=device.otherProperty ?? {};
  const symbolUuid=p.Symbol ?? null;
  const footprintUuid=p.Footprint ?? null;
  let symbolGeometry, footprintGeometry;
  if(symbolUuid && device.libraryUuid) symbolGeometry=await eda.lib_Symbol.getGeometry(symbolUuid,device.libraryUuid);
  if(footprintUuid && device.libraryUuid) footprintGeometry=await eda.lib_Footprint.getGeometry(footprintUuid,device.libraryUuid);
  rows.push({
    lcscId:p['Supplier Part'] ?? null,
    name:device.name ?? null,
    libraryUuid:device.libraryUuid ?? null,
    properties:p,
    symbolUuid,
    symbolPins:symbolGeometry?.pins?.map(x=>({pinNumber:x.pinNumber,pinName:x.pinName,side:x.side,x:x.x,y:x.y})) ?? null,
    footprintUuid,
    footprint:footprintGeometry ? {bodyBBox:footprintGeometry.bodyBBox,fullBBox:footprintGeometry.fullBBox,padCount:footprintGeometry.pads?.length,pads:footprintGeometry.pads?.map(x=>({padNumber:x.padNumber,shape:x.shape,type:x.type,plated:x.plated,x:x.x,y:x.y,width:x.width,height:x.height,layerIds:x.layerIds}))} : null
  });
}
return {readOnly:true,projectId:project.uuid,projectTitle:project.title ?? null,partNumbers,devices:rows};
