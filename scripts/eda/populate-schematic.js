const args = __CLI__.args ?? {};
const { projectId, schematicName, pageName, design } = args;
if (![projectId, schematicName, pageName].every(v => typeof v === 'string' && v)) {
  throw new Error('projectId, schematicName and pageName are required');
}
if (!Array.isArray(design) || design.length === 0) throw new Error('design must be a non-empty compiled IR placement plan');
const refs = new Set();
for (const item of design) {
  if (!item || typeof item.ref !== 'string' || typeof item.part !== 'string' ||
      !Number.isFinite(item.x) || !Number.isFinite(item.y) || !item.nets || typeof item.nets !== 'object') {
    throw new Error('every design item needs ref, part, finite coordinates and pin connections');
  }
  if (refs.has(item.ref)) throw new Error(`duplicate designator ${item.ref}`);
  refs.add(item.ref);
  for (const [pin, net] of Object.entries(item.nets)) {
    if (!pin || !(net === null || (typeof net === 'string' && net.length > 0))) {
      throw new Error(`invalid connection declaration ${item.ref}.${pin}`);
    }
  }
}

const devices = await eda.lib_Device.getByLcscIds([...new Set(design.map(item => item.part))]);
const byPart = new Map((devices ?? []).map(device => [device.otherProperty?.['Supplier Part'], device]));
if (byPart.size !== new Set(design.map(item => item.part)).size) throw new Error('one or more LCSC devices were not resolved');
const placed = {};
const pinSummary = {};
const standardizations = [];
for (const item of design) {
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
  const geometry = await eda.sch_SourcePin.getGeometry({ projectId, schematicName, pageName, primitiveId });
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
      const nc = await eda.sch_SourcePin.setNoConnect({ projectId, schematicName, pageName, primitiveId, pinId: pin.pinId, noConnect: true });
      if (!nc?.ok) throw new Error(`NC ${item.ref}.${key} failed: ${JSON.stringify(nc?.error)}`);
      continue;
    }
    const directions = { left: [-1, 0], right: [1, 0], top: [0, 1], bottom: [0, -1] };
    const [dx, dy] = directions[pin.side] ?? [-1, 0];
    const wire = await eda.sch_SourcePrimitiveWire.add({
      projectId,
      schematicName,
      pageName,
      line: [pin.x, pin.y, pin.x + dx * 30, pin.y + dy * 30],
      net,
    });
    if (!wire?.ok) throw new Error(`wire ${item.ref}.${key}->${net} failed: ${JSON.stringify(wire?.error)}`);
  }
  for (const expected of Object.keys(item.nets)) {
    if (!seen.has(expected)) throw new Error(`expected pin missing: ${item.ref}.${expected}`);
  }
  pinSummary[item.ref] = geometry.value.map(pin => ({ pinNumber: pin.pinNumber, pinName: pin.pinName, net: item.nets[String(pin.pinNumber)] ?? 'NC' }));
}

const persisted = await eda.sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs: 120000 });
if (!persisted?.ok) throw new Error(`source persist barrier failed: ${JSON.stringify(persisted?.error)}`);
return {
  projectId,
  schematicName,
  pageName,
  placed,
  pinSummary,
  standardizations,
  persisted: persisted.value,
  claims: { boardCreated: false, pcbCreated: false, dsnReviewed: false, productionReady: false },
};
