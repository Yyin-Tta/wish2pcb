'use strict';

const { runRequest } = require('../src/agent');
const { createRequirementParser, REVISION_INSTRUCTIONS } = require('../src/openai-responses');
const { createDesigner } = require('../src/design-agent');
const { createInPlaceExecutor } = require('../src/in-place-executor');
const { createDesignLoop } = require('../src/design-loop');
const { validateDesignIr } = require('../src/design-ir');
const { finishRun, parseEntryArgs } = require('../src/entry');
const { deliveredDesign, loadDeliveredDesign } = require('../src/revision');
const { describeRequirements } = require('../src/requirements');
const { askOnTerminal } = require('../src/cli-clarify');
const { createDialogueReplay, createSimulatedUser } = require('../src/simulated-user');

const USAGE = '用法：npm run agent:revise:env -- --session SESSION_ID --of 上一次运行的design-run.json "修改要求" [--clarify | --simulate-user | --dialogue 文件] [--max-eda-attempts N]';

(async () => {
  const options = parseEntryArgs(process.argv.slice(2), { usage: USAGE, recordRequired: true });
  let delivered;
  try {
    delivered = loadDeliveredDesign(options.of);
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ status: 'unavailable', error: error.message }, null, 2)}\n`);
    process.exitCode = 2;
    return;
  }
  const rounds = [];
  const designer = createDesigner({ sessionId: options.session, record: round => rounds.push(round) });
  const executeWithFeedback = createDesignLoop({ designer, executor: createInPlaceExecutor({ sessionId: options.session }), maxEdaAttempts: options.maxEdaAttempts });
  const user = options.mode === 'clarify' ? askOnTerminal
    : options.mode === 'simulate-user' ? createSimulatedUser({ requestText: `${delivered.request}（之后要求：${options.text}）` })
      : options.mode === 'dialogue' ? createDialogueReplay(options.dialogueFile) : null;
  // The revision is parsed against the requirement the board was designed from: the model updates that object.
  const parse = createRequirementParser({
    instructions: REVISION_INSTRUCTIONS,
    input: (text, { answers = [] } = {}) => JSON.stringify({ originalRequest: delivered.request, previousRequirement: delivered.requirements, revision: text, answers }),
  });
  // The request the board was designed for goes with the revision: the requirement keeps what that request asked for.
  const parseRequest = async (text, context) => ({
    ...await parse(text, { ...context, originalRequest: delivered.request }),
    revision: { text, design: delivered, previousLines: describeRequirements(delivered.requirements) },
  });

  let result = null;
  let failure = null;
  try {
    result = await runRequest({
      text: options.text,
      parseRequest,
      planDesign: designer,
      validateDesignPlan: validateDesignIr,
      executeRequirements: executeWithFeedback,
      ...(user ? { askClarification: user } : {}),
    });
  } catch (error) {
    failure = error.message;
  }

  const request = `${delivered.request}\n改版：${options.text}`;
  finishRun({
    kind: 'revision', request, options, result, failure, rounds, user, revision: delivered,
    delivered: result ? deliveredDesign(result, rounds, request) : null,
  });
})().catch(error => {
  process.stderr.write(`${JSON.stringify({ status: 'unavailable', error: error.message }, null, 2)}\n`);
  process.exitCode = 2;
});
