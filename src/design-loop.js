'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { checkRequirements } = require('./requirements');
const { executionFeedback } = require('./eda-feedback');
const { inPlaceTarget } = require('./revision');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_SCRATCH_FILE = path.join(REPO_ROOT, 'out', 'agent-runs', 'scratch-project.json');

const readScratchProject = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const writeScratchProject = (file, project) => fs.writeFileSync(file, JSON.stringify(project, null, 2));
const forgetScratchProject = file => fs.rmSync(file, { force: true });

const attemptSummary = result => ({
  status: result.status,
  fault: result.fault ?? null,
  failedStage: result.failedStage ?? null,
  runId: result.runId ?? null,
  runDirectory: result.runDirectory ?? null,
  project: result.project ? { uuid: result.project.uuid, friendlyName: result.project.friendlyName } : null,
  cleanup: result.cleanup ?? null,
  rollback: result.rollback ? { status: result.rollback.status, error: result.rollback.error ?? null } : null,
  scopeCheck: result.scopeCheck && !result.scopeCheck.ok ? result.scopeCheck.errors : null,
  error: result.error ?? null,
});

/** What the user is told about the design the model made; the model's raw output stays in the run record. */
const designSummary = design => design ? {
  summary: design.summary, rails: design.rails, bindings: design.bindings, passives: design.passives, headers: design.headers ?? [], catalogUsed: design.catalogUsed, unaudited: design.unaudited ?? [], history: design.history,
  changePlan: design.changePlan ?? null, declaredChanges: design.declaredChanges ?? null,
  learned: design.learned ?? [],
} : null;

/**
 * The design loop around the EDA: run the model's design, read it back, and when the EDA or the readback
 * rejects it, tell the model what went wrong and run its next design. Every attempt of one run writes into
 * the same scratch project, which a failed attempt hands back empty; a run that gives up asks the client to
 * delete it, or remembers it for the next run when the client cannot.
 *
 * A revision (`context.revision`) has no scratch project: it is written into the delivered board itself, and
 * the netlist read before the first attempt is the baseline for every later one.
 */
function createDesignLoop({ designer, executor, maxEdaAttempts = 3, scratchProjectFile = DEFAULT_SCRATCH_FILE } = {}) {
  if (typeof designer !== 'function' || typeof executor !== 'function') throw new TypeError('createDesignLoop needs a designer and an executor.');
  if (!Number.isInteger(maxEdaAttempts) || maxEdaAttempts < 1) throw new TypeError('maxEdaAttempts must be a positive integer.');

  return async function executeWithFeedback(requirements, context = {}) {
    const revision = context.revision ?? null;
    // The remembered scratch project belongs to this run now, whatever happens to it.
    let scratchProjectUuid = revision ? null : readScratchProject(scratchProjectFile)?.projectUuid ?? null;
    if (!revision) forgetScratchProject(scratchProjectFile);
    const designContext = { requestText: context.requestText, dialogue: context.dialogue ?? [], revision };
    let designPlan = context.designPlan;
    let design = context.design ?? null;
    if (revision && !design?.changePlan) throw new TypeError('A revision needs a design that carries a change plan.');
    const inPlace = revision ? inPlaceTarget(revision.design, design.changePlan) : null;
    const attempts = [];
    // Failures of the tooling before anything was written are not the design's and do not use up its attempts.
    let toolRetries = 0;
    let result;

    for (let attempt = 1; ; attempt += 1) {
      const finalAttempt = attempt - toolRetries >= maxEdaAttempts;
      // A revision may change exactly what the current design's change plan names.
      const target = inPlace ? { ...inPlace, allowedRefs: design.changePlan.touchedRefs, allowedNets: design.changePlan.touchedNets } : null;
      result = await executor(requirements, { ...context, designPlan, attempt, finalAttempt, ...(scratchProjectUuid ? { reuseProjectUuid: scratchProjectUuid } : {}), ...(target ? { inPlace: target } : {}) });
      // The netlist read before anything was touched belongs to the whole revision, not to one attempt.
      if (inPlace && result.baseline) inPlace.baselineNetlist = result.baseline;
      let feedback = executionFeedback(result);
      // The user's requirements are checked against the netlist the EDA read back, not against the design.
      if (result.netlist && design) {
        result.requirementChecks = checkRequirements(requirements, { netlist: result.netlist, devices: design.devices, bindings: design.bindings, rails: design.rails });
        if (result.status === 'manufacturing_exported' && !result.requirementChecks.ok) result = { ...result, status: 'verification_failed', fault: 'design', failedStage: 'verify' };
      }
      if (result.status === 'manufacturing_exported') return { ...result, attempts: [...attempts, attemptSummary(result)], design: designSummary(design), designPlan };
      attempts.push(attemptSummary(result));

      for (const check of result.requirementChecks?.checks ?? []) {
        if (!check.ok) (feedback ??= { stage: 'schematic', errors: [] }).errors.push(`需求“${check.text}”在 EDA 回读的网表里没有满足：${check.evidence}。`);
      }
      // A scratch project that came back empty is the next attempt's, or the next run's when this run gives up.
      scratchProjectUuid = !revision && result.cleanup?.emptied && !result.cleanup.deleted ? result.project?.uuid ?? null : null;
      const giveUp = extra => {
        if (scratchProjectUuid) writeScratchProject(scratchProjectFile, { projectUuid: scratchProjectUuid, friendlyName: result.project?.friendlyName ?? null });
        return { ...result, attempts, feedback, design: designSummary(design), designPlan, ...extra };
      };
      if (!feedback) {
        // A failure of the tooling before anything was written is neither the design's nor the model's to mend, and it
        // can pass by itself: on 2026-12-11 the editor threw from inside project creation, one run in about sixty, and
        // the run was lost. The same design is tried again, in a project of its own, and this does not use up the
        // design's attempts: a real run of an LM2596 board met it on its last one.
        if (toolRetries < 2 && result.fault === 'agent' && !result.wroteToEda) { toolRetries += 1; continue; }
        return giveUp();
      }
      if (finalAttempt) return giveUp();

      const revised = await designer(requirements, { ...designContext, feedback, previous: design });
      // A question raised this late goes to the user like any other; the next run reuses the emptied project.
      if (revised.status === 'needs_clarification') return giveUp({ status: 'needs_clarification', missing: revised.missing ?? [], questions: revised.questions ?? [] });
      if (revised.status !== 'planned') {
        return giveUp({ redesign: { status: revised.status, stage: revised.stage ?? null, errors: revised.errors ?? [], questions: revised.questions, changePlan: revised.changePlan ?? null } });
      }
      designPlan = revised.designPlan;
      design = revised.design;
    }
  };
}

module.exports = { createDesignLoop };
