'use strict';

const { describeRequirements } = require('./requirements');

/**
 * What a person needs in order to know how a run went; the complete record is written next to it.
 * `request` is the sentence a design started from, or { original, revision } for a revision of a delivered board.
 */
function summarizeRun(result, { request, revision = null } = {}) {
  const execution = result.execution ?? null;
  const routing = execution?.pcb?.routing ?? null;
  const failed = !execution || execution.status !== 'manufacturing_exported';
  const summary = {
    status: result.status,
    request,
    requirements: result.requirements ? describeRequirements(result.requirements) : null,
    questions: result.questions ?? null,
    clarifications: result.clarifications ?? [],
    design: execution?.design ?? null,
    requirementChecks: execution?.requirementChecks ?? null,
    attempts: execution?.attempts ?? [],
    project: execution?.project ? { friendlyName: execution.project.friendlyName, uuid: execution.project.uuid } : null,
    verification: execution?.verification ? {
      connectionChecks: execution.verification.connectionChecks,
      schematicDrcCount: execution.verification.schematicDrcCount,
    } : null,
    pcb: execution?.pcb ? {
      created: Boolean(execution.pcb.pcbUuid),
      routing: routing ? { completed: routing.routingCompleted, terminalState: routing.terminalState } : null,
      pcbDrc: routing?.postDrc ? { state: routing.postDrc.state, totalCount: routing.postDrc.totalCount } : null,
      keepoutViolations: execution.pcb.keepoutViolations?.length ?? 0,
    } : null,
    manufacturing: execution?.manufacturing ? {
      drc: execution.manufacturing.drc,
      files: Object.fromEntries(Object.entries(execution.manufacturing.files).map(([key, file]) => [key, { name: file.name, size: file.size }])),
      validatedForManufacture: execution.manufacturing.validatedForManufacture,
    } : null,
    cleanup: execution?.cleanup ?? null,
    // Whether the board still read back as designed after its project was left and opened again.
    reopenCheck: execution?.reopenCheck ?? null,
    reason: result.reason ?? execution?.reason ?? null,
    error: execution?.error ?? null,
    errors: result.errors ?? null,
    // A design the validators never accepted: where it got stuck and what was wrong, as reported by the designer.
    ...(result.status === 'design_failed' ? { designFailure: { stage: result.stage, errors: result.errors, history: result.designHistory } } : {}),
    // Devices the catalog lacked: what was looked for, what the library had, and whether the Agent learned one.
    ...(execution?.design?.learned?.length || result.learned?.length ? { deviceLookups: (execution?.design?.learned ?? result.learned).map(outcome => ({
      need: outcome.need, status: outcome.status, queries: outcome.queries, supplierPart: outcome.choice?.supplierPart ?? null,
      candidates: outcome.candidates.map(candidate => `${candidate.supplierPart} ${candidate.title ?? ''}`.trim()), reason: outcome.reason,
      // Where the datasheet was had from when the library links none: the user, or the web.
      ...(outcome.onboarding?.datasheetOrigin ? { datasheetFrom: outcome.onboarding.datasheetOrigin, datasheet: outcome.onboarding.datasheet?.url ?? null } : {}),
      ...(outcome.web ? { web: outcome.web } : {}),
    })) } : {}),
    scope: execution?.scope ?? null,
    feedback: execution?.feedback ?? null,
    redesign: execution?.redesign ?? null,
    caveats: [
      '电气正确性没有独立签核：嘉立创EDA 没有电气仿真，电路只经过了确定性规则、EDA 回读和 DRC 检查，投板前需要人工对照数据手册审核。',
      '制造输出未经电气、热、机械和库存签核，不可直接投板。',
      // A device the Agent learned from a datasheet has its pins checked against the library symbol, nothing more.
      ...(execution?.design?.unaudited?.length ? [`用到了未经工程复核的器件条目（引脚只与器件库符号核对过）：${execution.design.unaudited.join('、')}。`] : []),
      // A part the library holds without a datasheet was learned from its symbol and the model's knowledge of it.
      ...(execution?.design?.unverified?.length ? [`这些器件在器件库里没有数据手册，是按库里的符号和模型的器件知识学会的，引脚作用和参数没有对照过数据手册：${execution.design.unverified.join('、')}。`] : []),
      // A datasheet the library does not link: the user's own, or one the Agent found on the web. Said with where it came from.
      ...(execution?.design?.learned ?? result.learned ?? []).filter(outcome => outcome.status === 'learned' && outcome.onboarding?.datasheetOrigin).map(outcome => {
        const where = String(outcome.onboarding.datasheet?.url ?? '');
        let shown = where;
        try { if (/^https?:\/\//i.test(where)) shown = new URL(where).host; } catch { /* shown as written */ }
        const part = `${outcome.choice?.supplierPart ?? ''}（${shown}）`;
        return outcome.onboarding.datasheetOrigin === 'user' ? `这个器件是按用户给出的数据手册学会的：${part}。` : `这个器件的数据手册是 Agent 从网上找来的，不是立创器件库给的，来源请核对：${part}。`;
      }),
      // What has to sit next to what, and the layout that was taken does not: let through once the model had had its rounds.
      ...(execution?.design?.unmetProximity?.length ? [`摆放里有 ${execution.design.unmetProximity.length} 组远近关系没有做到，布局没有因此重做：${execution.design.unmetProximity.map(text => text.replace(/[。.\s]+$/, '')).join('；')}。`] : []),
      // Parts chosen outside the basic library: resistors and capacitors by value, pin headers by size. The user put
      // their loading fee and stock last (2026-12-11), so they are reported, not avoided.
      ...(() => {
        const passives = (execution?.design?.passives ?? []).filter(part => part.partClass === 'extended');
        const headers = (execution?.design?.headers ?? []).filter(part => part.partClass === 'extended');
        return passives.length + headers.length ? [`${headers.length ? '无源器件和排针' : '无源器件'}里有 ${passives.length + headers.length} 个来自扩展库（${[...passives, ...headers].map(part => part.ref).join('、')}）：贴片时可能有上料费，也可能缺货，投板前请核对。`] : [];
      })(),
    ],
  };
  if (execution?.reopenCheck?.performed === false) {
    summary.caveats.push('没有做“重新打开后回读”的核对：账户里没有另一个工程可以让窗口先切过去，交付的板子只在不重新加载的情况下又读了一遍。');
  }
  if (revision) {
    Object.assign(summary, {
      revisionOf: { project: revision.project.friendlyName, request: revision.request, record: revision.record },
      changePlan: execution?.design?.changePlan ?? result.planResult?.changePlan ?? null,
      declaredChanges: execution?.design?.declaredChanges ?? null,
      // Whether the netlist read back after the revision differs from the one read before only on the change plan.
      scopeCheck: execution?.scopeCheck ?? null,
      rollback: execution?.rollback ?? null,
    });
    summary.caveats.push('改版把 PCB 上的走线、过孔、板框和净空区全部重做了一遍；网表对比只能证明器件和网络的改动都在改动清单里，不能证明没变的网络在板上的走线和上一版相同。');
    const replaced = summary.changePlan?.components?.replaced ?? [];
    // A component that kept its designator and changed its part is a change the netlist comparison cannot see afterwards,
    // so it is said to the user: on 2026-12-18 a revision that was to take one LED back replaced the output header.
    if (replaced.length) summary.caveats.push(`这次改版换了器件：${replaced.join('、')}（位号没变，用的器件变了）。请确认这是修改要求要的。`);
  }
  if (execution?.cleanup && !execution.cleanup.deleted && failed) {
    summary.leftoverProject = `临时工程 ${execution.cleanup.friendlyName} 留在了账户里：这个客户端不能通过接口删除工程。它是空的，下一次运行会复用它。`;
  }
  return summary;
}

module.exports = { summarizeRun };
