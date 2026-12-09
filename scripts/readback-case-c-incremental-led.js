const { projectId, schematicUuid, pcbUuid, boardName } = __CLI__.args ?? {};
if (![projectId, schematicUuid, pcbUuid, boardName].every(value => typeof value === 'string' && value)) throw new Error('projectId, schematicUuid, pcbUuid and boardName are required');
const project=await eda.dmt_Project.getCurrentProjectInfo(); if(project?.uuid!==projectId) throw new Error('project identity mismatch');
const schematic=await eda.dmt_Schematic.getSchematicInfo(schematicUuid); if(schematic?.parentProjectUuid!==projectId) throw new Error('schematic identity mismatch');
const page=schematic.page?.[0]; const tabId=await eda.dmt_EditorControl.openDocument(page.uuid); if(!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId,60000))) throw new Error('schematic open failed');
const consistency=await eda.sch_Document.waitForAllDocsConsistent({timeoutMs:120000}); if(!consistency?.ok) throw new Error('schematic not consistent');
const raw=await eda.sch_Netlist.getNetlist('JLCEDA'); const parsed=JSON.parse(raw); const components={}; const nets={};
for(const c of Object.values(parsed.components??{})){const ref=c.props?.Designator??c.designator; const pins={}; for(const [k,v] of Object.entries(c.pinInfoMap??{})){const n=String(v.number??k), net=String(v.net??'');pins[n]=net;if(net)(nets[net]??=[]).push(ref+'.'+n)}components[ref]=Object.fromEntries(Object.entries(pins).sort(([a],[b])=>a.localeCompare(b)))}
for(const ns of Object.values(nets))ns.sort();
const drc=await eda.sch_Drc.check(true,false,true);
const pcb=await eda.dmt_Board.getBoardInfo(boardName); if(pcb?.pcb?.uuid!==pcbUuid)throw new Error('PCB identity mismatch');
const pcbTab=await eda.dmt_EditorControl.openDocument(pcbUuid);if(!pcbTab||!(await eda.dmt_EditorControl.waitForDocumentReady(pcbTab,60000)))throw new Error('PCB open failed');
const pcbDrc=await eda.pcb_Drc.checkDetailed({includeGroups:true}); const pcs=await eda.pcb_PrimitiveComponent.getAll(); const positions=Object.fromEntries(pcs.map(c=>[c.getState_Designator(),{supplierId:c.getState_SupplierId(),x:c.getState_X(),y:c.getState_Y(),rotation:c.getState_Rotation()}]));
const tracks=await eda.pcb_PrimitiveLine.getAll(); const vias=await eda.pcb_PrimitiveVia.getAll();
return {project,schematic:{uuid:schematicUuid,name:schematic.name,pageUuid:page.uuid,tabId,consistency,components:Object.fromEntries(Object.entries(components).sort()),nets:Object.fromEntries(Object.entries(nets).sort()),drcCount:Array.isArray(drc)?drc.length:null,drc},pcb:{uuid:pcbUuid,boardName,tabId:pcbTab,componentCount:pcs.length,positions,trackCount:tracks.length,viaCount:vias.length,drc:pcbDrc},edaVersion:eda.sys_Environment.getEditorCurrentVersion()};
