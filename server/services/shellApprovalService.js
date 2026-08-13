// server/services/shellApprovalService.js
// Shell 审批服务：会话写入授权、命令审批队列、超时和审计日志
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');
const {
  APPROVAL_MODES,
  APPROVAL_MODE_LABELS,
  normalizeApprovalMode,
} = require('../modules/shellPolicy');
const logger = require('../modules/logger').getLogger('shellApprovalService');

const DEVSPACE_CONSOLE_DIR = path.join(
  process.env.USERPROFILE || process.env.HOME || '.',
  '.devspace-console'
);
const AUDIT_LOG_PATH = path.join(DEVSPACE_CONSOLE_DIR, 'shell-audit.jsonl');
const BACKUP_DIR = path.join(DEVSPACE_CONSOLE_DIR, 'shell-backups');
const MAX_PENDING_APPROVALS = 50;

const emitter = new EventEmitter();
const pendingApprovals = new Map();

let sessionState = {
  approvalMode: APPROVAL_MODES.REQUIRE_APPROVAL,
  sessionToken: generateToken(),
  sessionStartTime: null,
};

// 默认超时时间（毫秒）
const DEFAULT_APPROVAL_TIMEOUT = 120000;

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * 生成随机会话 token（用于 DevSpace preflight 认证）
 */
function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * 设置本会话 shell 审批模式
 */
function setApprovalMode(mode) {
  const approvalMode = normalizeApprovalMode(mode);
  const previousMode = sessionState.approvalMode;
  const enteringRestrictedMode = approvalMode === APPROVAL_MODES.REQUIRE_APPROVAL &&
    previousMode !== APPROVAL_MODES.REQUIRE_APPROVAL;

  if (enteringRestrictedMode) {
    for (const [id, req] of pendingApprovals) {
      rejectApproval(id, 'Shell 审批模式已切换为要求核准').catch(() => {});
    }
  }

  sessionState = {
    ...sessionState,
    approvalMode,
    sessionStartTime: approvalMode === APPROVAL_MODES.REQUIRE_APPROVAL ? null : (sessionState.sessionStartTime || Date.now()),
  };

  emitter.emit('state-change', getState());
  return getState();
}

/**
 * 旧接口兼容：开启写入授权映射为“代我核准”，关闭映射为“要求核准”
 */
function setWriteSession(enabled) {
  return setApprovalMode(enabled ? APPROVAL_MODES.AGENT_APPROVED : APPROVAL_MODES.REQUIRE_APPROVAL);
}

/**
 * 获取当前状态
 */
function getState() {
  const approvalMode = normalizeApprovalMode(sessionState.approvalMode);
  return {
    approvalMode,
    approvalModeLabel: APPROVAL_MODE_LABELS[approvalMode],
    writeSessionEnabled: approvalMode !== APPROVAL_MODES.REQUIRE_APPROVAL,
    sessionToken: sessionState.sessionToken,
    sessionStartTime: sessionState.sessionStartTime,
    pendingCount: pendingApprovals.size,
    pendingApprovals: Array.from(pendingApprovals.values()).map(r => ({
      id: r.id,
      command: r.command,
      cwd: r.cwd,
      risk: r.risk,
      category: r.category,
      affectedPaths: r.affectedPaths,
      createdAt: r.createdAt,
      status: r.status,
      timeoutMs: r.timeoutMs,
    })),
  };
}

/**
 * 获取 public 状态（不暴露 token 和 pendingApprovals 细节）
 */
function getPublicState() {
  const approvalMode = normalizeApprovalMode(sessionState.approvalMode);
  return {
    approvalMode,
    approvalModeLabel: APPROVAL_MODE_LABELS[approvalMode],
    writeSessionEnabled: approvalMode !== APPROVAL_MODES.REQUIRE_APPROVAL,
    sessionStartTime: sessionState.sessionStartTime,
    pendingCount: pendingApprovals.size,
  };
}

/**
 * 获取当前待审批请求，供审批小窗打开后补齐已有队列。
 * 不暴露 session token，也不包含服务端内部计时器/resolve 引用。
 */
function getPendingApprovals() {
  return Array.from(pendingApprovals.values())
    .filter(r => r.status === 'pending')
    .map(r => ({
      approvalId: r.id,
      command: r.command,
      cwd: r.cwd,
      risk: r.risk,
      category: r.category,
      affectedPaths: r.affectedPaths,
      createdAt: r.createdAt,
      timeoutMs: r.timeoutMs,
    }));
}

/**
 * 校验 session token
 */
function validateToken(token) {
  return sessionState.sessionToken !== null && token === sessionState.sessionToken;
}

/**
 * 创建 preflight 待审批请求
 * @param {string} command - 原始命令
 * @param {object} classification - shellPolicy 的分类结果
 * @param {object} options - { cwd, risk, category, affectedPaths, timeoutMs }
 * @returns {object} { approvalId, status }
 */
function createPreflight(command, classification, options = {}) {
  if (pendingApprovals.size >= MAX_PENDING_APPROVALS) {
    // 清理超时的旧请求
    for (const [id, req] of pendingApprovals) {
      if (Date.now() - req.createdAt > req.timeoutMs) {
        req.status = 'timeout';
        pendingApprovals.delete(id);
      }
    }
    // 如果仍然超出限制，拒绝
    if (pendingApprovals.size >= MAX_PENDING_APPROVALS) {
      return { approvalId: null, status: 'rejected', reason: '待审批请求过多' };
    }
  }

  const approvalId = crypto.randomUUID();
  const timeoutMs = options.timeoutMs || DEFAULT_APPROVAL_TIMEOUT;

  const request = {
    id: approvalId,
    command,
    cwd: options.cwd || '',
    risk: options.risk || classification.risk || 'unknown',
    category: options.category || classification.category || 'unknown',
    affectedPaths: options.affectedPaths || classification.affectedPaths || [],
    createdAt: Date.now(),
    timeoutMs,
    status: 'pending',
    blocked: classification.blocked || false,
  };

  pendingApprovals.set(approvalId, request);

  // 设置超时自动拒绝
  request._timeout = setTimeout(() => {
    const req = pendingApprovals.get(approvalId);
    if (req && req.status === 'pending') {
      req.status = 'timeout';
      req.resolvedAt = Date.now();
      pendingApprovals.delete(approvalId);
      logAudit({
        type: 'timeout',
        approvalId,
        command,
        risk: request.risk,
      });
      // 统一走 approval-resolved 通道，确保前端收到卡片移除通知
      // status:'timeout' 让前端历史记录区分 ⏱️ 与 ❌
      emitter.emit('approval-resolved', {
        approvalId,
        decision: 'deny',
        command,
        status: 'timeout',
        reason: '审批超时',
      });
      // 通知等待的 resolve
      if (req._resolve) {
        req._resolve({ decision: 'deny', reason: '审批超时', approvalId });
      }
    }
  }, timeoutMs);

  emitter.emit('new-approval', {
    approvalId,
    command,
    cwd: request.cwd,
    risk: request.risk,
    category: request.category,
    affectedPaths: request.affectedPaths,
    createdAt: request.createdAt,
    timeoutMs: request.timeoutMs,
  });

  return { approvalId, status: 'pending' };
}

/**
 * 等待审批结果（由 preflight API 调用，挂起直到有结果或超时）
 */
function waitForApproval(approvalId, timeoutMs) {
  const req = pendingApprovals.get(approvalId);
  if (!req) {
    return Promise.resolve({ decision: 'deny', reason: '审批请求不存在', approvalId });
  }
  if (req.status !== 'pending') {
    return Promise.resolve({
      decision: req.status === 'approved' ? 'allow' : 'deny',
      reason: req.reason || null,
      approvalId,
    });
  }

  return new Promise((resolve) => {
    req._resolve = resolve;
    // 如果已经超时了
    if (req.status === 'timeout') {
      resolve({ decision: 'deny', reason: '审批超时', approvalId });
    }
  });
}

/**
 * 允许一个待审批命令
 */
async function approveApproval(approvalId, actor = 'user') {
  return resolveApproval(approvalId, 'approved', actor, null);
}

/**
 * 拒绝一个待审批命令
 */
async function rejectApproval(approvalId, reason = '用户拒绝', actor = 'user') {
  return resolveApproval(approvalId, 'rejected', actor, reason);
}

async function resolveApproval(approvalId, status, actor, reason) {
  const req = pendingApprovals.get(approvalId);
  if (!req) {
    return { ok: false, error: '审批请求不存在或已处理' };
  }
  if (req.status !== 'pending') {
    return { ok: false, error: `审批请求已处理（${req.status}）` };
  }

  if (req._timeout) clearTimeout(req._timeout);

  // 对 rm/mv 操作：在 resolve preflight 前先执行备份
  // 如果备份失败，改为拒绝以保障安全
  let finalStatus = status;
  if (status === 'approved' && (req.category === 'rm' || req.category === 'mv')) {
    const backupOk = await createBackup(req);
    if (!backupOk) {
      logger.warn(`备份失败，rm/mv 命令已被拒绝: ${req.command}`);
      finalStatus = 'rejected';
    }
  }

  req.status = finalStatus;
  req.resolvedAt = Date.now();
  req.resolvedBy = actor;
  if (reason) req.reason = reason;

  pendingApprovals.delete(approvalId);

  logAudit({
    type: finalStatus === 'approved' ? 'approved' : 'rejected',
    approvalId,
    command: req.command,
    cwd: req.cwd,
    risk: req.risk,
    category: req.category,
    actor,
    reason: reason || undefined,
  });

  const decision = finalStatus === 'approved' ? 'allow' : 'deny';

  // 通知等待的 preflight
  if (req._resolve) {
    req._resolve({ decision, reason: reason || null, approvalId });
  }

  emitter.emit('approval-resolved', {
    approvalId,
    decision,
    command: req.command,
    status: finalStatus,
    reason: reason || null,
  });

  return { ok: true, decision, approvalId };
}

/**
 * 对删除/移动操作执行前创建简单备份
 * @returns {Promise<boolean>} 备份是否成功（false 表示备份失败）
 */
async function createBackup(req) {
  const paths = (req.affectedPaths || []).filter(p => p.exists).map(p => p.path);
  if (paths.length === 0) return true;

  ensureDir(BACKUP_DIR);
  const backupSubdir = path.join(BACKUP_DIR, req.id);
  ensureDir(backupSubdir);

  let allSucceeded = true;
  for (const src of paths) {
    try {
      const stats = fs.statSync(src);
      const basename = path.basename(src);
      const dest = path.join(backupSubdir, basename);
      if (stats.isDirectory()) {
        fs.cpSync(src, dest, { recursive: true, force: true });
      } else {
        fs.copyFileSync(src, dest);
      }
    } catch (err) {
      logger.warn(`备份失败 ${src}: ${err.message}`);
      allSucceeded = false;
    }
  }
  return allSucceeded;
}

/**
 * 记录 preflight 决策审计（供 router 的 preflight API 调用）
 * 统一记录所有决策：auto-allow、auto-deny、approval-created、blocked
 * 不记录命令输出和凭据
 */
function logPreflightDecision(type, data) {
  const entry = {
    type,
    command: data.command,
    cwd: data.cwd,
    risk: data.risk,
    category: data.category,
    decision: data.decision,
    reason: data.reason || undefined,
    approvalId: data.approvalId || undefined,
    blocked: data.blocked || undefined,
  };
  // 清理敏感字段
  if (entry.command && entry.command.length > 500) {
    entry.command = entry.command.slice(0, 500) + '...';
  }
  logAudit(entry);
}

/**
 * 写入审计日志
 */
function logAudit(entry) {
  ensureDir(DEVSPACE_CONSOLE_DIR);
  try {
    const logEntry = JSON.stringify({
      ...entry,
      timestamp: new Date().toISOString(),
    }) + '\n';
    fs.appendFileSync(AUDIT_LOG_PATH, logEntry, 'utf8');
  } catch (err) {
    logger.error('写入审计日志失败:', err.message);
  }
}

/**
 * 注册事件监听
 */
function onNewApproval(callback) {
  emitter.on('new-approval', callback);
}

function onApprovalResolved(callback) {
  emitter.on('approval-resolved', callback);
}

function onStateChange(callback) {
  emitter.on('state-change', callback);
}

function offNewApproval(callback) {
  emitter.off('new-approval', callback);
}

function offApprovalResolved(callback) {
  emitter.off('approval-resolved', callback);
}

function offStateChange(callback) {
  emitter.off('state-change', callback);
}

function removeListener(event, callback) {
  emitter.off(event, callback);
}

module.exports = {
  APPROVAL_MODES,
  getState,
  getPublicState,
  getPendingApprovals,
  setApprovalMode,
  setWriteSession,
  validateToken,
  generateToken,
  createPreflight,
  waitForApproval,
  approveApproval,
  rejectApproval,
  logPreflightDecision,
  onNewApproval,
  onApprovalResolved,
  onStateChange,
  offNewApproval,
  offApprovalResolved,
  offStateChange,
  removeListener,
  AUDIT_LOG_PATH,
};
