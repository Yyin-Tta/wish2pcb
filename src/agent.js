'use strict';

const { validateRequirements } = require('./requirements');

const TERMINAL_EXECUTION_STATUSES = new Set([
  'schematic_verified',
  'pcb_verified',
  'manufacturing_exported',
  'verification_failed',
  'failed_partial_write',
  'failed',
  'unsupported',
]);
const MAX_CLARIFICATION_ROUNDS = 3;

/**
 * Model/EDA-neutral orchestration with deterministic validation as the write gate.
 * With askClarification, each needs_clarification result is handed to the user once;
 * the answer is appended to the request text and parsing/planning starts over.
 */
async function runRequest({ text, parseRequest, planDesign, validateDesignPlan, executeRequirements, askClarification }) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { status: 'invalid', errors: ['text 必须是非空字符串。'] };
  }
  if (typeof parseRequest !== 'function') {
    return { status: 'unavailable', reason: '尚未配置自然语言解析模型。' };
  }

  const requestText = text.trim();
  return withClarifications(
    answers => attemptRequest({ requestText: [requestText, ...answers.map(item => item.answer)].join('\n'), answers, parseRequest, planDesign, validateDesignPlan, executeRequirements }),
    askClarification,
  );
}

/**
 * Run attempt; whenever it reports concrete missing input, ask the user once per round (at most
 * MAX_CLARIFICATION_ROUNDS) and retry with every answer so far. Only concrete missing fields are worth
 * asking about; unresolved review items are not questions for the user.
 */
async function withClarifications(attempt, askClarification) {
  const answers = [];
  for (;;) {
    const result = await attempt(answers);
    if (result.status !== 'needs_clarification' || !result.missing?.length || typeof askClarification !== 'function' || answers.length >= MAX_CLARIFICATION_ROUNDS) {
      return answers.length ? { ...result, clarifications: answers } : result;
    }
    const answer = await askClarification(result);
    if (typeof answer !== 'string' || answer.trim() === '') return { ...result, clarifications: answers };
    answers.push({ questions: result.questions ?? [], missing: result.missing ?? [], answer: answer.trim() });
  }
}

async function attemptRequest({ requestText, answers = [], parseRequest, planDesign, validateDesignPlan, executeRequirements }) {
  const parsed = await parseRequest(requestText, { answers: answers.map(item => item.answer) });
  if (!parsed || typeof parsed !== 'object') {
    return { status: 'invalid', errors: ['模型适配器必须返回结构化对象。'] };
  }
  const model = parsed.model;
  if (!model || typeof model.provider !== 'string' || typeof model.name !== 'string' || typeof model.version !== 'string') {
    return { status: 'invalid', errors: ['模型结果必须记录 provider、name 和 version。'] };
  }

  const validation = validateRequirements(parsed.requirements, { requestText, answers: answers.map(({ answer }) => answer) });
  if (validation.status !== 'ready') return { ...validation, model };

  // The dialogue is handed on as questions and answers: what the user was asked is what a designer may rely on.
  const context = { model, requestText, revision: parsed.revision ?? null, dialogue: answers.map(({ questions, answer }) => ({ questions, answer })) };
  let designPlan = null;
  let designInfo = null;
  let planValidation = null;
  let planRequirement = null;
  if (typeof validateDesignPlan === 'function') {
    let planned = parsed.designPlan ? { status: 'planned', designPlan: parsed.designPlan } : null;
    if (typeof planDesign === 'function') {
      planned = await planDesign(validation.requirements, context);
    }
    if (planned?.status === 'unsupported') {
      return { status: 'unsupported', model, requirements: validation.requirements, reason: planned.reason ?? '当前 Agent 的设计规划器没有给出可执行的设计计划。' };
    }
    if (!planned || planned.status === 'needs_clarification') {
      return {
        status: 'needs_clarification',
        model,
        requirements: validation.requirements,
        missing: planned?.missing ?? ['designPlan'],
        questions: planned?.questions ?? ['缺少可机器校验的设计计划；在计划明确前不会调用 EDA。'],
      };
    }
    // A design that did not survive the validators is the run's outcome: nothing was written, and why is reported.
    if (planned.status === 'design_failed') {
      return { status: 'design_failed', model, requirements: validation.requirements, stage: planned.stage ?? null, errors: planned.errors ?? [], designHistory: planned.history ?? null, learned: planned.learned ?? [], reason: '模型给出的设计没有通过校验，Agent 没有写入 EDA。' };
    }
    if (planned.status !== 'planned' || !planned.designPlan || typeof planned.designPlan !== 'object') {
      return { status: 'design_plan_invalid', model, requirements: validation.requirements, planResult: planned, reason: '设计规划器必须返回 planned 设计计划或 needs_clarification。' };
    }
    planValidation = validateDesignPlan(planned.designPlan, validation.requirements, context);
    if (!planValidation || typeof planValidation !== 'object') {
      return { status: 'failed', model, requirements: validation.requirements, designPlan: planned.designPlan, reason: '设计计划校验器未返回有效结果。' };
    }
    if (planValidation.status === 'invalid') {
      return { status: 'design_plan_invalid', model, requirements: validation.requirements, designPlan: planned.designPlan, planValidation };
    }
    if (!['ready', 'structurally_valid'].includes(planValidation.status)) {
      return {
        status: 'needs_clarification',
        model,
        requirements: validation.requirements,
        designPlan: planned.designPlan,
        planValidation,
        missing: planValidation.missing ?? [],
        questions: planValidation.questions ?? planValidation.reviewItems ?? ['设计计划仍有未解决的审查项；不会调用 EDA。'],
      };
    }
    designPlan = planned.designPlan;
    designInfo = planned.design ?? null;
    planRequirement = planned.requirement ?? null;
  }
  // A planner that followed the user's answers to a slightly different requirement (a named device the user agreed
  // to replace) reports it; the design is held to that one from here, and so is the EDA's readback.
  const requirements = designPlan ? (planRequirement ?? validation.requirements) : validation.requirements;
  if (typeof executeRequirements !== 'function') {
    return {
      status: 'validated',
      requirements,
      model,
      execution: 'not_configured',
    };
  }

  const execution = await executeRequirements(requirements, { ...context, designPlan, planValidation, design: designInfo });
  const executionStatus = execution && typeof execution === 'object' ? execution.status : undefined;
  // A design loop that only got stuck because the model needs something from the user asks here.
  if (executionStatus === 'needs_clarification' && execution.missing?.length) {
    return { status: 'needs_clarification', model, requirements, designPlan, missing: execution.missing, questions: execution.questions ?? [], execution };
  }
  if (TERMINAL_EXECUTION_STATUSES.has(executionStatus)) {
    return { status: executionStatus, requirements, model, execution };
  }
  return {
    status: 'failed',
    requirements,
    model,
    execution: execution ?? null,
    executionContractError: '执行器必须返回受支持的终态 status；未确认的执行结果不能标记为成功。',
  };
}

module.exports = { runRequest, withClarifications, TERMINAL_EXECUTION_STATUSES };
