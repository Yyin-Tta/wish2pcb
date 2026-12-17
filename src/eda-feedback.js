'use strict';

const MAX_ERRORS = 60;
const STAGE_NAMES = { placement_precheck: '写入前摆放检查', verify: '原理图回读和 DRC 检查', pcb_placement: 'PCB 摆放', pcb_outline: '板框和净空区检查', pcb_route: '布线和 PCB DRC 检查' };
const { outsideOutline } = require('./placement-check');
const round = value => Number(value.toFixed(2));

const DRC_TYPES = { Track: '走线', Via: '过孔', Device: '器件', 'Prohibited Region': '净空区', 'SMD Pad': '贴片焊盘', Pad: '焊盘' };

/**
 * Names the objects a DRC violation points at, from what the PCB stage recorded about the board:
 * a pad's id is its component's primitive id followed by the pad's own short id (the short ids repeat from one
 * component to the next, so the pair has to match exactly); a component is known by that same primitive id; a
 * track or via is known only by the net it carries; a keepout region by the name the design gave it.
 */
function objectLabeller(pcb = {}) {
  const names = new Map();
  for (const component of pcb.padSummary ?? []) {
    names.set(String(component.primitiveId ?? ''), component.designator);
    for (const pad of component.pads ?? []) {
      names.set(`${component.primitiveId ?? ''}${pad.primitiveId ?? ''}`, `${component.designator}.${pad.number}${pad.net ? `（网络 ${pad.net}）` : ''}`);
    }
  }
  for (const region of pcb.outline?.keepoutRegions ?? []) names.set(String(region.primitiveId), `净空区 ${region.name}`);
  return (objectId, type) => {
    const id = String(objectId ?? '');
    if (names.has(id)) return names.get(id);
    if (Object.hasOwn(pcb.copperNets ?? {}, id)) return `${DRC_TYPES[type] ?? type ?? '铜'}（网络 ${pcb.copperNets[id]}）`;
    return null;
  };
}

/** PCB DRC violations in the model's terms: which pads of which components, how far apart, where. Distances come in units of 10 mil. */
function describePcbDrc(drc, pcb = {}) {
  const name = objectLabeller(pcb);
  const label = (id, type) => name(id, type) ?? `${DRC_TYPES[type] ?? type ?? '对象'} ${id}`;
  return (drc?.violations ?? []).slice(0, MAX_ERRORS).map(violation => {
    const where = `位置 (${round(violation.position?.x)}, ${round(violation.position?.y)}) mil`;
    const first = label(violation.obj1, violation.obj1Type);
    const second = violation.obj2 ? label(violation.obj2, violation.obj2Type) : null;
    if (violation.obj1Type === 'Prohibited Region' || violation.obj2Type === 'Prohibited Region') {
      return `PCB DRC 净空区冲突：${first} 与 ${second ?? '其他对象'} 重叠或相距不足；${where}。净空区里不能有铜，其他器件的本体也不能压在净空区上，请把它移开。`;
    }
    if (violation.errorType === 'Safe Spacing' && violation.minDistance != null && violation.clearance != null) {
      return `PCB DRC 间距不足：${first} 与 ${second} 只相隔 ${round(violation.minDistance * 10)} mil，规则要求 ${round(violation.clearance * 10)} mil；${where}`;
    }
    if (violation.errorType === 'No Connection') return `PCB DRC 未连接：${first} 没有布通；${where}`;
    return `PCB DRC ${violation.errorType ?? '违规'}：${first}${second ? ` 与 ${second}` : ''}；${where}`;
  });
}

/** Copper inside a keepout, one line per keepout: how much, and which nets it belongs to. */
function describeKeepoutViolations(violations) {
  const byKeepout = new Map();
  for (const violation of violations ?? []) {
    const entry = byKeepout.get(violation.keepout) ?? { tracks: 0, vias: 0, nets: new Map() };
    if (violation.kind === 'via') entry.vias += 1; else entry.tracks += 1;
    entry.nets.set(violation.net, (entry.nets.get(violation.net) ?? 0) + 1);
    byKeepout.set(violation.keepout, entry);
  }
  return [...byKeepout].map(([name, entry]) => {
    const what = [entry.tracks ? `${entry.tracks} 条走线` : '', entry.vias ? `${entry.vias} 个过孔` : ''].filter(Boolean).join('、');
    const nets = [...entry.nets].sort((a, b) => b[1] - a[1]).map(([net, count]) => `${net}×${count}`).join('、');
    return `净空区 ${name} 里有 ${what}（网络：${nets}）；净空区内不能有铜。请调整摆放，让这些网络的走线不必经过这个区域，例如把相关器件移到板子的另一侧，或者加大板框。`;
  });
}

function describeSchematicDrc(violations) {
  return (violations ?? []).slice(0, MAX_ERRORS).map(violation => {
    const primitives = (violation.primitives ?? []).map(primitive => [primitive.designator, primitive.name].filter(Boolean).join('.')).filter(Boolean).join('、');
    return `原理图 DRC [${violation.type}] ${violation.rule}${primitives ? `：${primitives}` : ''}${violation.net ? `（网络 ${violation.net}）` : ''}`;
  });
}

/**
 * What the model should change after an EDA execution failed: { stage: 'schematic' | 'layout', errors }, or
 * null when the failure is the Agent's, the CLI's, or the account's and another design would not help.
 */
function executionFeedback(result) {
  if (!result || result.status === 'manufacturing_exported' || result.fault !== 'design') return null;
  let stage = 'layout';
  const errors = [];
  if (result.placementPrecheck?.length) {
    for (const issue of result.placementPrecheck.slice(0, MAX_ERRORS)) {
      errors.push(issue.kind === 'pad_clearance' ? `${issue.refs.join(' 与 ')} 的焊盘只相隔 ${issue.gapMil} mil（${issue.pads}）；不同器件的焊盘之间要留更大的间距。`
        : issue.kind === 'pad_outside_outline' ? outsideOutline(issue) : `${issue.ref}: 器件库里读不到 ${issue.supplierPart} 的封装数据。`);
    }
  } else if (result.pcb?.routing) {
    const routing = result.pcb.routing;
    if (!routing.routingCompleted) {
      // How long a board takes to route is a matter of its layout, and the model is the only one who can change that:
      // a controller board was at 3 percent after 150 seconds on one layout and at 10 on another (2026-12-13). So it is
      // told how slow its layout was, and what would have been waited for.
      const percent = Number(routing.progress);
      if (routing.gaveUp === 'too slow' && percent > 0 && routing.projectedMs > 0) {
        errors.push(`自动布线太慢，已取消：${Math.round(routing.elapsedMs / 1000)} 秒布完 ${percent}%，按这个速度整块板要 ${Math.round(routing.projectedMs / 60000)} 分钟，超过 Agent 最多等待的 ${Math.round(routing.limitMs / 60000)} 分钟。请调整摆放让布线更快：加大板框，把器件拉开。`);
      } else if (routing.gaveUp === 'stalled') {
        errors.push(`自动布线停住了，已取消：进度停在 ${percent}%，5 分钟没有前进。可以加大板框、拉开器件，或调整摆放让网络更容易布通。`);
      } else {
        errors.push(`自动布线没有完成（状态 ${routing.terminalState}）。可以加大板框、拉开器件，或调整摆放让网络更容易布通。`);
      }
    }
    errors.push(...describePcbDrc(routing.postDrc ?? routing.preDrc, result.pcb));
    errors.push(...describeKeepoutViolations(result.pcb.keepoutViolations));
  } else if (result.status === 'verification_failed') {
    stage = 'schematic';
    const verification = result.verification ?? {};
    for (const failure of verification.failures?.slice(0, MAX_ERRORS) ?? []) {
      errors.push(`原理图回读：${failure.ref} 引脚 ${failure.pin} 按设计应在网络 ${failure.expected || '（不连接）'}，EDA 里实际是 ${failure.actual || '（未连接）'}。`);
    }
    if (verification.componentSetCheck?.ok === false) {
      errors.push(`原理图里的器件与设计不一致：设计是 ${(verification.componentSetCheck.expected ?? []).join('、')}，EDA 里是 ${(verification.componentSetCheck.actual ?? []).join('、')}。`);
    }
    errors.push(...describeSchematicDrc(verification.schematicDrcViolations));
  } else if (result.failedStage === 'verify') {
    stage = 'schematic';
  }
  if (!errors.length) errors.push(`EDA 的${STAGE_NAMES[result.failedStage] ?? result.failedStage}没有通过${result.error ? `：${result.error}` : '，但没有可读的明细'}。`);
  return { stage, errors };
}

module.exports = { describeKeepoutViolations, describePcbDrc, describeSchematicDrc, executionFeedback, objectLabeller };
