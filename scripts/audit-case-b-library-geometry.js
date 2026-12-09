'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { spawnSync } = require('node:child_process');
const { parseCliEnvelope } = require('../src/lceda-cli');
const { CASE_B_PART_NUMBERS, auditCaseBLibraryGeometry } = require('../src/case-b-library-geometry');

function cli(executable, args, timeout) {
  const child = spawnSync(executable, args, { timeout, windowsHide: true });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`lceda-pro ${args[0]} failed (exit ${child.status ?? child.signal}).`);
  return parseCliEnvelope(child.stdout);
}

try {
  const { values } = parseArgs({ options: { session: { type: 'string' }, output: { type: 'string' } } });
  if (!values.session?.trim()) throw new Error('--session requires an alive lceda-pro session ID.');
  const executable = process.env.LCEDA_PRO_BIN || 'lceda-pro';
  const doctor = cli(executable, ['doctor'], 15000);
  if (doctor?.connected !== true || doctor.versionMatch !== true || typeof doctor.bridgeVersion !== 'string') {
    throw new Error('lceda-pro did not confirm a connected, version-matched bridge.');
  }
  const geometry = cli(executable, [
    'invoke', '--session', values.session, '--code-file', path.join(__dirname, 'probe-library-geometry.js'),
    '--args', JSON.stringify({ partNumbers: CASE_B_PART_NUMBERS }), '--timeout', '60000',
  ], 75000);
  const audit = auditCaseBLibraryGeometry(geometry);
  const report = {
    schemaVersion: 1,
    observedAt: new Date().toISOString(),
    cli: 'lceda-pro',
    bridgeVersion: doctor.bridgeVersion,
    readOnly: true,
    writesAttempted: false,
    productionReady: false,
    scope: 'Library symbol-to-footprint number consistency only; no datasheet, land pattern, stock, or board verification.',
    audit,
    geometry,
  };
  if (values.output) fs.writeFileSync(values.output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  process.stdout.write(`${JSON.stringify(audit, null, 2)}\n`);
  if (audit.status !== 'pin_pad_numbers_match') process.exitCode = 2;
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
