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

/** Model/EDA-neutral orchestration with deterministic validation as the write gate. */
async function runRequest({ text, parseRequest, executeRequirements }) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { status: 'invalid', errors: ['text 必须是非空字符串。'] };
  }
  if (typeof parseRequest !== 'function') {
    return { status: 'unavailable', reason: '尚未配置自然语言解析模型。' };
  }

  const requestText = text.trim();
  const parsed = await parseRequest(requestText);
  if (!parsed || typeof parsed !== 'object') {
    return { status: 'invalid', errors: ['模型适配器必须返回结构化对象。'] };
  }
  const model = parsed.model;
  if (!model || typeof model.provider !== 'string' || typeof model.name !== 'string' || typeof model.version !== 'string') {
    return { status: 'invalid', errors: ['模型结果必须记录 provider、name 和 version。'] };
  }

  const validation = validateRequirements(parsed.requirements);
  if (validation.status !== 'ready') return { ...validation, model };
  if (typeof executeRequirements !== 'function') {
    return {
      status: 'validated',
      requirements: validation.requirements,
      model,
      execution: 'not_configured',
    };
  }

  const execution = await executeRequirements(validation.requirements, { model, requestText });
  const executionStatus = execution && typeof execution === 'object' ? execution.status : undefined;
  if (TERMINAL_EXECUTION_STATUSES.has(executionStatus)) {
    return { status: executionStatus, requirements: validation.requirements, model, execution };
  }
  return {
    status: 'failed',
    requirements: validation.requirements,
    model,
    execution: execution ?? null,
    executionContractError: '执行器必须返回受支持的终态 status；未确认的执行结果不能标记为成功。',
  };
}

module.exports = { runRequest, TERMINAL_EXECUTION_STATUSES };
