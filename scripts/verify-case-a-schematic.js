const projectId='428dffc97d9740a5bf231c1316a5a94b';
const schematicUuid='a6886891c3c67c8e';
const info=await eda.dmt_Schematic.getSchematicInfo(schematicUuid);
const page=info?.page?.[0];
if(!page) throw new Error('page missing');
const tabId=await eda.dmt_EditorControl.openDocument(page.uuid);
if(!tabId||!(await eda.dmt_EditorControl.waitForDocumentReady(tabId,60000))) throw new Error('document open/readiness failed');
const consistency=await eda.sch_Document.waitForAllDocsConsistent({timeoutMs:120000});
if(!consistency?.ok) throw new Error('consistency barrier failed: '+JSON.stringify(consistency));
const netlistText=await eda.sch_Netlist.getNetlist('JLCEDA');
const netlist=JSON.parse(netlistText);
const components=Object.values(netlist.components||{});
const byRef=Object.fromEntries(components.map(c=>[c.props?.Designator??c.designator??'?',c]));
const expected={
 J1:{A1:'GND',A4:'VBUS',A5:'CC1',A6:'',A7:'',A8:'',A9:'VBUS',A12:'GND',B1:'GND',B4:'VBUS',B5:'CC2',B6:'',B7:'',B8:'',B9:'VBUS',B12:'GND','1':'GND','2':'GND','3':'GND','4':'GND'},
 U1:{'1':'VBUS','2':'GND','3':'VBUS','4':'','5':'+3V3'},
 C1:{'1':'VBUS','2':'GND'}, C2:{'1':'+3V3','2':'GND'},
 R1:{'1':'+3V3','2':'LED_A'}, D1:{'1':'LED_A','2':'GND'},
 R2:{'1':'CC1','2':'GND'}, R3:{'1':'CC2','2':'GND'}
};
const checks=[];
for(const [ref,pins] of Object.entries(expected)){
 const component=byRef[ref];
 if(!component) throw new Error('netlist missing '+ref);
 for(const [pin,expectedNet] of Object.entries(pins)){
  const actualNet=component.pinInfoMap?.[pin]?.net??'';
  checks.push({ref,pin,expected:expectedNet,actual:actualNet,ok:actualNet===expectedNet});
 }
}
const violations=await eda.sch_Drc.check(true,false,true);
const saved=await eda.sch_Document.save();
if(!saved) throw new Error('save returned false');
const persisted=await eda.sch_SourceDocument.waitForPersistReady({projectId,timeoutMs:120000});
if(!persisted?.ok) throw new Error('persist failed: '+JSON.stringify(persisted?.error));
return {
 date:'2026-12-08',edaVersion:eda.sys_Environment.getEditorCurrentVersion(),
 projectId,schematicUuid,pageUuid:page.uuid,tabId,
 consistency,componentDesignators:Object.keys(byRef),
 connectionChecks:{total:checks.length,passed:checks.filter(item=>item.ok).length,failed:checks.filter(item=>!item.ok)},
 failures:checks.filter(item=>!item.ok),
 nets:Object.fromEntries(Object.entries(expected).map(([ref,pins])=>[ref,Object.fromEntries(Object.keys(pins).map(pin=>[pin,byRef[ref].pinInfoMap?.[pin]?.net??'']))])),
 drc:{count:violations?.length??null,violations},saved,persisted:persisted.value,
 scope:{schematicOnly:true,pcbCreated:false,manufacturingExports:false,productionReady:false}
};
