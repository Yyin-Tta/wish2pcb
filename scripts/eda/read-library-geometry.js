const partNumbers = __CLI__.args?.partNumbers;
if (!Array.isArray(partNumbers) || partNumbers.length === 0 ||
    partNumbers.some(value => typeof value !== 'string' || !/^C\d+$/.test(value))) {
  throw new Error('args.partNumbers must be a non-empty array of LCSC C-numbers');
}

const devices = await eda.lib_Device.getByLcscIds(partNumbers);
// A symbol can be made of several sub-parts (a dual comparator, four gates in one package). The geometry call
// reports one sub-part at a time, the first when none is named, while a component placed from the symbol carries
// every sub-part's pins: a real run of an LM393 board was given five pins to connect and met eight on the sheet.
// So the pins of every sub-part the symbol names are read; a symbol whose sub-parts cannot be listed is read as one.
const symbolPinsOf = async (symbolUuid, libraryUuid) => {
  const info = await Promise.resolve(eda.lib_Symbol.get(symbolUuid, libraryUuid)).catch(() => null);
  const parts = Array.isArray(info?.subPartNames) && info.subPartNames.length ? info.subPartNames : [undefined];
  const geometries = await Promise.all(parts.map(subPartName => eda.lib_Symbol.getGeometry(symbolUuid, libraryUuid, subPartName)));
  return geometries.flatMap(geometry => (geometry?.pins ?? []).map(pin => ({
    pinNumber: pin.pinNumber,
    pinName: pin.pinName,
    side: pin.side,
    x: pin.x,
    y: pin.y,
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
