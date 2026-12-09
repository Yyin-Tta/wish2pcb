const expectedProjectId='428dffc97d9740a5bf231c1316a5a94b';
const project=await eda.dmt_Project.getCurrentProjectInfo();
if(project?.uuid!==expectedProjectId) throw Error(`wrong project: ${project?.uuid ?? 'none'}`);
const deviceRows=await eda.lib_Device.getByLcscIds(['C2649810','C3662799']);
const items=[];
for(const device of deviceRows ?? []) {
  const props=device.otherProperty ?? {};
  const uuid=props.Footprint;
  if(!uuid) throw Error(`missing footprint for ${props['Supplier Part']}`);
  const source=await eda.lib_Footprint.getDocumentSource(uuid,device.libraryUuid);
  if(typeof source!=='string') throw Error(`missing source for ${props['Supplier Part']}`);
  items.push({lcscId:props['Supplier Part'],manufacturerPart:props['Manufacturer Part'],footprintUuid:uuid,libraryUuid:device.libraryUuid,source});
}
return {readOnly:true,projectId:project.uuid,items};
