'use strict';

let buffered = '';
let waiting = null;

/**
 * One clarification round on the terminal: prints the questions, resolves with the
 * user's single-line answer ('' = none). Extra lines already typed or piped stay
 * buffered for the next round; stdin is paused after each answer so an idle prompt
 * never keeps the process alive.
 */
function askOnTerminal(result) {
  process.stderr.write(`${result.questions.map(question => `- ${question}`).join('\n')}\n> `);
  const line = nextLine();
  if (line !== undefined) return Promise.resolve(line);
  if (process.stdin.readableEnded) return Promise.resolve('');
  return new Promise(resolve => {
    waiting = resolve;
    // stdin only holds the event loop open while an answer is outstanding (ref is absent for file stdin).
    process.stdin.setEncoding('utf8').on('data', onInput).once('end', onEnd).resume();
    process.stdin.ref?.();
  });
}

function nextLine() {
  const index = buffered.indexOf('\n');
  if (index < 0) return undefined;
  const line = buffered.slice(0, index).replace(/\r$/, '');
  buffered = buffered.slice(index + 1);
  return line;
}

function onInput(chunk) {
  buffered += chunk;
  const line = nextLine();
  if (line !== undefined) settle(line);
}

function onEnd() {
  settle(buffered.trim());
  buffered = '';
}

function settle(answer) {
  process.stdin.off('data', onInput).off('end', onEnd).pause();
  process.stdin.unref?.();
  const resolve = waiting;
  waiting = null;
  resolve(answer);
}
module.exports = { askOnTerminal };
