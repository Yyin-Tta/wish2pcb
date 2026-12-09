'use strict';
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseCliEnvelope } = require('../src/lceda-cli');
const { mapEasyEdaDevice } = require('../src/easyeda-catalog');
const { selectDevice } = require('../src/devices');

function parseArgs(argv) {
  const out = { limit: 10, output: null };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]; const value = argv[++i];
    if (!value) throw new Error(`Missing value for ${key}`);
    if (key === '--session') out.session = value;
    else if (key === '--output') out.output = value;
    else if (key === '--limit') out.limit = Number(value);
    else throw new Error(`Unknown option ${key}`);
  }
  if (!out.session) throw new Error('--session is required');
  if (!Number.isInteger(out.limit) || out.limit < 1 || out.limit > 20) throw new Error('--limit must be 1..20');
  return out;
}
function getCliVersion(exe) {
  const child = spawnSync(exe, ['doctor'], { encoding: null, timeout: 15000, windowsHide: true });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error('lceda-pro doctor failed; cannot record CLI version.');
  const value = parseCliEnvelope(child.stdout);
  return value?.bridgeVersion ?? null;
}
function invoke(exe, session, query, limit) {
  const codeFile = path.resolve(__dirname, 'probe-device-search.js');
  const child = spawnSync(exe, ['invoke', '--session', session, '--code-file', codeFile, '--args', JSON.stringify({ query, limit }), '--timeout', '60000'], { encoding: null, timeout: 75000, windowsHide: true });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`lceda-pro invoke failed (${child.status}): ${child.stderr ? new TextDecoder('gbk').decode(child.stderr).trim() : 'no diagnostic'}`);
  const groups = parseCliEnvelope(child.stdout);
  const group = Array.isArray(groups) ? groups[0] : null;
  return { query, total: group?.total ?? 0, candidates: (group?.devices ?? []).map(mapEasyEdaDevice) };
}
const options = parseArgs(process.argv.slice(2));
const exe = process.env.LCEDA_PRO_BIN || 'lceda-pro';
const queries = [
  { role: 'esp32c3_mcu', query: 'ESP32-C3-MINI-1-H4X', requirements: { interfaces: ['I2C'], supplyVoltageV: 3.3, datasheetRequired: true, descriptionIncludes: 'ESP32-C3' } },
  { role: 'i2c_temperature_sensor', query: 'SHT30-DIS-B2.5KS', requirements: { interfaces: ['I2C'], supplyVoltageV: 3.3, operatingTemperatureC: { min: -40, max: 85 }, maxTemperatureAccuracyC: 0.5, datasheetRequired: true, descriptionIncludes: 'SHT30' } },
];
const results = [];
for (const item of queries) {
  const result = invoke(exe, options.session, item.query, options.limit);
  results.push({ role: item.role, ...result, decision: selectDevice(result.candidates, item.requirements) });
}
const report = {
  schemaVersion: 1, observedAt: new Date().toISOString(), cli: 'lceda-pro', cliVersion: getCliVersion(exe), readOnly: true,
  writesAttempted: false, caseStatus: results.some(item => item.decision.status === 'no_match') ? 'no_match' : results.every(item => item.decision.status === 'selected') ? 'selected' : 'needs_verification',
  note: 'Library search does not establish current stock; only explicit boolean stock fields can clear availability verification.',
  results,
};
const text = `${JSON.stringify(report, null, 2)}\n`;
if (options.output) require('node:fs').writeFileSync(path.resolve(options.output), text, { flag: 'wx' });
process.stdout.write(text);

