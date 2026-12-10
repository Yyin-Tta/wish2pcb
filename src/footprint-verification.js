'use strict';

const { spawnSync } = require('node:child_process');
const { createEdaActions } = require('./eda-actions');
const { verifyLandPattern } = require('./device-knowledge');

/** Read-only: symbol pins and footprint pads of the given LCSC parts from the live library. */
function readLibraryFootprints(partNumbers, { sessionId, executable = process.env.LCEDA_PRO_BIN || 'lceda-pro', invoke = spawnSync } = {}) {
  return createEdaActions({ sessionId, executable, invoke }).run('readLibraryFootprints', { partNumbers });
}

/** Read the live library footprint (read-only) and apply the project's land-pattern rule. Nothing is written to the EDA. */
function verifyFootprint(device, options = {}) {
  const found = readLibraryFootprints([device.supplierPart], options).devices.find(item => item.partNumber === device.supplierPart);
  if (!found?.footprintPads?.length) return { ok: false, status: 'unavailable', reason: `器件库没有返回 ${device.supplierPart} 的封装焊盘。` };
  const result = verifyLandPattern(device.landPattern, found.footprintPads);
  return {
    ok: result.status === 'covered',
    method: 'land-pattern-coverage',
    device: device.name,
    supplierPart: device.supplierPart,
    datasheet: device.landPattern.source,
    libraryPads: found.footprintPads.length,
    ...result,
  };
}

module.exports = { readLibraryFootprints, verifyFootprint };
