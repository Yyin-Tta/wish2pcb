'use strict';

const { SCHEMA_VERSION, validateRequirements } = require('./requirements');

const ENDPOINT = {
  type: 'object', additionalProperties: false, required: ['device', 'pin'],
  properties: { device: { type: ['string', 'null'] }, pin: { type: ['string', 'null'] } },
};
const REQUIREMENTS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'description', 'power', 'functions', 'connections', 'constraints'],
  properties: {
    schemaVersion: { type: 'integer', enum: [SCHEMA_VERSION] },
    description: { type: 'string' },
    power: {
      type: 'object', additionalProperties: false,
      required: ['inputVoltageV', 'outputVoltageV', 'outputCurrentA'],
      properties: {
        inputVoltageV: { type: ['number', 'null'] }, outputVoltageV: { type: 'array', items: { type: 'number' } },
        outputCurrentA: { type: ['number', 'null'] },
      },
    },
    functions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['type', 'count', 'device'], properties: { type: { type: 'string' }, count: { type: 'integer' }, device: { type: ['string', 'null'] } } } },
    connections: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: ENDPOINT, to: ENDPOINT } } },
    constraints: { type: 'object', additionalProperties: false, required: ['layers', 'interfaces', 'usbProgramming'], properties: { layers: { type: ['integer', 'null'] }, interfaces: { type: ['array', 'null'], items: { type: 'string' } }, usbProgramming: { type: ['boolean', 'null'] } } },
  },
};

const PARSE_INSTRUCTIONS = [
  '把用户硬件需求整理为 JSON。',
  '- description：用一句话复述这块板要做什么。',
  '- functions：用户要求的功能，每项 {type, count, device}。type 是含义明确的 snake_case 功能 ID（例如 indicator_led、mcu_esp32c3、i2c_temperature_humidity_sensor），不要把器件名称直接当功能 ID；count 是数量；device 是用户为这个功能点名的器件型号或类别，按原文写（如 "ESP32-C3"、"SHT30"、"LED"），没有点名则为 null。给板上其他电路供电的事项（USB-C 供电、稳压、LDO）只写在 power 里，不要列为 functions；但这块板本身就是一个电源时（例如“稳压电源板”），稳压输出是它的功能，要列为一条（如 regulated_power_supply）。',
  '- connections：用户明确要求的接线，每项 {from:{device,pin}, to:{device,pin}}。device、pin 都按原文的写法填，只写名称本身（例如“ALERT 接 GPIO”记为 from {device:null, pin:"ALERT"}、to {device:null, pin:"GPIO"}）；用户没有点名的那一项填 null。没有接线要求时为 []。',
  '- power：inputVoltageV 是用户明确说出的输入电压，outputVoltageV 是用户明确说出的输出电压列表，单位 V，输出有几路就列几项（“5V 和 3.3V 两路”记为 [5, 3.3]）；outputCurrentA 是用户明确说出的输出电流（稳压板的输出电流、充电板的充电电流），单位 A（“2A”记为 2，“500mA”记为 0.5）；用户没有说的电压、电流填 null，没有说的输出电压列表填 []，禁止猜测。',
  '无法确定的信息填 null，禁止猜测。只输出符合给定 JSON Schema 的对象。此结构化结果不代表电路安全或可制造性签核。',
].join('\n');

// Answers to the Agent's own questions are design details, not new functions. Without this note the parser
// turns "ALERT 接 GPIO" into a function in 1 of 3 runs; with the strict rule it kept to the request in 3 of 3.
const DIALOGUE_NOTE = '（以下是用户与 Agent 的对话：第一行是用户的原始需求，之后每一行是用户对 Agent 提问的回答。\n规则：functions 只从第一行的原始需求中提取。回答行只用于补全被问到的事项：power、constraints 等字段，以及用户在回答里明确给出的接线要求（写入 connections）；回答行里提到的器件、引脚、参数都不是功能，不得写入 functions。例外：用户在回答里明确同意更换或放宽第一行里为某个功能点名的器件、种类或封装时（例如“封装不限”“可以换成开关稳压”），把该功能的 device 改成放宽后的名称，不再限定就改成 null；用户没有同意的保持原样。）\n';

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
        instructions: instructions ?? PARSE_INSTRUCTIONS,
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

/**
 * The parser with its own check behind it: a model answer the validator refuses is handed back with the errors,
 * at most `maxAttempts` times. Model output varies from call to call, and "not a valid requirement" is worth
 * one correction, not the end of the run.
 */
function createRequirementParser({ maxAttempts = 3, ...parserOptions } = {}) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new TypeError('maxAttempts must be a positive integer.');
  return async function parseAndValidate(text, context = {}) {
    let feedback = [];
    for (let attempt = 1; ; attempt += 1) {
      const instructions = feedback.length
        ? `${parserOptions.instructions ?? PARSE_INSTRUCTIONS}\n上一次输出没有通过确定性校验：${feedback.join(' ')}请修正后重新输出，仍然只输出 JSON。`
        : parserOptions.instructions;
      const parsed = await createResponsesParser({ ...parserOptions, instructions })(text, context);
      const validation = validateRequirements(parsed.requirements);
      if (validation.status !== 'invalid' || attempt >= maxAttempts) return parsed;
      feedback = validation.errors;
    }
  };
}

// A revision is parsed against the requirement the board was designed from: the model updates that object.
const REVISION_INSTRUCTIONS = `${PARSE_INSTRUCTIONS}\n这是一次改版。input 是一个 JSON 对象：originalRequest 是用户最初的需求，previousRequirement 是当时整理出的需求对象，revision 是这次的修改要求，answers 是用户对 Agent 提问的回答（可能为空）。请输出修改后的完整需求对象：在 previousRequirement 的基础上只改与修改要求有关的项（数量、接线、电压、功能、约束），其余各项原样保留，功能的 type 和顺序不要变，修改要求没有提到的接线要求不要删除。`;

module.exports = { PARSE_INSTRUCTIONS, REVISION_INSTRUCTIONS, REQUIREMENTS_SCHEMA, createRequirementParser, createResponsesParser };
