'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runRequest } = require('../src/agent');

const model = { provider: 'fixture', name: 'test-parser', version: '1' };

test('D: orchestration stops before EDA execution when model output needs clarification', async () => {
  let executeCalls = 0;
  const result = await runRequest({
    text: '做一个 USB-C 供电小板',
    parseRequest: async () => ({
      model,
      requirements: {
        schemaVersion: 1,
        description: 'USB-C 供电小板',
        power: { inputVoltageV: 5 },
        functions: [{ type: 'indicator_led', count: 1 }],
      },
    }),
    executeRequirements: async () => { executeCalls += 1; },
  });
  assert.equal(result.status, 'needs_clarification');
  assert.equal(result.model.name, 'test-parser');
  assert.equal(executeCalls, 0);
});

test('valid parsed requirements reach the injected executor only after validation', async () => {
  let received;
  const result = await runRequest({
    text: 'USB-C 供电，3.3V，一个 LED',
    parseRequest: async text => ({
      model,
      requirements: {
        schemaVersion: 1,
        description: text,
        power: { inputVoltageV: 5, outputVoltageV: 3.3 },
        functions: [{ type: 'indicator_led', count: 1 }],
      },
    }),
    executeRequirements: async requirements => {
      received = requirements;
      return { adapter: 'test-only', wroteToEda: false };
    },
  });
  assert.equal(result.status, 'failed');
  assert.equal(received.power.outputVoltageV, 3.3);
  assert.equal(result.execution.wroteToEda, false);
  assert.match(result.executionContractError, /终态 status/);
});

test('model provenance is mandatory for auditable runs', async () => {
  const result = await runRequest({
    text: 'hello',
    parseRequest: async () => ({ requirements: {} }),
  });
  assert.equal(result.status, 'invalid');
  assert.match(result.errors[0], /provider、name 和 version/);
});
