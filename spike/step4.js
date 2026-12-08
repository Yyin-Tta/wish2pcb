const schUuid = '3d5ccb68fa9fc405', pcbUuid = 'a948efbf09fde2a0';
const tab = await eda.dmt_EditorControl.openDocument(pcbUuid);
await eda.dmt_EditorControl.waitForDocumentReady(tab, 60000);
const imported = await eda.pcb_Document.importChanges(schUuid, true);
const comps = await eda.pcb_PrimitiveComponent.getAll();
const out = { imported, compCount: comps.length };
try {
  const { jobId } = await eda.pcb_Document.startAutoLayout();
  let st; const t0 = Date.now();
  do { await new Promise(r => setTimeout(r, 3000)); st = await eda.pcb_Document.getAutoJobStatus(jobId); }
  while (!['succeeded','success','completed','done','failed','error','canceled','cancelled'].includes(String(st?.state ?? st?.status).toLowerCase()) && Date.now() - t0 < 300000);
  out.layout = JSON.stringify(st).slice(0, 800);
} catch (e) { out.layoutErr = String(e?.message ?? e).slice(0, 500); }
out.positions = (await eda.pcb_PrimitiveComponent.getAll()).map(c => [c.getState_Designator?.(), Math.round(c.getState_X?.()), Math.round(c.getState_Y?.())]);
return out;
