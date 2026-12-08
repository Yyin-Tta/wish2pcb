'use strict';

const { searchAndSelect } = require('../src/live-selection');

function parseArgs(argv) {
  const parsed = { query: '排针 2.54mm 1x2P 直插', limit: 5, footprints: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith('--')) throw new Error(`Unexpected argument: ${key}`);
    const value = argv[++index];
    if (value === undefined) throw new Error(`Missing value for ${key}`);
    if (key === '--session') parsed.sessionId = value;
    else if (key === '--query') parsed.query = value;
    else if (key === '--pin-count') parsed.pinCount = Number(value);
    else if (key === '--footprint') parsed.footprints.push(value);
    else if (key === '--min-voltage') parsed.minVoltageV = Number(value);
    else if (key === '--limit') parsed.limit = Number(value);
    else throw new Error(`Unknown option: ${key}`);
  }
  if (!Number.isInteger(parsed.pinCount) || parsed.pinCount < 1) {
    throw new Error('--pin-count must be a positive integer');
  }
  if (!Number.isInteger(parsed.limit) || parsed.limit < 1 || parsed.limit > 20) {
    throw new Error('--limit must be an integer from 1 to 20');
  }
  if (parsed.minVoltageV !== undefined && (!Number.isFinite(parsed.minVoltageV) || parsed.minVoltageV <= 0)) {
    throw new Error('--min-voltage must be a positive number');
  }
  return parsed;
}

try {
  const options = parseArgs(process.argv.slice(2));
  const { sessionId, query, limit, ...requirement } = options;
  const result = searchAndSelect({ sessionId, query, limit, requirement });
  // Keep process output ASCII-safe on Windows; JSON consumers restore Unicode.
  const asciiJson = JSON.stringify(result, null, 2).replace(/[\u007f-\uffff]/g, char =>
    `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  process.stdout.write(`${asciiJson}\n`);
  if (result.status === 'no_match') process.exitCode = 2;
  else if (result.status === 'needs_verification') process.exitCode = 3;
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
