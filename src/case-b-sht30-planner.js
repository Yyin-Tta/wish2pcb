'use strict';

const CASE_B_PLAN_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['status', 'missing', 'questions', 'designPlan'],
  properties: {
    status: { type: 'string', enum: ['planned', 'needs_clarification'] },
    missing: { type: 'array', items: { type: 'string' } },
    questions: { type: 'array', items: { type: 'string' } },
    designPlan: {
      type: ['object', 'null'], additionalProperties: false,
      required: ['schemaVersion', 'sensor', 'components', 'assumptions'],
      properties: {
        schemaVersion: { type: 'integer', enum: [1] },
        sensor: {
          type: 'object', additionalProperties: false, required: ['part', 'pinToNet'],
          properties: {
            part: { type: 'string' },
            pinToNet: { type: 'object', additionalProperties: { type: 'string' } },
          },
        },
        components: { type: 'object', additionalProperties: { type: 'object' } },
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
          '只填写用户输入或已给定要求能确定的外围元件。不要猜测 MCU GPIO、地址 strap、I2C 频率/总线电容/上拉值、电源拓扑、器件料号或物理布局。未知项放入 missing/questions；无法形成完整计划时 status=needs_clarification 且 designPlan=null。',
          '100nF VDD-VSS 去耦可以声明，但 placement 仅作意图，不能当作实际几何验证。结构化结果不代表电气安全或可制造性签核。',
          '只输出符合 JSON Schema 的对象。',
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
      return { status: 'needs_clarification', missing: result.missing, questions: result.questions };
    }
    if (result.status !== 'planned' || !result.designPlan) {
      return { status: 'needs_clarification', missing: ['designPlan'], questions: ['模型未能提供完整的 SHT30 设计计划。'] };
    }
    return { status: 'planned', designPlan: result.designPlan };
  };
}

module.exports = { CASE_B_PLAN_SCHEMA, createCaseBSht30Planner };
