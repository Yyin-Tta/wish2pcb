// Read-only: for each part, look its candidate manufacturer part names up in the library and return
// the attributes, symbol pins, and footprint pads the deterministic selector checks.
const { parts } = __CLI__.args ?? {};
if (!Array.isArray(parts) || parts.length === 0) throw new Error('args.parts must be a non-empty array');

const names = [...new Set(parts.flatMap(part => part.candidates).map(name => String(name).toUpperCase()))];
const groups = await eda.lib_Device.batchSearchDevices({ queries: names.map(wd => ({ wd, limit: 6 })) });
const supplierParts = [...new Set((groups ?? []).flatMap(group => group.devices ?? [])
  .filter(device => names.includes(String(device.attributes?.['Manufacturer Part'] ?? '').toUpperCase()))
  .map(device => device.attributes?.['Supplier Part'])
  .filter(part => /^C\d+$/.test(part ?? '')))];
const devices = await eda.lib_Device.getByLcscIds(supplierParts);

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
      'JLCPCB Part Class': properties['JLCPCB Part Class'] ?? null,
      'Supplier Footprint': properties['Supplier Footprint'] ?? null,
    },
    symbolPins: (symbol?.pins ?? []).map(pin => ({ pinNumber: String(pin.pinNumber), pinName: pin.pinName ?? null })),
    footprintPads: (footprint?.pads ?? []).map(pad => ({ padNumber: String(pad.padNumber), x: pad.x, y: pad.y, width: pad.width, height: pad.height })),
  };
};
// Real manufacturer parts come before same-named library placeholders.
const described = (await Promise.all((devices ?? []).map(describe))).sort((a, b) => Number(!b.manufacturer) - Number(!a.manufacturer));
return {
  readOnly: true,
  parts: parts.map(part => ({ ref: part.ref, candidates: described.filter(device => part.candidates.some(name => String(name).toUpperCase() === String(device.manufacturerPart).toUpperCase())) })),
};
