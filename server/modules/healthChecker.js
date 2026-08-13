// server/modules/healthChecker.js
const net = require('net');
const http = require('http');
const https = require('https');
const devspaceStateStore = require('./devspaceStateStore');

const DEFAULT_INTERVAL_MS = 20000;
let pollingTimer = null;
let healthChangeCallback = null;

/**
 * 检查端口是否在监听
 */
function checkPort(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => {
      socket.destroy();
      resolve(false);
    });
    socket.setTimeout(2000, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitForPort(port, options = {}) {
  const timeoutMs = options.timeoutMs || 30000;
  const intervalMs = options.intervalMs || 500;
  const host = options.host || '127.0.0.1';
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await checkPort(port, host)) return true;
    await wait(intervalMs);
  }

  return await checkPort(port, host);
}

/**
 * 检查 MCP 端点是否可达
 */
function checkMcpReachable(tunnelUrl) {
  return new Promise((resolve) => {
    if (!tunnelUrl) {
      resolve(null);
      return;
    }
    const mcpUrl = tunnelUrl.replace(/\/+$/, '') + '/mcp';
    try {
      const urlObj = new URL(mcpUrl);
      const transport = urlObj.protocol === 'https:' ? https : http;
      const defaultPort = urlObj.protocol === 'https:' ? 443 : 80;

      const req = transport.request({
        hostname: urlObj.hostname,
        port: urlObj.port || defaultPort,
        path: urlObj.pathname,
        method: 'HEAD',
        timeout: 5000,
      }, (res) => {
        resolve(res.statusCode < 500);
      });

      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.end();
    } catch {
      resolve(false);
    }
  });
}

/**
 * 执行一次健康检查
 * @param {object} processStatus - processManager.getStatus() 的结果
 * @param {string|null} tunnelUrl - 当前隧道 URL
 */
async function check(processStatus, tunnelUrl) {
  const result = {
    cloudflared: { running: false, pid: null },
    devspace: { running: false, pid: null },
    port7676: false,
    mcpReachable: null,
    oauthStore: devspaceStateStore.checkPersistenceSupport(),
    timestamp: Date.now(),
  };

  if (processStatus.cloudflared) {
    result.cloudflared = {
      running: processStatus.cloudflared.running,
      pid: processStatus.cloudflared.pid,
    };
  }

  if (processStatus.devspace) {
    result.devspace = {
      running: processStatus.devspace.running,
      pid: processStatus.devspace.pid,
    };
  }

  result.port7676 = await checkPort(7676);

  if (tunnelUrl) {
    result.mcpReachable = await checkMcpReachable(tunnelUrl);
  }

  return result;
}

/**
 * 启动周期探活
 */
function startPolling(checkFn, intervalMs = DEFAULT_INTERVAL_MS) {
  stopPolling();
  pollingTimer = setInterval(async () => {
    try {
      const result = await checkFn();
      if (healthChangeCallback) {
        healthChangeCallback(result);
      }
    } catch {}
  }, intervalMs);
}

/**
 * 停止探活
 */
function stopPolling() {
  if (pollingTimer) {
    clearInterval(pollingTimer);
    pollingTimer = null;
  }
}

/**
 * 健康状态变化回调
 */
function onHealthChange(callback) {
  healthChangeCallback = callback;
}

module.exports = {
  check,
  checkPort,
  waitForPort,
  checkMcpReachable,
  startPolling,
  stopPolling,
  onHealthChange,
};
