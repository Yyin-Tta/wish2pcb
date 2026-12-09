'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { ACTION_CONTRACTS, createCaseAActions } = require('./case-a-actions');
const { matchCaseA } = require('./case-a-template');
const { validateDesignIr, compilePlacementPlan, compileExpectedNetlist } = require('./case-a-design-ir');

const REPO_ROOT = path.resolve(__dirname, '..');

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

function createCaseAExecutor({
  sessionId,
  executable = process.env.LCEDA_PRO_BIN || 'lceda-pro',
  outputRoot = path.join(REPO_ROOT, 'out', 'agent-runs'),
  invoke = spawnSync,
  now = () => new Date(),
} = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new TypeError('sessionId is required; select an alive lceda-pro session explicitly.');
  }

  return async function executeRequirements(requirements, context = {}) {
    const match = matchCaseA(requirements);
    if (!match.supported) {
      return { status: 'unsupported', wroteToEda: false, reason: match.reason };
    }

    if (!context.designPlan || typeof context.designPlan !== 'object') {
      return { status: 'failed', wroteToEda: false, writeAttempted: false, reason: 'Agent must provide a validated designPlan before the EDA executor can start.' };
    }
    const runId = `${now().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}`;
    const runDirectory = path.resolve(outputRoot, runId);
    fs.mkdirSync(runDirectory, { recursive: true });
    const record = {
      schemaVersion: 1,
      runId,
      startedAt: now().toISOString(),
      source: { cli: 'lceda-pro', sessionId, templateId: match.templateId },
      model: context.model ?? null,
      requestText: context.requestText ?? null,
      requirements,
      scope: {
        schematicCreated: false,
        schematicVerified: false,
        pcbCreated: false,
        boardOutlineCreated: false,
        routingCompleted: false,
        pcbVerified: false,
        manufacturingExports: false,
        productionReady: false,
      },
      stages: [],
      actions: [],
      writeAttempted: false,
      wroteToEda: false,
    };

    const persistRecord = () => fs.writeFileSync(
      path.join(runDirectory, 'run.json'),
      `${JSON.stringify(record, null, 2)}\r\n`,
      'utf8',
    );
    fs.mkdirSync(path.join(runDirectory, 'actions'), { recursive: true });
    const actions = createCaseAActions({ sessionId, executable, invoke });
    const actionContext = {};
    const assertActionPreconditions = preconditions => {
      for (const expression of preconditions) {
        const [pathExpression, expectedValue] = expression.split('=');
        const actualValue = pathExpression.split('.').reduce((value, key) => value?.[key], actionContext);
        const satisfied = expectedValue === undefined ? Boolean(actualValue) : String(actualValue).toLowerCase() === expectedValue.toLowerCase();
        if (!satisfied) throw new Error(`EDA action precondition not met: ${expression}`);
      }
    };
    const runAction = (id, input = undefined, artifactName = id) => {
      const contract = ACTION_CONTRACTS[id];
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
          writeAttempted = true;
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
          wroteToEda = true;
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

    let designIr;
    let placementPlan;
    let expectedNetlist;
    let wroteToEda = false;
    let writeAttempted = false;
    let activeStage = 'preflight';
    try {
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

      activeStage = 'compile_design';
      designIr = context.designPlan;
      const irValidation = validateDesignIr(designIr);
      if (irValidation.status !== 'ready') throw new Error(`design IR validation failed: ${irValidation.errors.join(' ')}`);
      placementPlan = compilePlacementPlan(designIr);
      expectedNetlist = compileExpectedNetlist(designIr);
      actionContext.validatedDesignIr = true;
      const irJson = `${JSON.stringify(designIr, null, 2)}\r\n`;
      fs.writeFileSync(path.join(runDirectory, 'design-ir.json'), irJson, 'utf8');
      record.design = { schema: designIr.schema, version: designIr.version, designId: designIr.designId, templateId: designIr.templateId, sha256: createHash('sha256').update(stableStringify(designIr)).digest('hex'), componentCount: designIr.components.length, expectedConnectionCount: Object.values(expectedNetlist).reduce((sum, pins) => sum + Object.keys(pins).length, 0), artifact: 'design-ir.json' };
      record.stages.push({ id: activeStage, status: 'completed', finishedAt: now().toISOString(), artifact: 'design-ir.json' });
      persistRecord();

      activeStage = 'bootstrap';
      const created = runAction('createScratchSchematic', undefined, 'bootstrap');
      record.scope.schematicCreated = true;
      actionContext.schematicCreated = true;
      if (!created?.projectUuid || !created?.schematicUuid || !created?.schematicName || !created?.page?.name) {
        throw new Error('bootstrap returned incomplete project/schematic identity.');
      }
      record.project = {
        uuid: created.projectUuid,
        name: created.projectName ?? created.friendlyName ?? null,
        friendlyName: created.friendlyName ?? null,
        schematicUuid: created.schematicUuid,
        schematicName: created.schematicName,
        pageName: created.page.name,
        pageUuid: created.page.uuid ?? null,
      };
      persistRecord();

      activeStage = 'populate';
      const populated = runAction('populateSchematic', {
        projectId: created.projectUuid,
        schematicName: created.schematicName,
        pageName: created.page.name,
        design: placementPlan,
      }, 'populate');
      if (populated?.projectId !== created.projectUuid || populated?.persisted == null) {
        throw new Error('schematic population did not confirm project identity and persistence.');
      }
      record.componentDesignators = Object.keys(populated.placed ?? {});
      actionContext.schematicPopulated = true;
      persistRecord();

      activeStage = 'verify';
      const verification = runAction('verifySchematic', {
        projectId: created.projectUuid,
        schematicUuid: created.schematicUuid,
        expectedNetlist,
      }, 'verify');
      if (verification.projectId !== created.projectUuid || verification.schematicUuid !== created.schematicUuid) {
        throw new Error('verification returned a different project or schematic identity.');
      }
      const checks = verification.connectionChecks;
      const drc = verification.drc;
      const expectedConnectionCount = record.design.expectedConnectionCount;
      const verified = verification.componentSetCheck?.ok === true && checks?.failed === 0 &&
        checks?.total === expectedConnectionCount && checks?.passed === expectedConnectionCount && drc?.count === 0 &&
        verification.saved === true && verification.persisted?.ok === true;
      record.scope.schematicVerified = verified;
      record.verification = {
        componentSetCheck: verification.componentSetCheck ?? null,
        connectionChecks: checks ?? null,
        schematicDrcCount: drc?.count ?? null,
        saved: verification.saved ?? false,
        persisted: verification.persisted ?? null,
      };
      if (!verified) {
        record.status = 'verification_failed';
        record.finishedAt = now().toISOString();
        persistRecord();
        return { status: record.status, wroteToEda, writeAttempted, runId, runDirectory, project: record.project, verification: record.verification, scope: record.scope };
      }
      actionContext.schematicVerified = true;

      activeStage = 'pcb_import';
      const pcbImport = runAction('createPcbFromSchematic', { projectId: created.projectUuid, schematicUuid: created.schematicUuid }, 'pcb_import');
      record.pcb = {
        boardName: pcbImport.boardName,
        pcbUuid: pcbImport.pcbUuid,
        imported: pcbImport.imported,
        componentCount: pcbImport.componentCount,
        componentRefs: pcbImport.componentRefs,
        padSummary: pcbImport.padSummary,
        importDrc: { state: pcbImport.importDrc?.state ?? null, totalCount: pcbImport.importDrc?.totalCount ?? null, groups: pcbImport.importDrc?.groups ?? null },
      };
      record.scope.pcbCreated = true;
      actionContext.pcbImported = true;
      persistRecord();

      const pcbIdentity = { projectId: created.projectUuid, pcbUuid: pcbImport.pcbUuid, boardName: pcbImport.boardName };
      activeStage = 'pcb_placement';
      const placement = runAction('placePcbComponents', pcbIdentity, 'pcb_placement');
      record.pcb.placement = { units: placement.plan.units, placements: placement.plan.placements, saved: placement.saved, drcBeforeRouting: { state: placement.drc?.state ?? null, totalCount: placement.drc?.totalCount ?? null, groups: placement.drc?.groups ?? null } };
      actionContext.pcbPlaced = true;
      persistRecord();

      activeStage = 'pcb_outline';
      const outline = runAction('createPcbOutline', pcbIdentity, 'pcb_outline');
      record.pcb.outline = { layerId: outline.outline.layerId, layerName: outline.outline.layerName, bounds: outline.outline.bounds, units: outline.outline.units, saved: outline.saved, limitations: outline.limitations };
      record.scope.boardOutlineCreated = true;
      actionContext.pcbOutlineCreated = true;
      persistRecord();

      activeStage = 'pcb_route';
      const routing = runAction('routePcb', pcbIdentity, 'pcb_route');
      record.pcb.routing = {
        jobId: routing.jobId ?? null,
        terminalState: routing.terminalState,
        elapsedMs: routing.elapsedMs ?? null,
        routingCompleted: routing.routingCompleted,
        trackCount: routing.trackCount ?? null,
        viaCount: routing.viaCount ?? null,
        requestedNets: routing.requestedNets ?? [],
        preDrc: { state: routing.preDrc?.state ?? null, totalCount: routing.preDrc?.totalCount ?? null, groups: routing.preDrc?.groups ?? null },
        postDrc: routing.postDrc ? { state: routing.postDrc.state, totalCount: routing.postDrc.totalCount, groups: routing.postDrc.groups ?? null } : null,
        saved: routing.saved ?? false,
      };
      record.scope.routingCompleted = routing.routingCompleted === true;
      record.scope.pcbVerified = routing.pcbVerified === true;
      actionContext.pcbRouted = record.scope.pcbVerified;
      persistRecord();
      if (!record.scope.pcbVerified) {
        record.status = 'verification_failed';
        record.finishedAt = now().toISOString();
        persistRecord();
        return { status: record.status, wroteToEda, writeAttempted, runId, runDirectory, project: record.project, verification: record.verification, pcb: record.pcb, scope: record.scope };
      }

      activeStage = 'manufacturing_export';
      const exported = runAction('exportManufacturing', pcbIdentity, 'manufacturing_export');
      const exportDirectory = path.join(runDirectory, 'exports');
      fs.mkdirSync(exportDirectory, { recursive: true });
      const exportFiles = {};
      for (const [key, file] of Object.entries(exported.files)) {
        const fileName = path.basename(file.name || key);
        if (!fileName || fileName === '.' || fileName === path.sep) throw new Error(`invalid export file name for ${key}`);
        const bytes = Buffer.from(file.base64, 'base64');
        if (bytes.length === 0 || (Number.isInteger(file.size) && bytes.length !== file.size)) throw new Error(`export file size mismatch for ${key}`);
        const filePath = path.join(exportDirectory, fileName);
        fs.writeFileSync(filePath, bytes);
        exportFiles[key] = { name: fileName, type: file.type ?? null, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), artifact: path.relative(runDirectory, filePath).replaceAll(path.sep, '/') };
      }
      record.manufacturing = { drc: { state: exported.drc.state, totalCount: exported.drc.totalCount }, files: exportFiles, validatedForManufacture: false };
      record.scope.manufacturingExports = true;
      record.status = 'manufacturing_exported';
      record.finishedAt = now().toISOString();
      persistRecord();
      return { status: record.status, wroteToEda, writeAttempted, runId, runDirectory, project: record.project, verification: record.verification, pcb: record.pcb, manufacturing: record.manufacturing, scope: record.scope };
    } catch (error) {
      record.status = writeAttempted ? 'failed_partial_write' : 'failed';
      record.error = error.message;
      record.errorDetails = summarizeError(error);
      record.finishedAt = now().toISOString();
      if (record.stages.at(-1)?.id !== activeStage || record.stages.at(-1)?.status === 'completed') {
        record.stages.push({ id: activeStage, status: 'failed', finishedAt: now().toISOString(), error: error.message });
      }
      persistRecord();
      return {
        status: record.status,
        wroteToEda,
        writeAttempted,
        runId,
        runDirectory,
        project: record.project ?? null,
        verification: record.verification ?? null,
        pcb: record.pcb ?? null,
        manufacturing: record.manufacturing ?? null,
        failedStage: activeStage,
        error: error.message,
        errorDetails: record.errorDetails,
        scope: record.scope,
      };
    }
  };
}

module.exports = { createCaseAExecutor };
