'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { parseCliEnvelope } = require('./lceda-cli');
const { matchCaseA } = require('./case-a-template');
const { buildCaseAIr, validateDesignIr, compilePlacementPlan, compileExpectedNetlist } = require('./case-a-design-ir');

const REPO_ROOT = path.resolve(__dirname, '..');
const STEPS = Object.freeze({
  bootstrap: path.join(REPO_ROOT, 'scripts', 'bootstrap-case-a-scratch.js'),
  populate: path.join(REPO_ROOT, 'scripts', 'place-case-a-schematic.js'),
  verify: path.join(REPO_ROOT, 'scripts', 'verify-generated-schematic.js'),
});

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function decodeStderr(stderr) {
  if (!stderr?.length) return '';
  try { return new TextDecoder('utf-8', { fatal: true }).decode(stderr).trim(); }
  catch { return new TextDecoder('gbk').decode(stderr).trim(); }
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
        manufacturingExports: false,
        productionReady: false,
      },
      stages: [],
      writeAttempted: false,
      wroteToEda: false,
    };

    const persistRecord = () => fs.writeFileSync(
      path.join(runDirectory, 'run.json'),
      `${JSON.stringify(record, null, 2)}\n`,
      'utf8',
    );
    const runCommand = (...args) => {
      const child = invoke(executable, args, { encoding: null, timeout: 30000, windowsHide: true });
      if (child.error) throw child.error;
      if (child.status !== 0) {
        throw new Error(`lceda-pro ${args.join(' ')} exited ${child.status}: ${decodeStderr(child.stderr)}`);
      }
      return parseCliEnvelope(child.stdout);
    };
    const callCli = (stage, scriptPath, args = undefined) => {
      const startedAt = now().toISOString();
      const cliArgs = ['invoke', '--session', sessionId, '--code-file', scriptPath];
      if (args !== undefined) cliArgs.push('--args', JSON.stringify(args));
      cliArgs.push('--timeout', '120000');
      const child = invoke(executable, cliArgs, { encoding: null, timeout: 135000, windowsHide: true });
      if (child.error) throw child.error;
      if (child.status !== 0) {
        throw new Error(`${stage}: lceda-pro exited ${child.status}: ${decodeStderr(child.stderr)}`);
      }
      const value = parseCliEnvelope(child.stdout);
      fs.writeFileSync(path.join(runDirectory, `${stage}.json`), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
      record.stages.push({ id: stage, status: 'completed', startedAt, finishedAt: now().toISOString(), artifact: `${stage}.json` });
      persistRecord();
      return value;
    };

    let designIr;
    let placementPlan;
    let expectedNetlist;
    let wroteToEda = false;
    let writeAttempted = false;
    let activeStage = 'preflight';
    try {
      const preflightStartedAt = now().toISOString();
      const doctor = runCommand('doctor');
      record.versions = { cliBridge: doctor.bridgeVersion ?? null, endpoint: doctor.endpoint ?? null };
      if (doctor.connected !== true || doctor.versionMatch !== true) {
        throw new Error('JLCEDA Pro doctor is not connected with a matching CLI/editor version.');
      }
      const mode = runCommand('mode', 'query');
      record.versions.mode = mode?.mode ?? null;
      if (String(mode?.mode ?? mode).toLowerCase() !== 'online') {
        throw new Error('JLCEDA Pro must be in online mode for live library resolution.');
      }
      const sessions = runCommand('session', 'list');
      const selectedSession = (Array.isArray(sessions) ? sessions : []).find(item => item.sessionId === sessionId);
      if (!selectedSession || selectedSession.status !== 'alive' || selectedSession.origin !== 'user') {
        throw new Error('Selected session must be an alive user-owned lceda-pro session.');
      }
      record.stages.push({ id: 'preflight', status: 'completed', startedAt: preflightStartedAt, finishedAt: now().toISOString() });
      persistRecord();

      activeStage = 'compile_design';
      designIr = buildCaseAIr(requirements);
      const irValidation = validateDesignIr(designIr);
      if (irValidation.status !== 'ready') throw new Error(`design IR validation failed: ${irValidation.errors.join(' ')}`);
      placementPlan = compilePlacementPlan(designIr);
      expectedNetlist = compileExpectedNetlist(designIr);
      const irJson = `${JSON.stringify(designIr, null, 2)}\n`;
      fs.writeFileSync(path.join(runDirectory, 'design-ir.json'), irJson, 'utf8');
      record.design = { schema: designIr.schema, version: designIr.version, designId: designIr.designId, templateId: designIr.templateId, sha256: createHash('sha256').update(stableStringify(designIr)).digest('hex'), componentCount: designIr.components.length, expectedConnectionCount: Object.values(expectedNetlist).reduce((sum, pins) => sum + Object.keys(pins).length, 0), artifact: 'design-ir.json' };
      record.stages.push({ id: activeStage, status: 'completed', finishedAt: now().toISOString(), artifact: 'design-ir.json' });
      persistRecord();

      activeStage = 'bootstrap';
      writeAttempted = true;
      record.writeAttempted = true;
      persistRecord();
      const created = callCli('bootstrap', STEPS.bootstrap);
      wroteToEda = true;
      record.wroteToEda = true;
      record.scope.schematicCreated = true;
      if (!created?.projectUuid || !created?.schematicUuid || !created?.schematicName || !created?.page?.name) {
        throw new Error('bootstrap returned incomplete project/schematic identity.');
      }
      record.project = {
        uuid: created.projectUuid,
        name: created.projectName,
        schematicUuid: created.schematicUuid,
        schematicName: created.schematicName,
        pageName: created.page.name,
        pageUuid: created.page.uuid ?? null,
      };
      persistRecord();

      activeStage = 'populate';
      const populated = callCli('populate', STEPS.populate, {
        projectId: created.projectUuid,
        schematicName: created.schematicName,
        pageName: created.page.name,
        design: placementPlan,
      });
      if (populated?.projectId !== created.projectUuid || populated?.persisted == null) {
        throw new Error('schematic population did not confirm project identity and persistence.');
      }
      record.componentDesignators = Object.keys(populated.placed ?? {});
      persistRecord();

      activeStage = 'verify';
      const verification = callCli('verify', STEPS.verify, {
        projectId: created.projectUuid,
        schematicUuid: created.schematicUuid,
        expectedNetlist,
      });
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
      record.status = verified ? 'schematic_verified' : 'verification_failed';
      record.finishedAt = now().toISOString();
      persistRecord();
      return {
        status: record.status,
        wroteToEda,
        writeAttempted,
        runId,
        runDirectory,
        project: record.project,
        verification: record.verification,
        scope: record.scope,
      };
    } catch (error) {
      record.status = writeAttempted ? 'failed_partial_write' : 'failed';
      record.error = error.message;
      record.finishedAt = now().toISOString();
      record.scope.schematicCreated = wroteToEda;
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
        failedStage: activeStage,
        error: error.message,
        scope: record.scope,
      };
    }
  };
}

module.exports = { createCaseAExecutor };
