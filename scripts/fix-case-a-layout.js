const projectId='428dffc97d9740a5bf231c1316a5a94b';
const schematicName='Schematic1', pageName='P1';
const id={projectId,schematicName,pageName};
const primitiveId='005e2c282202f1ab';
const update=await eda.sch_SourcePrimitiveComponent.update({...id,primitiveId,x:250,y:400});
if(!update?.ok) throw new Error('move J1 failed: '+JSON.stringify(update?.error));
const oldWires=await eda.sch_PrimitiveWire.getAll();
const affected=(oldWires||[]).filter(w=>{
  const line=w.getState_Line();
  return Math.min(line[0],line[2])>=0 && Math.max(line[0],line[2])<=190 &&
    Math.min(line[1],line[3])>=320 && Math.max(line[1],line[3])<=490;
});
const removed=[];
for(const w of affected){
 const wireId=w.getState_PrimitiveId();
 const result=await eda.sch_SourcePrimitiveWire.remove({...id,primitiveId:wireId});
 if(!result?.ok) throw new Error('remove old J1 wire '+wireId+' failed: '+JSON.stringify(result?.error));
 removed.push(wireId);
}
const geometry=await eda.sch_SourcePin.getGeometry({...id,primitiveId});
if(!geometry?.ok) throw new Error('new J1 pin geometry failed');
const nets={
  '1':'GND','2':'GND','3':'GND','4':'GND',A1B12:'GND',A4B9:'VBUS',A5:'CC1',A6:null,A7:null,A8:null,
  B1A12:'GND',B4A9:'VBUS',B5:'CC2',B6:null,B7:null,B8:null,
};
const dirs={left:[-1,0],right:[1,0],top:[0,1],bottom:[0,-1]};
const added=[];
for(const p of geometry.value){
 const net=nets[String(p.pinNumber)];
 if(net===null){continue;}
 if(typeof net!=='string') throw new Error('unclassified J1 pin '+p.pinNumber);
 const [dx,dy]=dirs[p.side]??[-1,0];
 const w=await eda.sch_SourcePrimitiveWire.add({...id,line:[p.x,p.y,p.x+dx*30,p.y+dy*30],net});
 if(!w?.ok) throw new Error('rebuild J1 wire '+p.pinNumber+' failed: '+JSON.stringify(w?.error));
 added.push({pin:p.pinNumber,net,line:[p.x,p.y,p.x+dx*30,p.y+dy*30]});
}
const consistent=await eda.sch_Document.waitForAllDocsConsistent({timeoutMs:120000});
if(!consistent?.ok) throw new Error('consistency failed: '+JSON.stringify(consistent));
const saved=await eda.sch_Document.save();
const persisted=await eda.sch_SourceDocument.waitForPersistReady({projectId,timeoutMs:120000});
if(!saved||!persisted?.ok) throw new Error('save/persist failed');
return {moved:{primitiveId,x:250,y:400},removed,added,consistent,saved,persisted:persisted.value};
