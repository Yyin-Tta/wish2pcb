'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { compileExpectedNetlist } = require('./design-ir');
const { compareNetlists } = require('./netlist-diff');

const byRef = (a, b) => a.localeCompare(b, undefined, { numeric: true });
const samePins = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([pin, net]) => String(b[pin] ?? '') === String(net ?? ''));

/** A netlist as { ref: { pin: net } } in the shape the allow-list comparison takes. */
function forComparison(netlist) {
  const components = {};
  const nets = {};
  for (const [ref, pins] of Object.entries(netlist ?? {})) {
    components[ref] = Object.fromEntries(Object.entries(pins).filter(([, net]) => net).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })));
    for (const [pin, net] of Object.entries(pins)) if (net) (nets[net] ??= []).push(`${ref}.${pin}`);
  }
  for (const pins of Object.values(nets)) pins.sort(byRef);
  return { components, nets };
}

/**
 * What differs between two versions of a board, as a list a person can check. Each version is
 * { netlist: { ref: { pin: net } }, parts: { ref: supplierPart } }: the netlist the design declares, with the
 * library part every component is. `placement` is filled in by the caller once the PCB layout is known.
 */
function diffDesigns(before, after) {
  const refs = [...new Set([...Object.keys(before.netlist), ...Object.keys(after.netlist)])].sort(byRef);
  const components = { added: [], removed: [], replaced: [], rewired: [], unchanged: [] };
  for (const ref of refs) {
    if (!before.netlist[ref]) components.added.push(ref);
    else if (!after.netlist[ref]) components.removed.push(ref);
    else if (before.parts[ref] !== after.parts[ref]) components.replaced.push(ref);
    else if (!samePins(before.netlist[ref], after.netlist[ref])) components.rewired.push(ref);
    else components.unchanged.push(ref);
  }
  const netsOf = netlist => new Set(Object.values(netlist).flatMap(pins => Object.values(pins).filter(Boolean)));
  const netsBefore = netsOf(before.netlist);
  const netsAfter = netsOf(after.netlist);
  const changedNets = compareNetlists(forComparison(before.netlist), forComparison(after.netlist), refs).changedNets;
  const nets = {
    added: [...netsAfter].filter(net => !netsBefore.has(net)).sort(byRef),
    removed: [...netsBefore].filter(net => !netsAfter.has(net)).sort(byRef),
    changed: changedNets.filter(net => netsBefore.has(net) && netsAfter.has(net)),
  };
  return {
    components,
    touchedRefs: [...components.added, ...components.removed, ...components.replaced, ...components.rewired].sort(byRef),
    nets,
    touchedNets: [...new Set([...nets.added, ...nets.removed, ...nets.changed])].sort(byRef),
    placement: null,
  };
}

/** Which PCB positions, outline or keepouts differ between two design IRs. */
function diffPlacement(beforeIr, afterIr) {
  const position = (ir, ref) => {
    const placement = ir.pcb?.placements?.[ref];
    return placement ? `${placement.x},${placement.y},${placement.rotation}` : null;
  };
  const moved = afterIr.components.map(component => component.ref).filter(ref => beforeIr.pcb?.placements?.[ref] && position(beforeIr, ref) !== position(afterIr, ref));
  const box = value => JSON.stringify(value ?? null);
  return {
    moved,
    outlineChanged: box(beforeIr.pcb?.outline) !== box(afterIr.pcb?.outline),
    keepoutsChanged: box(beforeIr.pcb?.keepouts) !== box(afterIr.pcb?.keepouts) || box(beforeIr.pcb?.antenna) !== box(afterIr.pcb?.antenna),
  };
}

/**
 * Whether a revision kept to what the model said it would change. `declared` is the model's own list
 * ({ refs, nets }); the plan is what it actually did. Anything it did not declare is a mistake it made.
 */
function scopeErrors(plan, declared) {
  const errors = [];
  const refs = new Set(declared?.refs ?? []);
  const nets = new Set(declared?.nets ?? []);
  const undeclaredRefs = plan.touchedRefs.filter(ref => !refs.has(ref));
  const undeclaredNets = plan.touchedNets.filter(net => !nets.has(net));
  if (undeclaredRefs.length) {
    errors.push(`这些器件相对上一版变了，却不在你声明的改动清单 changes.refs 里：${undeclaredRefs.join('、')}。改版只能改动与修改要求有关的器件：确实要改的请写进 changes.refs，其余的请恢复成上一版的样子。`);
  }
  if (undeclaredNets.length) {
    errors.push(`这些网络相对上一版变了，却不在 changes.nets 里：${undeclaredNets.join('、')}。确实要改的请写进 changes.nets，其余的请恢复成上一版的样子。`);
  }
  if (!undeclaredRefs.length && !undeclaredNets.length && !plan.touchedRefs.length && !plan.touchedNets.length && plan.placement && !plan.placement.moved.length && !plan.placement.outlineChanged) {
    errors.push('新设计和上一版完全一样，修改要求没有落实。');
  }
  return errors;
}

/**
 * After the revision was written and read back: the netlist may differ from the one read before only on the
 * components and nets of the change plan. Everything else has to be identical.
 */
function checkScope(before, after, allowedRefs, allowedNets) {
  const comparison = compareNetlists(forComparison(before), forComparison(after), allowedRefs, allowedNets);
  const errors = [];
  for (const item of comparison.changedComponents.filter(item => !item.allowed)) {
    errors.push(`器件 ${item.ref} 不在改动清单里，但回读的网表变了：改版前 ${JSON.stringify(item.before)}，改版后 ${JSON.stringify(item.after)}。`);
  }
  for (const net of comparison.disallowedNets) errors.push(`网络 ${net} 不在改动清单里，但回读的网表变了。`);
  return {
    ok: comparison.status === 'within_scope',
    allowedRefs: [...allowedRefs].sort(byRef),
    allowedNets: [...allowedNets].sort(byRef),
    changedComponents: comparison.changedComponents.map(item => ({ ref: item.ref, change: !item.before ? 'added' : !item.after ? 'removed' : 'changed' })),
    changedNets: comparison.changedNets,
    errors,
  };
}

/** The design a run delivered, in the form the next revision starts from. */
function deliveredDesign(result, rounds, request) {
  const lastClean = stage => [...rounds].reverse().find(round => round.stage === stage && !(round.errors ?? []).length)?.output ?? null;
  const execution = result.execution;
  const circuit = lastClean('circuit');
  const layout = lastClean('layout');
  if (result.status !== 'manufacturing_exported' || !execution?.project?.uuid || !circuit || !layout || !execution.design?.passives) return null;
  return {
    project: execution.project,
    pcb: { pcbUuid: execution.pcb.pcbUuid, boardName: execution.pcb.boardName },
    request,
    requirements: result.requirements,
    circuit,
    layout,
    passives: execution.design.passives,
    // The pin headers chosen by size, for the next revision to know the parts of this board.
    headers: execution.design.headers ?? [],
    designPlan: execution.designPlan ?? null,
  };
}

/**
 * The design a recorded run delivered, for a revision to build on. Runs before the `delivered` field existed
 * are reconstructed from what they recorded: the model's last accepted circuit and layout, the passives that
 * were selected, and the design IR of the EDA run.
 */
function loadDeliveredDesign(recordPath) {
  const file = path.resolve(recordPath);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (record.status !== 'manufacturing_exported') throw new Error(`${recordPath} 记录的运行没有导出成功，不能作为改版的基础。`);
  let delivered = record.delivered ?? null;
  if (!delivered) {
    const execution = record.result?.execution;
    const directory = record.result?.execution?.attempts?.at(-1)?.runDirectory;
    const irFile = [path.join(path.dirname(file), 'agent-run', 'design-ir.json'), directory && path.join(directory, 'design-ir.json')]
      .find(candidate => candidate && fs.existsSync(candidate));
    delivered = deliveredDesign(record.result, record.rounds ?? [], record.request);
    if (delivered && !delivered.designPlan && irFile) delivered.designPlan = JSON.parse(fs.readFileSync(irFile, 'utf8'));
  }
  const missing = ['project.uuid', 'project.schematicUuid', 'project.schematicName', 'project.pageName', 'pcb.pcbUuid', 'pcb.boardName', 'request', 'requirements.functions', 'circuit.components', 'layout.placements', 'passives', 'designPlan.components']
    .filter(expression => expression.split('.').reduce((value, key) => value?.[key], delivered) === undefined);
  if (!delivered || missing.length) throw new Error(`${recordPath} 里没有可用的交付设计（缺少 ${missing.join('、')}）。`);
  return { ...delivered, record: file };
}

/** What a revision is allowed to change, and where it is written: the delivered board itself. */
function inPlaceTarget(delivered, changePlan) {
  return {
    projectUuid: delivered.project.uuid,
    friendlyName: delivered.project.friendlyName ?? null,
    schematicUuid: delivered.project.schematicUuid,
    schematicName: delivered.project.schematicName,
    pageName: delivered.project.pageName,
    pcbUuid: delivered.pcb.pcbUuid,
    boardName: delivered.pcb.boardName,
    previousDesignPlan: delivered.designPlan,
    previousNetlist: compileExpectedNetlist(delivered.designPlan),
    baselineNetlist: null,
    allowedRefs: changePlan.touchedRefs,
    allowedNets: changePlan.touchedNets,
  };
}

module.exports = { checkScope, deliveredDesign, diffDesigns, diffPlacement, forComparison, inPlaceTarget, loadDeliveredDesign, scopeErrors };
