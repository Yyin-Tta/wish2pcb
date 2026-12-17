'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseCliEnvelope } = require('./lceda-cli');
const { mapEasyEdaDevice } = require('./easyeda-catalog');
const { selectDevice } = require('./devices');

function searchAndSelect({ sessionId, query, requirement, limit = 5, offset = 0, executable = process.env.LCEDA_PRO_BIN || 'lceda-pro', invoke = spawnSync }) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) throw new TypeError('sessionId is required');
  if (typeof query !== 'string' || !query.trim()) throw new TypeError('query is required');
  if (!Number.isInteger(offset) || offset < 0) throw new TypeError('offset must be a non-negative integer');
  const script = path.resolve(__dirname, '..', 'scripts', 'eda', 'search-devices.js');
  const args = JSON.stringify({ query: query.trim(), limit, ...(offset ? { offset } : {}) });
  const child = invoke(executable, [
    'invoke', '--session', sessionId, '--code-file', script, '--args', args, '--timeout', '60000',
  ], { encoding: null, timeout: 75000, windowsHide: true });
  if (child.error) throw child.error;
  if (child.status !== 0) {
    const stderr = child.stderr ? new TextDecoder('gbk').decode(child.stderr).trim() : '';
    throw new Error(`lceda-pro exited with ${child.status}: ${stderr}`);
  }

  const groups = parseCliEnvelope(child.stdout);
  const group = Array.isArray(groups) ? groups[0] : null;
  const candidates = (group?.devices ?? []).map(mapEasyEdaDevice);
  const decision = selectDevice(candidates, requirement);
  return {
    status: decision.status,
    query: group?.query ?? query,
    total: group?.total ?? 0,
    candidates,
    decision,
    source: { cli: 'lceda-pro', sessionId, readOnly: true },
  };
}

module.exports = { searchAndSelect };
