const args = __CLI__.args ?? {};
const { projectId, schematicUuid, expectedRefs } = args;
if (![projectId, schematicUuid].every(value => typeof value === 'string' && value) || !Array.isArray(expectedRefs)) throw new Error('projectId, schematicUuid and expectedRefs are required');
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (project?.uuid !== projectId) throw new Error('current project identity mismatch');
const schematic = await eda.dmt_Schematic.getSchematicInfo(schematicUuid);
if (schematic?.parentProjectUuid !== projectId || !schematic.page?.length) throw new Error('target schematic identity mismatch');
const tabId = await eda.dmt_EditorControl.openDocument(schematic.page[0].uuid);
if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('schematic failed to open');
const consistencyBefore = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 120000 });
if (!consistencyBefore?.ok) throw new Error('pre-change schematic did not settle');
const beforeRaw = await eda.sch_Netlist.getNetlist('JLCEDA');
const before = JSON.parse(beforeRaw);
const normalize = parsed => {
  const components = {};
  const nets = {};
  for (const component of Object.values(parsed.components ?? {})) {
    const ref = component.props?.Designator ?? component.designator;
    if (!ref) throw new Error('netlist component is missing its designator');
    const pins = {};
    for (const [key, info] of Object.entries(component.pinInfoMap ?? {})) {
      const number = String(info.number ?? key);
      const net = String(info.net ?? '');
      pins[number] = net;
      if (net) (nets[net] ??= []).push(ref + '.' + number);
    }
    components[ref] = Object.fromEntries(Object.entries(pins).sort(([a], [b]) => a.localeCompare(b)));
  }
  for (const pins of Object.values(nets)) pins.sort();
  return { components: Object.fromEntries(Object.entries(components).sort(([a], [b]) => a.localeCompare(b))), nets: Object.fromEntries(Object.entries(nets).sort(([a], [b]) => a.localeCompare(b))) };
};
const beforeSnapshot = normalize(before);
if (JSON.stringify(Object.keys(beforeSnapshot.components).sort()) !== JSON.stringify([...expectedRefs].sort())) throw new Error('baseline component set mismatch: ' + JSON.stringify(Object.keys(beforeSnapshot.components).sort()));
if (beforeSnapshot.components.R4 || beforeSnapshot.components.D2) throw new Error('second LED branch already exists; refusing duplicate write');
const protectedRefs = [...expectedRefs].filter(ref => !['R4', 'D2'].includes(ref));
const protectedNets = ['VBUS', 'CC1', 'CC2', 'LED_A'];
const devices = await eda.lib_Device.getByLcscIds(['C21190', 'C2286']);
const byPart = new Map((devices ?? []).map(device => [device.otherProperty?.['Supplier Part'], device]));
for (const part of ['C21190', 'C2286']) if (!byPart.has(part)) throw new Error('required live library device not found: ' + part);
const placements = { R4: { part: 'C21190', x: 800, y: 200 }, D2: { part: 'C2286', x: 960, y: 200 } };
const added = {};
const wireIds = [];
for (const [ref, placement] of Object.entries(placements)) {
  const device = byPart.get(placement.part);
  const result = await eda.sch_SourcePrimitiveComponent.add({ projectId, schematicName: schematic.name, pageName: schematic.page[0].name, libraryUuid: device.libraryUuid, name: device.name, x: placement.x, y: placement.y, designator: ref });
  if (!result?.ok) throw new Error('adding ' + ref + ' failed: ' + JSON.stringify(result?.error));
  const primitiveId = typeof result.value === 'string' ? result.value : (result.value?.primitiveId ?? result.value?.id);
  if (!primitiveId) throw new Error('adding ' + ref + ' returned no primitive ID');
  added[ref] = primitiveId;
}
const componentsSettled = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 120000 });
if (!componentsSettled?.ok) throw new Error('new components did not settle before wire generation');
const connections = { R4: { '1': '+3V3', '2': 'LED_B' }, D2: { '1': 'LED_B', '2': 'GND' } };
const directions = { left: [-1, 0], right: [1, 0], top: [0, 1], bottom: [0, -1] };
for (const [ref, pinNets] of Object.entries(connections)) {
  const geometry = await eda.sch_SourcePin.getGeometry({ projectId, schematicName: schematic.name, pageName: schematic.page[0].name, primitiveId: added[ref] });
  if (!geometry?.ok || !Array.isArray(geometry.value) || geometry.value.length !== 2) throw new Error('unexpected live pin geometry for ' + ref);
  const seen = new Set();
  for (const pin of geometry.value) {
    const number = String(pin.pinNumber);
    if (!Object.hasOwn(pinNets, number)) throw new Error('unclassified pin ' + ref + '.' + number);
    seen.add(number);
    const [dx, dy] = directions[pin.side] ?? [-1, 0];
    const wire = await eda.sch_SourcePrimitiveWire.add({ projectId, schematicName: schematic.name, pageName: schematic.page[0].name, line: [pin.x, pin.y, pin.x + dx * 30, pin.y + dy * 30], net: pinNets[number] });
    if (!wire?.ok) throw new Error('wire ' + ref + '.' + number + ' failed: ' + JSON.stringify(wire?.error));
    wireIds.push(wire.value?.primitiveId ?? wire.value?.id ?? null);
    const wireSettled = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 120000 });
    if (!wireSettled?.ok) throw new Error('wire ' + ref + '.' + number + ' did not settle');
  }
  for (const number of Object.keys(pinNets)) if (!seen.has(number)) throw new Error('expected pin missing: ' + ref + '.' + number);
}
const consistency = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 120000 });
if (!consistency?.ok) throw new Error('post-change schematic did not settle');
const saved = await eda.sch_Document.save();
if (!saved) throw new Error('schematic save returned false');
const persisted = await eda.sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs: 120000 });
if (!persisted?.ok) throw new Error('schematic persistence barrier failed: ' + JSON.stringify(persisted.error));
const afterRaw = await eda.sch_Netlist.getNetlist('JLCEDA');
const after = JSON.parse(afterRaw);
const afterSnapshot = normalize(after);
const allRefs = new Set([...Object.keys(beforeSnapshot.components), ...Object.keys(afterSnapshot.components)]);
const changedComponents = [...allRefs].sort().filter(ref => JSON.stringify(beforeSnapshot.components[ref] ?? null) !== JSON.stringify(afterSnapshot.components[ref] ?? null)).map(ref => ({ ref, before: beforeSnapshot.components[ref] ?? null, after: afterSnapshot.components[ref] ?? null, allowed: ['R4', 'D2'].includes(ref) }));
const allNets = new Set([...Object.keys(beforeSnapshot.nets), ...Object.keys(afterSnapshot.nets)]);
const changedNets = [...allNets].sort().filter(net => JSON.stringify(beforeSnapshot.nets[net] ?? null) !== JSON.stringify(afterSnapshot.nets[net] ?? null));
const allowedNets = ['GND', '+3V3', 'LED_B'];
const disallowedNets = changedNets.filter(net => !allowedNets.includes(net));
const protectedRefChanges = protectedRefs.filter(ref => JSON.stringify(beforeSnapshot.components[ref] ?? null) !== JSON.stringify(afterSnapshot.components[ref] ?? null));
const protectedNetChanges = protectedNets.filter(net => JSON.stringify(beforeSnapshot.nets[net] ?? null) !== JSON.stringify(afterSnapshot.nets[net] ?? null));
const expectedAfterRefs = [...expectedRefs, 'R4', 'D2'].sort();
const afterRefs = Object.keys(afterSnapshot.components).sort();
const componentSetMatched = JSON.stringify(afterRefs) === JSON.stringify(expectedAfterRefs);
const diffStatus = changedComponents.every(item => item.allowed) && disallowedNets.length === 0 && protectedRefChanges.length === 0 && protectedNetChanges.length === 0 && componentSetMatched ? 'within_scope' : 'constraint_violation';
const expectedAddedPins = { R4: { '1': '+3V3', '2': 'LED_B' }, D2: { '1': 'LED_B', '2': 'GND' } };
for (const [ref, pins] of Object.entries(expectedAddedPins)) for (const [pin, net] of Object.entries(pins)) if (afterSnapshot.components[ref]?.[pin] !== net) throw new Error('added pin failed netlist postcondition: ' + ref + '.' + pin + ' expected ' + net + ', got ' + JSON.stringify(afterSnapshot.components[ref]?.[pin]));
const drc = await eda.sch_Drc.check(true, false, true);
return {
  projectId, schematicUuid, schematicName: schematic.name, pageUuid: schematic.page[0].uuid, tabId,
  beforeRaw, afterRaw, beforeSnapshot, afterSnapshot,
  constraints: { protectedRefs, protectedNets, allowedNewRefs: ['R4', 'D2'], allowedChangedNets: allowedNets },
  diff: { status: diffStatus, changedComponents, changedNets, disallowedNets, protectedRefChanges, protectedNetChanges, expectedAfterRefs, actualAfterRefs: afterRefs, componentSetMatched },
  placements, addedPrimitiveIds: added, wireGroupIds: wireIds, componentsSettled,
  drc: { count: Array.isArray(drc) ? drc.length : null, violations: Array.isArray(drc) ? drc : null },
  consistencyBefore, consistency, saved, persisted: { ok: persisted.ok, value: persisted.value },
};