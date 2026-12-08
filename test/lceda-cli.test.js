'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCliEnvelope } = require('../src/lceda-cli');

test('CLI response parser handles GBK output and leading console whitespace', () => {
  const before = Buffer.from('{"ok":true,"value":[{"query":"');
  const chineseGbk = Buffer.from([0xc5, 0xc5, 0xd5, 0xeb]); // 排针
  const after = Buffer.from('","total":1}]}');
  const parsed = parseCliEnvelope(Buffer.concat([Buffer.from('\r\r\n'), before, chineseGbk, after]));
  assert.equal(parsed[0].total, 1);
  assert.equal(parsed[0].query, '排针');
});

test('CLI response parser handles UTF-8 when the child process inherits a UTF-8 output mode', () => {
  const parsed = parseCliEnvelope(Buffer.from(JSON.stringify({ ok: true, value: { label: '器件搜索' } }), 'utf8'));
  assert.equal(parsed.label, '器件搜索');
});

test('CLI response parser surfaces API-level failures even when process exit is zero', () => {
  assert.throws(
    () => parseCliEnvelope(Buffer.from(JSON.stringify({ ok: false, error: { message: 'session missing' } }), 'utf8')),
    /session missing/,
  );
});
