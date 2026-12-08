const { id, schUuid, placed, pins } = __CLI__.args;
// ref.pinNumber -> net
const nets = { 'J1.1': 'VIN', 'J1.2': 'GND', 'U1.3': 'VIN', 'U1.1': 'GND', 'U1.2': '+3V3', 'U1.4': '+3V3',
  'C1.1': 'VIN', 'C1.2': 'GND', 'C2.1': '+3V3', 'C2.2': 'GND', 'C3.1': '+3V3', 'C3.2': 'GND', 'R1.1': '+3V3', 'R1.2': 'LED_A' };
const dir = { left: [-1, 0], right: [1, 0], top: [0, 1], bottom: [0, -1] };
const log = [];
for (const [ref, list] of Object.entries(pins)) for (const p of list) {
  const net = nets[ref + '.' + p.pinNumber] ?? (ref === 'D1' ? null : undefined);
  let n = net;
  if (ref === 'D1') n = /a|\+|2/i.test(p.pinName) && !/k|-/i.test(p.pinName) ? 'LED_A' : 'GND';
  if (n === undefined) { const r = await eda.sch_SourcePin.setNoConnect({ ...id, primitiveId: placed[ref], pinId: p.pinId, noConnect: true });
    log.push([ref, p.pinNumber, p.pinName, 'NC', r.ok]); continue; }
  const [dx, dy] = dir[p.side] ?? [-1, 0];
  const r = await eda.sch_SourcePrimitiveWire.add({ ...id, line: [p.x, p.y, p.x + dx * 20, p.y + dy * 20], net: n });
  if (!r.ok) throw new Error(`${ref}.${p.pinNumber}: ${r.error.code} ${r.error.message}`);
  log.push([ref, p.pinNumber, p.pinName, n]);
}
const persisted = await eda.sch_SourceDocument.waitForPersistReady({ projectId: id.projectId, timeoutMs: 60000 });
const pageUuid = (await eda.dmt_Schematic.getAllSchematicsInfo()).find(s => s.uuid === schUuid).page[0].uuid;
const tab = await eda.dmt_EditorControl.openDocument(pageUuid);
await eda.dmt_EditorControl.waitForDocumentReady(tab, 60000);
const consistent = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
const netlist = JSON.parse(await eda.sch_Netlist.getNetlist('JLCEDA'));
const conn = {};
for (const c of Object.values(netlist.components ?? {})) for (const [pn, net] of Object.entries(c.pins ?? {}))
  (conn[typeof net === 'string' ? net : JSON.stringify(net)] ??= []).push((c.props?.Designator ?? c.designator ?? '?') + '.' + pn);
const drc = await eda.sch_Drc.check(true, false, true);
return { log, persisted: persisted.ok, consistent, conn, drc: (drc || []).slice(0, 15).map(e => JSON.stringify(e).slice(0, 200)), drcCount: drc?.length, netlistKeys: Object.keys(netlist).slice(0, 10) };
