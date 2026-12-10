'use strict';
const { runRequest } = require('../src/agent');
const { createResponsesParser } = require('../src/openai-responses');
const { SHT30_DIS, withDeviceKnowledge } = require('../src/device-knowledge');
const { verifyFootprint } = require('../src/footprint-verification');
const { AGENT_VERIFIED_FIELDS, createCaseBPlanner } = require('../src/case-b-planner');
const { validateCaseBDesignPlan } = require('../src/case-b-design-plan');
const { askOnTerminal } = require('../src/cli-clarify');

(async () => {
  const args = process.argv.slice(2);
  const sessionIndex = args.indexOf('--session');
  const sessionId = sessionIndex >= 0 ? args[sessionIndex + 1] : undefined;
  if (sessionIndex >= 0 && !sessionId) throw new Error('--session requires an alive lceda-pro session ID.');
  const text = args.filter((item, index) => item !== '--clarify' && item !== '--session' && index !== sessionIndex + 1).join(' ').trim();
  if (!text) throw new Error('用法：npm run agent:case-b -- [--session SESSION_ID] [--clarify] "ESP32-C3 + SHT30 温湿度板需求"');

  // With a live EDA session the Agent verifies the SHT30 footprint itself instead of leaving it as an open item.
  let footprintCheck = null;
  let agentVerifications = [];
  if (sessionId) {
    footprintCheck = verifyFootprint(SHT30_DIS, { sessionId });
    if (footprintCheck.ok) {
      agentVerifications = [{ field: 'pcb.sht30FootprintVerified', value: true, method: footprintCheck.method, evidence: `按 ${footprintCheck.datasheet} 核对库封装，${footprintCheck.totalChecks} 项检查全部通过` }];
    }
  }

  const parseRequirements = createResponsesParser();
  const result = await runRequest({
    text,
    parseRequest: async requestText => {
      const parsed = await parseRequirements(requestText);
      return { ...parsed, requirements: withDeviceKnowledge(parsed.requirements) };
    },
    planDesign: createCaseBPlanner({ agentVerifications }),
    validateDesignPlan: validateCaseBDesignPlan,
    // Never ask the user for something the Agent is supposed to verify itself.
    askClarification: clarifyPrompt(args),
  });
  process.stdout.write(`${JSON.stringify({ ...result, ...(footprintCheck ? { footprintCheck } : {}) }, null, 2)}\n`);
  if (!['needs_clarification', 'validated'].includes(result.status)) process.exitCode = result.status === 'unsupported' ? 3 : 2;

  function clarifyPrompt(argv) {
    if (!argv.includes('--clarify')) return undefined;
    return async clarification => (clarification.missing.every(field => AGENT_VERIFIED_FIELDS.has(field)) ? '' : askOnTerminal(clarification));
  }
})().catch(error => {
  process.stderr.write(`${JSON.stringify({ status: 'unavailable', error: error.message }, null, 2)}\n`);
  process.exitCode = 2;
});
