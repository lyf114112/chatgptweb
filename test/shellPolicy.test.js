const assert = require('assert');
const test = require('node:test');

const shellPolicy = require('../server/modules/shellPolicy');

const allowedRoots = ['E:\\AI\\PPT', 'D:\\work\\project'];
const cwd = 'E:\\AI\\PPT\\demo';
const requireApproval = { approvalMode: shellPolicy.APPROVAL_MODES.REQUIRE_APPROVAL };
const agentApproved = { approvalMode: shellPolicy.APPROVAL_MODES.AGENT_APPROVED };
const fullAccess = { approvalMode: shellPolicy.APPROVAL_MODES.FULL_ACCESS };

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
    const decision = shellPolicy.buildShellDecision(classification, requireApproval);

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

  assert.strictEqual(shellPolicy.buildShellDecision(classification, requireApproval).decision, 'approval');
  assert.strictEqual(shellPolicy.buildShellDecision(classification, agentApproved).decision, 'allow');
  assert.strictEqual(shellPolicy.buildShellDecision(classification, fullAccess).decision, 'allow');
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
  assert.strictEqual(shellPolicy.buildShellDecision(classification, requireApproval).decision, 'approval');
  assert.strictEqual(shellPolicy.buildShellDecision(classification, agentApproved).decision, 'approval');
  assert.strictEqual(shellPolicy.buildShellDecision(classification, fullAccess).decision, 'allow');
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
    assert.strictEqual(shellPolicy.buildShellDecision(classification, requireApproval).decision, 'approval', command);
    assert.strictEqual(shellPolicy.buildShellDecision(classification, agentApproved).decision, 'approval', command);
    assert.strictEqual(shellPolicy.buildShellDecision(classification, fullAccess).decision, 'allow', command);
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
  assert.strictEqual(shellPolicy.buildShellDecision(outside, agentApproved).decision, 'deny');

  const devspace = shellPolicy.classifyShellCommand('rm C:\\Users\\罗云飞\\.devspace\\auth.json', cwd, allowedRoots);
  assert.strictEqual(devspace.blocked, true);
  assert.match(devspace.reason, /敏感|sensitive/i);
});


test('normalizes shell policy session state conservatively', () => {
  assert.deepStrictEqual(shellPolicy.normalizeShellPolicyState({}), {
    approvalMode: shellPolicy.APPROVAL_MODES.REQUIRE_APPROVAL,
    approvalModeLabel: '要求核准',
    writeSessionEnabled: false,
    approvalTimeoutMs: 120000,
  });

  assert.deepStrictEqual(shellPolicy.normalizeShellPolicyState({ writeSessionEnabled: true, approvalTimeoutMs: 500 }), {
    approvalMode: shellPolicy.APPROVAL_MODES.AGENT_APPROVED,
    approvalModeLabel: '代我核准',
    writeSessionEnabled: true,
    approvalTimeoutMs: 10000,
  });

  assert.deepStrictEqual(shellPolicy.normalizeShellPolicyState({ approvalMode: shellPolicy.APPROVAL_MODES.FULL_ACCESS }), {
    approvalMode: shellPolicy.APPROVAL_MODES.FULL_ACCESS,
    approvalModeLabel: '完整存取权',
    writeSessionEnabled: true,
    approvalTimeoutMs: 120000,
  });
});

// ==========================================
// 安全绕过防护测试
// ==========================================

test('compound commands with shell control chars are NOT treated as readonly', () => {
  const commands = [
    'ls && rm -rf old-build',
    'git status; rm -rf old-build',
    'cat README.md && python rewrite.py',
    'pwd || mkdir test',
  ];

  for (const command of commands) {
    const classification = shellPolicy.classifyShellCommand(command, cwd, allowedRoots);
    const decision = shellPolicy.buildShellDecision(classification, requireApproval);

    assert.notStrictEqual(
      classification.category, 'readonly',
      `compound command should not be readonly: ${command}`
    );
    assert.strictEqual(
      classification.requiresWriteAuthorization, true,
      `compound command should require write auth: ${command}`
    );
    assert.strictEqual(
      decision.decision, 'approval',
      `compound command should require approval in require-approval mode: ${command}`
    );
  }
});

test('node -e / --eval are NOT treated as readonly (script execution)', () => {
  const commands = [
    'node -e "require(\'fs\').writeFileSync(\'x.txt\',\'hi\')"',
    'node --eval "console.log(1)"',
  ];

  for (const command of commands) {
    const classification = shellPolicy.classifyShellCommand(command, cwd, allowedRoots);
    const decision = shellPolicy.buildShellDecision(classification, requireApproval);

    assert.notStrictEqual(classification.category, 'readonly', command);
    assert.strictEqual(classification.requiresWriteAuthorization, true, command);
    assert.strictEqual(decision.decision, 'approval', command);
  }
});

test('find with -delete or -exec is NOT treated as readonly', () => {
  const commands = [
    'find . -delete',
    'find . -exec rm {} \\;',
    'find . -ok rm {} \\;',
  ];

  for (const command of commands) {
    const classification = shellPolicy.classifyShellCommand(command, cwd, allowedRoots);
    const decision = shellPolicy.buildShellDecision(classification, requireApproval);

    assert.notStrictEqual(classification.category, 'readonly', command);
    assert.strictEqual(classification.requiresWriteAuthorization, true, command);
    assert.strictEqual(decision.decision, 'approval', command);
  }
});

test('simple find (no destructive flags) is still readonly', () => {
  const classification = shellPolicy.classifyShellCommand('find . -name "*.js"', cwd, allowedRoots);
  assert.strictEqual(classification.category, 'find-safe');
  assert.strictEqual(classification.requiresWriteAuthorization, false);
});

test('redirect to system directory is blocked directly, not just requiring approval', () => {
  const classification = shellPolicy.classifyShellCommand(
    'echo hi > C:\\Windows\\Temp\\x',
    cwd,
    allowedRoots
  );
  assert.strictEqual(classification.blocked, true,
    'redirect to system dir should be blocked');
  assert.match(classification.reason || '', /敏感|sensitive|root/i,
    'should mention sensitive path or root');
});

test('redirect to .devspace auth.json is blocked directly', () => {
  const classification = shellPolicy.classifyShellCommand(
    'echo hi > C:\\Users\\xxx\\.devspace\\auth.json',
    cwd,
    allowedRoots
  );
  assert.strictEqual(classification.blocked, true,
    'redirect to .devspace/auth.json should be blocked');
});

// ==========================================
// Critical 2: Shell meta-syntax bypass tests
// ==========================================

test('pipe to shell interpreter is NOT readonly (cat | bash)', () => {
  const classification = shellPolicy.classifyShellCommand('cat script.sh | bash', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', 'pipe to bash should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval', 'should require approval in require-approval mode');
});

test('pipe to sh is NOT readonly', () => {
  const classification = shellPolicy.classifyShellCommand('cat script.sh | sh', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly');
  assert.strictEqual(decision.decision, 'approval');
});

test('command substitution $() is NOT readonly (echo $(rm -rf))', () => {
  const classification = shellPolicy.classifyShellCommand('echo $(rm -rf old-build)', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', '$() should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('backtick command substitution is NOT readonly (ls `rm -rf`)', () => {
  const classification = shellPolicy.classifyShellCommand('ls `rm -rf old-build`', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', 'backticks should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('embedded newline bypass is NOT readonly (ls\\nrm -rf)', () => {
  const classification = shellPolicy.classifyShellCommand('ls\nrm -rf old-build', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', 'embedded newline should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('pipe to xargs is NOT readonly (grep | xargs rm)', () => {
  const classification = shellPolicy.classifyShellCommand('grep x file | xargs rm -f', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', 'pipe to xargs should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('any pipe with a mutating right side is NOT readonly', () => {
  const commands = [
    'rg foo | rm -rf old-build',
    'ls | npm run clean',
    'cat file | sed -i s/a/b/ target.txt',
  ];

  for (const command of commands) {
    const classification = shellPolicy.classifyShellCommand(command, cwd, allowedRoots);
    const decision = shellPolicy.buildShellDecision(classification, requireApproval);

    assert.strictEqual(classification.category, 'compound-shell', command);
    assert.strictEqual(classification.requiresWriteAuthorization, true, command);
    assert.strictEqual(decision.decision, 'approval', command);
  }
});

test('pipe to python interpreter is NOT readonly', () => {
  const classification = shellPolicy.classifyShellCommand('cat data.json | python3 process.py', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', 'pipe to python should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('background separator & is NOT readonly (echo & rm)', () => {
  const classification = shellPolicy.classifyShellCommand('echo hello & rm -rf old-build', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', 'background & should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('bare ampersand without spaces is NOT readonly', () => {
  const classification = shellPolicy.classifyShellCommand('echo hi&rm -rf old-build', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.strictEqual(classification.category, 'compound-shell');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

// ==========================================
// Important 1: npm run restricted whitelist
// ==========================================

test('npm run clean is NOT readonly (can delete files)', () => {
  const classification = shellPolicy.classifyShellCommand('npm run clean', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', 'npm run clean should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('npm run build is NOT readonly (writes dist)', () => {
  const classification = shellPolicy.classifyShellCommand('npm run build', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', 'npm run build should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('npm run lint IS still readonly (explicitly allowed)', () => {
  const classification = shellPolicy.classifyShellCommand('npm run lint', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.strictEqual(classification.category, 'readonly', 'npm run lint should remain readonly');
  assert.strictEqual(decision.decision, 'allow');
});

test('npm run typecheck IS still readonly', () => {
  const classification = shellPolicy.classifyShellCommand('npm run typecheck', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.strictEqual(classification.category, 'readonly');
  assert.strictEqual(decision.decision, 'allow');
});

test('npm test IS still readonly', () => {
  const classification = shellPolicy.classifyShellCommand('npm test', cwd, allowedRoots);
  assert.strictEqual(classification.category, 'readonly');
});

test('npm ls IS still readonly', () => {
  const classification = shellPolicy.classifyShellCommand('npm ls --depth=0', cwd, allowedRoots);
  assert.strictEqual(classification.category, 'readonly');
});

test('npm audit fix variants are NOT readonly', () => {
  const commands = [
    'npm audit fix',
    'npm audit --fix',
  ];

  for (const command of commands) {
    const classification = shellPolicy.classifyShellCommand(command, cwd, allowedRoots);
    const decision = shellPolicy.buildShellDecision(classification, requireApproval);

    assert.notStrictEqual(classification.category, 'readonly', command);
    assert.strictEqual(classification.requiresWriteAuthorization, true, command);
    assert.strictEqual(decision.decision, 'approval', command);
  }
});

// ==========================================
// Important 2: Git readonly whitelist tightened
// ==========================================

test('git branch -D feature is NOT readonly (deletes branch)', () => {
  const classification = shellPolicy.classifyShellCommand('git branch -D feature', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', 'git branch -D should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('git branch readonly flags plus delete flag is NOT readonly', () => {
  const classification = shellPolicy.classifyShellCommand('git branch -a -D feature', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('git config user.name hacked is NOT readonly (writes config)', () => {
  const classification = shellPolicy.classifyShellCommand('git config user.name hacked', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', 'git config write should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('git remote add origin URL is NOT readonly (writes remote)', () => {
  const classification = shellPolicy.classifyShellCommand('git remote add origin https://example.com', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', 'git remote add should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('git tag -d v1.0.0 is NOT readonly (deletes tag)', () => {
  const classification = shellPolicy.classifyShellCommand('git tag -d v1.0.0', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.notStrictEqual(classification.category, 'readonly', 'git tag -d should not be readonly');
  assert.strictEqual(classification.requiresWriteAuthorization, true);
  assert.strictEqual(decision.decision, 'approval');
});

test('git remote -v IS still readonly', () => {
  const classification = shellPolicy.classifyShellCommand('git remote -v', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.strictEqual(classification.category, 'readonly');
  assert.strictEqual(decision.decision, 'allow');
});

test('git remote (alone) IS still readonly', () => {
  const classification = shellPolicy.classifyShellCommand('git remote', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.strictEqual(classification.category, 'readonly');
  assert.strictEqual(decision.decision, 'allow');
});

test('git branch --list IS still readonly', () => {
  const classification = shellPolicy.classifyShellCommand('git branch --list', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.strictEqual(classification.category, 'readonly');
  assert.strictEqual(decision.decision, 'allow');
});

test('git branch -a IS still readonly', () => {
  const classification = shellPolicy.classifyShellCommand('git branch -a', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.strictEqual(classification.category, 'readonly');
  assert.strictEqual(decision.decision, 'allow');
});

test('git config --list IS still readonly', () => {
  const classification = shellPolicy.classifyShellCommand('git config --list', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.strictEqual(classification.category, 'readonly');
  assert.strictEqual(decision.decision, 'allow');
});

test('git stash list IS still readonly', () => {
  const classification = shellPolicy.classifyShellCommand('git stash list', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.strictEqual(classification.category, 'readonly');
  assert.strictEqual(decision.decision, 'allow');
});

test('git tag --list IS still readonly', () => {
  const classification = shellPolicy.classifyShellCommand('git tag --list', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.strictEqual(classification.category, 'readonly');
  assert.strictEqual(decision.decision, 'allow');
});

test('git tag -l IS still readonly', () => {
  const classification = shellPolicy.classifyShellCommand('git tag -l', cwd, allowedRoots);
  const decision = shellPolicy.buildShellDecision(classification, requireApproval);

  assert.strictEqual(classification.category, 'readonly');
  assert.strictEqual(decision.decision, 'allow');
});

