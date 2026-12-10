'use strict';

const { runRequest } = require('../src/agent');
const { createResponsesParser } = require('../src/openai-responses');
const { askOnTerminal } = require('../src/cli-clarify');
const { CASE_A_BASELINE_REQUIREMENTS, REVISION_INSTRUCTIONS, REVISION_SCHEMA, planRevision, validateRevisionPlan } = require('../src/case-c-revision-plan');
const { PLACEMENT_FAULTS } = require('../src/case-c-actions');
const { createCaseCExecutor } = require('../src/case-c-eda-executor');

const USAGE = '用法：npm run agent:case-c:env -- --session SESSION_ID --project PROJECT_UUID --schematic SCHEMATIC_UUID --pcb PCB_UUID --board BOARD_NAME "把 LED 换成两个"';
const VALUE_OPTIONS = ['--session', '--project', '--schematic', '--pcb', '--board', '--fault'];

function parseArgs(argv) {
  const options = {};
  const requestParts = [];
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === '--clarify') options.clarify = true;
    else if (VALUE_OPTIONS.includes(item)) {
      options[item.slice(2)] = argv[++index];
      if (!options[item.slice(2)]) throw new Error(`${item} requires a value.`);
    } else if (item.startsWith('--')) throw new Error(`Unknown option: ${item}`);
    else requestParts.push(item);
  }
  for (const key of ['session', 'project', 'schematic', 'pcb', 'board']) {
    if (!options[key]) throw new Error(`Missing --${key}. ${USAGE}`);
  }
  if (options.fault !== undefined && !Object.hasOwn(PLACEMENT_FAULTS, options.fault)) {
    throw new Error(`--fault must be one of: ${Object.keys(PLACEMENT_FAULTS).join(', ')}. It deliberately breaks a disposable project.`);
  }
  options.text = requestParts.join(' ').trim();
  if (!options.text) throw new Error(USAGE);
  return options;
}

(async () => {
  const { session, project, schematic, pcb, board, fault, clarify, text } = parseArgs(process.argv.slice(2));
  const result = await runRequest({
    text,
    parseRequest: async requestText => {
      const revision = await createResponsesParser({
        schema: REVISION_SCHEMA,
        schemaName: 'hardware_revision',
        instructions: REVISION_INSTRUCTIONS,
        input: () => JSON.stringify({ userRequest: requestText, currentFunctions: CASE_A_BASELINE_REQUIREMENTS.functions }),
      })(requestText);
      return { model: revision.model, requirements: CASE_A_BASELINE_REQUIREMENTS, revision: revision.requirements };
    },
    planDesign: (requirements, { revision }) => planRevision(requirements, revision),
    validateDesignPlan: validateRevisionPlan,
    executeRequirements: createCaseCExecutor({
      sessionId: session,
      target: { projectId: project, schematicUuid: schematic, pcbUuid: pcb, boardName: board },
      fault,
    }),
    askClarification: clarify ? askOnTerminal : undefined,
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (['needs_clarification', 'manufacturing_exported'].includes(result.status)) return;
  if (['unsupported', 'verification_failed', 'failed_partial_write', 'failed'].includes(result.status)) process.exitCode = 3;
  else process.exitCode = 2;
})().catch(error => {
  process.stderr.write(`${JSON.stringify({ status: 'unavailable', error: error.message }, null, 2)}\n`);
  process.exitCode = 2;
});
