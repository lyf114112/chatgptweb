const assert = require('assert');
const test = require('node:test');

test('getDevSpaceCliPath returns local CLI path when @waishnav/devspace is installed', () => {
  // Can't import getDevSpaceCliPath directly (it's module-private),
  // so we verify the observable behavior: launchService requires successfully
  // and the local CLI file actually exists.
  const fs = require('fs');
  const path = require('path');
  const cliPath = path.join(__dirname, '..', 'node_modules', '@waishnav', 'devspace', 'dist', 'cli.js');
  assert.ok(fs.existsSync(cliPath), `Local DevSpace CLI should exist at ${cliPath}`);
});

test('launchService module loads without error', () => {
  // Should not throw, which means all imports resolve
  const ls = require('../server/services/launchService');
  assert.ok(ls, 'launchService should load');
  assert.strictEqual(typeof ls.startup, 'function');
  assert.strictEqual(typeof ls.shutdown, 'function');
});
