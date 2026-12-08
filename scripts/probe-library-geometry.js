const partNumbers = __CLI__.args?.partNumbers;
if (!Array.isArray(partNumbers) || partNumbers.length === 0 ||
    partNumbers.some(value => typeof value !== 'string' || !/^C\d+$/.test(value))) {
  throw new Error('args.partNumbers must be a non-empty array of LCSC C-numbers');
}

const devices = await eda.lib_Device.getByLcscIds(partNumbers);
const output = [];
for (const device of devices ?? []) {
  const properties = device.otherProperty ?? {};
  const symbolUuid = properties.Symbol;
  const footprintUuid = properties.Footprint;
  const symbolGeometry = symbolUuid
    ? await eda.lib_Symbol.getGeometry(symbolUuid, device.libraryUuid)
    : undefined;
  const footprintGeometry = footprintUuid
    ? await eda.lib_Footprint.getGeometry(footprintUuid, device.libraryUuid)
    : undefined;
  output.push({
    partNumber: properties['Supplier Part'] ?? null,
    name: device.name ?? null,
    libraryUuid: device.libraryUuid ?? null,
    symbolUuid: symbolUuid ?? null,
    symbolPins: symbolGeometry?.pins?.map(pin => ({
      pinNumber: pin.pinNumber,
      pinName: pin.pinName,
      side: pin.side,
      x: pin.x,
      y: pin.y,
    })) ?? null,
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
      ...(!symbolGeometry ? ['symbol geometry unavailable'] : []),
      ...(!footprintGeometry ? ['footprint geometry unavailable'] : []),
    ],
  });
}
return { readOnly: true, requestedPartNumbers: partNumbers, devices: output };
