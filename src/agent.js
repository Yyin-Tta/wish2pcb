'use strict';

const { validateRequirements } = require('./requirements');

/**
 * Model/EDA-provider-neutral orchestration seam.
 * Validation is a write gate; adapters are injected so offline parsing can never
 * imply EDA access or a successful design.
 */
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
  if (validation.status !== 'ready') {
    return { ...validation, model };
  }
  if (typeof executeRequirements !== 'function') {
    return {
      status: 'validated',
      requirements: validation.requirements,
      model,
      execution: 'not_configured',
    };
  }

  // No model-produced design data reaches the EDA adapter before deterministic validation.
  const execution = await executeRequirements(validation.requirements, { model, requestText });
  const failed = ['failed', 'unsupported', 'verification_failed'].includes(execution?.status);
  return {
    status: failed ? execution.status : 'executed',
    requirements: validation.requirements,
    model,
    execution,
  };
}

module.exports = { runRequest };
