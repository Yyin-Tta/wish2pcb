'use strict';
const { runRequest } = require('../src/agent');
const { createResponsesParser } = require('../src/openai-responses');
const { createCaseBSht30Planner } = require('../src/case-b-sht30-planner');
const { validateCaseBDesignPlan } = require('../src/case-b-design-plan');

(async () => {
  const text = process.argv.slice(2).join(' ').trim();
  if (!text) throw new Error('用法：npm run agent:case-b -- "ESP32-C3 + SHT30 温湿度板需求"');
  const result = await runRequest({ text, parseRequest: createResponsesParser(), planDesign: createCaseBSht30Planner(), validateDesignPlan: validateCaseBDesignPlan });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!['needs_clarification', 'validated'].includes(result.status)) process.exitCode = 2;
})().catch(error => {
  process.stderr.write(`${JSON.stringify({ status: 'unavailable', error: error.message }, null, 2)}\n`);
  process.exitCode = 2;
});
