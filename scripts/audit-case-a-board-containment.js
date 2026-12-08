const projectId='428dffc97d9740a5bf231c1316a5a94b', pcbUuid='b3ef3aa6bcb58b13';
const p=await eda.dmt_Project.getCurrentProjectInfo(); if(p?.uuid!==projectId) throw Error('wrong project');
const tab=await eda.dmt_EditorControl.openDocument(pcbUuid); if(!tab||!(await eda.dmt_EditorControl.waitForDocumentReady(tab,60000))) throw Error('PCB not ready');
const comps=await eda.pcb_PrimitiveComponent.getAll(); if(comps.length!==8) throw Error('expected 8 components');
const frame={left:0,right:1000,bottom:-800,top:200};
const results=[];
for(const c of comps){
 const f=c.getState_Footprint(); const g=await eda.lib_Footprint.getGeometry(f.uuid,'project');
 if(!g?.fullBBox||!g?.bodyBBox) throw Error('geometry unavailable for '+c.getState_Designator());
 const model3d=c.getState_Model3D(); const x=c.getState_X(),y=c.getState_Y(),r=((c.getState_Rotation()%360)+360)%360;
 if(r!==0&&r!==90&&r!==180&&r!==270) throw Error('unsupported rotation '+r);
 const rotate=(px,py)=>r===0?[px,py]:r===90?[-py,px]:r===180?[-px,-py]:[py,-px];
 const corners=b=>[[b.minX,b.minY],[b.minX,b.maxY],[b.maxX,b.minY],[b.maxX,b.maxY]].map(([px,py])=>{const [rx,ry]=rotate(px,py);return{x:x+rx,y:y+ry}});
 const full=corners(g.fullBBox),body=corners(g.bodyBBox);
 const box=arr=>({minX:Math.min(...arr.map(q=>q.x)),maxX:Math.max(...arr.map(q=>q.x)),minY:Math.min(...arr.map(q=>q.y)),maxY:Math.max(...arr.map(q=>q.y))});
 const fb=box(full),bb=box(body);
 results.push({ref:c.getState_Designator(),supplierId:c.getState_SupplierId(),footprint:f.name,footprintUuid:f.uuid,libraryUuid:f.libraryUuid,anchor:{x,y,rotation:r},model3d:{libraryUuid:model3d?.libraryUuid??null,uuid:model3d?.uuid??null,name:model3d?.name??null,assigned:Boolean(model3d?.uuid)},bodyBBox:bb,fullBBox:fb,frameClearanceMil:{left:fb.minX-frame.left,right:frame.right-fb.maxX,bottom:fb.minY-frame.bottom,top:frame.top-fb.maxY},fullyInside:Object.values(fb).every(Number.isFinite)&&fb.minX>=frame.left&&fb.maxX<=frame.right&&fb.minY>=frame.bottom&&fb.maxY<=frame.top});
}
if(results.some(x=>!x.fullyInside)) throw Error('one or more component geometry extents exceed candidate outline');
return {date:'2026-12-08',projectId,pcbUuid,tabId:tab,frame:{...frame,unit:'mil',status:'provisional'},source:'lceda-pro doc API LIB_Footprint.getGeometry; placement anchors read from live PCB canvas API',componentCount:results.length,components:results,minimumFullBBoxClearanceMil:{left:Math.min(...results.map(x=>x.frameClearanceMil.left)),right:Math.min(...results.map(x=>x.frameClearanceMil.right)),bottom:Math.min(...results.map(x=>x.frameClearanceMil.bottom)),top:Math.min(...results.map(x=>x.frameClearanceMil.top))},limitations:['Bounding-box containment is a coarse geometry check and not a connector mating/edge-fit or enclosure analysis.','Rotations are handled as multiples of 90 degrees; all current placements have 0 degree rotation.','Copper/keepout and component-body zones must still be checked for fabrication and assembly.']};
