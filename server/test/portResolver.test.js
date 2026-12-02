const test = require('node:test');
const assert = require('node:assert/strict');

const { getNextAvailablePort } = require('../src/config/portResolver');

test('returns the next free port if the preferred port is busy', () => {
  assert.equal(getNextAvailablePort(5000, new Set([5000])), 5001);
});

test('keeps the preferred port when it is free', () => {
  assert.equal(getNextAvailablePort(5000, new Set()), 5000);
});
