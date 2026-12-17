'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ACTION_CONTRACTS, createEdaActions } = require('./eda-actions');
const { validateDesignIr, compilePlacementPlan, compileExpectedNetlist, routableNets } = require('./design-ir');
const { placementIssues } = require('./placement-check');
const { DESIGN_FAULT_STAGES, SHEET_DRAWING_RULES, createEdaRun, reopenVerdict, runPreflight, saveManufacturingExports, stableStringify, sha256, summarizeError } = require('./eda-run');

const REPO_ROOT = path.resolve(__dirname, '..');

/**
 * Turns one validated design IR into a real EDA project: scratch schematic, pin-by-pin readback,
 * PCB import, design-driven placement and outline, autorouting with a fresh DRC gate, and exports.
 * Everything the PCB stage needs (placements, bounds, nets) comes from the IR; nothing is hardcoded per case.
 * A failed execution hands its scratch project back: emptied of the documents it created, and deleted when
 * the client is able to delete projects.
 */
function createDesignExecutor({
  sessionId,
  executable = process.env.LCEDA_PRO_BIN || 'lceda-pro',
  outputRoot = path.join(REPO_ROOT, 'out', 'agent-runs'),
  invoke = spawnSync,
  now = () => new Date(),
  pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
} = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new TypeError('sessionId is required; select an alive lceda-pro session explicitly.');
  }

  return async function executeRequirements(requirements, context = {}) {
    if (!context.designPlan || typeof context.designPlan !== 'object') {
      return { status: 'failed', wroteToEda: false, writeAttempted: false, fault: 'agent', reason: 'Agent must provide a validated designPlan before the EDA executor can start.' };
    }
    const designIr = context.designPlan;
    const irValidation = validateDesignIr(designIr);
    if (irValidation.status !== 'ready' || !designIr.pcb) {
      return { status: 'failed', wroteToEda: false, writeAttempted: false, fault: 'agent', reason: 'Design IR must validate and carry a pcb section before the EDA executor can start.', errors: irValidation.errors ?? [] };
    }
    const scratchLabel = context.scratchLabel ?? 'design';
    // The last attempt of a run also asks the client to delete the scratch project; earlier attempts keep it for the next one.
    const finalAttempt = context.finalAttempt !== false;

    const run = createEdaRun({
      contracts: ACTION_CONTRACTS,
      actions: createEdaActions({ sessionId, executable, invoke }),
      outputRoot,
      now,
      start: runId => ({
        schemaVersion: 1,
        runId,
        startedAt: now().toISOString(),
        // Session IDs never enter a run record: records are copied into the public evidence as they are.
        source: { cli: 'lceda-pro', sessionId: '[redacted]', templateId: designIr.templateId },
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
          keepoutClean: false,
          manufacturingExports: false,
          productionReady: false,
        },
        // Anything the caller verified before the run (passive selection, footprint check, open review items).
        evidence: context.evidence ?? null,
        stages: [],
        actions: [],
        writeAttempted: false,
        wroteToEda: false,
      }),
    });
    const { runId, runDirectory, record, persistRecord, actionContext, write, runAction } = run;

    // `netlist` is what the EDA read back, pin by pin; the user's requirements are checked against it.
    const result = extra => ({ status: record.status, wroteToEda: write.occurred, writeAttempted: write.attempted, runId, runDirectory, project: record.project ?? null, verification: record.verification ?? null, netlist: record.verification?.netlist ?? null, pcb: record.pcb ?? null, manufacturing: record.manufacturing ?? null, reopenCheck: record.reopenCheck ?? null, scope: record.scope, ...extra });
    // Everything the design loop needs to tell the model what went wrong, in the shape of the failure it was.
    const fault = (stage, extra = {}) => ({ fault: DESIGN_FAULT_STAGES.has(stage) ? 'design' : 'agent', failedStage: stage, ...extra });

    /** Give the scratch project back after a failed execution. A cleanup problem is recorded, never raised over the failure. */
    const cleanupScratchProject = () => {
      const project = record.project;
      const cleanup = { projectUuid: project.uuid, friendlyName: project.friendlyName, emptied: false, deleteAttempted: false, deleted: false };
      try {
        cleanup.emptied = runAction('wipeProjectDocuments', {
          projectId: project.uuid,
          schematicUuids: [project.schematicUuid],
          pcbUuids: record.pcb?.createdPcb ? [record.pcb.pcbUuid] : [],
          boardNames: record.pcb?.createdBoard ? [record.pcb.boardName] : [],
          // The window goes back to the project it was on before the run.
          ...(project.previousProjectUuid && project.previousProjectUuid !== project.uuid ? { thenOpenProjectUuid: project.previousProjectUuid } : {}),
        }, 'cleanup_wipe').empty === true;
      } catch (error) { cleanup.error = error.message; }
      if (finalAttempt) {
        try {
          cleanup.deleteAttempted = true;
          cleanup.deleted = runAction('deleteProject', { projectUuid: project.uuid }, 'cleanup_delete').deleted === true;
        } catch (error) { cleanup.deleteError = error.message; }
      }
      record.cleanup = cleanup;
      persistRecord();
      return cleanup;
    };

    let activeStage = 'preflight';
    const stages = async () => {
      try {
        runPreflight(run, sessionId);

        // Read-only: compare the design's placement with the real library footprints before any project exists.
        activeStage = 'placement_precheck';
        const footprints = runAction('readLibraryFootprints', { partNumbers: [...new Set(designIr.components.map(component => component.supplierPart))] }, activeStage);
        record.placementPrecheck = placementIssues(designIr, footprints.devices);
        persistRecord();
        if (record.placementPrecheck.length) {
          record.status = 'failed';
          record.finishedAt = now().toISOString();
          persistRecord();
          return result({ ...fault(activeStage, { placementPrecheck: record.placementPrecheck }), reason: 'PCB placement is too tight for the library footprints; nothing was written to the EDA.' });
        }

        activeStage = 'compile_design';
        const placementPlan = compilePlacementPlan(designIr);
        const expectedNetlist = compileExpectedNetlist(designIr);
        const expectedRefs = Object.keys(expectedNetlist).sort();
        const netsToRoute = designIr.pcb.routeNets;
        actionContext.validatedDesignIr = true;
        fs.writeFileSync(path.join(runDirectory, 'design-ir.json'), `${JSON.stringify(designIr, null, 2)}\r\n`, 'utf8');
        record.design = { schema: designIr.schema, version: designIr.version, designId: designIr.designId, templateId: designIr.templateId, sha256: sha256(stableStringify(designIr)), componentCount: designIr.components.length, expectedConnectionCount: Object.values(expectedNetlist).reduce((sum, pins) => sum + Object.keys(pins).length, 0), artifact: 'design-ir.json' };
        record.stages.push({ id: activeStage, status: 'completed', finishedAt: now().toISOString(), artifact: 'design-ir.json' });
        persistRecord();

        activeStage = 'bootstrap';
        const created = runAction('createScratchSchematic', { label: scratchLabel, ...(context.reuseProjectUuid ? { reuseProjectUuid: context.reuseProjectUuid } : {}) }, 'bootstrap');
        record.scope.schematicCreated = true;
        actionContext.schematicCreated = true;
        if (!created?.projectUuid || !created?.schematicUuid || !created?.schematicName || !created?.page?.name) {
          throw new Error('bootstrap returned incomplete project/schematic identity.');
        }
        record.project = {
          uuid: created.projectUuid,
          name: created.projectName ?? created.friendlyName ?? null,
          friendlyName: created.friendlyName ?? null,
          reused: created.reused,
          reuseSkipped: created.reuseSkipped ?? null,
          // The project the window was on before the run: a failed run goes back to it, a delivered board is
          // reopened through it to prove that it was saved.
          previousProjectUuid: created.previousProjectUuid ?? null,
          schematicUuid: created.schematicUuid,
          schematicName: created.schematicName,
          pageName: created.page.name,
          pageUuid: created.page.uuid ?? null,
        };
        persistRecord();

        activeStage = 'populate';
        const populated = runAction('populateSchematic', {
          projectId: created.projectUuid,
          schematicUuid: created.schematicUuid,
          schematicName: created.schematicName,
          pageName: created.page.name,
          design: placementPlan,
        }, 'populate');
        if (populated?.projectId !== created.projectUuid || populated?.persisted == null) {
          throw new Error('schematic population did not confirm project identity and persistence.');
        }
        record.componentDesignators = Object.keys(populated.placed ?? {});
        record.attributeStandardizations = populated.standardizations ?? [];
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
          record.finishedAt = now().toISOString();
          persistRecord();
          // The failure is the design's, unless every pin read back as designed and the DRC only flagged how the
          // Agent itself drew the sheet: another circuit would not change that.
          const sheetDrawingOnly = checks?.failed === 0 && verification.componentSetCheck?.ok === true &&
            (drc?.violations ?? []).every(violation => SHEET_DRAWING_RULES.has(violation.rule));
          return result(fault(activeStage, { fault: sheetDrawingOnly ? 'agent' : 'design' }));
        }
        actionContext.schematicVerified = true;

        activeStage = 'pcb_import';
        const pcbImport = runAction('createPcbFromSchematic', { projectId: created.projectUuid, schematicUuid: created.schematicUuid, expectedRefs }, 'pcb_import');
        record.pcb = {
          boardName: pcbImport.boardName,
          pcbUuid: pcbImport.pcbUuid,
          // What this run created is what a failed run may remove again.
          createdBoard: pcbImport.createdBoard === true,
          createdPcb: pcbImport.createdPcb === true,
          imported: pcbImport.imported,
          componentCount: pcbImport.componentCount,
          componentRefs: pcbImport.componentRefs,
          padSummary: pcbImport.padSummary,
          importDrc: { state: pcbImport.importDrc?.state ?? null, totalCount: pcbImport.importDrc?.totalCount ?? null, groups: pcbImport.importDrc?.groups ?? null },
        };
        record.scope.pcbCreated = true;
        actionContext.pcbImported = true;
        persistRecord();

        const pcbIdentity = { projectId: created.projectUuid, schematicUuid: created.schematicUuid, pcbUuid: pcbImport.pcbUuid, boardName: pcbImport.boardName };
        activeStage = 'pcb_placement';
        const placement = runAction('placePcbComponents', { ...pcbIdentity, placements: designIr.pcb.placements, expectedRefs }, 'pcb_placement');
        record.pcb.placement = { units: designIr.pcb.units, placements: placement.placements, saved: placement.saved, drcBeforeRouting: { state: placement.drc?.state ?? null, totalCount: placement.drc?.totalCount ?? null, groups: placement.drc?.groups ?? null } };
        actionContext.pcbPlaced = true;
        persistRecord();

        activeStage = 'pcb_outline';
        const outline = runAction('createPcbOutline', {
          ...pcbIdentity, bounds: designIr.pcb.outline, expectedComponentCount: designIr.components.length,
          keepouts: designIr.pcb.keepouts ?? [], ...(designIr.pcb.antenna ? { antenna: designIr.pcb.antenna } : {}),
        }, 'pcb_outline');
        record.pcb.outline = { layerId: outline.outline.layerId, layerName: outline.outline.layerName, bounds: outline.outline.bounds, units: outline.outline.units, keepouts: outline.keepouts, keepoutRegions: outline.keepoutRegions, antennaCheck: outline.antennaCheck ?? null, saved: outline.saved, limitations: outline.limitations };
        record.scope.boardOutlineCreated = true;
        actionContext.pcbOutlineCreated = true;
        persistRecord();

        activeStage = 'pcb_route';
        const routing = runAction('routePcb', { projectId: pcbIdentity.projectId, pcbUuid: pcbIdentity.pcbUuid, boardName: pcbIdentity.boardName, nets: netsToRoute, expectedConnectionGroups: routableNets(designIr).length, keepouts: designIr.pcb.keepouts ?? [] }, 'pcb_route');
        record.pcb.routing = {
          jobId: routing.jobId ?? null,
          terminalState: routing.terminalState,
          progress: routing.progress ?? null,
          elapsedMs: routing.elapsedMs ?? null,
          // Why the Agent stopped waiting, and how long the board looked like it would take at the rate it was going.
          gaveUp: routing.gaveUp ?? null,
          projectedMs: Number.isFinite(routing.projectedMs) ? routing.projectedMs : null,
          limitMs: routing.limitMs ?? null,
          routingCompleted: routing.routingCompleted,
          trackCount: routing.trackCount ?? null,
          viaCount: routing.viaCount ?? null,
          requestedNets: routing.requestedNets ?? [],
          preDrc: { state: routing.preDrc?.state ?? null, totalCount: routing.preDrc?.totalCount ?? null, groups: routing.preDrc?.groups ?? null },
          postDrc: routing.postDrc ? { state: routing.postDrc.state, totalCount: routing.postDrc.totalCount, groups: routing.postDrc.groups ?? null, violations: routing.postDrc.violations ?? null } : null,
          saved: routing.saved ?? false,
        };
        // Which net each track and via carries, so a DRC violation can be reported as "a GND track" and not as an id.
        record.pcb.copperNets = Object.fromEntries([...(routing.tracks ?? []), ...(routing.vias ?? [])].map(item => [item.id, item.net]));
        // Keepouts are verified on the routed copper; any track or via inside one fails the board.
        record.pcb.keepoutViolations = routing.keepoutViolations ?? [];
        record.scope.keepoutClean = routing.keepoutViolations?.length === 0;
        record.scope.routingCompleted = routing.routingCompleted === true;
        record.scope.pcbVerified = routing.pcbVerified === true;
        actionContext.pcbRouted = record.scope.pcbVerified;
        persistRecord();
        if (!record.scope.pcbVerified) {
          record.status = 'verification_failed';
          record.finishedAt = now().toISOString();
          persistRecord();
          return result(fault(activeStage));
        }

        activeStage = 'manufacturing_export';
        // The editor's export came back without a file once in about 150 runs (2026-12-14), after 23 minutes of
        // routing on a board whose DRC was clean. The board was sound, so the export is simply asked again, twice at
        // most, before the board is given up.
        const exportBoard = () => runAction('exportManufacturing', { projectId: pcbIdentity.projectId, pcbUuid: pcbIdentity.pcbUuid, boardName: pcbIdentity.boardName }, 'manufacturing_export');
        let exported;
        for (let attempt = 1; ; attempt += 1) {
          try { exported = await exportBoard(); break; }
          catch (error) {
            if (attempt >= 3 || !/returned no file/.test(error.message)) throw error;
            record.exportRetries = attempt;
            await pause(2500);
          }
        }
        record.manufacturing = saveManufacturingExports(run, exported);
        record.scope.manufacturingExports = true;
        persistRecord();

        // The board is only delivered when it still reads back as designed once its project has been left and
        // opened again: what a run writes is not necessarily what the project keeps.
        activeStage = 'reopen_check';
        record.reopenCheck = reopenVerdict(runAction('reopenReadback', {
          projectId: created.projectUuid,
          schematicUuid: created.schematicUuid,
          expectedNetlist,
          pcbUuid: pcbImport.pcbUuid,
          viaProjectUuid: record.project.previousProjectUuid && record.project.previousProjectUuid !== created.projectUuid ? record.project.previousProjectUuid : null,
        }, activeStage));
        record.scope.reopenReadback = record.reopenCheck.ok;
        // A board that could not be reloaded is delivered with that said; one that was reloaded and differs is not.
        record.status = record.reopenCheck.performed && !record.reopenCheck.ok ? 'verification_failed' : 'manufacturing_exported';
        record.finishedAt = now().toISOString();
        persistRecord();
        return record.reopenCheck.performed && !record.reopenCheck.ok
          ? result(fault(activeStage, { fault: 'agent', reason: 'The saved project does not read back as designed after it was reopened.' }))
          : result({});
      } catch (error) {
        record.status = write.attempted ? 'failed_partial_write' : 'failed';
        record.error = error.message;
        record.errorDetails = summarizeError(error);
        record.finishedAt = now().toISOString();
        if (record.stages.at(-1)?.id !== activeStage || record.stages.at(-1)?.status === 'completed') {
          record.stages.push({ id: activeStage, status: 'failed', finishedAt: now().toISOString(), error: error.message });
        }
        persistRecord();
        return result(fault(activeStage, { error: error.message, errorDetails: record.errorDetails }));
      }
    };

    const outcome = await stages();
    if (outcome.status === 'manufacturing_exported' || !record.project?.uuid) return outcome;
    return { ...outcome, cleanup: cleanupScratchProject() };
  };
}

module.exports = { createDesignExecutor };
