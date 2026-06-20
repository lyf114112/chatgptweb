// server/api/router.js
const express = require('express');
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

// 一键启动
router.post('/api/launch', async (req, res) => {
  if (launchService.isLaunching()) {
    return res.status(409).json({ error: '启动正在进行中' });
  }
  try {
    launchService.startup();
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

// 更换项目目录
router.post('/api/project/dir', (req, res) => {
  const { dir } = req.body;
  if (!dir) {
    return res.status(400).json({ error: '缺少 dir 参数' });
  }
  const inspection = projectInspector.inspect(dir);
  if (inspection.isEmpty || inspection.hasInvalidFiles) {
    return res.status(400).json({ error: '目录无效', inspection });
  }
  configManager.updateAllowedRoots(dir);
  statusService.setProjectDir(dir);
  res.json({ ok: true, inspection });
});

// 获取 MCP 地址
router.get('/api/credential/mcp-url', (req, res) => {
  const tunnelUrl = tunnelParser.getCurrentUrl();
  const mcpUrl = authManager.getMcpUrl(tunnelUrl);
  res.json({ mcpUrl, tunnelUrl });
});

// 获取 Owner 密码
router.get('/api/credential/password', (req, res) => {
  const password = authManager.getPassword();
  const masked = authManager.getMaskedPassword();
  res.json({ password, masked, length: authManager.getPasswordLength() });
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
