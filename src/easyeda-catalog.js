'use strict';

function countFromText(value) {
  if (typeof value !== 'string') return [];
  const counts = [];
  const patterns = [/(?:1\s*[x×*]\s*)(\d+)\s*P\b/gi, /\bTH-(\d+)(?:_|\b)/gi, /\bHDR[^\r\n]*?_(\d+)P\b/gi];
  for (const pattern of patterns) for (const match of value.matchAll(pattern)) counts.push(Number(match[1]));
  return [...new Set(counts.filter(Number.isInteger))];
}
function oneSignal(values) {
  const counts = [...new Set(values.flatMap(countFromText))];
  return counts.length === 1 ? counts[0] : null;
}
function firstProperty(attrs, keys) {
  for (const key of keys) if (attrs[key] !== undefined && attrs[key] !== null && String(attrs[key]).trim()) return attrs[key];
  return undefined;
}
function numericRange(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).replace(/[−–—]/g, '-');
  const matches = [...text.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:V|℃|°C|C)?/gi)].map(match => Number(match[1]));
  if (matches.length < 2) return null;
  return { min: Math.min(matches[0], matches[1]), max: Math.max(matches[0], matches[1]) };
}
function numberValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const match = value.match(/[+-]?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}
function listValue(value) {
  if (Array.isArray(value)) return value.map(String).map(item => item.trim()).filter(Boolean);
  if (typeof value !== 'string' || !value.trim()) return [];
  return value.split(/[;；,，/|]+/).map(item => item.trim()).filter(Boolean);
}

/** Normalize only explicitly returned catalog properties; absent data remains unknown. */
function mapEasyEdaDevice(device) {
  if (!device || typeof device !== 'object') throw new TypeError('device must be an object');
  const attrs = device.attributes ?? device.otherProperty ?? {};
  const title = device.displayTitle ?? device.name ?? attrs['LCSC Part Name'] ?? '';
  const symbolLabel = device.symbol?.displayTitle ?? device.symbolName ?? device.symbol?.name ?? '';
  const footprint = attrs['Supplier Footprint'] ?? device.footprint?.displayTitle ?? device.footprintName ?? '';
  const counts = [oneSignal([title]), oneSignal([symbolLabel]), oneSignal([footprint])].filter(Number.isInteger);
  const distinct = [...new Set(counts)];
  const warnings = [];
  if (counts.length < 2) warnings.push('针数证据不足：至少需要标题/符号/封装中的两个独立字段一致');
  if (distinct.length > 1) warnings.push('针数证据冲突：标题、符号或封装描述不一致');
  const supplyRaw = firstProperty(attrs, ['Voltage - Supply', 'Supply Voltage', 'Voltage']);
  const temperatureRaw = firstProperty(attrs, ['Operating Temperature', 'Operating Temperature Range', 'Temperature Range']);
  const accuracyRaw = firstProperty(attrs, ['Temperature Accuracy', 'Temperature Error', 'Accuracy']);
  const catalogToleranceRaw = firstProperty(attrs, ['Temperature Tolerance']);
  const accuracyRangeRaw = firstProperty(attrs, ['Temperature Accuracy Range', 'Accuracy Temperature Range', 'Temperature Range for Accuracy']);
  const interfacesRaw = firstProperty(attrs, ['Interface', 'Interface Type', 'Interfaces']);
  const datasheet = firstProperty(attrs, ['Datasheet', 'Data Sheet', 'Datasheet URL']);
  const manufacturer = firstProperty(attrs, ['Manufacturer', 'Mfr.']);
  const manufacturerPartNumber = firstProperty(attrs, ['Manufacturer Part', 'Mfr. Part #', 'Manufacturer Part Number']);
  return {
    partNumber: attrs['Supplier Part'] ?? null,
    description: title || null,
    // What the catalog calls the part, and every parameter it lists for it: a title is often the number alone
    // (SC56-11GWA), while the parameters say it is a one-digit, 0.56 inch, common cathode display.
    partName: typeof attrs['LCSC Part Name'] === 'string' && attrs['LCSC Part Name'].trim() ? attrs['LCSC Part Name'].trim() : null,
    attributes: Object.fromEntries(Object.entries(attrs).filter(([, value]) => value != null && String(value).trim() !== '').map(([key, value]) => [key, String(value).trim()])),
    pinCount: counts.length >= 2 && distinct.length === 1 ? distinct[0] : null,
    footprint: footprint || null,
    manufacturer: manufacturer ?? null,
    manufacturerPartNumber: manufacturerPartNumber ?? null,
    interfaces: listValue(interfacesRaw),
    supplyVoltageV: numericRange(supplyRaw),
    operatingTemperatureC: numericRange(temperatureRaw),
    temperatureAccuracyC: numberValue(accuracyRaw),
    catalogTemperatureToleranceC: numberValue(catalogToleranceRaw),
    temperatureAccuracyRangeC: numericRange(accuracyRangeRaw),
    datasheet: typeof datasheet === 'string' ? datasheet : null,
    inStock: typeof device.inStock === 'boolean' ? device.inStock : undefined,
    maxVoltageV: Number.isFinite(device.maxVoltageV) ? device.maxVoltageV : undefined,
    evidence: {
      source: 'lceda-pro LIB_Device', uuid: device.uuid ?? null,
      titleCount: oneSignal([title]), symbolCount: oneSignal([symbolLabel]), footprintCount: oneSignal([footprint]),
      rawFootprint: footprint || null,
      rawProperties: { supplyVoltage: supplyRaw ?? null, operatingTemperature: temperatureRaw ?? null, temperatureAccuracy: accuracyRaw ?? null, catalogTemperatureTolerance: catalogToleranceRaw ?? null, temperatureAccuracyRange: accuracyRangeRaw ?? null, interfaces: interfacesRaw ?? null, datasheet: datasheet ?? null },
      warnings,
    },
  };
}
module.exports = { mapEasyEdaDevice, countFromText, numericRange, listValue };
