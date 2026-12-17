'use strict';

const { onboardDevice } = require('../src/device-onboarding');
const { askOnTerminal } = require('../src/cli-clarify');

const USAGE = '用法：npm run agent:device:env -- --session SESSION_ID (--lcsc C编号 | --query "器件型号") [--datasheet PDF链接或路径 | --from-symbol] [--clarify]';
const VALUE_OPTIONS = ['--session', '--lcsc', '--query', '--datasheet'];

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === '--clarify') options.clarify = true;
    // The library holds the part but no datasheet for it: learn it from its symbol and what the model knows of the part.
    else if (item === '--from-symbol') options.fromSymbol = true;
    else if (VALUE_OPTIONS.includes(item)) {
      options[item.slice(2)] = argv[++index];
      if (!options[item.slice(2)]) throw new Error(`${item} requires a value.`);
    } else throw new Error(`Unknown option: ${item}`);
  }
  if (!options.session) throw new Error(`Missing --session. ${USAGE}`);
  if (!options.lcsc && !options.query) throw new Error(`需要 --lcsc 或 --query 之一. ${USAGE}`);
  return options;
}

(async () => {
  const options = parseArgs(process.argv.slice(2));
  const result = await onboardDevice(
    { sessionId: options.session, lcsc: options.lcsc, query: options.query, datasheet: options.datasheet, fromSymbol: options.fromSymbol },
    { askClarification: options.clarify ? askOnTerminal : undefined },
  );
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (['learned', 'learned_needs_review', 'needs_clarification'].includes(result.status)) return;
  process.exitCode = result.status === 'unsupported' ? 3 : 2;
})().catch(error => {
  process.stderr.write(`${JSON.stringify({ status: 'unavailable', error: error.message }, null, 2)}\n`);
  process.exitCode = 2;
});
