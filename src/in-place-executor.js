'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ACTION_CONTRACTS, createEdaActions } = require('./eda-actions');
const { validateDesignIr, compilePlacementPlan, compileExpectedNetlist, routableNets } = require('./design-ir');
const { placementIssues } = require('./placement-check');
const { DESIGN_FAULT_STAGES, SHEET_DRAWING_RULES, createEdaRun, reopenVerdict, runPreflight, saveManufacturingExports, stableStringify, sha256, summarizeError } = require('./eda-run');
const { checkScope } = require('./revision');

const REPO_ROOT = path.resolve(__dirname, '..');
const emptyScope = () => ({ schematicVerified: false, pcbReset: false, boardOutlineCreated: false, routingCompleted: false, pcbVerified: false, keepoutClean: false, manufacturingExports: false, productionReady: false });

/**
 * Brings a delivered board to a new design, in the project it lives in. The schematic is read first: the
 * components that are already right are left untouched, the others are replaced. The netlist read back then
 * may differ from the one read before only on the components and nets of the change plan. After that the PCB
 * is cleared of its copper, outline and keepouts and built again, and the board is routed and exported like a
 * new one. A run that gives up after touching the board puts the previous design back the same way.
 */
function createInPlaceExecutor({
  sessionId,
  executable = process.env.LCEDA_PRO_BIN || 'lceda-pro',
  outputRoot = path.join(REPO_ROOT, 'out', 'agent-runs'),
  invoke = spawnSync,
  now = () => new Date(),
} = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new TypeError('sessionId is required; select an alive lceda-pro session explicitly.');
  }

  return async function executeInPlace(requirements, context = {}) {
    const designIr = context.designPlan;
    const target = context.inPlace;
    const irValidation = validateDesignIr(designIr);
    const identified = target && [target.projectUuid, target.schematicUuid, target.schematicName, target.pageName, target.pcbUuid, target.boardName].every(value => typeof value === 'string' && value);
    if (irValidation.status !== 'ready' || !designIr?.pcb || !identified || validateDesignIr(target.previousDesignPlan).status !== 'ready' || !Array.isArray(target.allowedRefs) || !Array.isArray(target.allowedNets)) {
      return { status: 'failed', wroteToEda: false, writeAttempted: false, fault: 'agent', reason: 'A revision needs a valid design IR, the identity and previous design of the delivered board, and the change plan.', errors: irValidation.errors ?? [] };
    }
    // The last attempt of a run restores the previous design when it fails; earlier attempts leave that to the next one.
    const finalAttempt = context.finalAttempt !== false;
    const pcbIdentity = { projectId: target.projectUuid, schematicUuid: target.schematicUuid, pcbUuid: target.pcbUuid, boardName: target.boardName };
    const previousNetlist = compileExpectedNetlist(target.previousDesignPlan);

    const run = createEdaRun({
      contracts: ACTION_CONTRACTS,
      actions: createEdaActions({ sessionId, executable, invoke }),
      outputRoot,
      now,
      start: runId => ({
        schemaVersion: 1,
        runId,
        startedAt: now().toISOString(),
        source: { cli: 'lceda-pro', sessionId: '[redacted]', kind: 'revision', templateId: designIr.templateId },
        model: context.model ?? null,
        requestText: context.requestText ?? null,
        requirements,
        project: {
          uuid: target.projectUuid,
          friendlyName: target.friendlyName ?? null,
          schematicUuid: target.schematicUuid,
          schematicName: target.schematicName,
          pageName: target.pageName,
          pcbUuid: target.pcbUuid,
          boardName: target.boardName,
        },
        allowedChanges: { refs: target.allowedRefs, nets: target.allowedNets },
        scope: emptyScope(),
        stages: [],
        actions: [],
        writeAttempted: false,
        wroteToEda: false,
      }),
    });
    const { runId, runDirectory, record, persistRecord, actionContext, write, runAction } = run;

    const result = extra => ({ status: record.status, wroteToEda: write.occurred, writeAttempted: write.attempted, runId, runDirectory, project: record.project, verification: record.verification ?? null, netlist: record.verification?.netlist ?? null, pcb: record.pcb ?? null, manufacturing: record.manufacturing ?? null, reopenCheck: record.reopenCheck ?? null, scope: { ...record.scope }, scopeCheck: record.scopeCheck ?? null, ...extra });
    // Everything the design loop needs to tell the model what went wrong, in the shape of the failure it was.
    const fault = (stage, extra = {}) => ({ fault: DESIGN_FAULT_STAGES.has(stage) ? 'design' : 'agent', failedStage: stage, ...extra });

    /** One pass over the board towards `ir`. `restoring` marks the pass that puts the previous design back. */
    const pass = async (ir, { restoring = false } = {}) => {
      const stage = restoring ? name => `rollback_${name}` : name => name;
      // The first pass that gets through expects the delivered design and keeps the netlist it reads as the baseline.
      const first = !restoring && !target.baselineNetlist;
      const expectBefore = first ? previousNetlist : null;
      let activeStage = 'placement_precheck';
      try {
        // Read-only: compare the design's placement with the real library footprints before the board is touched.
        const footprints = runAction('readLibraryFootprints', { partNumbers: [...new Set(ir.components.map(component => component.supplierPart))] }, stage('placement_precheck'));
        record.placementPrecheck = placementIssues(ir, footprints.devices);
        if (record.placementPrecheck.length) {
          record.status = 'failed';
          return result(fault(activeStage, { placementPrecheck: record.placementPrecheck, reason: 'PCB placement is too tight for the library footprints; the board was not touched.' }));
        }

        activeStage = 'compile_design';
        const placementPlan = compilePlacementPlan(ir);
        const expectedNetlist = compileExpectedNetlist(ir);
        const expectedRefs = Object.keys(expectedNetlist).sort();
        const netsToRoute = ir.pcb.routeNets;
        actionContext.validatedDesignIr = true;
        record.design = { designId: ir.designId, templateId: ir.templateId, sha256: sha256(stableStringify(ir)), componentCount: ir.components.length, expectedConnectionCount: Object.values(expectedNetlist).reduce((sum, pins) => sum + Object.keys(pins).length, 0) };
        if (!restoring) {
          fs.writeFileSync(path.join(runDirectory, 'design-ir.json'), `${JSON.stringify(ir, null, 2)}\r\n`, 'utf8');
          record.design.artifact = 'design-ir.json';
        }
        persistRecord();

        activeStage = 'schematic_revise';
        const populated = runAction('populateSchematic', { projectId: target.projectUuid, schematicUuid: target.schematicUuid, schematicName: target.schematicName, pageName: target.pageName, design: placementPlan, converge: { expectBefore } }, stage('schematic_revise'));
        if (populated.projectId !== target.projectUuid) throw new Error('the schematic was not revised in the delivered project.');
        record.componentDesignators = [...Object.keys(populated.placed ?? {}), ...(populated.revision?.kept ?? [])].sort();
        if (expectBefore) {
          record.baseline = populated.revision.before;
          // The project the window was on before the revision: the board is reopened through it once it is delivered.
          record.previousProjectUuid = populated.revision.previousProjectUuid ?? null;
        }
        record[restoring ? 'restoring' : 'revision'] = { kept: populated.revision.kept, removed: populated.revision.removed };
        actionContext.schematicPopulated = true;
        persistRecord();

        activeStage = 'verify';
        const verification = runAction('verifySchematic', { projectId: target.projectUuid, schematicUuid: target.schematicUuid, expectedNetlist }, stage('verify'));
        if (verification.projectId !== target.projectUuid || verification.schematicUuid !== target.schematicUuid) throw new Error('verification returned a different project or schematic identity.');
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
          failures: checks?.failed ? verification.failures : undefined,
          netlist: verification.netlist ?? null,
          schematicDrcCount: drc?.count ?? null,
          schematicDrcViolations: drc?.count ? drc.violations : undefined,
          saved: verification.saved ?? false,
          persisted: verification.persisted ?? null,
        };
        persistRecord();
        if (!verified) {
          record.status = 'verification_failed';
          // The failure is the design's, unless every pin read back as designed and the DRC only flagged how the
          // Agent itself drew the sheet.
          const sheetDrawingOnly = checks?.failed === 0 && verification.componentSetCheck?.ok === true && (drc?.violations ?? []).every(violation => SHEET_DRAWING_RULES.has(violation.rule));
          return result(fault(activeStage, { fault: sheetDrawingOnly ? 'agent' : 'design' }));
        }
        actionContext.schematicVerified = true;

        if (!restoring) {
          // The board may have changed only where the change plan says it may.
          record.scopeCheck = checkScope(target.baselineNetlist ?? record.baseline, verification.netlist, target.allowedRefs, target.allowedNets);
          persistRecord();
          if (!record.scopeCheck.ok) {
            record.status = 'verification_failed';
            return result({ fault: 'agent', failedStage: 'verify', scopeCheck: record.scopeCheck, reason: 'The schematic read back differently outside the change plan.' });
          }
        }

        activeStage = 'pcb_reset';
        const reset = runAction('resetPcb', pcbIdentity, stage('pcb_reset'));
        record.pcb = { boardName: target.boardName, pcbUuid: target.pcbUuid, createdBoard: false, createdPcb: false, reset: reset.removed };
        record.scope.pcbReset = true;
        actionContext.pcbImported = true;
        persistRecord();

        activeStage = 'pcb_import';
        const pcbImport = runAction('createPcbFromSchematic', { projectId: target.projectUuid, schematicUuid: target.schematicUuid, expectedRefs }, stage('pcb_import'));
        if (pcbImport.boardName !== target.boardName || pcbImport.pcbUuid !== target.pcbUuid) throw new Error('the PCB of the delivered project is no longer associated with its board.');
        record.pcb = { ...record.pcb, imported: pcbImport.imported, componentCount: pcbImport.componentCount, componentRefs: pcbImport.componentRefs, padSummary: pcbImport.padSummary, importDrc: { state: pcbImport.importDrc?.state ?? null, totalCount: pcbImport.importDrc?.totalCount ?? null, groups: pcbImport.importDrc?.groups ?? null } };
        persistRecord();

        activeStage = 'pcb_placement';
        const placement = runAction('placePcbComponents', { ...pcbIdentity, placements: ir.pcb.placements, expectedRefs }, stage('pcb_placement'));
        record.pcb.placement = { units: ir.pcb.units, placements: placement.placements, saved: placement.saved, drcBeforeRouting: { state: placement.drc?.state ?? null, totalCount: placement.drc?.totalCount ?? null, groups: placement.drc?.groups ?? null } };
        actionContext.pcbPlaced = true;
        persistRecord();

        activeStage = 'pcb_outline';
        const outline = runAction('createPcbOutline', { ...pcbIdentity, bounds: ir.pcb.outline, expectedComponentCount: ir.components.length, keepouts: ir.pcb.keepouts ?? [], ...(ir.pcb.antenna ? { antenna: ir.pcb.antenna } : {}) }, stage('pcb_outline'));
        record.pcb.outline = { layerId: outline.outline.layerId, layerName: outline.outline.layerName, bounds: outline.outline.bounds, units: outline.outline.units, keepouts: outline.keepouts, keepoutRegions: outline.keepoutRegions, antennaCheck: outline.antennaCheck ?? null, saved: outline.saved, limitations: outline.limitations };
        record.scope.boardOutlineCreated = true;
        actionContext.pcbOutlineCreated = true;
        persistRecord();

        activeStage = 'pcb_route';
        const routing = runAction('routePcb', { ...pcbIdentity, nets: netsToRoute, expectedConnectionGroups: routableNets(ir).length, keepouts: ir.pcb.keepouts ?? [] }, stage('pcb_route'));
        record.pcb.routing = {
          jobId: routing.jobId ?? null,
          terminalState: routing.terminalState,
          elapsedMs: routing.elapsedMs ?? null,
          routingCompleted: routing.routingCompleted,
          trackCount: routing.trackCount ?? null,
          viaCount: routing.viaCount ?? null,
          requestedNets: routing.requestedNets ?? [],
          preDrc: { state: routing.preDrc?.state ?? null, totalCount: routing.preDrc?.totalCount ?? null, groups: routing.preDrc?.groups ?? null },
          postDrc: routing.postDrc ? { state: routing.postDrc.state, totalCount: routing.postDrc.totalCount, groups: routing.postDrc.groups ?? null, violations: routing.postDrc.violations ?? null } : null,
          saved: routing.saved ?? false,
        };
        record.pcb.copperNets = Object.fromEntries([...(routing.tracks ?? []), ...(routing.vias ?? [])].map(item => [item.id, item.net]));
        record.pcb.keepoutViolations = routing.keepoutViolations ?? [];
        record.scope.keepoutClean = routing.keepoutViolations?.length === 0;
        record.scope.routingCompleted = routing.routingCompleted === true;
        record.scope.pcbVerified = routing.pcbVerified === true;
        actionContext.pcbRouted = record.scope.pcbVerified;
        persistRecord();
        if (!record.scope.pcbVerified) {
          record.status = 'verification_failed';
          return result(fault(activeStage));
        }
        // The restoring pass ends with the previous design routed and verified; its files were exported before.
        if (restoring) {
          record.status = 'pcb_verified';
          return result({});
        }

        activeStage = 'manufacturing_export';
        const exported = runAction('exportManufacturing', pcbIdentity, stage('manufacturing_export'));
        record.manufacturing = saveManufacturingExports(run, exported);
        record.scope.manufacturingExports = true;

        // Delivered only if the revised board still reads back as designed after its project was left and opened again.
        activeStage = 'reopen_check';
        record.reopenCheck = reopenVerdict(runAction('reopenReadback', {
          projectId: target.projectUuid,
          schematicUuid: target.schematicUuid,
          expectedNetlist,
          pcbUuid: target.pcbUuid,
          viaProjectUuid: record.previousProjectUuid && record.previousProjectUuid !== target.projectUuid ? record.previousProjectUuid : null,
        }, stage('reopen_check')));
        record.scope.reopenReadback = record.reopenCheck.ok;
        record.status = record.reopenCheck.performed && !record.reopenCheck.ok ? 'verification_failed' : 'manufacturing_exported';
        return record.reopenCheck.performed && !record.reopenCheck.ok
          ? result(fault(activeStage, { fault: 'agent', reason: 'The saved project does not read back as designed after it was reopened.' }))
          : result({});
      } catch (error) {
        record.status = write.attempted ? 'failed_partial_write' : 'failed';
        record.error = error.message;
        record.errorDetails = summarizeError(error);
        if (record.stages.at(-1)?.id !== stage(activeStage) || record.stages.at(-1)?.status === 'completed') {
          record.stages.push({ id: stage(activeStage), status: 'failed', finishedAt: now().toISOString(), error: error.message });
        }
        persistRecord();
        return result(fault(activeStage, { error: error.message, errorDetails: record.errorDetails }));
      }
    };

    try {
      runPreflight(run, sessionId);
    } catch (error) {
      record.status = 'failed';
      record.error = error.message;
      record.finishedAt = now().toISOString();
      persistRecord();
      return { ...result({ fault: 'agent', failedStage: 'preflight', error: error.message }) };
    }
    const outcome = await pass(designIr);
    // Giving up after the board was touched puts the previous design back, the same way. The evidence of the
    // failed revision stays in the record next to the evidence of the restoring pass.
    if (outcome.status !== 'manufacturing_exported' && write.attempted && (finalAttempt || outcome.fault !== 'design')) {
      record.revisionEvidence = { verification: record.verification, pcb: record.pcb, scopeCheck: record.scopeCheck ?? null, scope: { ...record.scope }, reopenCheck: record.reopenCheck ?? null, error: record.error ?? null };
      record.verification = null;
      record.pcb = null;
      record.manufacturing = null;
      record.reopenCheck = null;
      record.error = null;
      record.scopeCheck = null;
      record.scope = emptyScope();
      const restored = await pass(target.previousDesignPlan, { restoring: true });
      record.status = outcome.status;
      record.rollback = { attempted: true, status: restored.status, failedStage: restored.failedStage ?? null, error: restored.error ?? null };
    }
    record.finishedAt = now().toISOString();
    persistRecord();
    return { ...outcome, baseline: record.baseline ?? target.baselineNetlist, inPlace: target, ...(record.rollback ? { rollback: record.rollback } : {}) };
  };
}

module.exports = { createInPlaceExecutor };
