const projectId = '2023fcbfa0574122a3ee5af280b7efd7';
const schUuid = await eda.dmt_Schematic.createSchematic();
const pcbUuid = await eda.dmt_Pcb.createPcb();
const boardName = await eda.dmt_Board.createBoard(schUuid, pcbUuid);
await eda.dmt_Project.waitForReady(projectId, 60000);
let sch = (await eda.dmt_Schematic.getAllSchematicsInfo()).find(s => s.uuid === schUuid);
if (!sch.page?.length) { await eda.dmt_Schematic.createSchematicPage(schUuid); await eda.dmt_Project.waitForReady(projectId, 60000);
  sch = (await eda.dmt_Schematic.getAllSchematicsInfo()).find(s => s.uuid === schUuid); }
const id = { projectId, schematicName: sch.name, pageName: sch.page[0].name };
// connector: find a 2.54mm 1x2 header via fuzzy search, then resolve by C id
const hdr = (await eda.lib_Device.batchSearchDevices({ queries: [{ wd: '排针 2.54mm 1x2P 直插', limit: 3 }] }))[0];
const hdrC = hdr.devices.map(d => d.attributes['Supplier Part']).find(Boolean);
const lcsc = { J1: hdrC, U1: 'C6186', C1: 'C15850', C2: 'C15850', C3: 'C14663', D1: 'C2286', R1: 'C21190' };
const devs = await eda.lib_Device.getByLcscIds([...new Set(Object.values(lcsc))]);
const byC = Object.fromEntries(devs.map(d => [JSON.parse(JSON.stringify(d.otherProperty))['Supplier Part'] ?? d.otherProperty?.['Supplier Part'], d]));
const pos = { J1: [0, 0], U1: [300, 0], C1: [150, 150], C2: [450, 150], C3: [550, 150], R1: [700, 0], D1: [850, 0] };
const placed = {};
for (const [ref, c] of Object.entries(lcsc)) {
  const d = byC[c]; if (!d) throw new Error('missing device ' + ref + ' ' + c);
  const r = await eda.sch_SourcePrimitiveComponent.add({ ...id, libraryUuid: d.libraryUuid, name: d.name, x: pos[ref][0], y: pos[ref][1], designator: ref });
  if (!r.ok) throw new Error(ref + ': ' + r.error.code + ' ' + r.error.message);
  placed[ref] = typeof r.value === 'string' ? r.value : (r.value.primitiveId ?? r.value);
}
const pins = {};
for (const [ref, pid] of Object.entries(placed)) {
  const g = await eda.sch_SourcePin.getGeometry({ ...id, primitiveId: pid });
  if (!g.ok) throw new Error('geom ' + ref + ' ' + g.error.message);
  pins[ref] = g.value;
}
return { schUuid, pcbUuid, boardName, id, hdrC, placed, pins };
