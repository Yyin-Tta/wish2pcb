'use strict';

const { runRequest } = require('../src/agent');
const { createResponsesParser } = require('../src/openai-responses');
const { createCaseAExecutor } = require('../src/case-a-eda-executor');
const { matchCaseA } = require('../src/case-a-template');
const { buildCaseAIr, validateDesignIr } = require('../src/case-a-design-ir');

function parseArgs(argv) {
  let sessionId;
  const requestParts = [];
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === '--session') {
      sessionId = argv[++index];
      if (!sessionId) throw new Error('--session requires an alive lceda-pro session ID.');
    } else if (item.startsWith('--')) {
      throw new Error(`Unknown option: ${item}`);
    } else {
      requestParts.push(item);
    }
  }
  const text = requestParts.join(' ').trim();
  if (!text) throw new Error('用法：npm run agent:case-a -- --session SESSION_ID "USB-C 5V 输入，输出 3.3V，驱动一个 LED"');
  if (!sessionId) throw new Error('必须用 --session 指定一个已确认身份的存活 EDA 会话。');
  return { sessionId, text };
}

(async () => {
  const { sessionId, text } = parseArgs(process.argv.slice(2));
  const result = await runRequest({
    text,
    parseRequest: createResponsesParser(),
    planDesign: async requirements => {
      const match = matchCaseA(requirements);
      if (!match.supported) return { status: 'unsupported', reason: match.reason };
      return { status: 'planned', designPlan: buildCaseAIr(requirements) };
    },
    validateDesignPlan: validateDesignIr,
    executeRequirements: createCaseAExecutor({ sessionId }),
  });  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (['needs_clarification', 'schematic_verified', 'pcb_verified', 'manufacturing_exported'].includes(result.status)) return;
  if (['unsupported', 'verification_failed', 'failed_partial_write', 'failed'].includes(result.status)) process.exitCode = 3;
  else if (result.status !== 'validated') process.exitCode = 2;
})().catch(error => {
  process.stderr.write(`${JSON.stringify({ status: 'unavailable', error: error.message }, null, 2)}\n`);
  process.exitCode = 2;
});
