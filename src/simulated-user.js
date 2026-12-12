'use strict';

const fs = require('node:fs');

/**
 * The user role in development and regression runs. It is kept apart from the developer role by what it can
 * see: the request the user made, the Agent's questions, and its own earlier answers. It never sees a run
 * record, a design, or a developer prompt, so nothing the developer learned can leak into a run through it.
 */
const USER_INSTRUCTIONS = [
  '你是一名创客，向一个硬件设计 Agent 提出了下面这句需求。你不懂 EDA，也没有读过数据手册，不知道 Agent 内部在做什么。',
  'Agent 向你提了问题。请像当初提这句话的人那样回答：凭你提这句话时的本意和常识，用一两句话直接说。',
  '可以顺带说出你本来就会有的偏好（例如“板子小一点”“便宜优先”“用 3.3V”）。',
  '问到你不懂的工程细节（引脚、封装、外围电路、器件参数、数据手册）时，就说不清楚、请 Agent 决定。',
  '不要主动补充数据手册、引脚表、电路或器件方面的细节。只输出你的回答。',
].join('\n');

/**
 * The model that plays the user. It is the Agent's own model unless another one is configured for it
 * (SIMULATED_USER_MODEL, SIMULATED_USER_API_KEY, SIMULATED_USER_BASE_URL), so that the answers need not come from
 * the model that asks the questions. A separately configured service is spoken to the way most compatible
 * services understand, chat completions; SIMULATED_USER_API=responses selects the Responses API instead.
 */
function userModel({ apiKey, model, baseUrl, api } = {}) {
  const separately = [apiKey, model, baseUrl].some(value => value !== undefined) || Boolean(process.env.SIMULATED_USER_API_KEY || process.env.SIMULATED_USER_MODEL || process.env.SIMULATED_USER_BASE_URL);
  const settings = {
    apiKey: apiKey ?? process.env.SIMULATED_USER_API_KEY ?? process.env.OPENAI_API_KEY,
    model: model ?? process.env.SIMULATED_USER_MODEL ?? process.env.OPENAI_MODEL,
    baseUrl: baseUrl ?? process.env.SIMULATED_USER_BASE_URL ?? process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    api: api ?? process.env.SIMULATED_USER_API ?? (separately ? 'chat' : 'responses'),
  };
  if (!['chat', 'responses'].includes(settings.api)) throw new Error('SIMULATED_USER_API 只能是 chat 或 responses。');
  if (!settings.apiKey || !settings.model) throw new Error(separately ? '扮演用户的模型需要配置 SIMULATED_USER_API_KEY 与 SIMULATED_USER_MODEL（兼容 OpenAI 接口的服务），或者去掉这两项改用 Agent 自己的模型。' : '需要配置 OPENAI_API_KEY 与 OPENAI_MODEL。');
  return { ...settings, separatelyConfigured: separately };
}

async function askModel({ api, apiKey, model, baseUrl, fetchImpl, timeoutMs }, instructions, input) {
  const root = baseUrl.replace(/\/+$/, '');
  const request = api === 'chat'
    ? { endpoint: `${root}/chat/completions`, body: { model, messages: [{ role: 'system', content: instructions }, { role: 'user', content: input }], max_tokens: 400 } }
    : { endpoint: `${root}/responses`, body: { model, instructions, input, max_output_tokens: 400 } };
  const once = async () => {
    const response = await fetchImpl(request.endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify(request.body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`模型 API HTTP ${response.status}: ${payload.error?.message ?? 'request failed'}`);
    const text = api === 'chat'
      ? payload.choices?.[0]?.message?.content
      : payload.output_text ?? (payload.output ?? []).flatMap(item => item.content ?? []).find(part => part.type === 'output_text')?.text;
    // An answer cut off at the length limit is not an answer: half a sentence is never spoken for the user.
    if (api === 'chat' ? payload.choices?.[0]?.finish_reason === 'length' : payload.status === 'incomplete') throw new Error('扮演用户的模型的回答被长度上限截断了，Agent 没有把这半句话当作用户的回答。');
    return typeof text === 'string' && text.trim() ? text.trim() : null;
  };
  // A response with nothing said in it is asked for again once: the answer to a question is all the user gives,
  // and a run that has already designed for minutes should not end on an empty reply.
  const text = await once() ?? await once();
  if (!text) throw new Error('模型响应缺少 output_text。');
  return text;
}

/** A model playing the user, so a run never waits for a person. The dialogue it had is what it can be replayed from. */
function createSimulatedUser({ requestText, fetchImpl = fetch, timeoutMs = 60000, ...modelOptions } = {}) {
  const settings = userModel(modelOptions);
  // Which model answered is part of the record: a run is read differently when the user was played by a model
  // other than the one that asks the questions.
  const provenance = { provider: new URL(settings.baseUrl).hostname, name: settings.model, api: settings.api };
  const rounds = [];
  const user = async function askClarification(result) {
    const questions = (result.questions ?? []).map(question => String(question));
    const answer = (await askModel({ ...settings, fetchImpl, timeoutMs }, USER_INSTRUCTIONS, JSON.stringify({ request: requestText, dialogue: rounds, questions }))).slice(0, 500);
    rounds.push({ questions, answer });
    return answer;
  };
  user.dialogue = () => ({ request: requestText, userModel: provenance, rounds: rounds.map(round => ({ ...round })) });
  return user;
}

/**
 * Replays a recorded dialogue, so the same request runs the same conversation and two runs stay comparable.
 * A question the Agent asks beyond the recording gets no answer, and that is reported instead of improvised.
 */
function createDialogueReplay(file) {
  const recorded = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(recorded.rounds)) throw new Error(`对话记录 ${file} 里没有 rounds 数组。`);
  let index = 0;
  const mismatches = [];
  const user = async function askClarification(result) {
    const questions = (result.questions ?? []).map(question => String(question));
    const round = recorded.rounds[index];
    if (!round) { mismatches.push({ round: index, questions, problem: '对话记录里没有这一轮' }); return ''; }
    index += 1;
    if (JSON.stringify(questions) !== JSON.stringify(round.questions ?? [])) mismatches.push({ round: index - 1, questions, recorded: round.questions ?? [] });
    return String(round.answer ?? '');
  };
  user.dialogue = () => ({ request: recorded.request, userModel: recorded.userModel ?? null, rounds: recorded.rounds, mismatches });
  return user;
}

module.exports = { USER_INSTRUCTIONS, createDialogueReplay, createSimulatedUser, userModel };
