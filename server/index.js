// server/index.js
const express = require('express');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { execSync } = require('child_process');
const { router } = require('./api/router');
const processManager = require('./modules/processManager');
const statusService = require('./services/statusService');
const resourceMonitor = require('./modules/resourceMonitor');
const healthChecker = require('./modules/healthChecker');
const configManager = require('./modules/configManager');

const CONTROL_PORT = process.env.CONTROL_PORT || 3456;

/**
 * 检查端口是否被占用
 */
function isPortInUse(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') resolve(true);
      else resolve(false);
    });
    server.once('listening', () => {
      server.close();
      resolve(false);
    });
    server.listen(port, host);
  });
}

/**
 * 清理占用控制端口的旧进程
 * 如果发现端口被占用，尝试找到并结束占用进程
 */
async function cleanupControlPort(port) {
  const inUse = await isPortInUse(port);
  if (!inUse) return;

  console.warn(`[DevSpace 控制台] 端口 ${port} 被占用，尝试清理...`);
  try {
    // Windows: 使用 netstat 找到占用端口的 PID
    const output = execSync(`netstat -ano | findstr :${port} | findstr LISTENING`, {
      encoding: 'utf8',
      timeout: 5000,
    });
    const lines = output.trim().split('\n');
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      const pid = parseInt(parts[parts.length - 1], 10);
      if (pid && pid !== process.pid) {
        console.warn(`[DevSpace 控制台] 发现占用进程 PID: ${pid}，正在终止...`);
        try {
          process.kill(pid, 'SIGTERM');
          await new Promise(r => setTimeout(r, 1000));
          // 检查是否还在
          if (await isPortInUse(port)) {
            try { process.kill(pid, 'SIGKILL'); } catch {}
            await new Promise(r => setTimeout(r, 500));
          }
        } catch {
          // 进程可能已退出
        }
      }
    }
  } catch {
    // netstat 未找到或命令失败，忽略
  }

  // 清理后再次检查
  if (await isPortInUse(port)) {
    console.error(`[DevSpace 控制台] 端口 ${port} 仍被占用，无法清理。请手动关闭占用进程后重试。`);
    process.exit(1);
  }
  console.log(`[DevSpace 控制台] 端口 ${port} 已清理`);
}

const app = express();

// 中间件
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 静态文件托管
app.use(express.static(path.join(__dirname, '..', 'web')));

// API 路由
app.use(router);

// 启动时初始化
async function init() {
  // 清理残留进程
  await processManager.cleanupStaleProcesses();

  // 从 config.json 恢复授权项目列表
  const config = configManager.read();
  if (config.allowedRoots && config.allowedRoots.length > 0) {
    statusService.setAuthorizedRoots(config.allowedRoots);
  }

  // 启动健康检查轮询
  const tunnelParser = require('./modules/tunnelParser');
  healthChecker.startPolling(async () => {
    const processStatus = processManager.getStatus();
    const tunnelUrl = tunnelParser.getCurrentUrl();
    return await healthChecker.check(processStatus, tunnelUrl);
  }, 20000);

  // 启动资源监控
  resourceMonitor.startMonitoring(() => {
    const status = processManager.getStatus();
    return Object.values(status)
      .filter(s => s && s.pid)
      .map(s => s.pid);
  }, 10000);
}

function getEdgeAppCandidates(apps) {
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(candidate => candidate && fs.existsSync(candidate));

  if (apps && apps.edge) {
    if (Array.isArray(apps.edge)) {
      candidates.push(...apps.edge);
    } else {
      candidates.push(apps.edge);
    }
  }

  candidates.push('msedge');
  return [...new Set(candidates)];
}

async function openControlPage(url) {
  try {
    const { default: open, apps } = await import('open');
    try {
      await open(url, { app: { name: getEdgeAppCandidates(apps) } });
      console.log('[DevSpace 控制台] 已使用 Microsoft Edge 打开控制台');
    } catch (err) {
      console.warn(`[DevSpace 控制台] 无法使用 Microsoft Edge 打开，改用默认浏览器：${err.message}`);
      await open(url);
    }
  } catch {
    console.log(`[DevSpace 控制台] 请手动打开 Microsoft Edge 访问: ${url}`);
  }
}

// 启动 Express 服务（先清理端口占用）
cleanupControlPort(CONTROL_PORT).then(() => {
  app.listen(CONTROL_PORT, '127.0.0.1', () => {
    const controlUrl = `http://127.0.0.1:${CONTROL_PORT}`;
    console.log(`[DevSpace 控制台] 服务已启动: ${controlUrl}`);
    init().then(() => {
      openControlPage(controlUrl);
    });
  });
});

// 优雅退出
process.on('SIGINT', async () => {
  console.log('\n[DevSpace 控制台] 正在退出...');
  healthChecker.stopPolling();
  resourceMonitor.stopMonitoring();
  await processManager.stopAll();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  healthChecker.stopPolling();
  resourceMonitor.stopMonitoring();
  await processManager.stopAll();
  process.exit(0);
});
