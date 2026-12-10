'use strict';

const { createResponsesParser } = require('./openai-responses');
const { AGENT_VERIFIABLE_FIELDS } = require('./case-b-design-plan');
const { ESP32_C3_MINI_1_H4X, SHT30_DIS, TLV75533, sizeI2cPullup } = require('./device-knowledge');

/** Decisions the Agent has to verify itself (e.g. against the live library) instead of asking the user. */
const AGENT_VERIFIED_FIELDS = AGENT_VERIFIABLE_FIELDS;
/** The only functions the Case B template can design for, each backed by an audited device entry. */
const TEMPLATE_FUNCTIONS = Object.freeze({ mcu_esp32c3: ESP32_C3_MINI_1_H4X, i2c_temperature_sensor: SHT30_DIS });

function matchCaseBTemplate(requirements) {
  const types = (requirements?.functions ?? []).map(fn => fn.type);
  const unsupported = types.filter(type => !Object.hasOwn(TEMPLATE_FUNCTIONS, type));
  if (unsupported.length) {
    return { supported: false, reason: `案例 B 模板只支持 ESP32-C3 加 I2C 温湿度传感器，暂不支持：${unsupported.join('、')}。不认识的器件可以先让 Agent 入库（npm run agent:device -- --session <会话> --query "<器件型号>"），入库后还需要对应的模板才能生成设计。` };
  }
  const absent = Object.keys(TEMPLATE_FUNCTIONS).filter(type => !types.includes(type));
  return absent.length
    ? { supported: false, reason: `案例 B 模板需要同时包含 ESP32-C3 主控和 I2C 温湿度传感器，当前缺少：${absent.join('、')}。` }
    : { supported: true };
}

const INTENT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['facts'],
  properties: { facts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['field', 'value', 'quote'], properties: {
    field: { type: 'string', enum: [
      'i2c.sdaGpio', 'i2c.sclGpio', 'i2c.frequencyHz', 'i2c.busCapacitancePF', 'i2c.pullupOhm', 'sensor.addrNet', 'sensor.alertStrategy', 'sensor.alertGpio',
      'sensor.nresetStrategy', 'power.regulatorPart', 'power.currentBudgetMA', 'programming.interface', 'pcb.layers', 'pcb.outline', 'pcb.sht30FootprintVerified', 'proposalAccepted',
    ] },
    value: { type: ['string', 'number', 'boolean'] },
    quote: { type: 'string' },
  } } } },
};

const INTENT_INSTRUCTIONS = [
  '你是 wish2pcb 的意图抽取器，只做抽取，不做硬件设计，不调用 EDA。',
  'input 是 JSON：userRequest 是用户原话（可能带有之前对话里用户自己的回答），options 列出枚举类字段可取的值。GPIO 一律规范成 options.gpio 里的写法。',
  '从 userRequest 中找出用户对下列字段的明确决定，每条输出 field、规范后的 value，以及逐字连续摘自 userRequest 的 quote。用户没有明确表达的不要输出，不要用常识补充。',
  '特殊字段 proposalAccepted：当用户表示接受 Agent 此前提出的建议方案（例如“按建议”“可以”“就按这个”）时，输出 value=true 和对应原文。',
  '只输出符合 JSON Schema 的对象。',
].join('\n');

const INTENT_OPTIONS = Object.freeze({
  gpio: Object.keys(ESP32_C3_MINI_1_H4X.gpioPads),
  'sensor.addrNet': ['VDD', 'VSS'], 'sensor.alertStrategy': ['NC', 'GPIO'], 'sensor.nresetStrategy': ['NC', 'RESET_PULLUP'], 'programming.interface': ['USB', 'UART', 'NONE'],
});

const oneOf = allowed => value => allowed.includes(value);
const positive = max => value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max;
const nonEmptyString = value => typeof value === 'string' && value.trim().length > 0;
const normalizeGpio = value => `GPIO${/^(?:GPIO|IO)-?(\d{1,2})$/i.exec(value)?.[1]}`;
const isGpio = value => typeof value === 'string' && Object.hasOwn(ESP32_C3_MINI_1_H4X.gpioPads, normalizeGpio(value));
const gpioRule = { valid: isGpio, normalize: normalizeGpio };

/** What counts as a valid user-stated value per decision field; anything else is treated as unstated. */
const FIELD_RULES = Object.freeze({
  'i2c.sdaGpio': gpioRule, 'i2c.sclGpio': gpioRule, 'sensor.alertGpio': gpioRule,
  'i2c.frequencyHz': { valid: positive(SHT30_DIS.i2cMaxHz) }, 'i2c.busCapacitancePF': { valid: positive(1e6) }, 'i2c.pullupOhm': { valid: positive(1e9) },
  'sensor.addrNet': { valid: oneOf(['VDD', 'VSS']) }, 'sensor.alertStrategy': { valid: oneOf(['NC', 'GPIO']) }, 'sensor.nresetStrategy': { valid: oneOf(['NC', 'RESET_PULLUP']) },
  'power.regulatorPart': { valid: nonEmptyString }, 'power.currentBudgetMA': { valid: positive(1e6) },
  'programming.interface': { valid: oneOf(['USB', 'UART', 'NONE']) },
  'pcb.layers': { valid: value => Number.isInteger(value) && value >= 1 }, 'pcb.outline': { valid: nonEmptyString },
  'pcb.sht30FootprintVerified': { valid: value => typeof value === 'boolean' },
});

const kOhm = value => `${Number((value / 1000).toFixed(2))} kΩ`;

/** Defaults the Agent proposes wherever the user did not decide; each line names the document it rests on. */
function buildProposals(stated) {
  const user = field => stated.get(field)?.value;
  const esp = ESP32_C3_MINI_1_H4X;
  const pullup = sizeI2cPullup({ vddV: esp.supply.typV, frequencyHz: user('i2c.frequencyHz') ?? 100000, busCapacitancePF: user('i2c.busCapacitancePF') ?? 100 });
  const proposals = [
    { field: 'i2c.sdaGpio', value: 'GPIO0', label: 'SDA', basis: '避开 strap、USB、UART、JTAG 引脚（ESP32-C3 表 3-1、表 4-1、图 9-1）' },
    { field: 'i2c.sclGpio', value: 'GPIO1', label: 'SCL', basis: '同 SDA' },
    { field: 'i2c.frequencyHz', value: 100000, label: 'I2C 频率', basis: 'SHT30 支持到 1 MHz，100 kHz 最稳妥' },
    { field: 'i2c.busCapacitancePF', value: 100, label: '总线电容估算', basis: '假设传感器紧邻 MCU、走线很短，布局后需复核' },
    { field: 'i2c.pullupOhm', value: pullup.chosenOhm, label: 'SDA/SCL 上拉', basis: `按频率和电容算得 Rp 应在 ${kOhm(pullup.minOhm)}–${kOhm(pullup.maxOhm)}（NXP UM10204 §7.1）` },
    { field: 'sensor.addrNet', value: 'VSS', label: 'SHT30 ADDR', basis: 'ADDR 不得悬空，接 VSS 为地址 0x44（SHT30 表 7、表 8）' },
    { field: 'sensor.alertStrategy', value: 'NC', label: 'SHT30 ALERT', basis: '不用时悬空（SHT30 表 7）' },
    { field: 'sensor.nresetStrategy', value: 'NC', label: 'SHT30 nRESET', basis: '不用时悬空（SHT30 表 7）' },
    { field: 'power.regulatorPart', value: TLV75533.partNumber, label: '稳压器', basis: '3.3 V/500 mA；ESP32-C3 要求外部电源能提供 ≥0.5 A（表 6-2）' },
    { field: 'power.currentBudgetMA', value: TLV75533.currentMA, unit: ' mA', label: '电源预算', basis: '等于稳压器额定值，峰值热耗散仍需复核' },
    { field: 'programming.interface', value: 'USB', label: '下载接口', basis: '模组内置 USB Serial/JTAG（IO18/IO19），不需要外部下载电路' },
    { field: 'pcb.layers', value: 2, unit: ' 层', label: '层数', basis: '项目目前只验证过两层板' },
    { field: 'pcb.outline', value: '25.4x25.4mm', label: '板框', basis: '与案例 A 相同的临时矩形，天线净空在 PCB 阶段处理' },
  ].map(proposal => ({ ...proposal, value: user(proposal.field) ?? proposal.value }));
  if (user('sensor.alertStrategy') === 'GPIO') proposals.push({ field: 'sensor.alertGpio', value: 'GPIO3', label: 'ALERT GPIO', basis: '避开 strap、USB、UART、JTAG 引脚' });
  if (stated.has('pcb.sht30FootprintVerified')) proposals.push({ field: 'pcb.sht30FootprintVerified', value: true, label: 'SHT30 封装', basis: 'Agent 已按数据手册焊盘图核对库封装' });
  return proposals;
}

function renderProposal(unconfirmed) {
  const text = value => value === 100000 ? '100 kHz' : value === 100 ? '100 pF' : typeof value === 'number' && value >= 1000 ? kOhm(value) : String(value);
  return [
    '建议按下面的方案设计，破折号后是依据。回复“按建议”全部采用，或说明要改哪一项：',
    ...unconfirmed.map((proposal, index) => `  ${index + 1}. ${proposal.label}=${text(proposal.value)}${proposal.unit ?? ''} —— ${proposal.basis}`),
  ].join('\n');
}

/**
 * Turn user-stated facts (each with a verbatim quote) into a complete Case B plan.
 * Pin maps and application circuits come from the device knowledge, never from the model.
 */
function compileCaseBPlan(facts, requestText, { agentVerifications = [] } = {}) {
  const stated = new Map();
  // What the Agent verified itself needs no quote from the user.
  for (const verification of agentVerifications) {
    if (verification?.value === true && AGENT_VERIFIED_FIELDS.has(verification.field)) stated.set(verification.field, { value: true, verifiedBy: verification });
  }
  let acceptanceQuote = null;
  for (const fact of Array.isArray(facts) ? facts : []) {
    // A quote the user never typed proves nothing, so the "fact" counts as unstated.
    if (!fact || typeof fact.quote !== 'string' || !fact.quote.trim() || !requestText.includes(fact.quote)) continue;
    if (fact.field === 'proposalAccepted') { if (fact.value === true) acceptanceQuote ??= fact.quote; continue; }
    const rule = FIELD_RULES[fact.field];
    if (rule?.valid(fact.value)) stated.set(fact.field, { value: rule.normalize ? rule.normalize(fact.value) : fact.value, quote: fact.quote });
  }

  const proposals = buildProposals(stated);
  const unconfirmed = proposals.filter(proposal => !stated.has(proposal.field));
  if (unconfirmed.length && !acceptanceQuote) {
    return {
      status: 'needs_clarification',
      missing: ['proposal'],
      questions: [renderProposal(unconfirmed)],
      proposal: proposals.map(({ field, value, label, basis }) => ({ field, value, label, basis, needsConfirmation: !stated.has(field) })),
    };
  }
  const decision = Object.fromEntries(proposals.map(proposal => {
    const fact = stated.get(proposal.field);
    if (fact?.verifiedBy) return [proposal.field, { value: proposal.value, source: 'agent verification', quote: null, basis: `${fact.verifiedBy.method}：${fact.verifiedBy.evidence}` }];
    return [proposal.field, fact
      ? { value: proposal.value, source: 'user', quote: fact.quote, basis: '用户指定' }
      : { value: proposal.value, source: 'confirmed default', quote: acceptanceQuote, basis: proposal.basis }];
  }));
  const value = field => decision[field]?.value;
  const esp = ESP32_C3_MINI_1_H4X;
  const padOf = gpio => esp.gpioPads[gpio];
  const signalPads = { SDA: padOf(value('i2c.sdaGpio')), SCL: padOf(value('i2c.sclGpio')) };
  if (value('sensor.alertStrategy') === 'GPIO') signalPads.ALERT = padOf(value('sensor.alertGpio'));
  const programming = { USB: { 'USB_D-': esp.usb.dMinusPad, 'USB_D+': esp.usb.dPlusPad }, UART: { UART_RX: esp.uart.rxdPad, UART_TX: esp.uart.txdPad } }[value('programming.interface')];
  const netsByPad = new Map();
  for (const [net, pad] of Object.entries({ ...signalPads, ...(programming ?? {}) })) {
    if (netsByPad.has(pad)) return { status: 'invalid', reason: `两个信号不能共用模组焊盘 ${pad}（${netsByPad.get(pad)} 与 ${net}）。` };
    netsByPad.set(pad, net);
  }

  const mcuPins = Object.fromEntries(Object.entries(esp.pins).map(([pad, signal]) => [pad, ['GND', '3V3', 'NC'].includes(signal) ? signal : 'NC']));
  mcuPins[Object.entries(esp.pins).find(([, signal]) => signal === 'EN')[0]] = 'EN';
  for (const [pad, net] of netsByPad) mcuPins[pad] = net;
  const resetPullup = value('sensor.nresetStrategy') === 'RESET_PULLUP';
  const capacitor = (valueNF, between, extra, basis) => ({ kind: 'capacitor', valueNF, between, ...extra, basis });
  const designPlan = {
    schemaVersion: 1,
    mcu: { part: 'ESP32-C3-MINI-1-H4X', supplierPart: esp.supplierPart, pinToNet: mcuPins },
    sensor: { part: 'SHT30-DIS', supplierPart: SHT30_DIS.supplierPart, pinToNet: {
      '1': 'SDA', '2': value('sensor.addrNet'), '3': value('sensor.alertStrategy') === 'GPIO' ? 'ALERT' : 'NC', '4': 'SCL', '5': 'VDD',
      '6': resetPullup ? 'RESET_PULLUP' : 'NC', '7': 'VSS', '8': 'VSS', '9': 'VSS',
    } },
    components: {
      C1: capacitor(SHT30_DIS.decouplingNF, ['VDD', 'VSS'], { placement: 'near_sensor' }, `SHT30 ${SHT30_DIS.decouplingSource}`),
      R1: { kind: 'pullup', line: 'SDA', to: 'VDD', resistanceOhm: value('i2c.pullupOhm') },
      R2: { kind: 'pullup', line: 'SCL', to: 'VDD', resistanceOhm: value('i2c.pullupOhm') },
      U2: { kind: 'regulator', partNumber: value('power.regulatorPart') },
      R3: { kind: 'resistor', role: 'en_pullup', from: 'EN', to: '3V3', resistanceOhm: esp.enable.pullupOhm, basis: `ESP32-C3 ${esp.enable.source}` },
      C2: capacitor(esp.enable.capNF, ['EN', 'GND'], {}, `ESP32-C3 ${esp.enable.source}`),
      C3: capacitor(esp.decouplingNF[0], ['3V3', 'GND'], { placement: 'near_module' }, `ESP32-C3 ${esp.decouplingSource}`),
      C4: capacitor(esp.decouplingNF[1], ['3V3', 'GND'], { placement: 'near_module' }, `ESP32-C3 ${esp.decouplingSource}`),
      ...(resetPullup ? { R4: { kind: 'resistor', role: 'nreset_pullup', from: 'nRESET', to: 'VDD', resistanceOhm: 10000, basis: 'SHT30 表 7：R ≥ 2 kΩ' } } : {}),
    },
    decisions: {
      i2c: { sdaGpio: value('i2c.sdaGpio'), sclGpio: value('i2c.sclGpio'), frequencyHz: value('i2c.frequencyHz'), busCapacitancePF: value('i2c.busCapacitancePF'), pullupOhm: value('i2c.pullupOhm') },
      sensor: { addrNet: value('sensor.addrNet'), alertStrategy: value('sensor.alertStrategy'), alertGpio: value('sensor.alertGpio') ?? null, nresetStrategy: value('sensor.nresetStrategy') },
      power: { regulatorPart: value('power.regulatorPart'), currentBudgetMA: value('power.currentBudgetMA') },
      programming: { interface: value('programming.interface') },
      pcb: { layers: value('pcb.layers'), outline: value('pcb.outline'), sht30FootprintVerified: value('pcb.sht30FootprintVerified') ?? null },
    },
    confirmations: Object.entries(decision).filter(([field, item]) => typeof item.quote === 'string' && field !== 'sensor.alertGpio')
      .map(([field, item]) => ({ field, quote: item.quote })),
    agentVerifications: agentVerifications.map(({ field, value, method, evidence }) => ({ field, value, method, evidence })),
    assumptions: Object.entries(decision).filter(([, item]) => item.source === 'confirmed default').map(([field, item]) => `${field}=${item.value}：${item.basis}`),
    provenance: Object.entries(decision).map(([field, item]) => ({ field, source: item.source, basis: item.basis, quote: item.quote })),
  };
  return { status: 'planned', designPlan };
}

/** Model-backed planner: the model only extracts user intent; code compiles and confirms the rest. */
function createCaseBPlanner({ apiKey = process.env.OPENAI_API_KEY, model = process.env.OPENAI_MODEL, baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1', fetchImpl = fetch, timeoutMs = 60000, agentVerifications = [] } = {}) {
  const parseIntent = createResponsesParser({
    apiKey, model, baseUrl, fetchImpl, timeoutMs,
    schema: INTENT_SCHEMA, schemaName: 'case_b_intent', instructions: INTENT_INSTRUCTIONS,
    input: requestText => JSON.stringify({ userRequest: requestText, options: INTENT_OPTIONS }),
  });
  return async function planCaseB(requirements, { requestText = '' } = {}) {
    const match = matchCaseBTemplate(requirements);
    if (!match.supported) return { status: 'unsupported', reason: match.reason };
    const parsed = await parseIntent(requestText);
    return compileCaseBPlan(parsed.requirements?.facts, requestText, { agentVerifications });
  };
}

module.exports = { AGENT_VERIFIED_FIELDS, INTENT_SCHEMA, compileCaseBPlan, createCaseBPlanner, matchCaseBTemplate };
