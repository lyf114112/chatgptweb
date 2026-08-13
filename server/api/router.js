// server/api/router.js
const express = require('express');
const { execFile } = require('child_process');
const router = express.Router();

const launchService = require('../services/launchService');
const statusService = require('../services/statusService');
const envCheckService = require('../services/envCheckService');
const processManager = require('../modules/processManager');
const configManager = require('../modules/configManager');
const authManager = require('../modules/authManager');
const projectInspector = require('../modules/projectInspector');
const healthChecker = require('../modules/healthChecker');
const resourceMonitor = require('../modules/resourceMonitor');
const tunnelParser = require('../modules/tunnelParser');
const getLogger = require('../modules/logger').getLogger;
const projectLogger = getLogger('project');
const launchLogger = getLogger('launchService');

const shellPolicy = require('../modules/shellPolicy');
const shellApprovalService = require('../services/shellApprovalService');

const sseClients = new Set();

// ==========================================
// SSE 事件流
// ==========================================
router.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  });

  sseClients.add(res);

  // 发送初始状态
  const status = statusService.getStatus();
  res.write(`event: status\ndata: ${JSON.stringify(status)}\n\n`);

  req.on('close', () => {
    sseClients.delete(res);
  });
});

function broadcastSSE(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try { client.write(payload); } catch {}
  }
}

// 注册状态变化广播
statusService.onStateChange((state) => {
  broadcastSSE('status', state);
});

// 注册进度回调
launchService.onProgress((progress) => {
  broadcastSSE('progress', progress);
});

// 隧道地址变化广播
tunnelParser.onUrlChange((newUrl, oldUrl) => {
  broadcastSSE('tunnel-url', { newUrl, oldUrl });
  // publicBaseUrl 由 updatePublicBaseUrl -> write() 内部自动备份，无需额外显式 backup
  configManager.updatePublicBaseUrl(newUrl);
  const mcpUrl = authManager.getMcpUrl(newUrl);
  statusService.setUrlUpdateNeeded(mcpUrl, newUrl);
});

// 健康状态变化广播
healthChecker.onHealthChange((result) => {
  broadcastSSE('health', result);
});

// 资源变化广播
resourceMonitor.onResourceUpdate((info) => {
  broadcastSSE('resource', info);
});

// Shell 审批事件广播
shellApprovalService.onNewApproval((data) => {
  broadcastSSE('shell-approval', { type: 'new', ...data });
});
shellApprovalService.onApprovalResolved((data) => {
  broadcastSSE('shell-approval', { type: 'resolved', ...data });
});
shellApprovalService.onStateChange((state) => {
  broadcastSSE('shell-policy-state', {
    approvalMode: state.approvalMode,
    approvalModeLabel: state.approvalModeLabel,
    writeSessionEnabled: state.writeSessionEnabled,
    sessionStartTime: state.sessionStartTime,
    pendingCount: state.pendingCount,
  });
});

// ==========================================
// REST 端点
// ==========================================

// 获取状态
router.get('/api/status', (req, res) => {
  res.json(statusService.getStatus());
});

function getAuthorizedRoots() {
  return configManager.normalizeRoots(configManager.read().allowedRoots);
}

function isDevSpaceRunning() {
  const status = processManager.getStatus();
  return Boolean(status.devspace && status.devspace.running);
}

function hasBlockingInspection(inspection) {
  const warnings = Array.isArray(inspection.warnings) ? inspection.warnings : [];
  return inspection.isEmpty ||
    inspection.hasInvalidFiles ||
    warnings.some(w => w.includes('目录不存在') || w.includes('不是目录'));
}

function pickDirectory() {
  const script = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = '选择要授权给 ChatGPT 的项目目录'
$dialog.ShowNewFolderButton = $false
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.WindowState = [System.Windows.Forms.FormWindowState]::Minimized
$owner.Add_Shown({ $owner.Activate() })
$result = $dialog.ShowDialog($owner)
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dialog.SelectedPath
}
$owner.Dispose()
`;

  return new Promise((resolve, reject) => {
    execFile('powershell.exe', [
      '-NoProfile',
      '-STA',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      script,
    ], { encoding: 'utf8', timeout: 120000 }, (err, stdout, stderr) => {
      if (err) {
        err.message = stderr ? `${err.message}: ${stderr.trim()}` : err.message;
        reject(err);
        return;
      }
      resolve(stdout.trim());
    });
  });
}

function buildRootsResponse(extra = {}) {
  const roots = getAuthorizedRoots();
  return {
    ok: true,
    roots,
    authorizedRoots: roots,
    requiresRestart: isDevSpaceRunning(),
    ...extra,
  };
}

function addAuthorizedRoot(req, res) {
  const { dir } = req.body;
  if (!dir) {
    return res.status(400).json({ error: '缺少 dir 参数' });
  }

  const inspection = projectInspector.inspect(dir);
  if (hasBlockingInspection(inspection)) {
    return res.status(400).json({ error: '目录无效', inspection });
  }

  const config = configManager.read();
  const currentRoots = configManager.normalizeRoots(config.allowedRoots);
  const nextConfig = configManager.addAllowedRootToConfig(config, dir);
  const alreadyExists = currentRoots.includes(String(dir).trim());

  if (!alreadyExists) {
    configManager.write({ allowedRoots: nextConfig.allowedRoots });
  }

  projectLogger.info(`授权项目已${alreadyExists ? '存在' : '添加'}: ${String(dir).trim()}`);
  statusService.setAuthorizedRoots(nextConfig.allowedRoots);
  res.json(buildRootsResponse({ inspection, alreadyExists }));
}

// 一键启动
router.post('/api/launch', async (req, res) => {
  if (launchService.isLaunching()) {
    return res.status(409).json({ error: '启动正在进行中' });
  }
  try {
    launchService.startup().catch((err) => {
      launchLogger.error('Startup failed:', err.message);
    });
    res.json({ ok: true, message: '启动流程已触发' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 停止
router.post('/api/stop', async (req, res) => {
  try {
    await launchService.shutdown();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 环境自检
router.get('/api/env-check', async (req, res) => {
  try {
    const result = await envCheckService.check();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 目录体检
router.get('/api/project/inspect', (req, res) => {
  const dir = req.query.dir;
  if (!dir) {
    return res.status(400).json({ error: '缺少 dir 参数' });
  }
  const result = projectInspector.inspect(dir);
  res.json(result);
});

// 授权项目列表
router.get('/api/project/roots', (req, res) => {
  res.json(buildRootsResponse());
});

// 添加授权项目
router.post('/api/project/roots', addAuthorizedRoot);

// 应用授权项目列表：只重启 DevSpace，保留 cloudflared 隧道和 MCP 地址
router.post('/api/project/apply-roots', async (req, res) => {
  try {
    const result = await launchService.restartDevSpace();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 打开系统文件夹选择器并添加授权项目
router.post('/api/project/pick-root', async (req, res) => {
  try {
    const dir = await pickDirectory();
    if (!dir) {
      projectLogger.info('用户取消了授权项目选择');
      return res.json(buildRootsResponse({ cancelled: true }));
    }
    req.body = { ...req.body, dir };
    addAuthorizedRoot(req, res);
  } catch (err) {
    projectLogger.error('打开文件夹选择器失败:', err.message);
    res.status(500).json({ error: '无法打开系统文件夹选择器', detail: err.message });
  }
});

// 移除授权项目
router.delete('/api/project/roots', (req, res) => {
  const dir = req.body.dir || req.query.dir;
  if (!dir) {
    return res.status(400).json({ error: '缺少 dir 参数' });
  }

  const config = configManager.read();
  const currentRoots = configManager.normalizeRoots(config.allowedRoots);
  const targetDir = String(dir).trim();
  if (!currentRoots.includes(targetDir)) {
    return res.status(404).json({ error: '目录不在授权列表中', roots: currentRoots });
  }

  const nextConfig = configManager.removeAllowedRootFromConfig(config, targetDir);
  configManager.write({ allowedRoots: nextConfig.allowedRoots });
  statusService.setAuthorizedRoots(nextConfig.allowedRoots);
  res.json(buildRootsResponse({ removed: targetDir }));
});

// 旧接口兼容：现在语义是添加授权项目，而不是替换项目目录
router.post('/api/project/dir', addAuthorizedRoot);

// 获取 MCP 地址
router.get('/api/credential/mcp-url', (req, res) => {
  const tunnelUrl = tunnelParser.getCurrentUrl();
  const mcpUrl = authManager.getMcpUrl(tunnelUrl);
  res.json({ mcpUrl, tunnelUrl });
});

// 获取连接凭据
router.get('/api/credential/password', (req, res) => {
  const credential = authManager.getCredential();
  res.json({
    password: credential.value,
    credential: credential.value,
    masked: credential.masked,
    length: credential.length,
    label: credential.label,
    source: credential.source,
    exists: credential.exists,
    reason: credential.reason,
  });
});

// 健康检查
router.get('/api/health', async (req, res) => {
  const processStatus = processManager.getStatus();
  const tunnelUrl = tunnelParser.getCurrentUrl();
  const result = await healthChecker.check(processStatus, tunnelUrl);
  res.json(result);
});

// 资源占用
router.get('/api/resource', async (req, res) => {
  const info = await resourceMonitor.snapshot();
  res.json(info);
});

// ==========================================
// Shell 策略
// ==========================================

// 获取当前 shell 策略状态
router.get('/api/shell-policy', (req, res) => {
  const policyState = shellApprovalService.getPublicState();
  res.json({
    ok: true,
    approvalMode: policyState.approvalMode,
    approvalModeLabel: policyState.approvalModeLabel,
    writeSessionEnabled: policyState.writeSessionEnabled,
    sessionStartTime: policyState.sessionStartTime,
    pendingCount: policyState.pendingCount,
    modes: [
      {
        id: shellPolicy.APPROVAL_MODES.REQUIRE_APPROVAL,
        label: '要求核准',
        description: '只读命令自动放行，其他命令逐次确认',
      },
      {
        id: shellPolicy.APPROVAL_MODES.AGENT_APPROVED,
        label: '代我核准',
        description: '低风险写入自动放行，高风险和未知命令逐次确认',
      },
      {
        id: shellPolicy.APPROVAL_MODES.FULL_ACCESS,
        label: '完整存取权',
        description: '授权根内命令默认放行，敏感路径和越界仍阻止',
      },
    ],
    defaultDecision: describeShellPolicyMode(policyState.approvalMode),
  });
});

function describeShellPolicyMode(mode) {
  switch (mode) {
    case shellPolicy.APPROVAL_MODES.REQUIRE_APPROVAL:
      return '只读命令自动放行，其他命令逐次确认';
    case shellPolicy.APPROVAL_MODES.AGENT_APPROVED:
      return '低风险写入自动放行，高风险和未知命令逐次确认';
    case shellPolicy.APPROVAL_MODES.FULL_ACCESS:
      return '授权根内命令默认放行，敏感路径和越界仍阻止';
    default:
      return '只读命令自动放行，其他命令逐次确认';
  }
}

// 设置 shell 审批模式
router.post('/api/shell-policy/mode', (req, res) => {
  const { mode } = req.body;
  const validModes = Object.values(shellPolicy.APPROVAL_MODES);
  if (!validModes.includes(mode)) {
    return res.status(400).json({ ok: false, error: 'mode 必须是 require-approval、agent-approved 或 full-access' });
  }
  const state = shellApprovalService.setApprovalMode(mode);
  res.json({
    ok: true,
    approvalMode: state.approvalMode,
    approvalModeLabel: state.approvalModeLabel,
    writeSessionEnabled: state.writeSessionEnabled,
    sessionStartTime: state.sessionStartTime,
    pendingCount: state.pendingCount,
    defaultDecision: describeShellPolicyMode(state.approvalMode),
  });
});

// 开启/关闭本会话写入授权
router.post('/api/shell-policy/session', (req, res) => {
  const { enabled } = req.body;
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ ok: false, error: '缺少 enabled（布尔）参数' });
  }
  const state = shellApprovalService.setWriteSession(enabled);
  res.json({
    ok: true,
    approvalMode: state.approvalMode,
    approvalModeLabel: state.approvalModeLabel,
    writeSessionEnabled: state.writeSessionEnabled,
    sessionStartTime: state.sessionStartTime,
    pendingCount: state.pendingCount,
    defaultDecision: describeShellPolicyMode(state.approvalMode),
  });
});

// 获取当前待审批命令，供独立审批小窗首次打开时同步状态
router.get('/api/shell-policy/approvals/pending', (req, res) => {
  res.json({
    ok: true,
    pendingApprovals: shellApprovalService.getPendingApprovals(),
  });
});

// DevSpace preflight: 询问命令是否可执行（由 DevSpace 补丁调用）
router.post('/api/shell-policy/preflight', async (req, res) => {
  const { token, command, cwd } = req.body;
  if (!token || !shellApprovalService.validateToken(token)) {
    return res.status(403).json({ ok: false, error: '无效的 token' });
  }
  if (!command) {
    return res.status(400).json({ ok: false, error: '缺少 command 参数' });
  }

  const config = configManager.read();
  const allowedRoots = configManager.normalizeRoots(config.allowedRoots);
  const classification = shellPolicy.classifyShellCommand(command, cwd || '', allowedRoots);
  const policyState = shellApprovalService.getPublicState();
  const decision = shellPolicy.buildShellDecision(classification, policyState);

  // 统一审计日志
  const logCommon = {
    command, cwd: cwd || '', risk: classification.risk, category: classification.category,
    blocked: classification.blocked,
  };

  switch (decision.decision) {
    case 'allow':
      shellApprovalService.logPreflightDecision('auto-allow', { ...logCommon, decision: 'allow' });
      return res.json({ ok: true, decision: 'allow', approvalId: null });
    case 'deny':
      shellApprovalService.logPreflightDecision('auto-deny', { ...logCommon, decision: 'deny', reason: decision.reason });
      return res.json({ ok: true, decision: 'deny', reason: decision.reason, approvalId: null });
    case 'approval': {
      const preflight = shellApprovalService.createPreflight(command, classification, {
        cwd: cwd || '',
        risk: classification.risk,
        category: classification.category,
        affectedPaths: classification.affectedPaths,
      });
      if (!preflight.approvalId) {
        shellApprovalService.logPreflightDecision('auto-deny', { ...logCommon, decision: 'deny', reason: preflight.reason || '无法创建审批请求' });
        return res.json({ ok: true, decision: 'deny', reason: preflight.reason || '无法创建审批请求' });
      }
      shellApprovalService.logPreflightDecision('approval-created', { ...logCommon, decision: 'pending', approvalId: preflight.approvalId });
      // 等待审批结果（挂起直到用户允许/拒绝/超时）
      try {
        const result = await shellApprovalService.waitForApproval(preflight.approvalId);
        return res.json({
          ok: true,
          decision: result.decision,
          reason: result.reason,
          approvalId: result.approvalId,
        });
      } catch (err) {
        shellApprovalService.logPreflightDecision('auto-deny', { ...logCommon, decision: 'deny', reason: '审批异常: ' + err.message });
        return res.json({ ok: true, decision: 'deny', reason: '审批异常: ' + err.message });
      }
    }
    default:
      shellApprovalService.logPreflightDecision('auto-deny', { ...logCommon, decision: 'deny', reason: '无法确定策略决策' });
      return res.json({ ok: true, decision: 'deny', reason: '无法确定策略决策' });
  }
});

// 允许/拒绝某个待审批命令
router.post('/api/shell-policy/approvals/:id', async (req, res) => {
  const { id } = req.params;
  const { action, reason } = req.body; // action: 'approve' | 'reject'

  if (action !== 'approve' && action !== 'reject') {
    return res.status(400).json({ ok: false, error: 'action 必须是 approve 或 reject' });
  }

  const result = action === 'approve'
    ? await shellApprovalService.approveApproval(id)
    : await shellApprovalService.rejectApproval(id, reason || '用户拒绝');

  res.json(result);
});

// 完全退出控制台（停止所有服务 + 关闭 Node.js 进程）
router.post('/api/quit', async (req, res) => {
  res.json({ ok: true, message: '控制台即将退出' });
  // 延迟退出，确保响应发送成功
  setTimeout(() => {
    process.emit('SIGINT');
  }, 300);
});

module.exports = { router, broadcastSSE };
