const partNumbers = __CLI__.args?.partNumbers;
if (!Array.isArray(partNumbers) || partNumbers.length === 0 ||
    partNumbers.some(value => typeof value !== 'string' || !/^C\d+$/.test(value))) {
  throw new Error('args.partNumbers must be a non-empty array of LCSC C-numbers');
}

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
const devices = await devicesByIds(partNumbers);
// A symbol can be made of several sub-parts (a dual comparator, four gates in one package). The geometry call
// reports one sub-part at a time, the first when none is named, while a component placed from the symbol carries
// every sub-part's pins: a real run of an LM393 board was given five pins to connect and met eight on the sheet.
// So the pins of every sub-part the symbol names are read, each with the number of its sub-part, 0 for the first;
// a symbol whose sub-parts cannot be listed is read as one.
const symbolPinsOf = async (symbolUuid, libraryUuid) => {
  const info = await Promise.resolve(eda.lib_Symbol.get(symbolUuid, libraryUuid)).catch(() => null);
  const parts = Array.isArray(info?.subPartNames) && info.subPartNames.length ? info.subPartNames : [undefined];
  const geometries = await Promise.all(parts.map(subPartName => eda.lib_Symbol.getGeometry(symbolUuid, libraryUuid, subPartName)));
  return geometries.flatMap((geometry, subPart) => (geometry?.pins ?? []).map(pin => ({
    pinNumber: pin.pinNumber,
    pinName: pin.pinName,
    side: pin.side,
    x: pin.x,
    y: pin.y,
    subPart,
  })));
};
const output = [];
for (const device of devices ?? []) {
  const properties = device.otherProperty ?? {};
  const symbolUuid = properties.Symbol;
  const footprintUuid = properties.Footprint;
  const symbolPins = symbolUuid ? await symbolPinsOf(symbolUuid, device.libraryUuid) : null;
  const footprintGeometry = footprintUuid
    ? await eda.lib_Footprint.getGeometry(footprintUuid, device.libraryUuid)
    : undefined;
  output.push({
    partNumber: properties['Supplier Part'] ?? null,
    name: device.name ?? null,
    libraryUuid: device.libraryUuid ?? null,
    symbolUuid: symbolUuid ?? null,
    symbolPins: symbolPins?.length ? symbolPins : null,
    footprintUuid: footprintUuid ?? null,
    footprintPads: footprintGeometry?.pads?.map(pad => ({
      padNumber: pad.padNumber,
      shape: pad.shape,
      type: pad.type,
      plated: pad.plated,
      x: pad.x,
      y: pad.y,
      width: pad.width,
      height: pad.height,
      layerIds: pad.layerIds,
    })) ?? null,
    warnings: [
      ...(!symbolPins?.length ? ['symbol geometry unavailable'] : []),
      ...(!footprintGeometry ? ['footprint geometry unavailable'] : []),
    ],
  });
}
return { readOnly: true, requestedPartNumbers: partNumbers, devices: output };
