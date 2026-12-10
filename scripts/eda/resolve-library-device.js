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

const describe = async device => {
  const properties = device.otherProperty ?? device.attributes ?? {};
  const symbolUuid = properties.Symbol ?? null;
  const footprintUuid = properties.Footprint ?? null;
  const symbol = symbolUuid ? await eda.lib_Symbol.getGeometry(symbolUuid, device.libraryUuid) : undefined;
  const footprint = footprintUuid ? await eda.lib_Footprint.getGeometry(footprintUuid, device.libraryUuid) : undefined;
  return {
    supplierPart: properties['Supplier Part'] ?? null,
    title: device.displayTitle ?? device.name ?? null,
    manufacturer: properties.Manufacturer ?? null,
    manufacturerPart: properties['Manufacturer Part'] ?? null,
    datasheet: properties.Datasheet ?? null,
    libraryUuid: device.libraryUuid ?? null, symbolUuid, footprintUuid,
    symbolPins: (symbol?.pins ?? []).map(pin => ({ pinNumber: String(pin.pinNumber), pinName: pin.pinName ?? null })),
    footprintPads: (footprint?.pads ?? []).map(pad => ({ padNumber: String(pad.padNumber), shape: pad.shape ?? null, x: pad.x, y: pad.y, width: pad.width, height: pad.height })),
  };
};
const found = await eda.lib_Device.getByLcscIds(partNumbers);
return { readOnly: true, lcsc: lcsc ?? null, search, devices: await Promise.all((found ?? []).map(describe)) };
