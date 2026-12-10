'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { compareNetlists } = require('./cases');
const { createEdaActions } = require('./case-a-actions');
const { buildCaseAIr, compileExpectedNetlist } = require('./case-a-design-ir');
const { validateRevisionPlan } = require('./case-c-revision-plan');
const { CASE_C_ACTION_CONTRACTS, PLACEMENT_FAULTS, SECOND_LED_PCB_PLACEMENT, evaluatePreRouteDrc } = require('./case-c-actions');
const { createEdaRun, runPreflight, saveManufacturingExports, stableStringify, sha256, summarizeError } = require('./eda-run');

const REPO_ROOT = path.resolve(__dirname, '..');

/** Pin-level comparison of a read-back {ref:{pin:net}} netlist with an IR-compiled expectation ('' = no connect). */
function checkNetlist(components, expected) {
  const checks = Object.entries(expected).flatMap(([ref, pins]) =>
    Object.entries(pins).map(([pin, net]) => ({ ref, pin, expected: net, actual: components?.[ref]?.[pin] ?? '' })));
  const failures = checks.filter(check => check.actual !== check.expected);
  return {
    total: checks.length,
    passed: checks.length - failures.length,
    failed: failures.length,
    unexpectedComponents: Object.keys(components ?? {}).filter(ref => !Object.hasOwn(expected, ref)),
    failures,
  };
}

const drcSummary = drc => ({ state: drc?.state ?? null, totalCount: drc?.totalCount ?? null, groups: drc?.groups ?? null });
const samePlacement = (a, b) => a?.supplierId === b?.supplierId && a?.x === b?.x && a?.y === b?.y && a?.rotation === b?.rotation;

/** Incremental executor: verify the live baseline, apply the planned addition, gate on fresh DRC, route, read back. */
function createCaseCExecutor({
  sessionId,
  target,
  fault,
  executable = process.env.LCEDA_PRO_BIN || 'lceda-pro',
  outputRoot = path.join(REPO_ROOT, 'out', 'agent-runs'),
  invoke = spawnSync,
  now = () => new Date(),
} = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new TypeError('sessionId is required; select an alive lceda-pro session explicitly.');
  }
  if (!target || !['projectId', 'schematicUuid', 'pcbUuid', 'boardName'].every(key => typeof target[key] === 'string' && target[key])) {
    throw new TypeError('target must name the projectId, schematicUuid, pcbUuid, and boardName of the Case A design to revise.');
  }
  if (fault !== undefined && !Object.hasOwn(PLACEMENT_FAULTS, fault)) throw new TypeError(`Unknown fault injection: ${fault}`);
  const { projectId, schematicUuid, pcbUuid, boardName } = target;
  const identity = { projectId, schematicUuid, pcbUuid, boardName };

  return async function executeRequirements(requirements, context = {}) {
    if (!context.designPlan || typeof context.designPlan !== 'object') {
      return { status: 'failed', wroteToEda: false, writeAttempted: false, reason: 'Agent must provide a validated revision plan before the EDA executor can start.' };
    }
    const plan = validateRevisionPlan(context.designPlan, requirements);
    if (plan.status !== 'ready') {
      return { status: 'failed', wroteToEda: false, writeAttempted: false, reason: 'Revision plan must be the validated baseline plus additions.', errors: plan.errors };
    }
    const baselineIr = buildCaseAIr(requirements);
    const expectedBaseline = compileExpectedNetlist(baselineIr);
    const expectedTarget = compileExpectedNetlist(context.designPlan);
    const describe = (ir, artifact) => ({
      schema: ir.schema, version: ir.version, designId: ir.designId, templateId: ir.templateId,
      sha256: sha256(stableStringify(ir)), componentCount: ir.components.length, artifact,
    });

    const run = createEdaRun({
      contracts: CASE_C_ACTION_CONTRACTS,
      actions: createEdaActions({ sessionId, executable, invoke, contracts: CASE_C_ACTION_CONTRACTS }),
      outputRoot,
      now,
      start: runId => ({
        schemaVersion: 1,
        runId,
        startedAt: now().toISOString(),
        source: { cli: 'lceda-pro', sessionId, templateId: baselineIr.templateId },
        model: context.model ?? null,
        requestText: context.requestText ?? null,
        revision: { operations: context.revision?.operations ?? null, faultInjection: fault ? PLACEMENT_FAULTS[fault] : null },
        requirements,
        scope: {
          baselineVerified: false,
          schematicDeltaVerified: false,
          pcbDeltaApplied: false,
          routingCompleted: false,
          pcbVerified: false,
          manufacturingExports: false,
          productionReady: false,
        },
        stages: [],
        actions: [],
        writeAttempted: false,
        wroteToEda: false,
      }),
    });
    const { runId, runDirectory, record, persistRecord, actionContext, write, runAction } = run;
    const outcome = () => ({
      status: record.status,
      wroteToEda: write.occurred,
      writeAttempted: write.attempted,
      runId,
      runDirectory,
      project: record.project ?? null,
      revision: { diff: plan.diff, netlistDiff: record.netlistDiff ?? null },
      pcb: record.pcb ?? null,
      manufacturing: record.manufacturing ?? null,
      scope: record.scope,
    });
    let activeStage = 'preflight';
    try {
      runPreflight(run, sessionId);
      record.design = { baseline: describe(baselineIr, 'baseline-ir.json'), target: describe(context.designPlan, 'design-ir.json'), diff: plan.diff };
      record.stages.push({ id: 'revision_plan', status: 'completed', finishedAt: now().toISOString(), artifacts: ['baseline-ir.json', 'design-ir.json'] });
      persistRecord();
      fs.writeFileSync(path.join(runDirectory, 'baseline-ir.json'), `${JSON.stringify(baselineIr, null, 2)}\r\n`, 'utf8');
      fs.writeFileSync(path.join(runDirectory, 'design-ir.json'), `${JSON.stringify(context.designPlan, null, 2)}\r\n`, 'utf8');

      activeStage = 'baseline_readback';
      const before = runAction('readback', identity, activeStage);
      record.project = { uuid: projectId, schematicUuid, schematicName: before.schematic.name, pcbUuid, boardName };
      record.baseline = {
        pinConnections: checkNetlist(before.schematic.components, expectedBaseline),
        schematicDrcCount: before.schematic.drcCount,
        pcb: { componentCount: before.pcb.componentCount, trackCount: before.pcb.trackCount, viaCount: before.pcb.viaCount, drc: drcSummary(before.pcb.drc) },
      };
      if (record.baseline.pinConnections.failed || record.baseline.pinConnections.unexpectedComponents.length) {
        throw new Error(`Target project is not the verified single-LED Case A baseline (${record.baseline.pinConnections.failed} pin mismatches, unexpected: ${record.baseline.pinConnections.unexpectedComponents.join(', ') || 'none'}); no EDA write was attempted.`);
      }
      if (before.schematic.drcCount !== 0 || before.pcb.drc.state !== 'passed' || before.pcb.drc.totalCount !== 0) {
        throw new Error('Target project must have clean schematic and PCB DRC before a revision; no EDA write was attempted.');
      }
      actionContext.baselineVerified = true;
      record.scope.baselineVerified = true;
      persistRecord();

      activeStage = 'schematic_delta';
      const added = runAction('applySchematicDelta', { projectId, schematicUuid, expectedRefs: Object.keys(expectedBaseline) }, activeStage);
      record.schematic = {
        pinConnections: checkNetlist(added.afterSnapshot.components, expectedTarget),
        drcCount: added.drc.count,
        netlistDiff: compareNetlists(added.beforeSnapshot, added.afterSnapshot, plan.diff.addedComponents, plan.diff.affectedNets),
      };
      if (record.schematic.pinConnections.failed || record.schematic.pinConnections.unexpectedComponents.length) {
        throw new Error(`Schematic readback differs from the target design IR: ${record.schematic.pinConnections.failed} pin mismatches.`);
      }
      if (added.drc.count !== 0 || record.schematic.netlistDiff.status !== 'within_scope') {
        throw new Error(`Schematic revision left its allow-list or raised DRC violations: diff=${record.schematic.netlistDiff.status}, drc=${added.drc.count}.`);
      }
      actionContext.schematicDeltaVerified = true;
      record.scope.schematicDeltaVerified = true;
      persistRecord();

      activeStage = 'pcb_delta';
      const delta = runAction('applyPcbDelta', identity, activeStage);
      record.pcb = { deltaDrc: drcSummary(delta.drc) };
      for (const [ref, placement] of Object.entries(SECOND_LED_PCB_PLACEMENT)) {
        if (delta.after?.[ref]?.x !== placement.x || delta.after[ref].y !== placement.y || delta.after[ref].rotation !== placement.rotation) {
          throw new Error(`PCB placement of ${ref} differs from the verified second-branch placement.`);
        }
      }
      actionContext.pcbDeltaApplied = true;
      record.scope.pcbDeltaApplied = true;
      if (fault) runAction('placePcbComponents', { ...identity, placements: PLACEMENT_FAULTS[fault].placements }, 'fault_injection');
      persistRecord();

      activeStage = 'pre_route_drc';
      let preRoute = runAction('verifyPreRouteDrc', identity, activeStage);
      let gate = evaluatePreRouteDrc(preRoute);
      record.pcb.recovery = { attempted: false };
      if (!gate.ok && gate.recoverable) {
        // Bounded recovery: one attempt that only restores the new branch to its verified placement.
        record.pcb.recovery = { attempted: true, initialGate: gate, initialDrc: preRoute.drc };
        runAction('placePcbComponents', { ...identity, placements: SECOND_LED_PCB_PLACEMENT }, 'placement_recovery');
        preRoute = runAction('verifyPreRouteDrc', identity, 'pre_route_drc_after_recovery');
        gate = evaluatePreRouteDrc(preRoute);
      }
      record.pcb.preRouteGate = gate;
      record.pcb.preRouteDrc = preRoute.drc;
      if (!gate.ok) {
        throw new Error(`Pre-route DRC gate rejected the revision; routing was not started: ${JSON.stringify(gate)}`);
      }
      actionContext.preRouteDrcAccepted = true;
      persistRecord();

      activeStage = 'route';
      const routing = runAction('routeAffectedNets', { projectId, pcbUuid, boardName }, activeStage);
      record.pcb.routing = {
        jobId: routing.jobId ?? null,
        terminalState: routing.terminalState,
        elapsedMs: routing.elapsedMs ?? null,
        routingCompleted: routing.routingCompleted,
        trackCount: routing.afterTrackCount ?? null,
        viaCount: routing.afterViaCount ?? null,
        requestedNets: routing.requestedNets ?? [],
        protectedPlacementsPreserved: routing.protectedRefsPreserved ?? false,
        beforeDrc: drcSummary(routing.beforeDrc),
        afterDrc: routing.afterDrc ? { state: routing.afterDrc.state, totalCount: routing.afterDrc.totalCount } : null,
        saved: routing.saved ?? false,
      };
      record.scope.routingCompleted = routing.routingCompleted === true;
      record.scope.pcbVerified = routing.pcbVerified === true;
      persistRecord();
      if (!record.scope.pcbVerified) {
        record.status = 'verification_failed';
        record.finishedAt = now().toISOString();
        persistRecord();
        return outcome();
      }
      actionContext.pcbRouted = true;

      activeStage = 'final_readback';
      const current = runAction('readback', identity, activeStage);
      record.netlistDiff = compareNetlists(before.schematic, current.schematic, plan.diff.addedComponents, plan.diff.affectedNets);
      const finalPinCheck = checkNetlist(current.schematic.components, expectedTarget);
      record.final = {
        pinConnections: finalPinCheck,
        schematicDrcCount: current.schematic.drcCount,
        pcb: { componentCount: current.pcb.componentCount, trackCount: current.pcb.trackCount, viaCount: current.pcb.viaCount, drc: drcSummary(current.pcb.drc) },
        protectedPlacementsPreserved: Object.keys(expectedBaseline).every(ref => samePlacement(before.pcb.positions[ref], current.pcb.positions[ref])),
      };
      if (finalPinCheck.failed || finalPinCheck.unexpectedComponents.length) record.scope.schematicDeltaVerified = false;
      const verified = record.scope.schematicDeltaVerified && record.netlistDiff.status === 'within_scope' &&
        record.final.protectedPlacementsPreserved && current.schematic.drcCount === 0 &&
        current.pcb.drc.state === 'passed' && current.pcb.drc.totalCount === 0;
      persistRecord();
      if (!verified) {
        record.status = 'verification_failed';
        record.finishedAt = now().toISOString();
        persistRecord();
        return outcome();
      }

      activeStage = 'manufacturing_export';
      const exported = runAction('exportManufacturing', { projectId, pcbUuid, boardName }, activeStage);
      record.manufacturing = saveManufacturingExports(run, exported);
      record.scope.manufacturingExports = true;
      record.status = 'manufacturing_exported';
      record.finishedAt = now().toISOString();
      persistRecord();
      return outcome();
    } catch (error) {
      record.status = write.attempted ? 'failed_partial_write' : 'failed';
      record.error = error.message;
      record.errorDetails = summarizeError(error);
      record.finishedAt = now().toISOString();
      if (record.stages.at(-1)?.id !== activeStage || record.stages.at(-1)?.status === 'completed') {
        record.stages.push({ id: activeStage, status: 'failed', finishedAt: now().toISOString(), error: error.message });
      }
      persistRecord();
      return { ...outcome(), failedStage: activeStage, error: error.message, errorDetails: record.errorDetails };
    }
  };
}

module.exports = { checkNetlist, createCaseCExecutor };
