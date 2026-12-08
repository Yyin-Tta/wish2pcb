const old = (await eda.pcb_PrimitivePolyline.getAll()).filter(p => p.getState_Layer() === EPCB_LayerId.BOARD_OUTLINE);
await eda.pcb_PrimitivePolyline.delete(old.map(p => p.getState_PrimitiveId()));
const comps = await eda.pcb_PrimitiveComponent.getAll();
const xs = comps.map(c => c.getState_X()), ys = comps.map(c => c.getState_Y());
const m = 250, x0 = Math.min(...xs) - m, x1 = Math.max(...xs) + m, y0 = Math.min(...ys) - m, y1 = Math.max(...ys) + m;
await eda.pcb_PrimitivePolyline.create('', EPCB_LayerId.BOARD_OUTLINE, eda.pcb_MathPolygon.createPolygon([x0, y0, 'L', x1, y0, x1, y1, x0, y1, x0, y0]), 10, false);
const d = await eda.pcb_Drc.checkDetailed({});
const saved = await eda.pcb_Document.save('a948efbf09fde2a0');
return { removed: old.length, boardMil: [Math.round(x1 - x0), Math.round(y1 - y0)], drcState: d.state, total: d.totalCount, violations: d.violations?.length, saved };
