'use strict';

const { spawnSync } = require('node:child_process');
const { createResponsesParser } = require('./openai-responses');
const { createDeviceOnboarder } = require('./device-onboarding');
const { searchAndSelect } = require('./live-selection');

const QUERIES_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['queries'],
  properties: { queries: { type: 'array', items: { type: 'string' } } },
};
const QUERIES_INSTRUCTIONS = [
  '你是 wish2pcb 的器件选型助手。设计电路的模型需要一个 Agent 还不认识的器件，见 input.need。',
  '给出最多 3 个到嘉立创EDA器件库里搜索用的关键词，按优先级排列：优先写具体的厂商型号（如 MP1584EN、TP4056、AMS1117-3.3），其次是简短的器件类型加关键参数（如“同步降压 5V 3A SOP8”）。',
  '只输出 JSON：{ "queries": ["…"] }。',
].join('\n');
const CHOICE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['supplierPart', 'reason'],
  properties: { supplierPart: { type: ['string', 'null'] }, reason: { type: 'string' } },
};
const CHOICE_INSTRUCTIONS = [
  '你是 wish2pcb 的器件选型助手。input.need 是电路需要的器件，input.candidates 是器件库里搜到的候选。',
  '只有当某个候选在类型、关键参数和封装上都满足需要时才选它：输出它的 supplierPart（C 编号），并在 reason 里一句话说明它为什么合适。只凭标题判断不了它是不是这种器件时不要选。',
  '都不满足时 supplierPart 输出 null，并在 reason 里说明最接近的候选差在哪里。只能从候选里选，不要用常识补充候选里没有的信息。',
  'input.rejected 是这次已经试过、没能入库的候选和原因，不要再选它们。',
  '只输出 JSON：{ "supplierPart": "C…" 或 null, "reason": "…" }。',
].join('\n');

const brief = candidate => ({
  supplierPart: candidate.partNumber,
  title: candidate.description ?? null,
  manufacturer: candidate.manufacturer ?? null,
  manufacturerPart: candidate.manufacturerPartNumber ?? null,
  pinCount: candidate.pinCount ?? null,
  footprint: candidate.footprint ?? null,
  // Knowledge comes from the datasheet: a part the library holds none for cannot be learned.
  datasheet: typeof candidate.datasheet === 'string' && candidate.datasheet.trim() !== '',
});

/**
 * Teaches the Agent a device a design needs and its catalog does not have. The need becomes library search
 * terms, the model picks one of the parts the library returned, and the onboarder learns it from its datasheet
 * and checks its pins against the library symbol. A part is only usable once that check passed. Everything
 * that was considered comes back, so a device that cannot be found is reported with what was closest.
 */
function createDeviceLearner({
  sessionId,
  executable = process.env.LCEDA_PRO_BIN || 'lceda-pro',
  invoke = spawnSync,
  fetchImpl = fetch,
  apiKey = process.env.OPENAI_API_KEY,
  model = process.env.OPENAI_MODEL,
  baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
  timeoutMs = 180000,
  // No hard filter here: the model chooses from what the library returned. The search still needs a requirement object.
  search = query => searchAndSelect({ sessionId, query, requirement: {}, executable, invoke }).candidates,
  onboard = createDeviceOnboarder({ sessionId, executable, invoke, fetchImpl, apiKey, model, baseUrl, timeoutMs }),
} = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) throw new TypeError('sessionId is required; select an alive lceda-pro session explicitly.');
  const ask = async (schema, name, instructions, context) => {
    try {
      return (await createResponsesParser({ apiKey, model, baseUrl, fetchImpl, timeoutMs, schema, schemaName: name, instructions, input: () => JSON.stringify(context) })(null)).requirements;
    } catch (error) {
      // Output the Agent cannot read, or a response with no text in it, counts as "nothing chosen"; anything else is the run's to report.
      if (/模型输出不是有效 JSON|模型响应缺少 output_text/.test(error.message)) return null;
      throw error;
    }
  };

  return async function learn(needs) {
    const results = [];
    for (const need of [...new Set(needs.map(need => String(need).trim()).filter(Boolean))]) {
      const outcome = { need, queries: [], candidates: [], choice: null, onboarding: null, status: 'not_found', reason: null };
      try {
        const suggested = await ask(QUERIES_SCHEMA, 'device_search_queries', QUERIES_INSTRUCTIONS, { need });
        outcome.queries = (Array.isArray(suggested?.queries) ? suggested.queries : []).map(query => String(query).trim()).filter(Boolean).slice(0, 3);
        for (const query of outcome.queries) {
          // The library search is read-only; a query that fails is one fewer place looked, not the end.
          const candidates = await Promise.resolve(search(query)).catch(error => { outcome.searchError = error.message; return []; });
          for (const candidate of Array.isArray(candidates) ? candidates : []) {
            if (typeof candidate?.partNumber === 'string' && !outcome.candidates.some(item => item.supplierPart === candidate.partNumber)) outcome.candidates.push(brief(candidate));
          }
        }
        if (!outcome.candidates.length) {
          outcome.reason = outcome.queries.length ? '器件库里没有搜到候选。' : '没有想出可用的搜索词。';
          results.push(outcome);
          continue;
        }
        // A part the library holds no datasheet for cannot be learned, so it is not offered. The first real run
        // lost three of its five rounds to the model picking such parts first.
        const learnable = outcome.candidates.filter(candidate => candidate.datasheet);
        if (!learnable.length) {
          outcome.reason = '器件库里搜到的候选都没有数据手册。';
          results.push(outcome);
          continue;
        }
        // The model picks, the onboarder tries, and a candidate that could not be learned is set aside for the next
        // pick, three picks at most. A real run of an LED lamp was refused its 1 W LED because the first candidate
        // turned out to be an addressable colour LED, and the model then lit the lamp with a red indicator LED.
        const refused = [];
        const tried = [];
        for (let pick = 0; pick < 3 && learnable.length > refused.length; pick += 1) {
          const offered = learnable.filter(candidate => !refused.some(item => item.supplierPart === candidate.supplierPart));
          const picked = await ask(CHOICE_SCHEMA, 'device_choice', CHOICE_INSTRUCTIONS, { need, candidates: offered, rejected: refused });
          // Only a part the library actually returned can be chosen.
          outcome.choice = offered.find(candidate => candidate.supplierPart === picked?.supplierPart) ?? null;
          if (!outcome.choice) {
            outcome.reason = picked?.reason?.trim() || '候选里没有满足需要的器件。';
            break;
          }
          const learned = await onboard({ lcsc: outcome.choice.supplierPart });
          // What the onboarder would have asked a person (a missing datasheet, an ambiguous part) is the reason here.
          const why = learned?.reason ?? learned?.questions?.[0] ?? (learned?.crossCheck ? `数据手册提取的引脚与器件库符号没有对上（${learned.status}）。` : `入库没有成功（${learned?.status ?? '没有结果'}）。`);
          tried.push({ supplierPart: outcome.choice.supplierPart, status: learned?.status ?? 'failed', reason: learned?.status === 'learned' ? null : why });
          outcome.onboarding = { status: learned?.status ?? 'failed', reason: learned?.reason ?? null, crossCheck: learned?.crossCheck ?? null, entryPath: learned?.entryPath ?? null, runId: learned?.runId ?? null, ...(learned?.kept ? { kept: learned.kept } : {}) };
          if (learned?.status === 'learned') { outcome.status = 'learned'; outcome.reason = null; break; }
          refused.push({ supplierPart: outcome.choice.supplierPart, title: outcome.choice.title, reason: why });
          outcome.status = 'not_learned';
          outcome.reason = why;
        }
        // What each candidate came to is kept when more than one was tried.
        if (tried.length > 1) outcome.attempts = tried;
      } catch (error) {
        outcome.status = 'failed';
        outcome.reason = error.message;
      }
      results.push(outcome);
    }
    return results;
  };
}

/** What the circuit model is told about a device that could not be had, with what was closest. */
function notFoundMessage(outcome) {
  const considered = outcome.candidates.map(candidate => `${candidate.supplierPart} ${candidate.title ?? ''}`.trim()).join('、') || '没有搜到候选';
  const reason = String(outcome.reason ?? '原因未知').replace(/[。.\s]+$/, '');
  // The candidates are named so the model can see what exists, but none of them was learned: a real run took
  // one of these numbers and filled it straight in, and lost a round to it.
  return `没有找到可用的“${outcome.need}”：${reason}。考虑过的候选：${considered}。这些候选 Agent 都没有学会，不能把它们的编号直接填进 supplierPart；请放宽要求、换一种写法重新写 need，或者换一种用可用器件能实现的方案。如果这个器件无可替代，就保留 need。`;
}

module.exports = { createDeviceLearner, notFoundMessage };
