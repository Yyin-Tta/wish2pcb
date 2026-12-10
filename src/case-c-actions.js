'use strict';

const path = require('node:path');
const { ACTION_CONTRACTS } = require('./case-a-actions');

const REPO_ROOT = path.resolve(__dirname, '..');
const editorScript = name => path.join(REPO_ROOT, 'scripts', name);

/** Only placement of the second LED branch that passed the live pre-route DRC gate. */
const SECOND_LED_PCB_PLACEMENT = Object.freeze({
  R4: Object.freeze({ x: 810, y: -730, rotation: 0 }),
  D2: Object.freeze({ x: 920, y: -730, rotation: 0 }),
});
/** Pads the new branch adds to already-routed nets, plus its own LED_B net: R4.1(+3V3), D2.2(GND), R4.2/D2.1(LED_B). */
const EXPECTED_UNROUTED_CONNECTIONS = 3;

/** Deliberate conflicts for negative-path evidence on a disposable project; always recorded in run.json. */
const PLACEMENT_FAULTS = Object.freeze({
  'placement-conflict': Object.freeze({
    description: '新增 R4 被移到 U1 中心，制造真实铜间距冲突；有界恢复应把它放回已验证坐标。',
    placements: Object.freeze({ R4: Object.freeze({ x: 500, y: -500, rotation: 0 }) }),
  }),
  'protected-conflict': Object.freeze({
    description: '受保护的 R1 被移到 U1 中心；有界恢复只覆盖 R4/D2，布线前闸门应拒绝继续。',
    placements: Object.freeze({ R1: Object.freeze({ x: 500, y: -500, rotation: 0 }) }),
  }),
});

function validateTarget(input) {
  if (!input || !['projectId', 'schematicUuid', 'pcbUuid', 'boardName'].every(key => typeof input[key] === 'string' && input[key])) {
    throw new TypeError('Case C action requires projectId, schematicUuid, pcbUuid, and boardName.');
  }
}

function validatePlacementRequest(input) {
  validateTarget(input);
  if (!input.placements || typeof input.placements !== 'object' || Array.isArray(input.placements) || !Object.keys(input.placements).length ||
      !Object.values(input.placements).every(placement => ['x', 'y', 'rotation'].every(key => Number.isFinite(placement?.[key])))) {
    throw new TypeError('PCB placement requires finite x, y, and rotation for at least one ref.');
  }
}

const isTarget = (value, input) => value?.projectId === input.projectId && value?.schematicUuid === input.schematicUuid &&
  value?.pcbUuid === input.pcbUuid && value?.boardName === input.boardName;
const hasDrcGroups = value => Array.isArray(value?.drc?.groups);

/** Fresh pre-route DRC is accepted only with the verified placement, no violation besides the expected unrouted pads. */
function evaluatePreRouteDrc(preRoute) {
  const groups = hasDrcGroups(preRoute) ? preRoute.drc.groups : null;
  const count = name => groups?.find(group => group.name === name)?.count;
  const clearanceErrors = count('Clearance Error') ?? 0;
  const otherViolations = (groups ?? []).filter(group => !['Connection Error', 'Clearance Error'].includes(group.name) && group.count !== 0);
  const placed = Object.entries(SECOND_LED_PCB_PLACEMENT).every(([ref, target]) =>
    preRoute.positions?.[ref]?.x === target.x && preRoute.positions[ref].y === target.y && preRoute.positions[ref].rotation === target.rotation);
  return {
    placed,
    clearanceErrors,
    connectionErrors: count('Connection Error') ?? null,
    otherViolations,
    // Only a misplaced or conflicting new branch is recoverable, by restoring its verified placement.
    recoverable: groups !== null && otherViolations.length === 0 && (clearanceErrors > 0 || !placed),
    ok: groups !== null && placed && otherViolations.length === 0 && clearanceErrors === 0 && count('Connection Error') === EXPECTED_UNROUTED_CONNECTIONS,
  };
}

const CASE_C_ACTION_CONTRACTS = Object.freeze({
  doctor: ACTION_CONTRACTS.doctor,
  queryMode: ACTION_CONTRACTS.queryMode,
  listSessions: ACTION_CONTRACTS.listSessions,
  readback: Object.freeze({
    surface: 'editor',
    writesEda: false,
    script: editorScript('readback-case-c-incremental-led.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive'],
    validateInput: validateTarget,
    validateOutput(value, input) {
      if (value?.project?.uuid !== input.projectId || value.schematic?.uuid !== input.schematicUuid || value.pcb?.uuid !== input.pcbUuid ||
          value.pcb.boardName !== input.boardName || !value.schematic?.components || !value.schematic?.nets ||
          !Number.isInteger(value.schematic.drcCount) || typeof value.pcb?.drc?.state !== 'string' || !hasDrcGroups(value.pcb)) {
        throw new Error('readback returned incomplete project, netlist, or DRC evidence.');
      }
    },
  }),
  applySchematicDelta: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: editorScript('add-case-a-second-led.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive', 'baselineVerified'],
    validateInput(input) {
      if (!input || typeof input.projectId !== 'string' || !input.projectId || typeof input.schematicUuid !== 'string' || !input.schematicUuid ||
          !Array.isArray(input.expectedRefs) || !input.expectedRefs.length) {
        throw new TypeError('applySchematicDelta requires project identity and the baseline refs.');
      }
    },
    validateOutput(value, input) {
      if (value?.projectId !== input.projectId || value?.schematicUuid !== input.schematicUuid || value.saved !== true || value.persisted?.ok !== true ||
          !Number.isInteger(value.drc?.count) || !value.beforeSnapshot?.components || !value.afterSnapshot?.components || typeof value.diff?.status !== 'string') {
        throw new Error('applySchematicDelta returned incomplete diff, DRC, or save evidence.');
      }
    },
  }),
  applyPcbDelta: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: editorScript('apply-case-a-second-led-to-pcb.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive', 'schematicDeltaVerified'],
    validateInput: validateTarget,
    validateOutput(value, input) {
      if (!isTarget(value, input) || value.saved !== true || !value.plan || !value.after || !hasDrcGroups(value)) {
        throw new Error('applyPcbDelta returned incomplete placement, DRC, or save evidence.');
      }
    },
  }),
  placePcbComponents: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: editorScript('place-pcb-components.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive', 'pcbDeltaApplied'],
    validateInput: validatePlacementRequest,
    validateOutput(value, input) {
      if (!isTarget(value, input) || value.saved !== true) throw new Error('placePcbComponents did not confirm identity and save.');
    },
  }),
  verifyPreRouteDrc: Object.freeze({
    surface: 'editor',
    writesEda: false,
    script: editorScript('verify-case-c-pre-route-drc.js'),
    timeoutMs: 135000,
    preconditions: ['selectedSession.alive', 'pcbDeltaApplied'],
    validateInput: validateTarget,
    validateOutput(value, input) {
      if (!isTarget(value, input) || !value.positions || !hasDrcGroups(value)) throw new Error('verifyPreRouteDrc returned incomplete placement or DRC evidence.');
    },
  }),
  routeAffectedNets: Object.freeze({
    surface: 'editor',
    writesEda: true,
    script: editorScript('route-case-a-second-led-update.js'),
    timeoutMs: 180000,
    invokeTimeoutMs: 165000,
    preconditions: ['selectedSession.alive', 'preRouteDrcAccepted'],
    validateInput: ACTION_CONTRACTS.placePcbComponents.validateInput,
    validateOutput(value, input) {
      if (value?.projectId !== input.projectId || value?.pcbUuid !== input.pcbUuid || value?.boardName !== input.boardName ||
          typeof value.routingCompleted !== 'boolean' || typeof value.terminalState !== 'string') {
        throw new Error('routeAffectedNets returned incomplete job state.');
      }
      if (value.routingCompleted && (typeof value.pcbVerified !== 'boolean' || typeof value.saved !== 'boolean')) {
        throw new Error('routeAffectedNets omitted post-route verification or save evidence.');
      }
    },
  }),
  exportManufacturing: ACTION_CONTRACTS.exportManufacturing,
});

module.exports = { CASE_C_ACTION_CONTRACTS, EXPECTED_UNROUTED_CONNECTIONS, PLACEMENT_FAULTS, SECOND_LED_PCB_PLACEMENT, evaluatePreRouteDrc };
