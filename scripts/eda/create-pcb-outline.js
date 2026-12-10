const args = __CLI__.args ?? {};
const { projectId, pcbUuid, boardName } = args;
if (![projectId, pcbUuid, boardName].every(value => typeof value === 'string' && value)) throw new Error('projectId, pcbUuid and boardName are required');
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (project?.uuid !== projectId) throw new Error('current project identity mismatch');
const board = await eda.dmt_Board.getBoardInfo(boardName);
if (board?.pcb?.uuid !== pcbUuid) throw new Error('PCB is not associated with the requested board');
const tabId = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('PCB failed to open');
const layers = await eda.pcb_Layer.getAllLayers();
const outlineLayer = layers.find(layer => layer.id === 11);
if (!outlineLayer || outlineLayer.name !== 'Board Outline Layer' || outlineLayer.layerStatus !== 1) throw new Error('unexpected outline layer: ' + JSON.stringify(outlineLayer));
// Outline polylines carry no net, so a lookup filtered by net name never returns them: they are found by layer.
const existing = (await eda.pcb_PrimitivePolyline.getAll()).filter(polyline => polyline.getState_Layer() === 11);
if (existing.length > 0) throw new Error('refusing to overwrite existing outline layer geometry: ' + existing.length);
const components = await eda.pcb_PrimitiveComponent.getAll();
const refs = Object.fromEntries(components.map(component => [component.getState_Designator(), { x: component.getState_X(), y: component.getState_Y() }]));
// The design IR supplies the bounds; every component anchor must sit inside them.
const bounds = args.bounds;
if (!bounds || !['left', 'right', 'bottom', 'top'].every(key => Number.isFinite(bounds[key])) || !(bounds.left < bounds.right && bounds.bottom < bounds.top)) throw new Error('invalid outline bounds');;
if (!Number.isInteger(args.expectedComponentCount) || components.length !== args.expectedComponentCount) throw new Error('unexpected component count before outline creation: ' + components.length);
const outside = Object.entries(refs).filter(([, position]) => position.x <= bounds.left || position.x >= bounds.right || position.y <= bounds.bottom || position.y >= bounds.top);
if (outside.length) throw new Error('components outside the requested outline: ' + outside.map(([ref]) => ref).join(', '));
// Keepouts are checked geometrically on the component anchors here; they are created as rule regions below.
const keepouts = Array.isArray(args.keepouts) ? args.keepouts : [];
for (const box of keepouts) {
  if (typeof box?.name !== 'string' || !box.name || !['left', 'right', 'bottom', 'top'].every(key => Number.isFinite(box[key])) ||
      box.left < bounds.left || box.right > bounds.right || box.bottom < bounds.bottom || box.top > bounds.top) throw new Error('invalid keepout: ' + JSON.stringify(box));
  const inside = Object.entries(refs).filter(([, position]) => position.x > box.left && position.x < box.right && position.y > box.bottom && position.y < box.top);
  if (inside.length) throw new Error('components inside keepout ' + box.name + ': ' + inside.map(([ref]) => ref).join(', '));
}
let antennaCheck = null;
if (args.antenna) {
  // The antenna-side pads must be the pads closest to the keepout edge, i.e. the module is rotated as the design
  // intends. Pads are read from the whole board and attributed to the module by their distance to its anchor.
  const anchor = refs[args.antenna.ref];
  const reach = args.antenna.reach ?? {};
  if (!anchor || !(reach.x > 0 && reach.y > 0)) throw new Error('antenna component missing or reach not given: ' + args.antenna.ref);
  const points = (await eda.pcb_PrimitivePad.getAll()).map(pad => ({ number: String(pad.getState_PadNumber()), x: pad.getState_X(), y: pad.getState_Y() }))
    .filter(pad => Math.abs(pad.x - anchor.x) < reach.x && Math.abs(pad.y - anchor.y) < reach.y);
  const antennaNumbers = args.antenna.pads.map(String);
  const antenna = points.filter(pad => antennaNumbers.includes(pad.number));
  const others = points.filter(pad => !antennaNumbers.includes(pad.number));
  if (!antenna.length || !others.length) throw new Error('antenna pads not found on the PCB: ' + antenna.length + '/' + antennaNumbers.length);
  const box = keepouts.find(item => item.name === args.antenna.keepout);
  if (!box) throw new Error('antenna keepout not declared: ' + args.antenna.keepout);
  const sides = [box.bottom === bounds.bottom ? 'bottom' : null, box.top === bounds.top ? 'top' : null].filter(Boolean);
  if (sides.length !== 1) throw new Error('antenna keepout must lie on exactly one horizontal board edge');
  const span = list => [Math.min(...list.map(pad => pad.y)), Math.max(...list.map(pad => pad.y))];
  const towardBottom = Math.max(...antenna.map(pad => pad.y)) < Math.min(...others.map(pad => pad.y));
  const towardTop = Math.min(...antenna.map(pad => pad.y)) > Math.max(...others.map(pad => pad.y));
  const padsInKeepout = points.filter(pad => pad.x > box.left && pad.x < box.right && pad.y > box.bottom && pad.y < box.top).map(pad => pad.number);
  antennaCheck = { ref: args.antenna.ref, keepout: box.name, side: sides[0], antennaPads: antenna.map(pad => pad.number).sort(), antennaPadY: span(antenna), otherPadY: span(others), padsInKeepout,
    facesKeepout: padsInKeepout.length === 0 && (sides[0] === 'bottom' ? towardBottom : towardTop) };
  if (!antennaCheck.facesKeepout) throw new Error('antenna-side pads do not face the keepout: ' + JSON.stringify(antennaCheck));
}
const path = [bounds.left, bounds.top, 'L', bounds.right, bounds.top, bounds.right, bounds.bottom, bounds.left, bounds.bottom, bounds.left, bounds.top];
const polygon = eda.pcb_MathPolygon.createPolygon(path);
const outline = await eda.pcb_PrimitivePolyline.create('', 11, polygon, 10, false);
const primitiveId = outline?.getState_PrimitiveId?.();
if (!primitiveId) throw new Error('board outline creation returned no primitive ID');
const readback = await eda.pcb_PrimitivePolyline.get(primitiveId);
if (!readback || readback.getState_Layer() !== 11) throw new Error('outline layer readback failed');
const readbackPath = readback.getState_Polygon()?.getSource?.();
if (!Array.isArray(readbackPath) || readbackPath.length < 8) throw new Error('outline geometry readback failed');
// Every keepout becomes a rule region of the board, on all layers: the router has to go around it and the DRC
// reports copper inside it. The geometric check after routing then only confirms what the board already enforces.
// 12 is EPCB_LayerId.MULTI; the rules are EPCB_PrimitiveRegionRuleType NO_WIRES, NO_FILLS, NO_POURS and
// NO_INNER_ELECTRICAL_LAYERS. NO_COMPONENTS is left out on purpose: an antenna module's own body lies inside its
// antenna keepout, and with that rule the DRC rejects every such board (seen on 2026-12-10). Components are kept
// out of keepouts by the Agent's own geometric checks instead.
const REGION_ALL_LAYERS = 12;
const REGION_RULES = [5, 6, 7, 8];
const keepoutRegions = [];
for (const box of keepouts) {
  const polygon = eda.pcb_MathPolygon.createPolygon([box.left, box.bottom, 'L', box.right, box.bottom, box.right, box.top, box.left, box.top, box.left, box.bottom]);
  const region = await eda.pcb_PrimitiveRegion.create(REGION_ALL_LAYERS, polygon, REGION_RULES, box.name, 10, false);
  const primitiveId = region?.getState_PrimitiveId?.();
  if (!primitiveId) throw new Error('keepout region creation returned no primitive ID: ' + box.name);
  keepoutRegions.push({ name: box.name, primitiveId, layer: region.getState_Layer(), ruleType: region.getState_RuleType() });
}
const saved = await eda.pcb_Document.save();
if (!saved) throw new Error('PCB save returned false');
const drc = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
return { projectId, pcbUuid, boardName, tabId, clientVersion: eda.sys_Environment.getEditorCurrentVersion(), outline: { primitiveId, layerId: 11, layerName: outlineLayer.name, path: readbackPath, bounds, units: 'mil' }, keepouts, keepoutRegions, antennaCheck, components: refs, drc, saved, scope: { outlineCreated: true, connectorEdgeFitFinalized: false, routingComplete: false, manufacturingExports: false, productionReady: false }, limitations: ['Rectangular ' + (bounds.right - bounds.left) + ' x ' + (bounds.top - bounds.bottom) + ' mil outline; mechanical fit is unverified.', 'Keepouts are rule regions that forbid wires, fills and pours; that no other component sits in one is checked geometrically, on pads. What the keepout means for the antenna is taken from the device knowledge, not from an RF review.'] };