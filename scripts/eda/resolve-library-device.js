// Read-only: resolve an LCSC part number or a search query to library devices, with symbol pins and footprint pads.
const { lcsc, query, limit = 8 } = __CLI__.args ?? {};
const isLcsc = value => typeof value === 'string' && /^C\d+$/.test(value);
if (!isLcsc(lcsc) && !(typeof query === 'string' && query.trim())) throw new Error('args.lcsc (C-number) or args.query is required');
if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('args.limit must be an integer from 1 to 20');

let partNumbers = lcsc ? [lcsc] : [];
let search = null;
if (!lcsc) {
  const groups = await eda.lib_Device.batchSearchDevices({ queries: [{ wd: query.trim(), limit }] });
  const devices = (groups ?? []).flatMap(group => group.devices ?? []);
  partNumbers = [...new Set(devices.map(device => device.attributes?.['Supplier Part']).filter(isLcsc))];
  search = { query: query.trim(), total: (groups ?? []).reduce((sum, group) => sum + (group.total ?? 0), 0), partNumbers };
}

// A symbol can be made of several sub-parts (a dual comparator, four gates in one package). The geometry call reports
// one sub-part at a time, the first when none is named, while a component placed from the symbol carries every
// sub-part's pin: a real run of an LM393 board was given five pins to connect and met eight on the sheet. So the
// pins of every sub-part the symbol names are read; a symbol whose sub-parts cannot be listed is read as one.
const symbolPinsOf = async (symbolUuid, libraryUuid) => {
  const info = await Promise.resolve(eda.lib_Symbol.get(symbolUuid, libraryUuid)).catch(() => null);
  const parts = Array.isArray(info?.subPartNames) && info.subPartNames.length ? info.subPartNames : [undefined];
  const geometries = await Promise.all(parts.map(subPartName => eda.lib_Symbol.getGeometry(symbolUuid, libraryUuid, subPartName)));
  return geometries.flatMap(geometry => (geometry?.pins ?? []).map(pin => ({ pinNumber: String(pin.pinNumber), pinName: pin.pinName ?? null })));
};
const describe = async device => {
  const properties = device.otherProperty ?? device.attributes ?? {};
  const symbolUuid = properties.Symbol ?? null;
  const footprintUuid = properties.Footprint ?? null;
  const symbolPins = symbolUuid ? await symbolPinsOf(symbolUuid, device.libraryUuid) : [];
  const footprint = footprintUuid ? await eda.lib_Footprint.getGeometry(footprintUuid, device.libraryUuid) : undefined;
  return {
    supplierPart: properties['Supplier Part'] ?? null,
    title: device.displayTitle ?? device.name ?? null,
    manufacturer: properties.Manufacturer ?? null,
    manufacturerPart: properties['Manufacturer Part'] ?? null,
    datasheet: properties.Datasheet ?? null,
    libraryUuid: device.libraryUuid ?? null, symbolUuid, footprintUuid,
    symbolPins,
    footprintPads: (footprint?.pads ?? []).map(pad => ({ padNumber: String(pad.padNumber), shape: pad.shape ?? null, x: pad.x, y: pad.y, width: pad.width, height: pad.height })),
  };
};
// The library also leaves an id out of an answer that did come (populate-schematic.js says when): those are asked for on their own.
const devicesByIds = async ids => {
  let found = [];
  for (let round = 0; round < 3; round += 1) {
    const lacking = ids.filter(id => !found.some(device => device.otherProperty?.['Supplier Part'] === id));
    if (!lacking.length) break;
    found = [...found, ...((await eda.lib_Device.getByLcscIds(lacking)) ?? [])];
  }
  return found;
};
const found = await devicesByIds(partNumbers);
return { readOnly: true, lcsc: lcsc ?? null, search, devices: await Promise.all((found ?? []).map(describe)) };
