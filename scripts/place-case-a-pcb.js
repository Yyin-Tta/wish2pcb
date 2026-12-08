const projectId='428dffc97d9740a5bf231c1316a5a94b';
const pcbUuid='b3ef3aa6bcb58b13';
const boardName='Board1_1';
const plan={
  units:'mil',coordinateSystem:'x-right,y-up; component x/y are footprint anchors',
  rationale:'Provisional two-layer low-voltage layout: Type-C at north/top edge; CC Rd beside CC pins; LDO below connector; input and output capacitors adjacent to the corresponding LDO pins; LED and series resistor at lower-right. Candidate bounds 0..1000 mil X, -800..0 mil Y (~25.4 x 20.32 mm) are planning envelope only; board outline is not yet created.',
  placements:{J1:{x:500,y:-180,rotation:0},R2:{x:360,y:-340,rotation:0},R3:{x:640,y:-340,rotation:0},U1:{x:500,y:-500,rotation:0},C1:{x:490,y:-590,rotation:0},C2:{x:670,y:-500,rotation:0},R1:{x:680,y:-630,rotation:0},D1:{x:800,y:-630,rotation:0}}
};
const project=await eda.dmt_Project.getCurrentProjectInfo();
if(project?.uuid!==projectId) throw new Error('wrong project');
const info=await eda.dmt_Pcb.getPcbInfo(pcbUuid);
if(info?.parentProjectUuid!==projectId||info?.parentBoardName!==boardName) throw new Error('wrong PCB/board');
const tabId=await eda.dmt_EditorControl.openDocument(pcbUuid);
if(!tabId||!(await eda.dmt_EditorControl.waitForDocumentReady(tabId,60000))) throw new Error('PCB not ready');
const all=await eda.pcb_PrimitiveComponent.getAll();
if(all.length!==8) throw new Error('expected 8 components; got '+all.length);
const byRef=Object.fromEntries(all.map(c=>[c.getState_Designator(),c]));
const expectedRefs=Object.keys(plan.placements).sort();
if(JSON.stringify(Object.keys(byRef).sort())!==JSON.stringify(expectedRefs)) throw new Error('unexpected designators '+JSON.stringify(Object.keys(byRef)));
const before=all.map(c=>({id:c.getState_PrimitiveId(),ref:c.getState_Designator(),x:c.getState_X(),y:c.getState_Y(),rotation:c.getState_Rotation()}));
for(const [ref,target] of Object.entries(plan.placements)){
 const c=byRef[ref];
 await eda.pcb_PrimitiveComponent.modify(c.getState_PrimitiveId(),target);
}
const afterObjects=await eda.pcb_PrimitiveComponent.getAll();
const after=Object.fromEntries(afterObjects.map(c=>[c.getState_Designator(),{primitiveId:c.getState_PrimitiveId(),x:c.getState_X(),y:c.getState_Y(),rotation:c.getState_Rotation(),layer:c.getState_Layer(),pads:(c.getState_Pads()??[]).map(p=>({number:p.padNumber,net:p.net}))}]));
for(const [ref,target] of Object.entries(plan.placements)){
 const a=after[ref]; if(!a||a.x!==target.x||a.y!==target.y||a.rotation!==target.rotation) throw new Error('placement readback mismatch '+ref+': '+JSON.stringify(a));
}
const drc=await eda.pcb_Drc.checkDetailed({includeGroups:true});
const saved=await eda.pcb_Document.save();
if(!saved) throw new Error('PCB save failed');
return {date:'2026-12-08',edaVersion:eda.sys_Environment.getEditorCurrentVersion(),projectId,boardName,pcbUuid,tabId,plan,before,after,drc,saved,scope:{placementApplied:true,boardOutlineDefined:false,routingStarted:false,manufacturingExports:false,productionReady:false}};
