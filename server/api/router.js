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
  configManager.backup();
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

  console.log(`[project] 授权项目已${alreadyExists ? '存在' : '添加'}: ${String(dir).trim()}`);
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
      console.error('[launchService] Startup failed:', err.message);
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
      console.log('[project] 用户取消了授权项目选择');
      return res.json(buildRootsResponse({ cancelled: true }));
    }
    req.body = { ...req.body, dir };
    addAuthorizedRoot(req, res);
  } catch (err) {
    console.error('[project] 打开文件夹选择器失败:', err.message);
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

// 完全退出控制台（停止所有服务 + 关闭 Node.js 进程）
router.post('/api/quit', async (req, res) => {
  res.json({ ok: true, message: '控制台即将退出' });
  // 延迟退出，确保响应发送成功
  setTimeout(() => {
    process.emit('SIGINT');
  }, 300);
});

module.exports = { router, broadcastSSE };
