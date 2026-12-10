'use strict';

const { runRequest } = require('../src/agent');
const { createRequirementParser } = require('../src/openai-responses');
const { createDesigner } = require('../src/design-agent');
const { createDesignExecutor } = require('../src/design-executor');
const { createDesignLoop } = require('../src/design-loop');
const { validateDesignIr } = require('../src/design-ir');
const { finishRun, parseEntryArgs } = require('../src/entry');
const { deliveredDesign } = require('../src/revision');
const { askOnTerminal } = require('../src/cli-clarify');
const { createDialogueReplay, createSimulatedUser } = require('../src/simulated-user');

const USAGE = '用法：npm run agent:design:env -- --session SESSION_ID "硬件需求" [--clarify | --simulate-user | --dialogue 文件] [--max-eda-attempts N]';

(async () => {
  const options = parseEntryArgs(process.argv.slice(2), { usage: USAGE });
  const rounds = [];
  const designer = createDesigner({ sessionId: options.session, record: round => rounds.push(round) });
  const executeWithFeedback = createDesignLoop({ designer, executor: createDesignExecutor({ sessionId: options.session }), maxEdaAttempts: options.maxEdaAttempts });
  const user = options.mode === 'clarify' ? askOnTerminal
    : options.mode === 'simulate-user' ? createSimulatedUser({ requestText: options.text })
      : options.mode === 'dialogue' ? createDialogueReplay(options.dialogueFile) : null;

  let result = null;
  let failure = null;
  try {
    result = await runRequest({
      text: options.text,
      parseRequest: createRequirementParser(),
      planDesign: designer,
      validateDesignPlan: validateDesignIr,
      executeRequirements: executeWithFeedback,
      ...(user ? { askClarification: user } : {}),
    });
  } catch (error) {
    // A run that crashed is still a run the developer has to be able to read about.
    failure = error.message;
  }

  // What a later revision starts from: null unless the board was delivered.
  finishRun({ kind: 'design', request: options.text, options, result, failure, rounds, user, delivered: result ? deliveredDesign(result, rounds, options.text) : null });
})().catch(error => {
  process.stderr.write(`${JSON.stringify({ status: 'unavailable', error: error.message }, null, 2)}\n`);
  process.exitCode = 2;
});
