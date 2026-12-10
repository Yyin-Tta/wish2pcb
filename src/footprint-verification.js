'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createEdaActions } = require('./case-a-actions');
const { verifyLandPattern } = require('./device-knowledge');

const READ_LIBRARY_GEOMETRY = Object.freeze({
  surface: 'editor',
  writesEda: false,
  script: path.join(__dirname, '..', 'scripts', 'probe-library-geometry.js'),
  timeoutMs: 135000,
  preconditions: [],
  validateInput(input) {
    if (!input || !Array.isArray(input.partNumbers) || !input.partNumbers.length) throw new TypeError('partNumbers is required.');
  },
  validateOutput(value) {
    if (value?.readOnly !== true || !Array.isArray(value.devices)) throw new Error('library geometry read returned no devices.');
  },
});

/** Read the live library footprint (read-only) and apply the project's land-pattern rule. Nothing is written to the EDA. */
function verifyFootprint(device, { sessionId, executable = process.env.LCEDA_PRO_BIN || 'lceda-pro', invoke = spawnSync } = {}) {
  const geometry = createEdaActions({ sessionId, executable, invoke, contracts: { readLibraryGeometry: READ_LIBRARY_GEOMETRY } })
    .run('readLibraryGeometry', { partNumbers: [device.supplierPart] });
  const found = geometry.devices.find(item => item.partNumber === device.supplierPart);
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

module.exports = { verifyFootprint };
