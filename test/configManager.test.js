const assert = require('assert');
const test = require('node:test');

const configManager = require('../server/modules/configManager');

test('addAllowedRoot appends a new directory without removing existing roots', () => {
  const config = { allowedRoots: ['C:\\work\\one'], publicBaseUrl: 'https://example.com' };
  const result = configManager.addAllowedRootToConfig(config, 'C:\\work\\two');

  assert.deepStrictEqual(result.allowedRoots, ['C:\\work\\one', 'C:\\work\\two']);
  assert.strictEqual(result.publicBaseUrl, 'https://example.com');
});

test('addAllowedRoot does not duplicate existing directories', () => {
  const config = { allowedRoots: ['C:\\work\\one'] };
  const result = configManager.addAllowedRootToConfig(config, 'C:\\work\\one');

  assert.deepStrictEqual(result.allowedRoots, ['C:\\work\\one']);
});

test('removeAllowedRoot removes only the selected directory', () => {
  const config = { allowedRoots: ['C:\\work\\one', 'C:\\work\\two'] };
  const result = configManager.removeAllowedRootFromConfig(config, 'C:\\work\\one');

  assert.deepStrictEqual(result.allowedRoots, ['C:\\work\\two']);
});
