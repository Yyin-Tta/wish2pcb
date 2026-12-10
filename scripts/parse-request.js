'use strict';
const { runRequest } = require('../src/agent');
const { createRequirementParser } = require('../src/openai-responses');

(async () => {
  const text = process.argv.slice(2).join(' ').trim();
  if (!text) throw new Error('用法：npm run agent:parse -- "硬件需求"');
  const result = await runRequest({ text, parseRequest: createRequirementParser() });
  console.log(JSON.stringify(result, null, 2));
  if (['invalid', 'unavailable'].includes(result.status)) process.exitCode = 2;
})().catch(error => {
  console.error(JSON.stringify({ status: 'unavailable', error: error.message }, null, 2));
  process.exitCode = 2;
});
