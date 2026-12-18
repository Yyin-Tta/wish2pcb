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
      required: ['inputVoltageV', 'outputVoltageV', 'outputCurrentA', 'adjustableOutputV'],
      properties: {
        inputVoltageV: { type: ['number', 'null'] }, outputVoltageV: { type: 'array', items: { type: 'number' } },
        outputCurrentA: { type: ['number', 'null'] },
        adjustableOutputV: { type: ['object', 'null'], additionalProperties: false, required: ['min', 'max'], properties: { min: { type: 'number' }, max: { type: 'number' } } },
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
  '- functions：用户要求的功能，每项 {type, count, device}。type 是含义明确的 snake_case 功能 ID（例如 indicator_led、mcu_esp32c3、i2c_temperature_humidity_sensor），不要把器件名称直接当功能 ID；count 是用户明确说出的、要装在板上的这个功能或器件的个数（“10 个灯”记 10，“三个按键”记 3），用户没有说个数时记 1；声道数、路数、通道数不是 count（“双声道”“四路电机”“剩下的输出当开关输出”各是一项功能，记 1）；针数和拨位也不是 count（“8 针排针引出”是一个 8 针的排针，“4 位拨码开关输入”是一个 4 位的开关）：记 1，针数或位数写进 type（如 pin_header_8pin、dip_switch_4pos）。device 是用户为这个功能点名、并且要装在这块板上的器件型号或类别，按原文写（如 "ESP32-C3"、"SHT30"、"LED"），只写一个，没有点名则为 null。板子要去驱动、连接或配合的板外东西不是 device（电机、喇叭、灯带、要下载程序的目标板），由 type 表达，device 填 null；“能直接给 … 下载程序”“兼容 …”“可以接 …”是功能的说明，只记一条功能，不是点名器件，也不是接线要求。给板上其他电路供电的事项（USB-C 供电、稳压、LDO）只写在 power 里，不要列为 functions；但这块板本身就是一个电源时（例如“稳压电源板”），稳压输出是它的功能，要列为一条（如 regulated_power_supply）。',
  '- connections：用户明确要求的接线，每项 {from:{device,pin}, to:{device,pin}}。device、pin 都按原文的写法填，只写名称本身（例如“ALERT 接 GPIO”记为 from {device:null, pin:"ALERT"}、to {device:null, pin:"GPIO"}）；用户没有点名的那一项填 null。device、pin 只写名称本身，不带括号里的说明（不写“RXD（目标板串口）”）；用户只是说明板子要接到哪里、配合什么用时，不是接线要求；用哪种连接器把线引出去（“控制信号用 2.54 mm 排针输入”“电机用 5.0 mm 的 2P 接线端子接”）是功能，写进 functions（如 control_signal_header、motor_terminal），也不是接线要求。接口或总线的名称（I2C、SPI、UART、USB、串口）不是引脚：用户只说板子用到某个接口时（“I2C 温度传感器”），不是接线要求；两端名称相同又没有写明器件的（“SCL 接到 SCL”）也不是。没有接线要求时为 []。',
  '- power：inputVoltageV 是用户明确说出的输入电压，用户说的是一个范围时取最高值（“12–24 V”记为 24），outputVoltageV 是用户明确说出的输出电压列表，单位 V，输出有几路就列几项（“5V 和 3.3V 两路”记为 [5, 3.3]）；outputCurrentA 是用户明确说出的输出电流（稳压板的输出电流、充电板的充电电流），单位 A（“2A”记为 2，“500mA”记为 0.5）；用户说的是一个可调的输出范围时（“输出 5–24 V 可调”），adjustableOutputV 记 { min, max }，outputVoltageV 仍把最低和最高各记一项（[5, 24]）；输出是固定的几路时 adjustableOutputV 为 null。由 USB 或 Type-C 供电、没有说 PD、快充，也没有说电池或宽电压输入时，输入是 5 V，需求里的另一个电压是板上的电源轨，记到 outputVoltageV（“USB-C 供电，3.3V，一个 LED”记输出电压 3.3 V，不记输入电压）。用户没有说的电压、电流填 null，没有说的输出电压列表填 []，禁止猜测。',
  '无法确定的信息填 null，禁止猜测。只输出符合给定 JSON Schema 的对象。此结构化结果不代表电路安全或可制造性签核。',
].join('\n');

// Answers to the Agent's own questions are design details, not new functions. Without this note the parser
// turns "ALERT 接 GPIO" into a function in 1 of 3 runs; with the strict rule it kept to the request in 3 of 3.
const DIALOGUE_NOTE = '（以下是用户与 Agent 的对话：第一行是用户的原始需求，之后每一行是用户对 Agent 提问的回答。\n规则：functions 只从第一行的原始需求中提取。回答行只用于补全被问到的事项：power、constraints 等字段，以及用户在回答里明确给出的接线要求（写入 connections）；回答行里提到的器件、引脚、参数都不是功能，不得写入 functions。接线要求只在用户明确说了把哪个引脚或器件接到哪个引脚或器件时才写，pin 写具体的引脚名；用户只是说明信号从哪里来、由什么提供时（例如“控制信号从我的单片机接进来”），不是接线要求。outputCurrentA 只记电源的输出电流或充电板的充电电流；电机、灯这类负载的工作电流不是电源输出，不写进 power。例外：用户在回答里明确同意更换或放宽第一行里为某个功能点名的器件、种类或封装时（例如“封装不限”“可以换成开关稳压”），把该功能的 device 改成放宽后的名称，不再限定就改成 null；用户在回答里说明某个点名的东西不在板上、从板外接入时（“不用板载灯珠，直接排针外接灯带”），把该功能的 device 改成 null；用户没有同意的保持原样。）\n';

const APIS = ['responses', 'chat'];
const trimSlashes = value => String(value ?? '').replace(/\/+$/, '');

/**
 * A model service as the Agent is configured to call it. `api` is the call style: the Responses API, or chat
 * completions with the JSON Schema asked for in the response format, which is the only style the GLM service
 * answered on 2026-12-11 (its /responses route is a 404). `thinking` is passed to the services that take it.
 */
function modelService({ apiKey = process.env.OPENAI_API_KEY, model = process.env.OPENAI_MODEL, baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1', api = process.env.OPENAI_API ?? 'responses', thinking = process.env.OPENAI_THINKING ?? null } = {}) {
  if (!APIS.includes(api)) throw new TypeError('OPENAI_API 只能是 responses 或 chat。');
  if (thinking !== null && !['enabled', 'disabled'].includes(thinking)) throw new TypeError('OPENAI_THINKING 只能是 enabled 或 disabled。');
  return { apiKey, model, baseUrl: trimSlashes(baseUrl), api, thinking };
}

/** A second model service (FALLBACK_OPENAI_*), for when the first cannot answer. Null when none is configured. */
function fallbackService(env = process.env) {
  if (!env.FALLBACK_OPENAI_API_KEY || !env.FALLBACK_OPENAI_MODEL) return null;
  return modelService({
    apiKey: env.FALLBACK_OPENAI_API_KEY, model: env.FALLBACK_OPENAI_MODEL, baseUrl: env.FALLBACK_OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    api: env.FALLBACK_OPENAI_API ?? 'responses', thinking: env.FALLBACK_OPENAI_THINKING ?? null,
  });
}

// How long the spare service stays first after it had to step in. A primary that is rate-limited or down would
// otherwise be tried, and fail, on every call; after this the primary is tried again.
const FALLBACK_HOLD_MS = 10 * 60 * 1000;
let spareFirstUntil = 0;

// A file goes to a Responses-API service as an upload it refers to by id. Sent as its bytes instead, one such service
// refused it on 2026-12-11: "file_data only accepts images; upload documents ... through the Files API". A PDF is
// offered for layout recognition first, then as plain user data.
async function uploadForRecognition({ pdf, baseUrl, apiKey, fetchImpl, timeoutMs = 120000 }) {
  const failures = [];
  for (const purpose of ['rich_layout_recognition', 'user_data']) {
    const form = new FormData();
    form.append('purpose', purpose);
    form.append('file', new Blob([pdf], { type: 'application/pdf' }), 'datasheet.pdf');
    const response = await fetchImpl(`${trimSlashes(baseUrl)}/files`, { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(timeoutMs) });
    const payload = await response.json().catch(() => ({}));
    if (response.ok && payload.id) return { fileId: payload.id, purpose };
    failures.push(`${purpose}: HTTP ${response.status} ${payload.error?.message ?? ''}`.trim());
  }
  throw new Error(`文件上传失败（${failures.join('；')}）`);
}

// The model's answer as text, whichever call style gave it.
const outputTextOf = (api, payload) => {
  if (api === 'chat') {
    const content = payload.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => (typeof part === 'string' ? part : part?.text ?? '')).join('') : undefined;
  }
  const items = Array.isArray(payload.output) ? payload.output : [];
  return payload.output_text ?? items.flatMap(item => item.content ?? []).find(part => part.type === 'output_text')?.text;
};

// Failures of a model service that pass by themselves: the request was one too many (429), took too long (a timeout),
// or the service stumbled (408, a 5xx, the connection). On 2026-12-12 the primary service was rate-limited whenever
// much was asked of it at once, and each such failure ended a run that had been going for minutes. A call is made
// again after each of these waits; a failure that is none of these, a balance or a bad request, is not tried again.
const TRANSIENT_FAILURE = /HTTP (429|408|5\d\d)\b|aborted due to timeout|timed? ?out|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up/i;
const RETRY_DELAYS_MS = Object.freeze([15000, 30000, 60000, 60000, 60000, 60000]);
// A service that did not answer at all, as against one that answered with a refusal. A spare in this state is not
// waited for: on the night of 2026-12-17 the spare answered "fetch failed" to every call of an evening, and each rate
// limit of the primary cost its run five minutes of waiting for it. The primary is waited for as before.
const UNREACHED = /aborted due to timeout|timed? ?out|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up/i;

function createResponsesParser({ apiKey = process.env.OPENAI_API_KEY, model = process.env.OPENAI_MODEL, baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1', fetchImpl = fetch, timeoutMs = 60000,
  api = process.env.OPENAI_API ?? 'responses', thinking = process.env.OPENAI_THINKING ?? null,
  schema = REQUIREMENTS_SCHEMA,
  schemaName = 'hardware_requirements',
  instructions,
  input = (text, { answers = [] } = {}) => (answers.length ? `${DIALOGUE_NOTE}${[text, ...answers].join('\n')}` : text),
  fallback = fallbackService(),
  retryDelays = RETRY_DELAYS_MS,
  pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
  note = message => console.warn(`[wish2pcb] ${message}`),
} = {}) {
  if (!apiKey || !model) throw new Error('需要配置 OPENAI_API_KEY 与 OPENAI_MODEL。');
  const primary = modelService({ apiKey, model, baseUrl, api, thinking });
  // A spare that is the primary under another name is no spare.
  const spare = fallback && trimSlashes(fallback.baseUrl) !== primary.baseUrl ? fallback : null;
  const endpointOf = service => `${service.baseUrl}/${service.api === 'chat' ? 'chat/completions' : 'responses'}`;

  // The input as the call style takes it. The Agent writes message content the way the Responses API takes it, with
  // the datasheet as a file; a chat-completions service gets it translated, the file as a data URL. A file the
  // message carries as its bytes is uploaded to a Responses-API service first, and goes in by its id.
  const contentFor = async (service, content, uploaded = []) => {
    if (!Array.isArray(content)) return content;
    const converted = [];
    for (const message of content) {
      if (!Array.isArray(message?.content)) { converted.push(message); continue; }
      const parts = [];
      for (const part of message.content) {
        if (service.api !== 'chat' && part?.type === 'input_file' && !part.file_id && part.file_data) {
          const { fileId } = await uploadForRecognition({ pdf: Buffer.from(part.file_data.slice(part.file_data.indexOf(',') + 1), 'base64'), baseUrl: service.baseUrl, apiKey: service.apiKey, fetchImpl, timeoutMs });
          parts.push({ type: 'input_file', file_id: fileId, filename: part.filename ?? 'datasheet.pdf' });
          uploaded.push(fileId);
          continue;
        }
        parts.push(partFor(service, part));
      }
      converted.push({ ...message, content: parts });
    }
    return converted;
  };
  // One part of a message as the call style takes it.
  const partFor = (service, part) => {
    if (service.api === 'chat') {
      if (['input_text', 'text'].includes(part?.type)) return { type: 'text', text: part.text };
      // A file that only exists as an upload on the primary cannot be handed over: answering without it would be
      // worse than failing.
      if (part?.type === 'input_file') {
        if (!part.file_data) throw new Error('附件只以已上传文件的形式存在，这个模型服务取不到它');
        return { type: 'file_url', file_url: { url: part.file_data } };
      }
      return part;
    }
    if (part?.type === 'text') return { type: 'input_text', text: part.text };
    if (part?.type === 'file_url') return { type: 'input_file', file_data: part.file_url?.url ?? '', filename: 'datasheet.pdf' };
    return part;
  };
  const call = async (service, text, context) => {
    const endpoint = endpointOf(service);
    const uploaded = [];
    const content = await contentFor(service, input(text, context, service.api), uploaded);
    const structured = { name: schemaName, strict: true, schema };
    // In chat style the input is one user turn, or the turns the Responses API would have taken (a datasheet and the
    // question about it).
    const turns = Array.isArray(content) && content.every(message => message && typeof message === 'object' && typeof message.role === 'string') ? content : [{ role: 'user', content }];
    const body = service.api === 'chat'
      ? {
        model: service.model,
        messages: [{ role: 'system', content: instructions ?? PARSE_INSTRUCTIONS }, ...turns],
        response_format: { type: 'json_schema', json_schema: structured },
        ...(service.thinking ? { thinking: { type: service.thinking } } : {}),
      }
      : { model: service.model, instructions: instructions ?? PARSE_INSTRUCTIONS, input: content, text: { format: { type: 'json_schema', ...structured } } };
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${service.apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`模型 API HTTP ${response.status}: ${payload.error?.message ?? payload.message ?? 'request failed'}`);
    return { payload, outputText: outputTextOf(service.api, payload), service, uploaded: uploaded.length > 0 };
  };
  // The same call again after a failure that passes by itself, as many times as there are waits.
  const callWithRetries = async (service, text, context) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const answer = await call(service, text, context);
        return attempt ? { ...answer, retried: attempt } : answer;
      } catch (error) {
        const delay = service === primary || !UNREACHED.test(error.message) ? retryDelays[attempt] : undefined;
        if (!(delay > 0) || !TRANSIENT_FAILURE.test(error.message)) throw error;
        note(`${service === primary ? '主模型' : '备用模型'} ${service.model} 这次没能应答（${error.message}），${Math.round(delay / 1000)} 秒后重试。`);
        await pause(delay);
      }
    }
  };

  return async function parseRequest(text, context = {}) {
    // The primary is tried first, unless the spare had to step in recently: then it goes first until the hold ends.
    const spareFirst = Boolean(spare) && Date.now() < spareFirstUntil;
    const order = spare ? (spareFirst ? [spare, primary] : [primary, spare]) : [primary];
    const failures = [];
    let answer = null;
    for (const service of order) {
      try { answer = await callWithRetries(service, text, context); break; } catch (error) { failures.push(error.message); }
    }
    // When both are down the primary's failure leads, and the spare's is named behind it.
    if (!answer) throw new Error(failures.length > 1 ? `${failures[0]}；备用模型也没能应答：${failures[1]}` : failures[0]);
    if (spare) {
      // A primary that timed out is not known to be down: a long answer is no outage. The spare answers that one call
      // and the primary is tried first again on the next. On the night of 2026-12-11 the primary timed out 33 times
      // and was rate-limited 7, and ten minutes of the spare after each one used up the spare's balance.
      const timedOut = /aborted due to timeout|timed? ?out/i.test(failures[0]);
      if (answer.service === spare && !spareFirst && timedOut) {
        note(`主模型 ${primary.model} 没能应答（${failures[0]}），${schemaName} 这次由备用模型 ${spare.model} 应答。`);
      } else if (answer.service === spare && !spareFirst) {
        spareFirstUntil = Date.now() + FALLBACK_HOLD_MS;
        note(`主模型 ${primary.model} 没能应答（${failures[0]}），${schemaName} 这次由备用模型 ${spare.model} 应答；接下来十分钟先用备用模型。`);
      } else if (answer.service === primary && spareFirst) spareFirstUntil = 0;
    }
    const { payload, outputText, service } = answer;
    // A response with no text in it ends a run, so it says what the service did send: its status, why it stopped, and
    // what the output holds. A real run of an LED lamp ended here after six rounds of design.
    if (typeof outputText !== 'string' || !outputText.trim()) {
      const detail = service.api === 'chat'
        ? `finish_reason ${payload.choices?.[0]?.finish_reason ?? '未知'}${payload.choices?.[0]?.message?.reasoning_content ? '，只有思考内容' : ''}；没有 content`
        : `status ${payload.status ?? '未知'}${payload.incomplete_details?.reason ? `，${payload.incomplete_details.reason}` : payload.error?.message ? `，${payload.error.message}` : ''}；${(Array.isArray(payload.output) ? payload.output : []).map(item => item?.type ?? typeof item).join(',').replace(/^(.+)$/, 'output 里是 $1') || '没有 output'}`;
      throw new Error(`模型响应缺少 output_text（${detail}）。`);
    }
    let requirements;
    try { requirements = JSON.parse(outputText); } catch { throw new Error('模型输出不是有效 JSON。'); }
    const name = payload.model ?? service.model;
    // fileBy says a file in this call went to the answering service as an upload, not in the message.
    return { model: { provider: new URL(endpointOf(service)).hostname, name, version: name, responseId: payload.id ?? payload.choices?.[0]?.id ?? null, ...(answer.retried ? { retried: answer.retried } : {}), ...(answer.uploaded ? { fileBy: 'upload' } : {}) }, requirements };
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
      const validation = validateRequirements(parsed.requirements, { requestText: text, answers: context.answers ?? [], ...(context.originalRequest ? { originalRequest: context.originalRequest } : {}) });
      if (validation.status !== 'invalid' || attempt >= maxAttempts) return parsed;
      feedback = validation.errors;
    }
  };
}

// A revision is parsed against the requirement the board was designed from: the model updates that object.
const REVISION_INSTRUCTIONS = `${PARSE_INSTRUCTIONS}\n这是一次改版。input 是一个 JSON 对象：originalRequest 是用户最初的需求，previousRequirement 是当时整理出的需求对象，revision 是这次的修改要求，answers 是用户对 Agent 提问的回答（可能为空）。请输出修改后的完整需求对象：在 previousRequirement 的基础上只改与修改要求有关的项（数量、接线、电压、功能、约束），其余各项原样保留，功能的 type 和顺序不要变，修改要求没有提到的接线要求不要删除。`;

// Tests only: the hold is a property of the process, and a test has to be able to end it.
const spareFirstFor = milliseconds => { spareFirstUntil = milliseconds; };

module.exports = { PARSE_INSTRUCTIONS, REVISION_INSTRUCTIONS, REQUIREMENTS_SCHEMA, createRequirementParser, createResponsesParser, fallbackService, modelService, spareFirstFor, uploadForRecognition };
