'use strict';

const { KNOWN_FUNCTION_IDS } = require('./device-knowledge');

const REQUIREMENTS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'description', 'power', 'functions', 'constraints'],
  properties: {
    schemaVersion: { type: 'integer', enum: [1] },
    description: { type: 'string' },
    power: {
      type: 'object', additionalProperties: false,
      required: ['inputVoltageV', 'outputVoltageV'],
      properties: { inputVoltageV: { type: ['number', 'null'] }, outputVoltageV: { type: ['number', 'null'] } },
    },
    functions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['type', 'count'], properties: { type: { type: 'string' }, count: { type: 'integer' } } } },
    constraints: { type: 'object', additionalProperties: false, required: ['layers', 'interfaces', 'usbProgramming'], properties: { layers: { type: ['integer', 'null'] }, interfaces: { type: ['array', 'null'], items: { type: 'string' } }, usbProgramming: { type: ['boolean', 'null'] } } },
  },
};

// Answers to the Agent's own questions are design details, not new functions. Without this note the parser
// turns "ALERT 接 GPIO" into a function in 1 of 3 runs; with the strict rule it kept to the request in 3 of 3.
const DIALOGUE_NOTE = '（以下是用户与 Agent 的对话：第一行是用户的原始需求，之后每一行是用户对 Agent 提问的回答。\n规则：functions 只从第一行的原始需求中提取。回答行只用于补全 power、constraints 等字段，例如回答里出现的电压；回答行里提到的接线、器件引脚、参数都不是功能，不得写入 functions。）\n';

function createResponsesParser({ apiKey = process.env.OPENAI_API_KEY, model = process.env.OPENAI_MODEL, baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1', fetchImpl = fetch, timeoutMs = 60000,
  schema = REQUIREMENTS_SCHEMA,
  schemaName = 'hardware_requirements',
  instructions,
  input = (text, { answers = [] } = {}) => (answers.length ? `${DIALOGUE_NOTE}${[text, ...answers].join('\n')}` : text),
} = {}) {
  if (!apiKey || !model) throw new Error('需要配置 OPENAI_API_KEY 与 OPENAI_MODEL。');
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/responses`;
  return async function parseRequest(text, context = {}) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model,
        instructions: instructions ?? `把用户硬件需求整理为 JSON。functions[].type 必须使用规范 snake_case 功能 ID。已定义的规范 ID：${KNOWN_FUNCTION_IDS.map(([id, meaning]) => `${id}（${meaning}）`).join('、')}；需求提到这些功能时必须使用对应 ID（例如“一个 LED 指示灯”输出 indicator_led，不是 LED、led 或 indicator）。其他功能若没有已定义的规范 ID，使用含义明确的 snake_case 描述，不要把器件名称当功能 ID。USB-C 供电、稳压、LDO 等电源事项只写在 power 里，不要列为 functions。缺失关键需求时，将对应字段设为 null，禁止猜测。只输出符合给定 JSON Schema 的对象。此结构化结果不代表电路安全或可制造性签核。`,
        input: input(text, context),
        text: { format: { type: 'json_schema', name: schemaName, strict: true, schema } },
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`模型 API HTTP ${response.status}: ${payload.error?.message ?? 'request failed'}`);
    const outputText = payload.output_text ?? (payload.output ?? []).flatMap(item => item.content ?? []).find(part => part.type === 'output_text')?.text;
    if (typeof outputText !== 'string') throw new Error('模型响应缺少 output_text。');
    let requirements;
    try { requirements = JSON.parse(outputText); } catch { throw new Error('模型输出不是有效 JSON。'); }
    return { model: { provider: new URL(endpoint).hostname, name: payload.model ?? model, version: payload.model ?? model, responseId: payload.id ?? null }, requirements };
  };
}

module.exports = { createResponsesParser, REQUIREMENTS_SCHEMA };
