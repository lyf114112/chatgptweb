const assert = require('assert');
const test = require('node:test');

const processManager = require('../server/modules/processManager');

test('environment check does not stop a running DevSpace listener', async () => {
  const originalCleanup = processManager.cleanupDevSpacePort;
  let cleanupCalled = false;
  processManager.cleanupDevSpacePort = async () => {
    cleanupCalled = true;
    return true;
  };

  delete require.cache[require.resolve('../server/services/envCheckService')];
  const envCheckService = require('../server/services/envCheckService');

  try {
    await envCheckService.check();
    assert.strictEqual(cleanupCalled, false);
  } finally {
    processManager.cleanupDevSpacePort = originalCleanup;
    delete require.cache[require.resolve('../server/services/envCheckService')];
  }
});
