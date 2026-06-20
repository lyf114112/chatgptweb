// server/index.js
const express = require('express');
const path = require('path');
const { router } = require('./api/router');
const processManager = require('./modules/processManager');
const statusService = require('./services/statusService');
const resourceMonitor = require('./modules/resourceMonitor');
const healthChecker = require('./modules/healthChecker');
const configManager = require('./modules/configManager');

const CONTROL_PORT = process.env.CONTROL_PORT || 3456;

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

  // 从 config.json 恢复项目目录
  const config = configManager.read();
  if (config.allowedRoots && config.allowedRoots.length > 0) {
    statusService.setProjectDir(config.allowedRoots[0]);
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

// 启动 Express 服务
app.listen(CONTROL_PORT, '127.0.0.1', () => {
  console.log(`[DevSpace 控制台] 服务已启动: http://127.0.0.1:${CONTROL_PORT}`);
  init().then(() => {
    // 尝试打开浏览器（open 是 ESM 模块，使用动态 import）
    import('open').then(mod => {
      if (mod.default) mod.default(`http://127.0.0.1:${CONTROL_PORT}`);
    }).catch(() => {
      console.log(`[DevSpace 控制台] 请手动打开浏览器访问: http://127.0.0.1:${CONTROL_PORT}`);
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
