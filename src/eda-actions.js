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
  readLibraryFootprints: Object.freeze({
    surface: 'editor',
    writesEda: false,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'read-library-geometry.js'),
    timeoutMs: 135000,
    preconditions: [],
    validateInput(input) {
      if (!input || !Array.isArray(input.partNumbers) || !input.partNumbers.length || input.partNumbers.some(part => !/^C\d+$/.test(part))) {
        throw new TypeError('readLibraryFootprints requires LCSC part numbers.');
      }
    },
    validateOutput(value) {
      // A part missing from the readback is left to the caller to report, by part number.
      if (value?.readOnly !== true || !Array.isArray(value.devices)) throw new Error('readLibraryFootprints returned no devices.');
    },
  }),
  createScratchSchematic: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'bootstrap-scratch-schematic.js'),
    timeoutMs: 135000,
    preconditions: ['doctor.connected', 'doctor.versionMatch', 'queryMode.mode=online', 'selectedSession.alive', 'selectedSession.origin=user'],
    validateInput(input) {
      if (input !== undefined && (typeof input?.label !== 'string' || !/^[A-Za-z0-9_ -]{1,40}$/.test(input.label))) throw new TypeError('createScratchSchematic only takes an optional { label } of 1-40 letters, digits, spaces, or dashes.');
    },
    validateOutput(value) {
      if (!value?.projectUuid || !value?.schematicUuid || !value?.schematicName || !value?.page?.name) {
        throw new Error('createScratchSchematic returned incomplete project/schematic identity.');
      }
    },
  }),
  populateSchematic: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'populate-schematic.js'),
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
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'verify-schematic.js'),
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
  createPcbFromSchematic: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'create-pcb.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive', 'schematicVerified'],
    validateInput(input) {
      if (!input || typeof input.projectId !== 'string' || !input.projectId || typeof input.schematicUuid !== 'string' || !input.schematicUuid ||
          !Array.isArray(input.expectedRefs) || !input.expectedRefs.length || input.expectedRefs.some(ref => typeof ref !== 'string')) {
        throw new TypeError('createPcbFromSchematic requires projectId, schematicUuid, and the expected component refs.');
      }
    },
    validateOutput(value, input) {
      if (value?.projectId !== input.projectId || value?.schematicUuid !== input.schematicUuid ||
          typeof value.boardName !== 'string' || !value.boardName || typeof value.pcbUuid !== 'string' || !value.pcbUuid ||
          value.imported !== true || value.componentCount !== input.expectedRefs.length || value.saved !== true ||
          JSON.stringify(value.componentRefs) !== JSON.stringify([...input.expectedRefs].sort())) {
        throw new Error('createPcbFromSchematic did not confirm the expected component set, import, and save.');
      }
    },
  }),
  placePcbComponents: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'place-pcb-components.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive', 'pcbImported'],
    validateInput(input) {
      validatePcbIdentity(input);
      if (!input.placements || typeof input.placements !== 'object' || Array.isArray(input.placements) || !Object.keys(input.placements).length ||
          !Object.values(input.placements).every(placement => ['x', 'y', 'rotation'].every(key => Number.isFinite(placement?.[key])))) {
        throw new TypeError('PCB placement requires finite x, y, and rotation for at least one ref.');
      }
    },
    validateOutput(value, input) {
      // The editor reports coordinates with float noise (-470 may read back as -470.00000000000006).
      const near = (actual, expected) => Math.abs(actual - expected) < 1e-6;
      const placed = Object.entries(input.placements).every(([ref, target]) => value?.after?.[ref] &&
        near(value.after[ref].x, target.x) && near(value.after[ref].y, target.y) && near(value.after[ref].rotation, target.rotation));
      if (value?.projectId !== input.projectId || value?.pcbUuid !== input.pcbUuid || value?.boardName !== input.boardName || !value.saved || !placed) {
        throw new Error('placePcbComponents did not confirm every requested placement and the save.');
      }
    },
  }),
  createPcbOutline: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'create-pcb-outline.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive', 'pcbPlaced'],
    validateInput(input) {
      validatePcbIdentity(input);
      const bounds = input.bounds;
      if (!bounds || !['left', 'right', 'bottom', 'top'].every(key => Number.isFinite(bounds[key])) ||
          !(bounds.left < bounds.right && bounds.bottom < bounds.top) || !Number.isInteger(input.expectedComponentCount)) {
        throw new TypeError('createPcbOutline requires finite outline bounds and the expected component count.');
      }
    },
    validateOutput(value, input) {
      if (value?.projectId !== input.projectId || value?.pcbUuid !== input.pcbUuid || value?.boardName !== input.boardName ||
          ['left', 'right', 'bottom', 'top'].some(key => value.outline?.bounds?.[key] !== input.bounds[key]) ||
          value.outline?.layerId !== 11 || value.outline?.layerName !== 'Board Outline Layer' || value.saved !== true) {
        throw new Error('createPcbOutline did not confirm the requested outline geometry and save.');
      }
      if (input.antenna && value.antennaCheck?.facesKeepout !== true) throw new Error('createPcbOutline did not confirm that the antenna-side pads face the keepout.');
    },
  }),
  routePcb: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'route-pcb.js'),
    timeoutMs: 180000,
    invokeTimeoutMs: 165000,
    preconditions: ['selectedSession.alive', 'pcbOutlineCreated'],
    validateInput(input) {
      validatePcbIdentity(input);
      if (!Array.isArray(input.nets) || !input.nets.length || input.nets.some(net => typeof net !== 'string') ||
          !Number.isInteger(input.expectedConnectionGroups) || input.expectedConnectionGroups < 0) {
        throw new TypeError('routePcb requires the nets to route and the expected number of unrouted connection groups.');
      }
    },
    validateOutput(value, input) {
      if (value?.projectId !== input.projectId || value?.pcbUuid !== input.pcbUuid || value?.boardName !== input.boardName ||
          typeof value.routingCompleted !== 'boolean' || typeof value.terminalState !== 'string') {
        throw new Error('routePcb returned incomplete job state.');
      }
      if (value.routingCompleted && (!value.postDrc || typeof value.pcbVerified !== 'boolean' || typeof value.saved !== 'boolean' || !Array.isArray(value.keepoutViolations))) {
        throw new Error('routePcb omitted post-route DRC, keepout, or save evidence.');
      }
    },
  }),
  exportManufacturing: Object.freeze({
    surface: 'editor',
    writesEda: false,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'export-manufacturing.js'),
    timeoutMs: 150000,
    invokeTimeoutMs: 120000,
    preconditions: ['selectedSession.alive', 'pcbRouted'],
    validateInput: validatePcbIdentity,
    validateOutput(value, input) {
      const files = value?.files;
      if (value?.projectId !== input.projectId || value?.pcbUuid !== input.pcbUuid || value?.boardName !== input.boardName ||
          value?.drc?.state !== 'passed' || value?.drc?.totalCount !== 0 ||
          !['gerber', 'bom', 'pickAndPlace'].every(key => typeof files?.[key]?.base64 === 'string' && files[key].base64.length > 0)) {
        throw new Error('exportManufacturing requires fresh zero-DRC evidence and all three export files.');
      }
    },
  }),
});

function validatePcbIdentity(input) {
  if (!input || typeof input.projectId !== 'string' || !input.projectId || typeof input.pcbUuid !== 'string' || !input.pcbUuid || typeof input.boardName !== 'string' || !input.boardName) {
    throw new TypeError('PCB action requires projectId, pcbUuid, and boardName.');
  }
}

function noInput(input) {
  if (input !== undefined) throw new TypeError('This EDA action takes no input.');
}

function decodeStderr(stderr) {
  if (!stderr?.length) return '';
  try { return new TextDecoder('utf-8', { fatal: true }).decode(stderr).trim(); }
  catch { return new TextDecoder('gbk').decode(stderr).trim(); }
}

function createEdaActions({ sessionId, contracts = ACTION_CONTRACTS, executable = process.env.LCEDA_PRO_BIN || 'lceda-pro', invoke = require('node:child_process').spawnSync } = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) throw new TypeError('sessionId is required.');

  function run(id, input = undefined) {
    const contract = contracts[id];
    if (!contract) throw new TypeError(`Unknown EDA action: ${id}`);
    contract.validateInput(input);
    let args;
    let options;
    if (contract.surface === 'cli') {
      args = contract.commandArgs;
      options = { encoding: null, timeout: contract.timeoutMs, windowsHide: true };
    } else {
      args = ['invoke', '--session', sessionId, '--code-file', contract.script];
      if (input !== undefined) args.push('--args', JSON.stringify(input));
      args.push('--timeout', String(contract.invokeTimeoutMs ?? 120000));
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

module.exports = { ACTION_CONTRACTS, createEdaActions };
