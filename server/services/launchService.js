// server/services/launchService.js
const processManager = require('../modules/processManager');
const tunnelParser = require('../modules/tunnelParser');
const configManager = require('../modules/configManager');
const authManager = require('../modules/authManager');
const healthChecker = require('../modules/healthChecker');
const statusService = require('./statusService');
const envCheckService = require('./envCheckService');
const projectInspector = require('../modules/projectInspector');

let launching = false;
let progressCallbacks = [];

/**
 * 注册进度回调（SSE 推送用）
 */
function onProgress(callback) {
  progressCallbacks.push(callback);
}

function emitProgress(step, label, done = false, error = null) {
  const event = { step, label, done, error, timestamp: Date.now() };
  for (const cb of progressCallbacks) {
    try { cb(event); } catch {}
  }
}

/**
 * 一键启动编排
 */
async function startup() {
  if (launching) throw new Error('启动正在进行中，请勿重复操作');
  launching = true;

  try {
    // Step 1: 环境自检
    statusService.setStarting();
    emitProgress(1, '环境自检', false);
    const envResult = await envCheckService.check();
    if (!envResult.allPassed) {
      const missing = envResult.missingItems.map(i => i.name).join('、');
      throw new Error(`环境自检未通过：缺少 ${missing}`);
    }
    emitProgress(1, '环境自检', true);

    // Step 2: 目录体检
    emitProgress(2, '目录体检', false);
    const config = configManager.read();
    const projectDir = config.allowedRoots && config.allowedRoots.length > 0
      ? config.allowedRoots[0]
      : null;
    if (!projectDir) {
      throw new Error('未设置项目目录，请先选择项目目录');
    }
    const inspection = projectInspector.inspect(projectDir);
    if (inspection.isEmpty || inspection.hasInvalidFiles) {
      throw new Error(`项目目录有问题：${inspection.warnings.join('; ')}`);
    }
    statusService.setProjectDir(projectDir);
    emitProgress(2, '目录体检', true);

    // Step 3: 启动 cloudflared
    emitProgress(3, '启动隧道', false);
    const cloudflared = processManager.spawnProcess(
      'cloudflared',
      'cloudflared',
      ['tunnel', '--url', 'http://127.0.0.1:7676']
    );
    processManager.guard('cloudflared', 1);
    emitProgress(3, '启动隧道', true);

    // Step 4: 抓取隧道 URL
    emitProgress(4, '抓取公网地址', false);
    const tunnelUrl = await new Promise((resolve, reject) => {
      tunnelParser.onUrlChange((url) => {
        resolve(url);
      });
      tunnelParser.onTimeout(() => {
        reject(new Error('30 秒内未能抓取到隧道地址，cloudflared 可能启动失败'));
      });
      tunnelParser.startWatching(cloudflared);
    });
    emitProgress(4, '抓取公网地址', true);

    // Step 5: 备份并写入配置
    emitProgress(5, '同步配置', false);
    configManager.backup();
    configManager.updatePublicBaseUrl(tunnelUrl);
    emitProgress(5, '同步配置', true);

    // Step 6: 启动 devspace serve
    emitProgress(6, '启动 DevSpace', false);
    const devspace = processManager.spawnProcess(
      'devspace',
      'npx',
      ['-y', '@waishnav/devspace', 'serve']
    );
    processManager.guard('devspace', 1);
    processManager.onOutput('devspace', (data) => {
      if (data.includes('listening') || data.includes('ready') || data.includes('started')) {
        emitProgress(6, '启动 DevSpace', true);
      }
    });
    // 等待一小段时间让 devspace 启动
    await new Promise(r => setTimeout(r, 3000));
    emitProgress(6, '启动 DevSpace', true);

    // Step 7: 健康检查
    emitProgress(7, '健康检查', false);
    const processStatus = processManager.getStatus();
    const health = await healthChecker.check(processStatus, tunnelUrl);
    if (!health.port7676) {
      throw new Error('DevSpace 服务未能成功启动（端口 7676 未监听）');
    }
    emitProgress(7, '健康检查', true);

    // 设置已连接状态
    const mcpUrl = authManager.getMcpUrl(tunnelUrl);
    statusService.setConnected(mcpUrl, tunnelUrl);

  } catch (err) {
    // 回滚：停止已启动的子进程
    await processManager.stopAll();
    configManager.rollback();
    statusService.setError(err.message, '请根据提示检查后重试');
    emitProgress(0, '启动失败', false, err.message);
    throw err;
  } finally {
    launching = false;
  }
}

/**
 * 停止所有子进程
 */
async function shutdown() {
  launching = false;
  statusService.setStopped();
  await processManager.stopAll();
  tunnelParser.reset();
}

/**
 * 获取是否正在启动中
 */
function isLaunching() {
  return launching;
}

module.exports = {
  startup,
  shutdown,
  onProgress,
  isLaunching,
};
