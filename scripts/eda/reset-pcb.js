// A revision keeps the delivered PCB. Its components are brought in line with the schematic afterwards, so
// the copper, the outline and the keepout regions of the previous version are taken off here and the placement,
// outline and routing steps build them again for the new version.
const args = __CLI__.args ?? {};
const { projectId, pcbUuid, boardName } = args;
if (![projectId, pcbUuid, boardName].every(value => typeof value === 'string' && value)) throw new Error('projectId, pcbUuid and boardName are required');
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (project?.uuid !== projectId) throw new Error('current project identity mismatch');
const board = await eda.dmt_Board.getBoardInfo(boardName);
if (board?.pcb?.uuid !== pcbUuid) throw new Error('PCB is not associated with the requested board');
const tabId = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('PCB failed to open');
const idsOf = list => (list ?? []).map(item => item.getState_PrimitiveId()).filter(Boolean);
// An outline polyline carries no net, so a call filtered by net name never returns it. Outlines are picked out
// of all polylines by their layer instead.
const outlinesOf = async () => (await eda.pcb_PrimitivePolyline.getAll()).filter(polyline => polyline.getState_Layer() === 11);
const tracks = await eda.pcb_PrimitiveLine.getAll();
const vias = await eda.pcb_PrimitiveVia.getAll();
const outlines = await outlinesOf();
const regions = await eda.pcb_PrimitiveRegion.getAll();
if (idsOf(tracks).length && !(await eda.pcb_PrimitiveLine.delete(idsOf(tracks)))) throw new Error('removing the previous tracks failed');
if (idsOf(vias).length && !(await eda.pcb_PrimitiveVia.delete(idsOf(vias)))) throw new Error('removing the previous vias failed');
if (idsOf(outlines).length && !(await eda.pcb_PrimitivePolyline.delete(idsOf(outlines)))) throw new Error('removing the previous outline failed');
if (idsOf(regions).length && !(await eda.pcb_PrimitiveRegion.delete(idsOf(regions)))) throw new Error('removing the previous keepout regions failed');
const saved = await eda.pcb_Document.save();
if (!saved) throw new Error('PCB save after the reset returned false');
// What the delete calls returned is not evidence; read the board back instead.
const remaining = {
  tracks: (await eda.pcb_PrimitiveLine.getAll()).length,
  vias: (await eda.pcb_PrimitiveVia.getAll()).length,
  outlines: (await outlinesOf()).length,
  regions: (await eda.pcb_PrimitiveRegion.getAll()).length,
};
if (Object.values(remaining).some(count => count !== 0)) throw new Error('the previous copper, outline or keepout regions are still on the board: ' + JSON.stringify(remaining));
return {
  projectId,
  pcbUuid,
  boardName,
  removed: { tracks: tracks.length, vias: vias.length, outlines: outlines.length, regions: regions.length },
  remaining,
  components: (await eda.pcb_PrimitiveComponent.getAll()).length,
  saved,
};
