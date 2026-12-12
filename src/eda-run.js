'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');


// Stages whose failure says something about the design; every other stage fails on the Agent, the CLI, or the account.
const DESIGN_FAULT_STAGES = new Set(['placement_precheck', 'verify', 'pcb_placement', 'pcb_outline', 'pcb_route']);
// Schematic DRC rules about where the Agent put the symbols, as opposed to rules about the circuit.
// Violations that come from how the Agent itself placed and drew the symbols. A pin or wire end off the grid
// (NETOBJECTONGRID) is one of them: a real run handed 19 of them to the model twice, and no other circuit would
// have changed where the Agent puts its pins.
const SHEET_DRAWING_RULES = new Set(['OBJECTOUTSIDESHEET', 'OVERLAPPIN', 'NETOBJECTONGRID']);

function summarizeError(error, depth = 0) {
  if (!error || depth > 2) return null;
  const summary = { name: error.name ?? 'Error', message: error.message ?? String(error) };
  for (const key of ['code', 'errno', 'syscall', 'status', 'signal', 'exitCode', 'executionState']) {
    if (error[key] !== undefined && (typeof error[key] === 'string' || typeof error[key] === 'number')) summary[key] = error[key];
  }
  if (error.cause) summary.cause = summarizeError(error.cause, depth + 1);
  return summary;
}

function hasTimeoutCause(error) {
  if (!error) return false;
  return ['ETIMEDOUT', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'].includes(error.code) || hasTimeoutCause(error.cause);
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * One Agent run against the EDA, shared by every executor: a persisted run.json,
 * per-action evidence files, and a typed-action runner that records a write attempt
 * before the CLI is called.
 */
function createEdaRun({ contracts, actions, outputRoot, now = () => new Date(), start }) {
  const runId = `${now().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}`;
  const runDirectory = path.resolve(outputRoot, runId);
  fs.mkdirSync(path.join(runDirectory, 'actions'), { recursive: true });
  const record = start(runId);
  const persistRecord = () => fs.writeFileSync(
    path.join(runDirectory, 'run.json'),
    `${JSON.stringify(record, null, 2)}\r\n`,
    'utf8',
  );
  const actionContext = {};
  const write = { attempted: false, occurred: false };
  const assertActionPreconditions = preconditions => {
    for (const expression of preconditions) {
      const [pathExpression, expectedValue] = expression.split('=');
      const actualValue = pathExpression.split('.').reduce((value, key) => value?.[key], actionContext);
      const satisfied = expectedValue === undefined ? Boolean(actualValue) : String(actualValue).toLowerCase() === expectedValue.toLowerCase();
      if (!satisfied) throw new Error(`EDA action precondition not met: ${expression}`);
    }
  };
  const runAction = (id, input = undefined, artifactName = id) => {
    const contract = contracts[id];
    if (!contract) throw new TypeError(`Unknown EDA action: ${id}`);
    const startedAt = now().toISOString();
    const artifact = `actions/${artifactName}.json`;
    const actionRecord = { id, surface: contract.surface, writesEda: contract.writesEda, status: 'running', startedAt, preconditions: contract.preconditions, input: input ?? null, artifact };
    record.actions.push(actionRecord);
    try {
      contract.validateInput(input);
      actionRecord.inputValidated = true;
      assertActionPreconditions(contract.preconditions);
      actionRecord.preconditionsMet = true;
      if (contract.writesEda) {
        write.attempted = true;
        record.writeAttempted = true;
      }
      persistRecord();
      const value = actions.run(id, input);
      fs.writeFileSync(path.join(runDirectory, artifact), `${JSON.stringify(value, null, 2)}\r\n`, 'utf8');
      actionRecord.status = 'completed';
      actionRecord.finishedAt = now().toISOString();
      if (contract.surface === 'editor') {
        record.stages.push({ id: artifactName, status: 'completed', startedAt, finishedAt: actionRecord.finishedAt, artifact });
      }
      if (contract.writesEda) {
        write.occurred = true;
        record.wroteToEda = true;
      }
      persistRecord();
      return value;
    } catch (error) {
      actionRecord.status = 'failed';
      actionRecord.finishedAt = now().toISOString();
      actionRecord.error = error.message;
      actionRecord.errorDetails = summarizeError(error);
      if (contract.writesEda) actionRecord.sideEffectMayHaveOccurred = true;
      if (contract.writesEda && hasTimeoutCause(error)) actionRecord.sideEffectMayStillBeRunning = true;
      if (actionRecord.inputValidated && actionRecord.preconditionsMet === undefined) actionRecord.preconditionsMet = false;
      if (contract.surface === 'editor') {
        record.stages.push({ id: artifactName, status: 'failed', startedAt, finishedAt: actionRecord.finishedAt, error: error.message });
      }
      persistRecord();
      throw error;
    }
  };
  return Object.freeze({ runId, runDirectory, record, persistRecord, actionContext, write, runAction, now });
}

/** Read-only CLI checks shared by every executor: bridge health, online mode, alive user-owned session. */
function runPreflight(run, sessionId) {
  const { runAction, actionContext, record, persistRecord, now } = run;
  const preflightStartedAt = now().toISOString();
  const doctor = runAction('doctor');
  actionContext.doctor = doctor;
  record.versions = { cliBridge: doctor.bridgeVersion ?? null, endpoint: doctor.endpoint ?? null };
  if (doctor.connected !== true || doctor.versionMatch !== true) {
    throw new Error('JLCEDA Pro doctor is not connected with a matching CLI/editor version.');
  }
  const mode = runAction('queryMode');
  record.versions.mode = mode?.mode ?? null;
  const modeName = String(mode?.mode ?? mode).toLowerCase();
  actionContext.queryMode = { mode: modeName };
  if (modeName !== 'online') {
    throw new Error('JLCEDA Pro must be in online mode for live library resolution.');
  }
  const sessions = runAction('listSessions');
  const selectedSession = (Array.isArray(sessions) ? sessions : []).find(item => item.sessionId === sessionId);
  if (!selectedSession || selectedSession.status !== 'alive' || selectedSession.origin !== 'user') {
    throw new Error('Selected session must be an alive user-owned lceda-pro session.');
  }
  actionContext.selectedSession = { alive: true, origin: selectedSession.origin };
  record.stages.push({ id: 'preflight', status: 'completed', startedAt: preflightStartedAt, finishedAt: now().toISOString(), artifacts: ['actions/doctor.json', 'actions/queryMode.json', 'actions/listSessions.json'] });
  persistRecord();
}

/**
 * Whether a board read back as designed after its project was left and opened again. `performed` is false when
 * there was no other project to leave for: the board was then read again, but not reloaded, and the run says so
 * instead of claiming the check.
 */
function reopenVerdict(readback) {
  if (!readback.reloaded) return { performed: false, ok: false, reason: 'There was no other project to leave for, so the board was read again without being reloaded.' };
  const failures = [...(readback.failures ?? []), ...(!readback.componentSetCheck.ok ? [{ componentSet: readback.componentSetCheck }] : [])];
  const pcbOk = !readback.pcbDrc || (readback.pcbDrc.state === 'passed' && readback.pcbDrc.totalCount === 0);
  const ok = readback.connectionChecks.failed === 0 && readback.componentSetCheck.ok && readback.drc.count === 0 && pcbOk;
  return { performed: true, ok, connectionChecks: readback.connectionChecks, componentSetCheck: readback.componentSetCheck, drc: { count: readback.drc.count }, pcbDrc: readback.pcbDrc ? { state: readback.pcbDrc.state, totalCount: readback.pcbDrc.totalCount } : null, failures };
}

/** Decode returned manufacturing files into the run directory with hash evidence per file. */
function saveManufacturingExports(run, exported) {
  const exportDirectory = path.join(run.runDirectory, 'exports');
  fs.mkdirSync(exportDirectory, { recursive: true });
  const files = {};
  for (const [key, file] of Object.entries(exported.files)) {
    const fileName = path.basename(file.name || key);
    if (!fileName || fileName === '.' || fileName === path.sep) throw new Error(`invalid export file name for ${key}`);
    const bytes = Buffer.from(file.base64, 'base64');
    if (bytes.length === 0 || (Number.isInteger(file.size) && bytes.length !== file.size)) throw new Error(`export file size mismatch for ${key}`);
    const filePath = path.join(exportDirectory, fileName);
    fs.writeFileSync(filePath, bytes);
    files[key] = { name: fileName, type: file.type ?? null, size: bytes.length, sha256: sha256(bytes), artifact: path.relative(run.runDirectory, filePath).replaceAll(path.sep, '/') };
  }
  return { drc: { state: exported.drc.state, totalCount: exported.drc.totalCount }, files, validatedForManufacture: false };
}

module.exports = { DESIGN_FAULT_STAGES, SHEET_DRAWING_RULES, createEdaRun, reopenVerdict, runPreflight, saveManufacturingExports, stableStringify, sha256, summarizeError };
