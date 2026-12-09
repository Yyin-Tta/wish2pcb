'use strict';

const CASE_B_MISSING_FIELDS = [
  'i2c.sdaGpio', 'i2c.sclGpio', 'i2c.frequencyHz', 'i2c.busCapacitancePF', 'i2c.pullupOhm',
  'sensor.addrNet', 'sensor.alertStrategy', 'sensor.alertGpio', 'sensor.nresetStrategy',
  'power.regulatorPart', 'power.currentBudgetMA', 'programming.interface',
  'pcb.layers', 'pcb.outline', 'pcb.sht30FootprintVerified',
];

const CASE_B_PLAN_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['status', 'missing', 'questions', 'designPlan'],
  properties: {
    status: { type: 'string', enum: ['planned', 'needs_clarification'] },
    missing: { type: 'array', items: { type: 'string', enum: CASE_B_MISSING_FIELDS } },
    questions: { type: 'array', items: { type: 'string' } },
    designPlan: {
      type: ['object', 'null'], additionalProperties: false,
      required: ['schemaVersion', 'mcu', 'sensor', 'components', 'decisions', 'confirmations', 'assumptions'],
      properties: {
        schemaVersion: { type: 'integer', enum: [1] },
        mcu: {
          type: 'object', additionalProperties: false, required: ['part', 'pinToNet'],
          properties: { part: { type: 'string' }, pinToNet: { type: 'object', additionalProperties: { type: 'string' } } },
        },
        sensor: {
          type: 'object', additionalProperties: false, required: ['part', 'pinToNet'],
          properties: {
            part: { type: 'string' },
            pinToNet: { type: 'object', additionalProperties: { type: 'string' } },
          },
        },
        components: { type: 'object', additionalProperties: { type: 'object' } },
        decisions: {
          type: 'object', additionalProperties: false,
          required: ['i2c', 'sensor', 'power', 'programming', 'pcb'],
          properties: {
            i2c: { type: 'object', additionalProperties: false, required: ['sdaGpio', 'sclGpio', 'frequencyHz', 'busCapacitancePF', 'pullupOhm'], properties: { sdaGpio: { type: ['string', 'null'] }, sclGpio: { type: ['string', 'null'] }, frequencyHz: { type: ['number', 'null'] }, busCapacitancePF: { type: ['number', 'null'] }, pullupOhm: { type: ['number', 'null'] } } },
            sensor: { type: 'object', additionalProperties: false, required: ['addrNet', 'alertStrategy', 'alertGpio', 'nresetStrategy'], properties: { addrNet: { type: ['string', 'null'], enum: ['VDD', 'VSS', null] }, alertStrategy: { type: ['string', 'null'], enum: ['NC', 'GPIO', null] }, alertGpio: { type: ['string', 'null'] }, nresetStrategy: { type: ['string', 'null'], enum: ['NC', 'RESET_PULLUP', null] } } },
            power: { type: 'object', additionalProperties: false, required: ['regulatorPart', 'currentBudgetMA'], properties: { regulatorPart: { type: ['string', 'null'] }, currentBudgetMA: { type: ['number', 'null'] } } },
            programming: { type: 'object', additionalProperties: false, required: ['interface'], properties: { interface: { type: ['string', 'null'], enum: ['USB', 'UART', 'NONE', null] } } },
            pcb: { type: 'object', additionalProperties: false, required: ['layers', 'outline', 'sht30FootprintVerified'], properties: { layers: { type: ['integer', 'null'] }, outline: { type: ['string', 'null'] }, sht30FootprintVerified: { type: ['boolean', 'null'] } } },
          },
        },
        confirmations: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['field', 'quote'], properties: { field: { type: 'string', enum: CASE_B_MISSING_FIELDS }, quote: { type: 'string' } } } },
        assumptions: { type: 'array', items: { type: 'string' } },
      },
    },
  },
};

/** Model-backed planning only. Deterministic validation remains the authority and no EDA is called here. */
function createCaseBSht30Planner({ apiKey = process.env.OPENAI_API_KEY, model = process.env.OPENAI_MODEL, baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1', fetchImpl = fetch, timeoutMs = 60000 } = {}) {
  if (!apiKey || !model) throw new Error('需要配置 OPENAI_API_KEY 与 OPENAI_MODEL。');
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/responses`;
  return async function planCaseB(requirements, { requestText = '' } = {}) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model,
        instructions: [
          '你是 wish2pcb 的案例 B 规划器，只做规划，不调用 EDA，不声称已创建工程。',
          '目标器件是 SHT30-DIS。按其已知引脚定义给出 pinToNet：1 SDA、2 ADDR 必须由用户明确选 VDD 或 VSS、3 ALERT 可 NC 或 ALERT、4 SCL、5 VDD、6 nRESET 可 NC 或 RESET_PULLUP、7 R 接 VSS、8 VSS、9 EPAD 接 VSS。',
          'designPlan 必须同时包含 MCU 与 SHT30 两者。MCU 使用 ESP32-C3-MINI-1-H4X，pinToNet 按模块焊盘号给出；只有用户明确指定或澄清确认的 GPIO 用途才映射，未确认信号必须先提问，不得自行分配。' +
          '只填写用户输入或已给定要求能确定的外围元件。不要猜测 MCU GPIO、地址 strap、I2C 频率/总线电容/上拉值、电源拓扑、器件料号或物理布局。未知项放入 missing/questions；无法形成完整计划时 status=needs_clarification 且 designPlan=null。',
          '100nF VDD-VSS 去耦可以声明，但 placement 仅作意图，不能当作实际几何验证。结构化结果不代表电气安全或可制造性签核。',
          'designPlan.decisions 必须逐项记录设计决策；用户未确认或资料未核实时必须填 null，不能从常见做法推测。只有用户明确给定的 GPIO/电源料号等才填入。若填写 pullupOhm，components 必须分别列出 SDA/SCL 到 VDD 的同阻值 pullup；若填写 regulatorPart，components 必须列出对应 partNumber 的 regulator。' +
          'programming.interface=USB 时，ESP32-C3 pad 26/27 必须分别映射到 USB_D-/USB_D+；interface=UART 时 pad 30/31 必须分别映射到 UART_RX/UART_TX。confirmations 中每个非空的 designPlan.decisions 字段都必须有一条对应记录，quote 必须逐字摘自 userRequest；不可伪造或改写引用。只对用户实际表达并能定位原文的决策填值，引用只能证明出处存在，不替代语义审查。missing 只能填写 JSON Schema 枚举中的字段路径，不要写自然语言结论或已知事实；自然语言问题只放 questions。计划完整时 missing 和 questions 必须为空。只输出符合 JSON Schema 的对象。',
        ].join('\n'),
        input: JSON.stringify({ userRequest: requestText, requirements }),
        text: { format: { type: 'json_schema', name: 'case_b_sht30_plan', strict: true, schema: CASE_B_PLAN_SCHEMA } },
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`模型 API HTTP ${response.status}: ${payload.error?.message ?? 'request failed'}`);
    const outputText = payload.output_text ?? (payload.output ?? []).flatMap(item => item.content ?? []).find(part => part.type === 'output_text')?.text;
    if (typeof outputText !== 'string') throw new Error('模型响应缺少 output_text。');
    let result;
    try { result = JSON.parse(outputText); } catch { throw new Error('模型规划输出不是有效 JSON。'); }
    if (result.status === 'needs_clarification') {
      const questions = Array.isArray(result.questions) && result.questions.length ? result.questions : ['规划器未给出可回答的澄清问题；请补充完整设计约束。'];
      return { status: 'needs_clarification', missing: Array.isArray(result.missing) ? result.missing : [], questions };
    }
    if (result.status !== 'planned' || !result.designPlan) {
      return { status: 'needs_clarification', missing: ['designPlan'], questions: ['模型未能提供完整的 MCU + SHT30 设计计划。'] };
    }
    if (result.missing?.length || result.questions?.length) {
      return {
        status: 'needs_clarification',
        missing: Array.isArray(result.missing) ? result.missing : [],
        questions: Array.isArray(result.questions) && result.questions.length ? result.questions : ['计划仍有未关闭字段，请完成澄清后重试。'],
      };
    }
    return { status: 'planned', designPlan: result.designPlan };
  };
}

module.exports = { CASE_B_MISSING_FIELDS, CASE_B_PLAN_SCHEMA, createCaseBSht30Planner };
