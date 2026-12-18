// Read-only: for each part, look its candidate manufacturer part names up in the library, run its family searches,
// and return the attributes, symbol pins, and footprint pads the deterministic selector checks.
const { parts } = __CLI__.args ?? {};
if (!Array.isArray(parts) || parts.length === 0) throw new Error('args.parts must be a non-empty array');

// The library answers only about a dozen search terms per call and drops the rest without saying so (asked
// forty-five names at once on 2026-12-11, only the last fifteen came back, which made parts look absent). So the
// terms are asked ten at a time, with a pause between calls.
const pause = tag => new Promise(resolve => eda.sys_Timer.setTimeoutTimer(`wish2pcb-passives-${Date.now().toString(36)}-${tag}`, 2500, resolve));
let calls = 0;
// Returns, for each term, what the library returned for it: a term without a hit has no group of its own, so the
// groups are matched by their term where they carry it, and by order otherwise.
const search = async terms => {
  let groups = [];
  // The library also answers nothing at all at times: a real run got no candidate for any of its thirteen passives,
  // ten kΩ and hundred nF included, and the model lost a round to it. A call that comes back empty is asked again.
  for (let attempt = 0; attempt < 3 && !groups.some(group => group?.devices?.length); attempt += 1) {
    if (calls || attempt) await pause(`${calls}-${attempt}`);
    calls += 1;
    groups = (await eda.lib_Device.batchSearchDevices({ queries: terms.map(wd => ({ wd, limit: 12 })) })) ?? [];
  }
  const named = new Map(groups.filter(group => group?.wd != null).map(group => [String(group.wd).toUpperCase(), group]));
  const unnamed = groups.filter(group => group?.wd == null);
  return terms.map((wd, index) => named.get(String(wd).toUpperCase()) ?? unnamed[index] ?? null);
};

// What the series known to the Agent cover is looked up by manufacturer part name. What they do not cover (a higher
// voltage, another package) is searched for in the family that spells all of it out, and the selector reads the
// attributes of whatever comes back.
const names = [...new Set(parts.flatMap(part => part.candidates ?? []).map(name => String(name).toUpperCase()))];
const terms = [
  ...names.map(wd => ({ wd, byName: true, ref: null })),
  ...parts.flatMap(part => (part.queries ?? []).map(wd => ({ wd: String(wd).toUpperCase(), byName: false, ref: part.ref }))),
];
const groups = [];
for (let start = 0; start < terms.length; start += 10) groups.push(...await search(terms.slice(start, start + 10).map(term => term.wd)));
const keywordHits = new Map(parts.map(part => [part.ref, new Set()]));
const supplierParts = new Set();
terms.forEach((term, index) => {
  for (const device of groups[index]?.devices ?? []) {
    const supplierPart = device.attributes?.['Supplier Part'];
    if (!/^C\d+$/.test(supplierPart ?? '')) continue;
    if (!term.byName) keywordHits.get(term.ref).add(supplierPart);
    if (term.byName && !names.includes(String(device.attributes?.['Manufacturer Part'] ?? '').toUpperCase())) continue;
    supplierParts.add(supplierPart);
  }
});

let devices = supplierParts.size ? await eda.lib_Device.getByLcscIds([...supplierParts]) : [];
for (let attempt = 0; attempt < 2 && supplierParts.size && !devices?.length; attempt += 1) {
  await pause(`ids-${attempt}`);
  devices = await eda.lib_Device.getByLcscIds([...supplierParts]);
}
// The library also leaves an id out of an answer that did come (populate-schematic.js says when): those are asked for on their own.
for (let round = 0; round < 2 && supplierParts.size; round += 1) {
  const lacking = [...supplierParts].filter(id => !devices.some(device => device.otherProperty?.['Supplier Part'] === id));
  if (!lacking.length) break;
  devices = [...devices, ...((await eda.lib_Device.getByLcscIds(lacking)) ?? [])];
}

const describe = async device => {
  const properties = device.otherProperty ?? {};
  const symbolUuid = properties.Symbol ?? null;
  const footprintUuid = properties.Footprint ?? null;
  const symbol = symbolUuid ? await eda.lib_Symbol.getGeometry(symbolUuid, device.libraryUuid) : undefined;
  const footprint = footprintUuid ? await eda.lib_Footprint.getGeometry(footprintUuid, device.libraryUuid) : undefined;
  return {
    supplierPart: properties['Supplier Part'] ?? null,
    name: device.name ?? null,
    manufacturerPart: properties['Manufacturer Part'] ?? null,
    manufacturer: properties.Manufacturer ?? null,
    attributes: {
      Value: properties.Value ?? null,
      Tolerance: properties.Tolerance ?? null,
      'Voltage Rating': properties['Voltage Rating'] ?? null,
      'Temperature Coefficient': properties['Temperature Coefficient'] ?? null,
      // An electrolytic capacitor says here that it has a polarity; a ceramic one says nothing.
      'Polarity type': properties['Polarity type'] ?? null,
      'JLCPCB Part Class': properties['JLCPCB Part Class'] ?? null,
      'Supplier Footprint': properties['Supplier Footprint'] ?? null,
      // A pin header chosen to its size (header-selection.js) is held to these.
      Pitch: properties.Pitch ?? null,
      'Number of Rows': properties['Number of Rows'] ?? null,
      'Number of Pins': properties['Number of Pins'] ?? null,
      'Mounting Type': properties['Mounting Type'] ?? null,
      'Current Rating': properties['Current Rating'] ?? null,
      'Pin Structure': properties['Pin Structure'] ?? null,
    },
    symbolPins: (symbol?.pins ?? []).map(pin => ({ pinNumber: String(pin.pinNumber), pinName: pin.pinName ?? null })),
    footprintPads: (footprint?.pads ?? []).map(pad => ({ padNumber: String(pad.padNumber), x: pad.x, y: pad.y, width: pad.width, height: pad.height })),
  };
};
// Real manufacturer parts come before same-named library placeholders, and a part is listed once.
const described = [...new Map((await Promise.all((devices ?? []).map(describe))).map(device => [device.supplierPart, device])).values()]
  .sort((a, b) => Number(!b.manufacturer) - Number(!a.manufacturer));
const matches = (part, device) => (part.candidates ?? []).some(name => String(name).toUpperCase() === String(device.manufacturerPart).toUpperCase())
  || keywordHits.get(part.ref).has(device.supplierPart);
return {
  readOnly: true,
  parts: parts.map(part => ({ ref: part.ref, candidates: described.filter(device => matches(part, device)) })),
};
