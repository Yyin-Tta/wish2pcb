'use strict';

const { CASE_A_BASELINE_REQUIREMENTS, MAX_LED_COUNT, matchCaseA } = require('./case-a-template');
const { buildCaseAIr, validateDesignIr } = require('./case-a-design-ir');

const REVISION_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['schemaVersion', 'operations'],
  properties: {
    schemaVersion: { type: 'integer', enum: [1] },
    operations: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['type', 'function', 'count'], properties: {
      type: { type: 'string', enum: ['set_function_count'] },
      function: { type: 'string', enum: ['indicator_led'] },
      count: { type: 'integer' },
    } } },
  },
};

const REVISION_INSTRUCTIONS = [
  '你是 wish2pcb 的增量改版解析器，只把用户对现有设计的修改要求整理为 JSON，不调用 EDA，不声称已修改工程。',
  'input 是 JSON 对象：userRequest 是用户原话，currentFunctions 是现有设计的功能列表（type 与 count）。',
  '把修改要求换算成修改后的绝对数量：每条操作 type 固定为 set_function_count，function 必须是 currentFunctions 中已有的 type，count 是修改后的总数量。例如现有 1 个 indicator_led，用户说“把 LED 换成两个”，输出一条 set_function_count、function=indicator_led、count=2。',
  '无法从原话确定的修改不要猜测，输出空 operations。只输出符合 JSON Schema 的对象。此结构化结果不代表电气安全或可制造性签核。',
].join('\n');

/** The model only names a function and its new count; every other requirement field is carried over from the baseline by code. */
function planRevision(baselineRequirements, revision) {
  if (revision?.schemaVersion !== 1 || !Array.isArray(revision.operations)) {
    return { status: 'invalid', reason: '改版解析结果必须是 schemaVersion 1 且带 operations 数组。' };
  }
  if (!revision.operations.length) {
    return { status: 'needs_clarification', missing: ['operations'], questions: ['无法从请求中确定要修改的功能和数量；请说明把哪个功能改成多少个，例如“把 LED 换成两个”。'] };
  }
  const functions = baselineRequirements.functions.map(fn => ({ ...fn }));
  for (const operation of revision.operations) {
    const target = functions.find(fn => fn.type === operation.function);
    if (operation.type !== 'set_function_count' || !target || !Number.isInteger(operation.count) || operation.count < 1) {
      return { status: 'unsupported', reason: `当前增量模板不支持该修改：${JSON.stringify(operation)}。` };
    }
    target.count = operation.count;
  }
  const requirements = { ...structuredClone(baselineRequirements), functions };
  const match = matchCaseA(requirements, MAX_LED_COUNT);
  if (!match.supported) return { status: 'unsupported', reason: match.reason };
  return { status: 'planned', designPlan: buildCaseAIr(requirements) };
}

/**
 * Gate and allow-list for an incremental revision: the target must be the validated
 * baseline plus additions only. The returned diff is what the executor later demands
 * from the real EDA readback.
 */
function validateRevisionPlan(designPlan, baselineRequirements) {
  const target = validateDesignIr(designPlan);
  if (target.status !== 'ready') return { status: 'invalid', errors: target.errors };
  const baselineIr = buildCaseAIr(baselineRequirements);
  const same = (after, before) => JSON.stringify(after) === JSON.stringify(before);
  const errors = [];
  for (const [field, key] of [['components', 'ref'], ['nets', 'name'], ['rails', 'name'], ['blocks', 'id']]) {
    for (const item of baselineIr[field]) {
      const after = designPlan[field].find(candidate => candidate[key] === item[key]);
      const kept = field !== 'blocks' ? same(after, item)
        : after?.type === item.type && same(after.ports, item.ports) && item.componentRefs.every(ref => after.componentRefs.includes(ref));
      if (!kept) errors.push(`受保护的 ${field} 项 ${item[key]} 在改版计划中被修改或删除。`);
    }
  }
  const baselineRefs = new Set(baselineIr.components.map(component => component.ref));
  const baselineNets = new Set(baselineIr.nets.map(net => net.name));
  const addedComponents = designPlan.components.filter(component => !baselineRefs.has(component.ref));
  const diff = {
    addedComponents: addedComponents.map(component => component.ref),
    addedNets: designPlan.nets.filter(net => !baselineNets.has(net.name)).map(net => net.name),
    affectedNets: [...new Set(addedComponents.flatMap(component => component.connections.map(connection => connection.net)))].sort(),
  };
  if (!addedComponents.length) errors.push('改版计划相对现有设计没有任何新增器件。');
  return errors.length ? { status: 'invalid', errors, diff } : { status: 'ready', diff };
}

module.exports = { CASE_A_BASELINE_REQUIREMENTS, REVISION_INSTRUCTIONS, REVISION_SCHEMA, planRevision, validateRevisionPlan };
