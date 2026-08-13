const assert = require('assert');
const test = require('node:test');

const shellApprovalService = require('../server/services/shellApprovalService');

// 避免测试间状态干扰
test.beforeEach(() => {
  shellApprovalService.setWriteSession(false);
});

test('default state is require-approval mode', () => {
  const state = shellApprovalService.getPublicState();
  assert.strictEqual(state.approvalMode, shellApprovalService.APPROVAL_MODES.REQUIRE_APPROVAL);
  assert.strictEqual(state.approvalModeLabel, '要求核准');
  assert.strictEqual(state.writeSessionEnabled, false);
  assert.strictEqual(state.pendingCount, 0);
});

test('enabling write session sets start time and keeps existing token', () => {
  const beforeToken = shellApprovalService.getState().sessionToken;
  const state = shellApprovalService.setWriteSession(true);
  assert.strictEqual(state.approvalMode, shellApprovalService.APPROVAL_MODES.AGENT_APPROVED);
  assert.strictEqual(state.writeSessionEnabled, true);
  assert.strictEqual(state.sessionToken, beforeToken, 'token should remain the same');
  assert.ok(state.sessionStartTime, 'start time should exist');
});

test('can switch among explicit approval modes', () => {
  let state = shellApprovalService.setApprovalMode(shellApprovalService.APPROVAL_MODES.FULL_ACCESS);
  assert.strictEqual(state.approvalMode, shellApprovalService.APPROVAL_MODES.FULL_ACCESS);
  assert.strictEqual(state.approvalModeLabel, '完整存取权');
  assert.strictEqual(state.writeSessionEnabled, true);

  state = shellApprovalService.setApprovalMode(shellApprovalService.APPROVAL_MODES.REQUIRE_APPROVAL);
  assert.strictEqual(state.approvalMode, shellApprovalService.APPROVAL_MODES.REQUIRE_APPROVAL);
  assert.strictEqual(state.approvalModeLabel, '要求核准');
  assert.strictEqual(state.writeSessionEnabled, false);
});

test('disabling write session switches to require-approval and rejects all pending', () => {
  shellApprovalService.setWriteSession(true);

  // 创建一个待审批
  shellApprovalService.createPreflight('rm -rf test', { risk: 'destructive', category: 'rm' }, { cwd: '/tmp' });

  assert.strictEqual(shellApprovalService.getPublicState().pendingCount, 1);

  shellApprovalService.setWriteSession(false);

  const state = shellApprovalService.getPublicState();
  assert.strictEqual(state.writeSessionEnabled, false);
  assert.strictEqual(state.pendingCount, 0);
});

test('create preflight returns pending status', () => {
  shellApprovalService.setWriteSession(true);

  const result = shellApprovalService.createPreflight(
    'rm -rf test',
    { risk: 'destructive', category: 'rm' },
    { cwd: '/tmp' }
  );

  assert.ok(result.approvalId, 'should have approvalId');
  assert.strictEqual(result.status, 'pending');
});

test('approve preflight returns allow decision', async () => {
  shellApprovalService.setWriteSession(true);

  const { approvalId } = shellApprovalService.createPreflight(
    'rm -rf test',
    { risk: 'destructive', category: 'rm' },
    { cwd: '/tmp' }
  );

  // 同时等待和批准
  const [waitResult, approveResult] = await Promise.all([
    shellApprovalService.waitForApproval(approvalId),
    Promise.resolve().then(() => shellApprovalService.approveApproval(approvalId)),
  ]);

  assert.strictEqual(waitResult.decision, 'allow');
  assert.strictEqual(approveResult.ok, true);
});

test('reject preflight returns deny decision', async () => {
  shellApprovalService.setWriteSession(true);

  const { approvalId } = shellApprovalService.createPreflight(
    'rm -rf test',
    { risk: 'destructive', category: 'rm' },
    { cwd: '/tmp' }
  );

  const [waitResult, rejectResult] = await Promise.all([
    shellApprovalService.waitForApproval(approvalId),
    Promise.resolve().then(() => shellApprovalService.rejectApproval(approvalId, '用户拒绝')),
  ]);

  assert.strictEqual(waitResult.decision, 'deny');
  assert.strictEqual(rejectResult.ok, true);
});

test('approving non-existent preflight returns error', async () => {
  const result = await shellApprovalService.approveApproval('non-existent-id');
  assert.strictEqual(result.ok, false);
  assert.ok(result.error);
});

test('rejecting non-existent preflight returns error', async () => {
  const result = await shellApprovalService.rejectApproval('non-existent-id');
  assert.strictEqual(result.ok, false);
  assert.ok(result.error);
});

test('double approval of same preflight fails', async () => {
  shellApprovalService.setWriteSession(true);

  const { approvalId } = shellApprovalService.createPreflight(
    'rm -rf test',
    { risk: 'destructive', category: 'rm' },
    { cwd: '/tmp' }
  );

  await shellApprovalService.approveApproval(approvalId);
  const second = await shellApprovalService.approveApproval(approvalId);
  assert.strictEqual(second.ok, false);
  assert.ok(second.error);
});

test('validateToken works correctly', () => {
  const state = shellApprovalService.getState();
  assert.ok(state.sessionToken, 'token should exist from module init');
  assert.ok(shellApprovalService.validateToken(state.sessionToken));
  assert.strictEqual(shellApprovalService.validateToken('wrong-token'), false);
  assert.strictEqual(shellApprovalService.validateToken(null), false);

  // 关闭写入不会清除 token（token 用于 DevSpace 认证，独立于写入授权）
  shellApprovalService.setWriteSession(false);
  const stateAfter = shellApprovalService.getState();
  assert.ok(stateAfter.sessionToken, 'token should still exist after disabling write');
});

test('public state does not expose token', () => {
  shellApprovalService.setWriteSession(true);
  const publicState = shellApprovalService.getPublicState();
  assert.strictEqual(publicState.sessionToken, undefined);
});

test('if backup fails for destructive command, approveApproval should deny for safety', async () => {
  shellApprovalService.setWriteSession(true);

  // 模拟受影响路径存在但不可读的场景
  const affectedPaths = [{ path: '\\\\nonexistent\\\\server\\\\share\\\\file.txt', exists: true }];
  const { approvalId } = shellApprovalService.createPreflight(
    'rm -rf /nonexistent/file',
    { risk: 'destructive', category: 'rm', affectedPaths },
    { cwd: '/tmp', risk: 'destructive', category: 'rm', affectedPaths }
  );

  const preflightPromise = shellApprovalService.waitForApproval(approvalId);
  const approveResult = await shellApprovalService.approveApproval(approvalId);

  // 当前行为：备份失败仍返回 allow（有缺陷）
  // 修复后行为：备份失败应默认 deny
  assert.strictEqual(approveResult.ok, true);
  const decision = await preflightPromise;
  // 安全起见：备份失败的 rm/mv 应 deny，不执行命令
  assert.strictEqual(decision.decision, 'deny',
    'backup failure for destructive command should result in deny, not allow');
});
