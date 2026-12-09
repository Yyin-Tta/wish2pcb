'use strict';

const CASE_B_PART_NUMBERS = Object.freeze(['C41349510', 'C77361']);

function countNumbers(rows, key) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const counts = new Map();
  for (const row of rows) {
    const number = row?.[key];
    // These two fixed parts only have positive integer pin and pad identifiers.
    if (typeof number !== 'string' || !/^[1-9]\d*$/.test(number)) return null;
    counts.set(number, (counts.get(number) ?? 0) + 1);
  }
  return counts;
}

function duplicates(counts) {
  return [...counts].filter(([, count]) => count > 1).map(([number, count]) => ({ number, count }));
}

/** Audit numbering consistency inside the EDA library, not correctness against the vendor drawing. */
function auditCaseBLibraryGeometry(response) {
  if (response?.readOnly !== true || !Array.isArray(response.devices) ||
      JSON.stringify(response.requestedPartNumbers) !== JSON.stringify(CASE_B_PART_NUMBERS)) {
    throw new Error('Invalid Case B geometry probe response.');
  }
  const unexpectedPartNumbers = response.devices.filter(row => !CASE_B_PART_NUMBERS.includes(row?.partNumber))
    .map(row => row?.partNumber ?? null);
  const parts = CASE_B_PART_NUMBERS.map(partNumber => {
    const matches = response.devices.filter(row => row?.partNumber === partNumber);
    if (matches.length !== 1) return {
      partNumber, status: 'needs_verification', reason: matches.length === 0 ? 'missing_device' : 'ambiguous_device',
    };
    const [device] = matches;
    const pins = countNumbers(device.symbolPins, 'pinNumber');
    const pads = countNumbers(device.footprintPads, 'padNumber');
    if (!pins || !pads || ![device.libraryUuid, device.symbolUuid, device.footprintUuid]
      .every(value => typeof value === 'string' && value.trim() !== '')) {
      return { partNumber, status: 'needs_verification', reason: 'incomplete_geometry' };
    }
    const missingPadNumbers = [...pins.keys()].filter(number => !pads.has(number));
    const unexpectedPadNumbers = [...pads.keys()].filter(number => !pins.has(number));
    const duplicateSymbolNumbers = duplicates(pins);
    return {
      partNumber,
      status: missingPadNumbers.length || unexpectedPadNumbers.length || duplicateSymbolNumbers.length
        ? 'pin_pad_mismatch' : 'pin_pad_numbers_match',
      logicalPinCount: pins.size,
      physicalPadCount: device.footprintPads.length,
      uniquePadNumberCount: pads.size,
      missingPadNumbers,
      unexpectedPadNumbers,
      duplicateSymbolNumbers,
      repeatedPadNumbers: duplicates(pads),
    };
  });
  return {
    status: parts.some(part => part.status === 'pin_pad_mismatch') ? 'pin_pad_mismatch'
      : unexpectedPartNumbers.length || parts.some(part => part.status === 'needs_verification')
        ? 'needs_verification' : 'pin_pad_numbers_match',
    unexpectedPartNumbers,
    parts,
  };
}

module.exports = { CASE_B_PART_NUMBERS, auditCaseBLibraryGeometry };
