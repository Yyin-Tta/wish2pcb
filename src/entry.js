'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { summarizeRun } = require('./run-summary');

const RECORD_ROOT = path.join(__dirname, '..', 'out', 'design-runs');

/** The arguments the design and revision entries share: a session, a sentence, who answers questions, how many attempts. */
function parseEntryArgs(argv, { usage, recordRequired = false }) {
  const options = { text: [] };
  const valueOptions = ['--session', '--dialogue', '--max-eda-attempts', '--of'];
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === '--clarify' || item === '--simulate-user') options[item.slice(2)] = true;
    else if (valueOptions.includes(item)) {
      options[item.slice(2)] = argv[++index];
      if (!options[item.slice(2)]) throw new Error(`${item} requires a value.`);
    } else if (item.startsWith('--')) throw new Error(`Unknown option: ${item}`);
    else options.text.push(item);
  }
  if (!options.session) throw new Error(`Missing --session. ${usage}`);
  if (!options.text.join(' ').trim()) throw new Error(`Missing the request text. ${usage}`);
  if (recordRequired && !options.of) throw new Error(`Missing --of. ${usage}`);
  const modes = ['clarify', 'simulate-user', 'dialogue'].filter(mode => options[mode]);
  if (modes.length > 1) throw new Error(`--clarify, --simulate-user and --dialogue each answer the Agent's questions; pick one. ${usage}`);
  const maxEdaAttempts = options['max-eda-attempts'] === undefined ? 3 : Number(options['max-eda-attempts']);
  if (!Number.isInteger(maxEdaAttempts) || maxEdaAttempts < 1) throw new Error(`--max-eda-attempts must be a positive integer. ${usage}`);
  return { session: options.session, text: options.text.join(' ').trim(), mode: modes[0] ?? null, dialogueFile: options.dialogue ?? null, maxEdaAttempts, of: options.of ?? null };
}

/**
 * Writes the record the developer role reads (the model's output round by round, the dialogue, the full result,
 * and the design that was delivered, if any), prints the summary a person reads, and sets the exit code:
 * 0 exported, 3 the Agent needs an answer and nobody gives it, 2 anything else.
 */
function finishRun({ kind, request, options, result, failure, rounds, user, delivered = null, revision = null }) {
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const recordDirectory = path.join(RECORD_ROOT, runId);
  fs.mkdirSync(recordDirectory, { recursive: true });
  const dialogue = typeof user?.dialogue === 'function' ? user.dialogue() : null;
  const record = path.join(recordDirectory, 'design-run.json');
  fs.writeFileSync(record, `${JSON.stringify({
    runId,
    kind,
    request,
    of: revision?.record ?? null,
    options: { mode: options.mode, maxEdaAttempts: options.maxEdaAttempts },
    status: failure ? 'unavailable' : result.status,
    failure,
    result,
    rounds,
    dialogue,
    delivered,
  }, null, 2)}\n`, 'utf8');
  if (failure) throw new Error(failure);

  const summary = summarizeRun(result, { request: kind === 'revision' ? { original: revision.request, revision: request } : request, revision });
  // A replay that was asked something the recording does not hold says so here instead of improvising an answer.
  summary.dialogue = dialogue ? { rounds: dialogue.rounds, ...(dialogue.userModel ? { userModel: dialogue.userModel } : {}), ...(dialogue.mismatches?.length ? { replayMismatches: dialogue.mismatches } : {}) } : null;
  process.stdout.write(`${JSON.stringify({ ...summary, record }, null, 2)}\n`);
  if (result.status === 'manufacturing_exported') return;
  process.exitCode = result.status === 'needs_clarification' && !user ? 3 : 2;
}

module.exports = { parseEntryArgs, finishRun };
