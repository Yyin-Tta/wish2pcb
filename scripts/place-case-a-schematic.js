const args = __CLI__.args ?? {};
const { projectId, schematicName, pageName } = args;
if (![projectId, schematicName, pageName].every(v => typeof v === 'string' && v)) {
  throw new Error('projectId, schematicName and pageName are required');
}

const design = [
  { ref: 'J1', part: 'C32713004', x: 100, y: 400, nets: {
    A1B12: 'GND', A4B9: 'VBUS', A5: 'CC1', A6: null, A7: null, A8: null,
    B1A12: 'GND', B4A9: 'VBUS', B5: 'CC2', B6: null, B7: null, B8: null,
    1: 'GND', 2: 'GND', 3: 'GND', 4: 'GND',
  } },
  { ref: 'U1', part: 'C404027', x: 450, y: 400, nets: { 1: 'VBUS', 2: 'GND', 3: 'VBUS', 4: null, 5: '+3V3' } },
  { ref: 'C1', part: 'C15850', x: 300, y: 570, nets: { 1: 'VBUS', 2: 'GND' } },
  { ref: 'C2', part: 'C15850', x: 620, y: 570, nets: { 1: '+3V3', 2: 'GND' } },
  { ref: 'R1', part: 'C21190', x: 800, y: 400, nets: { 1: '+3V3', 2: 'LED_A' } },
  { ref: 'D1', part: 'C2286', x: 960, y: 400, nets: { 1: 'LED_A', 2: 'GND' } },
  { ref: 'R2', part: 'C25905', x: 140, y: 190, nets: { 1: 'CC1', 2: 'GND' } },
  { ref: 'R3', part: 'C25905', x: 140, y: 80, nets: { 1: 'CC2', 2: 'GND' } },
];

const devices = await eda.lib_Device.getByLcscIds([...new Set(design.map(item => item.part))]);
const byPart = new Map((devices ?? []).map(device => [device.otherProperty?.['Supplier Part'], device]));
if (byPart.size !== new Set(design.map(item => item.part)).size) throw new Error('one or more LCSC devices were not resolved');
const placed = {};
const pinSummary = {};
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
  persisted: persisted.value,
  claims: { boardCreated: false, pcbCreated: false, dsnReviewed: false, productionReady: false },
};
