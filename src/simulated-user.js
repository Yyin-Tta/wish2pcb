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

async function askModel({ apiKey, model, baseUrl, fetchImpl, timeoutMs }, instructions, input) {
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/responses`;
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ model, instructions, input, max_output_tokens: 400 }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`模型 API HTTP ${response.status}: ${payload.error?.message ?? 'request failed'}`);
  const text = payload.output_text ?? (payload.output ?? []).flatMap(item => item.content ?? []).find(part => part.type === 'output_text')?.text;
  if (typeof text !== 'string' || !text.trim()) throw new Error('模型响应缺少 output_text。');
  return text.trim();
}

/** A model playing the user, so a run never waits for a person. The dialogue it had is what it can be replayed from. */
function createSimulatedUser({ requestText, apiKey = process.env.OPENAI_API_KEY, model = process.env.OPENAI_MODEL, baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1', fetchImpl = fetch, timeoutMs = 60000 } = {}) {
  if (!apiKey || !model) throw new Error('需要配置 OPENAI_API_KEY 与 OPENAI_MODEL。');
  const rounds = [];
  const user = async function askClarification(result) {
    const questions = (result.questions ?? []).map(question => String(question));
    const answer = (await askModel({ apiKey, model, baseUrl, fetchImpl, timeoutMs }, USER_INSTRUCTIONS, JSON.stringify({ request: requestText, dialogue: rounds, questions }))).slice(0, 500);
    rounds.push({ questions, answer });
    return answer;
  };
  user.dialogue = () => ({ request: requestText, rounds: rounds.map(round => ({ ...round })) });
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
  user.dialogue = () => ({ request: recorded.request, rounds: recorded.rounds, mismatches });
  return user;
}

module.exports = { USER_INSTRUCTIONS, createDialogueReplay, createSimulatedUser };
