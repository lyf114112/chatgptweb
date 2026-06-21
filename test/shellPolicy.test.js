const assert = require('assert');
const test = require('node:test');

const shellPolicy = require('../server/modules/shellPolicy');

const allowedRoots = ['E:\\AI\\PPT', 'D:\\work\\project'];
const cwd = 'E:\\AI\\PPT\\demo';

test('allows known read-only shell commands by default', () => {
  const commands = [
    'pwd',
    'ls -la',
    'cat README.md',
    'rg "allowedRoots" server',
    'git status --short',
    'node --check server/index.js',
    'node --test test/configManager.test.js',
    'npm test',
  ];

  for (const command of commands) {
    const classification = shellPolicy.classifyShellCommand(command, cwd, allowedRoots);
    const decision = shellPolicy.buildShellDecision(classification, { writeSessionEnabled: false });

    assert.strictEqual(decision.decision, 'allow', command);
    assert.strictEqual(classification.requiresWriteAuthorization, false, command);
  }
});

test('classifies mkdir inside an allowed root as low risk write', () => {
  const classification = shellPolicy.classifyShellCommand('mkdir new-folder', cwd, allowedRoots);

  assert.strictEqual(classification.category, 'mkdir');
  assert.strictEqual(classification.risk, 'low');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(classification.requiresApproval, false);
  assert.deepStrictEqual(classification.affectedPaths.map(p => p.path), ['E:\\AI\\PPT\\demo\\new-folder']);

  assert.strictEqual(shellPolicy.buildShellDecision(classification, { writeSessionEnabled: false }).decision, 'deny');
  assert.strictEqual(shellPolicy.buildShellDecision(classification, { writeSessionEnabled: true }).decision, 'allow');
});

test('classifies cp as medium risk and requires approval when recursive', () => {
  const classification = shellPolicy.classifyShellCommand('cp -r src backup', cwd, allowedRoots);

  assert.strictEqual(classification.category, 'cp');
  assert.strictEqual(classification.risk, 'medium');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(classification.requiresApproval, true);
  assert.deepStrictEqual(classification.affectedPaths.map(p => p.path), [
    'E:\\AI\\PPT\\demo\\src',
    'E:\\AI\\PPT\\demo\\backup',
  ]);
  assert.strictEqual(shellPolicy.buildShellDecision(classification, { writeSessionEnabled: true }).decision, 'approval');
});

test('classifies mv rm sed in-place and python scripts as high risk writes', () => {
  const cases = [
    ['mv old-name new-name', 'mv', 'high'],
    ['rm -rf old-build', 'rm', 'destructive'],
    ['sed -i s/foo/bar/g README.md', 'sed-in-place', 'high'],
    ['python scripts/rewrite.py', 'script-write', 'high'],
  ];

  for (const [command, category, risk] of cases) {
    const classification = shellPolicy.classifyShellCommand(command, cwd, allowedRoots);

    assert.strictEqual(classification.category, category, command);
    assert.strictEqual(classification.risk, risk, command);
    assert.strictEqual(classification.requiresWriteAuthorization, true, command);
    assert.strictEqual(classification.requiresApproval, true, command);
    assert.strictEqual(shellPolicy.buildShellDecision(classification, { writeSessionEnabled: true }).decision, 'approval', command);
  }
});

test('classifies shell redirection tee and heredocs as high risk writes', () => {
  const commands = [
    'echo hi > README.md',
    'echo hi >> README.md',
    'printf hi | tee README.md',
    'cat <<EOF > generated.txt\nhi\nEOF',
  ];

  for (const command of commands) {
    const classification = shellPolicy.classifyShellCommand(command, cwd, allowedRoots);

    assert.strictEqual(classification.category, 'shell-write', command);
    assert.strictEqual(classification.risk, 'high', command);
    assert.strictEqual(classification.requiresApproval, true, command);
  }
});

test('denies commands that operate outside allowed roots or inside sensitive dirs', () => {
  const outside = shellPolicy.classifyShellCommand('rm -rf C:\\Windows\\Temp\\x', cwd, allowedRoots);
  assert.strictEqual(outside.blocked, true);
  assert.strictEqual(shellPolicy.buildShellDecision(outside, { writeSessionEnabled: true }).decision, 'deny');

  const devspace = shellPolicy.classifyShellCommand('rm C:\\Users\\罗云飞\\.devspace\\auth.json', cwd, allowedRoots);
  assert.strictEqual(devspace.blocked, true);
  assert.match(devspace.reason, /敏感|sensitive/i);
});


test('normalizes shell policy session state conservatively', () => {
  assert.deepStrictEqual(shellPolicy.normalizeShellPolicyState({}), {
    writeSessionEnabled: false,
    approvalTimeoutMs: 120000,
  });

  assert.deepStrictEqual(shellPolicy.normalizeShellPolicyState({ writeSessionEnabled: true, approvalTimeoutMs: 500 }), {
    writeSessionEnabled: true,
    approvalTimeoutMs: 10000,
  });
});
