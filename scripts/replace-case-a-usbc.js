const id={projectId:'428dffc97d9740a5bf231c1316a5a94b',schematicName:'Schematic1',pageName:'P1'};
const oldId='005e2c282202f1ab';
const oldWires=await eda.sch_PrimitiveWire.getAll();
const affected=(oldWires||[]).filter(w=>{
 const l=w.getState_Line();
 return Math.min(l[0],l[2])>=150 && Math.max(l[0],l[2])<=350 && Math.min(l[1],l[3])>=320 && Math.max(l[1],l[3])<=480;
});
const removedWires=[];
for(const w of affected){const wid=w.getState_PrimitiveId();const r=await eda.sch_SourcePrimitiveWire.remove({...id,primitiveId:wid});if(!r?.ok)throw new Error('remove wire '+wid+' failed');removedWires.push(wid);}
const removedComponent=await eda.sch_SourcePrimitiveComponent.remove({...id,primitiveId:oldId});
if(!removedComponent?.ok) throw new Error('remove old J1 failed: '+JSON.stringify(removedComponent?.error));
const device=(await eda.lib_Device.getByLcscIds(['C55111723']))?.[0];
if(!device) throw new Error('new connector C55111723 not found');
const placed=await eda.sch_SourcePrimitiveComponent.add({...id,libraryUuid:device.libraryUuid,name:device.name,x:250,y:400,designator:'J1'});
if(!placed?.ok) throw new Error('place replacement J1 failed: '+JSON.stringify(placed?.error));
const primitiveId=typeof placed.value==='string'?placed.value:placed.value?.primitiveId;
const pins=await eda.sch_SourcePin.getGeometry({...id,primitiveId});
if(!pins?.ok||pins.value.length!==20) throw new Error('new J1 expected 20 pins, got '+(pins?.value?.length??'none'));
const nets={
 '1':'GND','2':'GND','3':'GND','4':'GND',
 A1:'GND',A4:'VBUS',A5:'CC1',A6:null,A7:null,A8:null,A9:'VBUS',A12:'GND',
 B1:'GND',B4:'VBUS',B5:'CC2',B6:null,B7:null,B8:null,B9:'VBUS',B12:'GND'
};
const dirs={left:[-1,0],right:[1,0],top:[0,1],bottom:[0,-1]};
const pinReport=[];
for(const pin of pins.value){
 const key=String(pin.pinNumber);
 if(!Object.hasOwn(nets,key)) throw new Error('unclassified pin '+key+'/'+pin.pinName);
 const net=nets[key];
 if(net===null){const nc=await eda.sch_SourcePin.setNoConnect({...id,primitiveId,pinId:pin.pinId,noConnect:true});if(!nc?.ok)throw new Error('NC failed '+key);pinReport.push({number:key,name:pin.pinName,net:'NC'});continue;}
 const [dx,dy]=dirs[pin.side]??[-1,0];
 const line=[pin.x,pin.y,pin.x+dx*30,pin.y+dy*30];
 const wire=await eda.sch_SourcePrimitiveWire.add({...id,line,net});
 if(!wire?.ok)throw new Error('wire '+key+' failed '+JSON.stringify(wire?.error));
 pinReport.push({number:key,name:pin.pinName,net,line});
}
const consistency=await eda.sch_Document.waitForAllDocsConsistent({timeoutMs:120000});
if(!consistency?.ok)throw new Error('consistency failed '+JSON.stringify(consistency));
const saved=await eda.sch_Document.save();
const persisted=await eda.sch_SourceDocument.waitForPersistReady({projectId:id.projectId,timeoutMs:120000});
if(!saved||!persisted?.ok)throw new Error('save/persist failed');
return {replacement:'C32713004 -> C55111723',oldComponentRemoved:removedComponent.value,removedWires,newComponentId:primitiveId,newName:device.name,newDeviceUuid:device.uuid,newPins:pinReport,consistency,saved,persisted:persisted.value};
