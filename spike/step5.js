const pcbUuid = 'a948efbf09fde2a0';
const out = {};
const comps = await eda.pcb_PrimitiveComponent.getAll();
const xs = comps.map(c => c.getState_X()), ys = comps.map(c => c.getState_Y());
const m = 150, x0 = Math.min(...xs) - m, x1 = Math.max(...xs) + m, y0 = Math.min(...ys) - m, y1 = Math.max(...ys) + m;
const poly = eda.pcb_MathPolygon.createPolygon([x0, y0, 'L', x1, y0, x1, y1, x0, y1, x0, y0]);
const outline = await eda.pcb_PrimitivePolyline.create('', EPCB_LayerId.BOARD_OUTLINE, poly, 10, false);
out.outline = !!outline; out.boardMil = [Math.round(x1 - x0), Math.round(y1 - y0)];
const { jobId } = await eda.pcb_Document.startAutoRouting({});
let st; const t0 = Date.now();
do { await new Promise(r => setTimeout(r, 3000)); st = await eda.pcb_Document.getAutoJobStatus(jobId); }
while (!['completed','failed','canceled','cancelled','error'].includes(String(st?.state).toLowerCase()) && Date.now() - t0 < 600000);
out.route = JSON.stringify(st).slice(0, 600); out.routeSec = Math.round((Date.now() - t0) / 1000);
out.tracks = (await eda.pcb_PrimitiveLine.getAll()).length;
out.ratlines = (await eda.pcb_Document.getRatlines())?.length;
try { const d = await eda.pcb_Drc.checkDetailed({}); out.drc = JSON.stringify(d).slice(0, 1200); }
catch (e) { out.drcErr = String(e?.message ?? e).slice(0, 400); }
out.saved = await eda.pcb_Document.save(pcbUuid);
const size = async f => f ? f.size : null;
out.gerberBytes = await size(await eda.pcb_ManufactureData.getGerberFile('wish2pcb-spike'));
out.bomBytes = await size(await eda.pcb_ManufactureData.getBomFile());
out.pnpBytes = await size(await eda.pcb_ManufactureData.getPickAndPlaceFile());
return out;
