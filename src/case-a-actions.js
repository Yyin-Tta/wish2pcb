'use strict';

const path = require('node:path');
const { parseCliEnvelope } = require('./lceda-cli');

const REPO_ROOT = path.resolve(__dirname, '..');

const ACTION_CONTRACTS = Object.freeze({
  doctor: Object.freeze({
    surface: 'cli',
    writesEda: false,
    commandArgs: ['doctor'],
    timeoutMs: 30000,
    preconditions: [],
    validateInput: noInput,
    validateOutput(value) {
      if (!value || typeof value !== 'object' || typeof value.connected !== 'boolean' || typeof value.versionMatch !== 'boolean') {
        throw new Error('doctor action returned an invalid connection/version result.');
      }
    },
  }),
  queryMode: Object.freeze({
    surface: 'cli',
    writesEda: false,
    commandArgs: ['mode', 'query'],
    timeoutMs: 30000,
    preconditions: [],
    validateInput: noInput,
    validateOutput(value) {
      const mode = value && typeof value === 'object' ? value.mode : value;
      if (typeof mode !== 'string' || !mode) throw new Error('mode action returned no mode.');
    },
  }),
  listSessions: Object.freeze({
    surface: 'cli',
    writesEda: false,
    commandArgs: ['session', 'list'],
    timeoutMs: 30000,
    preconditions: [],
    validateInput: noInput,
    validateOutput(value) {
      if (!Array.isArray(value)) throw new Error('session list action did not return an array.');
    },
  }),
  createScratchSchematic: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'bootstrap-case-a-scratch.js'),
    timeoutMs: 135000,
    preconditions: ['doctor.connected', 'doctor.versionMatch', 'queryMode.mode=online', 'selectedSession.alive', 'selectedSession.origin=user'],
    validateInput: noInput,
    validateOutput(value) {
      if (!value?.projectUuid || !value?.schematicUuid || !value?.schematicName || !value?.page?.name) {
        throw new Error('createScratchSchematic returned incomplete project/schematic identity.');
      }
    },
  }),
  populateSchematic: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'place-case-a-schematic.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive', 'validatedDesignIr'],
    validateInput(input) {
      if (!input || typeof input.projectId !== 'string' || !input.projectId ||
          typeof input.schematicName !== 'string' || !input.schematicName ||
          typeof input.pageName !== 'string' || !input.pageName ||
          !Array.isArray(input.design) || input.design.length === 0) {
        throw new TypeError('populateSchematic requires project identity and a non-empty compiled placement plan.');
      }
    },
    validateOutput(value, input) {
      if (value?.projectId !== input.projectId || !value.persisted ||
          !value.placed || typeof value.placed !== 'object' || Array.isArray(value.placed) ||
          Object.keys(value.placed).length !== input.design.length) {
        throw new Error('populateSchematic did not confirm project identity, all placements, and persistence.');
      }
    },
  }),
  verifySchematic: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'verify-generated-schematic.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive', 'schematicPopulated'],
    validateInput(input) {
      if (!input || typeof input.projectId !== 'string' || !input.projectId ||
          typeof input.schematicUuid !== 'string' || !input.schematicUuid ||
          !input.expectedNetlist || typeof input.expectedNetlist !== 'object' || Array.isArray(input.expectedNetlist)) {
        throw new TypeError('verifySchematic requires project/schematic identity and expected netlist.');
      }
    },
    validateOutput(value, input) {
      const checks = value?.connectionChecks;
      if (value?.projectId !== input.projectId || value?.schematicUuid !== input.schematicUuid ||
          typeof value?.componentSetCheck?.ok !== 'boolean' ||
          !checks || !Number.isInteger(checks.total) || !Number.isInteger(checks.passed) || !Number.isInteger(checks.failed) ||
          !value.drc || !(Number.isInteger(value.drc.count) || value.drc.count === null) ||
          typeof value.saved !== 'boolean' || typeof value.persisted?.ok !== 'boolean') {
        throw new Error('verifySchematic returned an incomplete verification result.');
      }
    },
  }),
});

function noInput(input) {
  if (input !== undefined) throw new TypeError('This EDA action takes no input.');
}

function decodeStderr(stderr) {
  if (!stderr?.length) return '';
  try { return new TextDecoder('utf-8', { fatal: true }).decode(stderr).trim(); }
  catch { return new TextDecoder('gbk').decode(stderr).trim(); }
}

function createCaseAActions({ sessionId, executable = process.env.LCEDA_PRO_BIN || 'lceda-pro', invoke = require('node:child_process').spawnSync } = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) throw new TypeError('sessionId is required.');

  function run(id, input = undefined) {
    const contract = ACTION_CONTRACTS[id];
    if (!contract) throw new TypeError(`Unknown case A EDA action: ${id}`);
    contract.validateInput(input);
    let args;
    let options;
    if (contract.surface === 'cli') {
      args = contract.commandArgs;
      options = { encoding: null, timeout: contract.timeoutMs, windowsHide: true };
    } else {
      args = ['invoke', '--session', sessionId, '--code-file', contract.script];
      if (input !== undefined) args.push('--args', JSON.stringify(input));
      args.push('--timeout', '120000');
      options = { encoding: null, timeout: contract.timeoutMs, windowsHide: true };
    }

    const child = invoke(executable, args, options);
    if (child.error) throw child.error;
    if (child.status !== 0) {
      const surface = contract.surface === 'cli' ? args.join(' ') : id;
      throw new Error(`${surface}: lceda-pro exited ${child.status}: ${decodeStderr(child.stderr)}`);
    }
    const value = parseCliEnvelope(child.stdout);
    contract.validateOutput(value, input);
    return value;
  }

  return Object.freeze({ run });
}

module.exports = { ACTION_CONTRACTS, createCaseAActions };
