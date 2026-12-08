'use strict';

function countFromText(value) {
  if (typeof value !== 'string') return [];
  const counts = [];
  const patterns = [/(?:1\s*[x×*]\s*)(\d+)\s*P\b/gi, /\bTH-(\d+)(?:_|\b)/gi, /\bHDR[^\r\n]*?_(\d+)P\b/gi];
  for (const pattern of patterns) {
    for (const match of value.matchAll(pattern)) counts.push(Number(match[1]));
  }
  return [...new Set(counts.filter(Number.isInteger))];
}

function oneSignal(values) {
  const counts = [...new Set(values.flatMap(countFromText))];
  return counts.length === 1 ? counts[0] : null;
}

/** Normalize the observed EasyEDA Pro LIB_Device shapes without inventing data. */
function mapEasyEdaDevice(device) {
  if (!device || typeof device !== 'object') {
    throw new TypeError('device must be an object');
  }
  const attrs = device.attributes ?? device.otherProperty ?? {};
  const title = device.displayTitle ?? device.name ?? attrs['LCSC Part Name'] ?? '';
  const symbolLabel = device.symbol?.displayTitle ?? device.symbolName ?? device.symbol?.name ?? '';
  const footprint = attrs['Supplier Footprint'] ?? device.footprint?.displayTitle ?? device.footprintName ?? '';
  const titleCount = oneSignal([title]);
  const symbolCount = oneSignal([symbolLabel]);
  const footprintCount = oneSignal([footprint]);
  const signals = [titleCount, symbolCount, footprintCount].filter(Number.isInteger);
  const distinct = [...new Set(signals)];
  const pinCount = signals.length >= 2 && distinct.length === 1 ? distinct[0] : null;
  const warnings = [];
  if (signals.length < 2) warnings.push('针数证据不足：至少需要标题/符号/封装中的两个独立字段一致');
  if (distinct.length > 1) warnings.push('针数证据冲突：标题、符号或封装描述不一致');

  return {
    partNumber: attrs['Supplier Part'] ?? null,
    description: title || null,
    pinCount,
    footprint: footprint || null,
    // These fields are not present in the observed batchSearchDevices result.
    // Keep them unknown so selectDevice fails closed instead of inferring stock/specs.
    inStock: typeof device.inStock === 'boolean' ? device.inStock : undefined,
    maxVoltageV: Number.isFinite(device.maxVoltageV) ? device.maxVoltageV : undefined,
    evidence: {
      source: 'lceda-pro LIB_Device',
      uuid: device.uuid ?? null,
      titleCount,
      symbolCount,
      footprintCount,
      rawFootprint: footprint || null,
      warnings,
    },
  };
}

module.exports = { mapEasyEdaDevice, countFromText };
