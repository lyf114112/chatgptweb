const assert = require('assert');
const test = require('node:test');
const fs = require('fs');
const path = require('path');

test('DevSpace patch file exists at patches/@waishnav+devspace+1.0.2.patch', () => {
  const patchPath = path.join(__dirname, '..', 'patches', '@waishnav+devspace+1.0.2.patch');
  assert.ok(fs.existsSync(patchPath), `Patch file not found at ${patchPath}`);
});

test('DevSpace patch contains preflight URL env var check', () => {
  const patchPath = path.join(__dirname, '..', 'patches', '@waishnav+devspace+1.0.2.patch');
  const content = fs.readFileSync(patchPath, 'utf8');
  assert.ok(content.includes('DEVSPACE_CONSOLE_POLICY_URL'), 'patch should reference DEVSPACE_CONSOLE_POLICY_URL');
  assert.ok(content.includes('DEVSPACE_CONSOLE_POLICY_TOKEN'), 'patch should reference DEVSPACE_CONSOLE_POLICY_TOKEN');
  assert.ok(content.includes('preflight'), 'patch should call preflight endpoint');
  assert.ok(content.includes('blocked by policy'), 'patch should block commands by policy');
  assert.ok(content.includes('fetch') || content.includes('http.request') || content.includes('https.request'), 'patch should use fetch or http.request');
});

test('DevSpace patch modifies runShellTool', () => {
  const patchPath = path.join(__dirname, '..', 'patches', '@waishnav+devspace+1.0.2.patch');
  const content = fs.readFileSync(patchPath, 'utf8');
  assert.ok(content.includes('runShellTool'), 'patch should modify runShellTool');
  assert.ok(content.includes('pi-tools.js'), 'patch should target pi-tools.js');
});

test('DevSpace patch uses fail-closed logic (only explicit allow passes)', () => {
  const patchPath = path.join(__dirname, '..', 'patches', '@waishnav+devspace+1.0.2.patch');
  const content = fs.readFileSync(patchPath, 'utf8');
  assert.ok(content.includes('response.ok'), 'patch should check response.ok (HTTP status)');
  assert.ok(content.includes('ok !== true'), 'patch should check result.ok !== true');
  assert.ok(content.includes('decision !== \'allow\''), 'patch should check decision !== allow');
  assert.ok(!content.includes('decision === \'deny\''), 'patch should NOT only check decision === deny');
});

test('DevSpace patch allows directory-level shell operations in tool guidance', () => {
  const patchPath = path.join(__dirname, '..', 'patches', '@waishnav+devspace+1.0.2.patch');
  const serverPath = path.join(__dirname, '..', 'node_modules', '@waishnav', 'devspace', 'dist', 'server.js');
  const content = fs.readFileSync(patchPath, 'utf8');
  const serverContent = fs.readFileSync(serverPath, 'utf8');

  assert.ok(content.includes('directory-level operations'), 'patch should mention directory-level operations');
  assert.ok(content.includes('mkdir') && content.includes('mv') && content.includes('rename') && content.includes('rmdir'),
    'patch should name mkdir/mv/rename/rmdir as shell-supported directory operations');
  assert.ok(serverContent.includes('Do not use ${toolNames.shell} to write or rewrite file contents'),
    'runtime guidance should still prohibit shell-based file content writes');
  assert.ok(!serverContent.includes('Do not use ${toolNames.shell} to create or modify files.'),
    'runtime guidance should not globally prohibit shell operations that reorganize directories');
});
