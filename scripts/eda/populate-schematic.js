const args = __CLI__.args ?? {};
const { projectId, schematicUuid, schematicName, pageName, design } = args;
if (![projectId, schematicUuid, schematicName, pageName].every(v => typeof v === 'string' && v)) {
  throw new Error('projectId, schematicUuid, schematicName and pageName are required');
}
if (!Array.isArray(design) || design.length === 0) throw new Error('design must be a non-empty compiled IR placement plan');
const refs = new Set();
for (const item of design) {
  if (!item || typeof item.ref !== 'string' || typeof item.part !== 'string' ||
      !Number.isFinite(item.x) || !Number.isFinite(item.y) || !item.nets || typeof item.nets !== 'object') {
    throw new Error('every design item needs ref, finite coordinates and pin connections');
  }
  if (refs.has(item.ref)) throw new Error(`duplicate designator ${item.ref}`);
  refs.add(item.ref);
  for (const [pin, net] of Object.entries(item.nets)) {
    if (!pin || !(net === null || (typeof net === 'string' && net.length > 0))) {
      throw new Error(`invalid connection declaration ${item.ref}.${pin}`);
    }
  }
}
// A revision brings a schematic that already holds a design to the target one: components that are already right
// stay exactly where they are, the others are removed and placed again below. `expectBefore` is the netlist the
// schematic must still read back as before anything is touched; `null` trusts whatever is there.
const converge = args.converge;
if (converge !== undefined && (!converge || typeof converge !== 'object' || Array.isArray(converge) ||
    !Object.hasOwn(converge, 'expectBefore') || !(converge.expectBefore === null || (typeof converge.expectBefore === 'object' && !Array.isArray(converge.expectBefore))))) {
  throw new Error('converge must be { expectBefore: { ref: { pin: net } } | null } when given');
}
const revision = { kept: [], removed: [], before: null, previousProjectUuid: null };
let tabId = null;
if (converge) {
  // The project the window is on when the revision starts is remembered: the executor comes back to it later
  // to reopen the revised board for good.
  revision.previousProjectUuid = (await eda.dmt_Project.getCurrentProjectInfo())?.uuid ?? null;
  // The delivered project is not necessarily the one the window is on, and the project tree only knows the open
  // project: the schematic of any other project does not read back. It is opened before anything is looked up.
  if (!(await eda.dmt_Project.openProject(projectId))) throw new Error('openProject failed for ' + projectId);
  if (!(await eda.dmt_Project.waitForReady(projectId, 60000))) throw new Error('project did not become ready');
}
// The schematic is found by its UUID: a project can hold more than one schematic with the same name.
const info = await eda.dmt_Schematic.getSchematicInfo(schematicUuid);
if (info?.parentProjectUuid !== projectId || info.name !== schematicName) throw new Error('schematic not found in the project under that name: ' + schematicUuid);
const page = info.page?.find(item => item.name === pageName);
if (!page?.uuid) throw new Error('schematic page not found: ' + schematicName + '/' + pageName);
if (converge) {
  tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
  if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('schematic page did not open');
  if (!(await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 120000 }))?.ok) throw new Error('schematic did not settle before the revision');
  // The netlist as it stands, pin by pin, with the part each component was placed as.
  const current = {};
  for (const component of Object.values(JSON.parse(await eda.sch_Netlist.getNetlist('JLCEDA')).components ?? {})) {
    if (!component.props?.Designator) throw new Error('a component in the schematic has no designator');
    current[component.props.Designator] = {
      supplierPart: component.props['Supplier Part'] ?? null,
      pins: Object.fromEntries(Object.entries(component.pinInfoMap ?? {}).map(([key, info]) => [String(info.number ?? key), String(info.net ?? '')])),
    };
  }
  const samePins = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([pin, net]) => String(b[pin] ?? '') === net);
  if (converge.expectBefore) {
    const drift = [...new Set([...Object.keys(current), ...Object.keys(converge.expectBefore)])]
      .filter(ref => !current[ref] || !converge.expectBefore[ref] || !samePins(current[ref].pins, converge.expectBefore[ref]));
    if (drift.length) throw new Error('the project no longer matches the delivered design; differing components: ' + drift.join('、') + '. Nothing was changed.');
  }
  revision.before = Object.fromEntries(Object.entries(current).map(([ref, existing]) => [ref, existing.pins]));
  for (const [ref, existing] of Object.entries(current)) {
    const target = design.find(item => item.ref === ref);
    if (target && target.part === existing.supplierPart && samePins(existing.pins, target.nets)) {
      revision.kept.push(ref);
      continue;
    }
    const found = await eda.sch_SourcePrimitiveComponent.get({ projectId, schematicName, pageName, designator: ref });
    if (!found?.ok || !found.value?.primitiveId) throw new Error('component ' + ref + ' could not be looked up: ' + JSON.stringify(found?.error));
    // A wire drawn on the canvas is part of its component's net; both go.
    const removedResult = await eda.sch_SourcePrimitiveComponent.remove({ projectId, schematicName, pageName, primitiveId: found.value.primitiveId, withWires: true });
    if (!removedResult?.ok) throw new Error('removing ' + ref + ' failed: ' + JSON.stringify(removedResult?.error));
    revision.removed.push(ref);
  }
}

// The library leaves an id out of its answer at times: asked for together with C2937625, C14663 was left out three
// times out of three (2026-12-18), while either alone was answered at once. What was left out is asked for on its own.
const devicesByIds = async ids => {
  let found = [];
  for (let round = 0; round < 3; round += 1) {
    const lacking = ids.filter(id => !found.some(device => device.otherProperty?.['Supplier Part'] === id));
    if (!lacking.length) break;
    found = [...found, ...((await eda.lib_Device.getByLcscIds(lacking)) ?? [])];
  }
  return found;
};
const devices = await devicesByIds([...new Set(design.map(item => item.part))]);
const byPart = new Map((devices ?? []).map(device => [device.otherProperty?.['Supplier Part'], device]));
if (byPart.size !== new Set(design.map(item => item.part)).size) throw new Error('one or more LCSC devices were not resolved');
const placed = {};
const pinSummary = {};
const standardizations = [];
for (const item of design) {
  if (revision.kept.includes(item.ref)) continue;
  const device = byPart.get(item.part);
  const props = device.otherProperty ?? {};
  if (props['Supplier Part'] !== item.part || !device.libraryUuid || !device.name) {
    throw new Error(`device identity mismatch for ${item.ref}/${item.part}`);
  }
  const result = await eda.sch_SourcePrimitiveComponent.add({
    projectId,
    schematicName,
    pageName,
    libraryUuid: device.libraryUuid,
    name: device.name,
    x: item.x,
    y: item.y,
    designator: item.ref,
  });
  if (!result?.ok) throw new Error(`place ${item.ref} failed: ${JSON.stringify(result?.error)}`);
  const primitiveId = typeof result.value === 'string' ? result.value : (result.value?.primitiveId ?? result.value?.id);
  if (!primitiveId) throw new Error(`place ${item.ref} returned no primitive ID`);
  placed[item.ref] = primitiveId;
  // Device standardisation: the DRC rule ATTRMATCHCODE flags an instance whose attributes differ from the
  // supplier data of its part number, and add() does not always carry the library's attribute values over
  // (e.g. it may store a fixed display name where the library has a formula). So read the instance back and
  // align every supplier-provided attribute with the library. properties are overwritten as a whole.
  const added = await eda.sch_SourcePrimitiveComponent.get({ projectId, schematicName, pageName, primitiveId });
  const instance = added?.value?.properties ?? {};
  const internal = ['Symbol', 'SymbolName', 'Device', 'DeviceName', 'Devices', 'Footprint', 'FootprintName', 'Footprints', 'Unique ID', 'Designator'];
  const libraryAttributes = Object.entries(props).filter(([key, value]) => !internal.includes(key) && typeof value === 'string');
  const changes = libraryAttributes.filter(([key, value]) => instance[key] !== value).map(([key, value]) => ({ key, from: instance[key] ?? null, to: value }));
  if (changes.length) {
    const properties = { ...Object.fromEntries(Object.entries(instance).filter(([key, value]) => !internal.includes(key) && typeof value === 'string')), ...Object.fromEntries(changes.map(change => [change.key, change.to])) };
    const updated = await eda.sch_SourcePrimitiveComponent.update({ projectId, schematicName, pageName, primitiveId, properties });
    if (!updated?.ok) throw new Error(`standardising the attributes of ${item.ref} failed: ${JSON.stringify(updated?.error)}`);
    standardizations.push({ ref: item.ref, changes });
  }
}

// Wires are drawn on the canvas, with the page open and active. A wire written through the Source API is not
// saved with the project: on 2026-12-10 a reopened board had all its components and not one of its wires, while
// a wire drawn here came back with its net. NC flags are a property of the pin and do survive a reopen.
if (!tabId) {
  tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
  if (!tabId || !(await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000))) throw new Error('schematic page did not open');
}
if (!(await eda.dmt_EditorControl.activateDocument(tabId))) throw new Error('schematic page did not become active');
if (!(await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 120000 }))?.ok) throw new Error('schematic page did not settle before the wires were drawn');
let wiresDrawn = 0;
let wiresRetried = 0;
const directions = { left: [-1, 0], right: [1, 0], top: [0, 1], bottom: [0, -1] };
for (const item of design) {
  if (revision.kept.includes(item.ref)) continue;
  const geometry = await eda.sch_SourcePin.getGeometry({ projectId, schematicName, pageName, primitiveId: placed[item.ref] });
  if (!geometry?.ok || !Array.isArray(geometry.value) || geometry.value.length === 0) {
    throw new Error(`pin geometry unavailable for ${item.ref}: ${JSON.stringify(geometry?.error)}`);
  }
  const seen = new Set();
  for (const pin of geometry.value) {
    const key = String(pin.pinNumber);
    if (seen.has(key)) throw new Error(`duplicate pin number ${item.ref}.${key}`);
    seen.add(key);
    if (!Object.hasOwn(item.nets, key)) throw new Error(`unclassified pin ${item.ref}.${key}/${pin.pinName}`);
    const net = item.nets[key];
    if (net === null) {
      const nc = await eda.sch_SourcePin.setNoConnect({ projectId, schematicName, pageName, primitiveId: placed[item.ref], pinId: pin.pinId, noConnect: true });
      if (!nc?.ok) throw new Error(`NC ${item.ref}.${key} failed: ${JSON.stringify(nc?.error)}`);
      continue;
    }
    const [dx, dy] = directions[pin.side] ?? [-1, 0];
    // The canvas now and then refuses a wire ("create failed!") while it is busy, and keeps refusing the ones
    // after it until it has settled again (seen on 2026-12-10: 4 to 8 wires in, every later one failed). So a
    // refusal is waited out and tried again a few times before it counts.
    let wire = null;
    for (let attempt = 0; attempt < 5 && !wire?.getState_PrimitiveId?.(); attempt += 1) {
      if (attempt) {
        wiresRetried += 1;
        await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 120000 });
        await eda.dmt_EditorControl.activateDocument(tabId);
        await new Promise(resolve => eda.sys_Timer.setTimeoutTimer('wish2pcb-wire-retry-' + Math.random(), 1000, resolve));
      }
      try { wire = await eda.sch_PrimitiveWire.create([[pin.x, pin.y, pin.x + dx * 30, pin.y + dy * 30]], net, null, null, null); } catch { wire = null; }
    }
    if (!wire?.getState_PrimitiveId?.()) throw new Error(`wire ${item.ref}.${key}->${net} was not created after 5 attempts`);
    // The editor names the wire's net; if it did not take the name, the pin would not be on the net.
    if (String(wire.getState_Net?.() ?? '') !== net) throw new Error(`wire ${item.ref}.${key} was created with net ${wire.getState_Net?.()} instead of ${net}`);
    wiresDrawn += 1;
  }
  for (const expected of Object.keys(item.nets)) {
    if (!seen.has(expected)) throw new Error(`expected pin missing: ${item.ref}.${expected}`);
  }
  pinSummary[item.ref] = geometry.value.map(pin => ({ pinNumber: pin.pinNumber, pinName: pin.pinName, net: item.nets[String(pin.pinNumber)] ?? 'NC' }));
}
if (!(await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 120000 }))?.ok) throw new Error('schematic page did not settle after the wires were drawn');
const persisted = await eda.sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs: 120000 });
if (!persisted?.ok) throw new Error(`source persist barrier failed: ${JSON.stringify(persisted?.error)}`);
return {
  projectId,
  schematicName,
  pageName,
  placed,
  pinSummary,
  standardizations,
  wiresDrawn,
  wiresRetried,
  ...(converge ? { revision } : {}),
  persisted: persisted.value,
  claims: { boardCreated: false, pcbCreated: false, dsnReviewed: false, productionReady: false },
};
