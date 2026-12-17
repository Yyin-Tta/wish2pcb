'use strict';

const path = require('node:path');
const { parseCliEnvelope } = require('./lceda-cli');

const REPO_ROOT = path.resolve(__dirname, '..');
const PROJECT_UUID = /^[0-9a-f]{32}$/;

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
      if (input === undefined) return;
      if (typeof input?.label !== 'string' || !/^[A-Za-z0-9_ -]{1,40}$/.test(input.label)) throw new TypeError('createScratchSchematic only takes an optional { label } of 1-40 letters, digits, spaces, or dashes.');
      if (input.reuseProjectUuid !== undefined && !PROJECT_UUID.test(input.reuseProjectUuid)) throw new TypeError('createScratchSchematic reuseProjectUuid must be a project UUID.');
    },
    validateOutput(value) {
      if (!value?.projectUuid || !value?.schematicUuid || !value?.schematicName || !value?.page?.name || typeof value.reused !== 'boolean') {
        throw new Error('createScratchSchematic returned incomplete project/schematic identity.');
      }
    },
  }),
  // A failed execution empties its own scratch project of the documents it created, so the project can be reused.
  wipeProjectDocuments: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'wipe-project-documents.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive'],
    validateInput(input) {
      const lists = [input?.schematicUuids, input?.pcbUuids, input?.boardNames];
      const elsewhere = input?.thenOpenProjectUuid;
      if (typeof input?.projectId !== 'string' || !input.projectId || lists.some(list => !Array.isArray(list) || list.some(item => typeof item !== 'string' || !item)) || !lists.some(list => list.length) ||
          (elsewhere !== undefined && elsewhere !== null && (typeof elsewhere !== 'string' || elsewhere === input.projectId))) {
        throw new TypeError('wipeProjectDocuments requires projectId, the schematicUuids, pcbUuids and boardNames the run created, and optionally the UUID of another project to open afterwards.');
      }
    },
    validateOutput(value, input) {
      if (value?.projectId !== input.projectId || typeof value.empty !== 'boolean' ||
          !['boards', 'pcbs', 'schematics'].every(key => Array.isArray(value.remaining?.[key])) ||
          !(value.windowRestoredTo === null || typeof value.windowRestoredTo === 'string') ||
          !(value.windowRestoreError === null || value.windowRestoreError === undefined || typeof value.windowRestoreError === 'string')) {
        throw new Error('wipeProjectDocuments did not report what is left in the project and where the window is.');
      }
    },
  }),
  // Only wish2pcb scratch projects can be deleted; the script refuses anything else by name.
  deleteProject: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'delete-project.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive'],
    validateInput(input) {
      if (typeof input?.projectUuid !== 'string' || !PROJECT_UUID.test(input.projectUuid)) throw new TypeError('deleteProject requires a project UUID.');
    },
    validateOutput(value, input) {
      if (value?.projectUuid !== input.projectUuid || typeof value.deleted !== 'boolean') throw new Error('deleteProject did not report whether the project is gone.');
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
          typeof input.schematicUuid !== 'string' || !input.schematicUuid ||
          typeof input.schematicName !== 'string' || !input.schematicName ||
          typeof input.pageName !== 'string' || !input.pageName ||
          !Array.isArray(input.design) || input.design.length === 0) {
        throw new TypeError('populateSchematic requires project and schematic identity and a non-empty compiled placement plan.');
      }
      // A revision may only name a netlist it expects the schematic to still have, or say it trusts what is there.
      if (input.converge !== undefined && (!input.converge || typeof input.converge !== 'object' || Array.isArray(input.converge) ||
          !Object.hasOwn(input.converge, 'expectBefore') || !(input.converge.expectBefore === null || (typeof input.converge.expectBefore === 'object' && !Array.isArray(input.converge.expectBefore))))) {
        throw new TypeError('populateSchematic converge must be { expectBefore: { ref: { pin: net } } | null }.');
      }
    },
    validateOutput(value, input) {
      if (value?.projectId !== input.projectId || !value.persisted || !Number.isInteger(value.wiresDrawn) || value.wiresDrawn < 0 ||
          !value.placed || typeof value.placed !== 'object' || Array.isArray(value.placed)) {
        throw new Error('populateSchematic did not confirm project identity, the wires, and persistence.');
      }
      // Everything is placed, except the components a revision found already right and left untouched.
      const untouched = input.converge ? value.revision?.kept : [];
      if (!Array.isArray(untouched) || Object.keys(value.placed).length + untouched.length !== input.design.length) {
        throw new Error('populateSchematic did not confirm the fate of every component.');
      }
    },
  }),
  // Takes the copper, outline and keepout regions off the PCB of a delivered board before it is revised.
  resetPcb: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'reset-pcb.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive', 'schematicVerified'],
    validateInput(input) {
      if (!input || typeof input.projectId !== 'string' || !input.projectId || typeof input.pcbUuid !== 'string' || !input.pcbUuid ||
          typeof input.boardName !== 'string' || !input.boardName) {
        throw new TypeError('resetPcb requires projectId, pcbUuid, and boardName.');
      }
    },
    validateOutput(value, input) {
      if (value?.projectId !== input.projectId || value?.pcbUuid !== input.pcbUuid || value?.boardName !== input.boardName || value.saved !== true ||
          !value.removed || !['tracks', 'vias', 'outlines', 'regions'].every(key => Number.isInteger(value.removed[key]) && Number.isInteger(value.remaining?.[key]))) {
        throw new Error('resetPcb did not confirm the identity of the board and what was removed from it.');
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
      // Each keepout has to exist on the board as a rule region, or the router is free to run copper through it.
      if (!Array.isArray(value.keepoutRegions) || value.keepoutRegions.length !== input.keepouts.length ||
          value.keepoutRegions.some((region, index) => !region?.primitiveId || region.name !== input.keepouts[index].name)) {
        throw new Error('createPcbOutline did not confirm a rule region for every keepout.');
      }
      if (input.antenna && value.antennaCheck?.facesKeepout !== true) throw new Error('createPcbOutline did not confirm that the antenna-side pads face the keepout.');
    },
  }),
  routePcb: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'route-pcb.js'),
    // The script waits 150 seconds for the router, and up to an hour for one whose progress says it will finish in that time.
    timeoutMs: 3660000,
    invokeTimeoutMs: 3650000,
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
  // A board is only delivered when it still reads back as designed after the project was closed and opened again.
  reopenReadback: Object.freeze({
    surface: 'editor',
    writesEda: false,
    script: path.join(REPO_ROOT, 'scripts', 'eda', 'reopen-readback.js'),
    timeoutMs: 180000,
    preconditions: ['selectedSession.alive', 'pcbRouted'],
    validateInput(input) {
      if (typeof input?.projectId !== 'string' || !PROJECT_UUID.test(input.projectId)) throw new TypeError('reopenReadback requires a project UUID.');
      if (typeof input.schematicUuid !== 'string' || !input.schematicUuid || !input.expectedNetlist || typeof input.expectedNetlist !== 'object' || Array.isArray(input.expectedNetlist)) {
        throw new TypeError('reopenReadback requires the schematic and the expected netlist.');
      }
      if (input.pcbUuid !== null && input.pcbUuid !== undefined && typeof input.pcbUuid !== 'string') throw new TypeError('reopenReadback pcbUuid must be null or a UUID.');
      // The project to leave for first: opening a project that is already open does not reload it.
      if (input.viaProjectUuid !== null && input.viaProjectUuid !== undefined && (!PROJECT_UUID.test(input.viaProjectUuid) || input.viaProjectUuid === input.projectId)) {
        throw new TypeError('reopenReadback viaProjectUuid must be null or the UUID of another project.');
      }
    },
    validateOutput(value, input) {
      const checks = value?.connectionChecks;
      if (value?.projectId !== input.projectId || value?.schematicUuid !== input.schematicUuid || typeof value.reloaded !== 'boolean' ||
          typeof value?.componentSetCheck?.ok !== 'boolean' ||
          !checks || !Number.isInteger(checks.total) || !Number.isInteger(checks.passed) || !Number.isInteger(checks.failed) ||
          !value.drc || !(Number.isInteger(value.drc.count) || value.drc.count === null) ||
          !(value.pcbDrc === null || (typeof value.pcbDrc.state === 'string' && Number.isInteger(value.pcbDrc.totalCount)))) {
        throw new Error('reopenReadback returned an incomplete readback of the reopened board.');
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
