'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

// The prompt runs in a child process so real stdin pipes, pauses, and EOF are exercised.
const script = `
const { askOnTerminal } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'cli-clarify'))});
(async () => {
  const answers = [];
  for (const question of process.argv.slice(1)) {
    answers.push(await askOnTerminal({ questions: [question] }));
    await new Promise(resolve => setTimeout(resolve, 300)); // a model call sits between two rounds
  }
  process.stdout.write(JSON.stringify(answers));
})();`;
const ask = input => {
  const child = spawnSync(process.execPath, ['-e', script, 'Q1', 'Q2'], { input, encoding: 'utf8', timeout: 30000 });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
};

test('clarification prompt consumes piped answers in order, even when a model call delays the next round', () => {
  assert.deepEqual(ask('输出 3.3V\n输入 5V\n'), ['输出 3.3V', '输入 5V']);
});

test('clarification prompt reports no answer once the input is exhausted or absent', () => {
  assert.deepEqual(ask('输出 3.3V\n'), ['输出 3.3V', '']);
  assert.deepEqual(ask(''), ['', '']);
});

test('clarification prompt does not keep the process alive once its answers were read', async () => {
  const child = spawn(process.execPath, ['-e', script, 'Q1', 'Q2'], { stdio: ['pipe', 'pipe', 'inherit'] });
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  const exited = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('process stayed alive on an open stdin')); }, 10000);
    child.once('close', status => { clearTimeout(timer); resolve(status); });
  });
  child.stdin.write('输出 3.3V\n输入 5V\n'); // deliberately left open: no end()
  assert.equal(await exited, 0);
  assert.deepEqual(JSON.parse(stdout), ['输出 3.3V', '输入 5V']);
});
