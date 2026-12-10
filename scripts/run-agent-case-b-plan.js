'use strict';
const { runRequest } = require('../src/agent');
const { createResponsesParser } = require('../src/openai-responses');
const { withDeviceKnowledge } = require('../src/device-knowledge');
const { AGENT_VERIFIED_FIELDS, createCaseBPlanner } = require('../src/case-b-planner');
const { validateCaseBDesignPlan } = require('../src/case-b-design-plan');
const { askOnTerminal } = require('../src/cli-clarify');

(async () => {
  const args = process.argv.slice(2);
  const clarify = args.includes('--clarify');
  const text = args.filter(item => item !== '--clarify').join(' ').trim();
  if (!text) throw new Error('用法：npm run agent:case-b -- [--clarify] "ESP32-C3 + SHT30 温湿度板需求"');
  const parseRequirements = createResponsesParser();
  const result = await runRequest({
    text,
    parseRequest: async requestText => {
      const parsed = await parseRequirements(requestText);
      return { ...parsed, requirements: withDeviceKnowledge(parsed.requirements) };
    },
    planDesign: createCaseBPlanner(),
    validateDesignPlan: validateCaseBDesignPlan,
    // Never ask the user for something the Agent is supposed to verify itself.
    askClarification: clarify
      ? async clarification => (clarification.missing.every(field => AGENT_VERIFIED_FIELDS.has(field)) ? '' : askOnTerminal(clarification))
      : undefined,
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!['needs_clarification', 'validated'].includes(result.status)) process.exitCode = 2;
})().catch(error => {
  process.stderr.write(`${JSON.stringify({ status: 'unavailable', error: error.message }, null, 2)}\n`);
  process.exitCode = 2;
});
