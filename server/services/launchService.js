// server/services/launchService.js
const processManager = require('../modules/processManager');
const tunnelParser = require('../modules/tunnelParser');
const configManager = require('../modules/configManager');
const authManager = require('../modules/authManager');
const healthChecker = require('../modules/healthChecker');
const statusService = require('./statusService');
const envCheckService = require('./envCheckService');
const projectInspector = require('../modules/projectInspector');
const crypto = require('crypto');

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

function validateAuthorizedRoots() {
  const config = configManager.read();
  const authorizedRoots = configManager.normalizeRoots(config.allowedRoots);
  if (authorizedRoots.length === 0) {
    throw new Error('未添加授权项目，请先添加至少一个项目目录');
  }

  const invalidRoots = [];
  for (const root of authorizedRoots) {
    const inspection = projectInspector.inspect(root);
    const warnings = Array.isArray(inspection.warnings) ? inspection.warnings : [];
    const hasFatalWarning = warnings.some(w =>
      w.includes('目录不存在') || w.includes('不是目录')
    );
    if (inspection.isEmpty || inspection.hasInvalidFiles || hasFatalWarning) {
      invalidRoots.push(`${root}：${warnings.join('; ')}`);
    }
  }
  if (invalidRoots.length > 0) {
    throw new Error(`授权项目有问题：${invalidRoots.join('；')}`);
  }

  statusService.setAuthorizedRoots(authorizedRoots);
  return authorizedRoots;
}

function getCredentialSnapshot() {
  const credential = authManager.getCredential();
  const fingerprint = credential.value
    ? crypto.createHash('sha256').update(credential.value).digest('hex')
    : null;

  return {
    fingerprint,
    available: Boolean(credential.value),
    label: credential.label,
    reason: credential.reason,
  };
}

function buildCredentialStability(before, after) {
  const comparable = Boolean(before && after && before.fingerprint && after.fingerprint);
  const credentialStable = comparable ? before.fingerprint === after.fingerprint : null;

  return {
    credentialStable,
    credentialChanged: comparable ? !credentialStable : null,
    credentialAvailable: Boolean(after && after.available),
    credentialLabel: (after && after.label) || (before && before.label) || '连接凭据',
    credentialReason: after && !after.available ? after.reason : null,
  };
}

async function waitForPortClosed(port, timeoutMs = 10000, intervalMs = 300) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await healthChecker.checkPort(port))) return true;
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  return !(await healthChecker.checkPort(port));
}

function isDevSpaceListening(port = 7676) {
  return processManager.getListeningProcessInfos(port)
    .some(info => processManager.isDevSpaceServeCommand(info.commandLine));
}

async function prepareDevSpacePort() {
  await processManager.cleanupDevSpaceProcesses();
  const closed = await waitForPortClosed(7676);
  if (!closed) {
    throw new Error('端口 7676 仍被占用，无法启动 DevSpace');
  }
}

async function startDevSpaceProcess() {
  const devspace = processManager.spawnProcess(
    'devspace',
    'npx',
    ['-y', '@waishnav/devspace', 'serve']
  );
  processManager.guard('devspace', 1);
  processManager.onOutput('devspace', (data) => {
    const text = data.trim();
    if (text) console.log(`[devspace] ${text}`);
    if (data.includes('listening') || data.includes('ready') || data.includes('started')) {
      emitProgress(6, '启动 DevSpace', true);
    }
  });

  const devspaceReady = await healthChecker.waitForPort(7676, { timeoutMs: 30000, intervalMs: 500 });
  if (!devspaceReady) {
    throw new Error('DevSpace 服务未能成功启动（30 秒内端口 7676 未监听）');
  }
  processManager.bindPortProcess('devspace', 7676);
  return devspace;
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
    validateAuthorizedRoots();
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
    await prepareDevSpacePort();
    await startDevSpaceProcess();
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
 * 只重启 DevSpace 子进程，用于应用运行中新增/移除的 allowedRoots。
 * cloudflared 隧道保持不变，因此 MCP URL 不需要重新复制。
 */
async function restartDevSpace() {
  if (launching) throw new Error('启动或应用正在进行中，请稍候');

  const tunnelUrlBefore = tunnelParser.getCurrentUrl() || configManager.read().publicBaseUrl || null;
  const mcpUrlBefore = authManager.getMcpUrl(tunnelUrlBefore);
  const credentialBefore = getCredentialSnapshot();
  const devSpaceAlreadyListening = isDevSpaceListening(7676);
  const processStatus = processManager.getStatus();

  if (!devSpaceAlreadyListening && (!processStatus.devspace || !processStatus.devspace.running)) {
    return {
      ok: true,
      restarted: false,
      message: 'DevSpace 未运行，无需重启',
      mcpUrl: mcpUrlBefore,
      tunnelUrl: tunnelUrlBefore,
      ...buildCredentialStability(credentialBefore, credentialBefore),
    };
  }

  launching = true;
  try {
    statusService.setStarting('正在应用授权列表...');
    emitProgress(6, '重启 DevSpace', false);
    validateAuthorizedRoots();

    await prepareDevSpacePort();
    await startDevSpaceProcess();
    emitProgress(6, '重启 DevSpace', true);

    const tunnelUrlAfter = tunnelParser.getCurrentUrl() || configManager.read().publicBaseUrl || null;
    const mcpUrlAfter = authManager.getMcpUrl(tunnelUrlAfter);
    const credentialAfter = getCredentialSnapshot();
    const credentialStability = buildCredentialStability(credentialBefore, credentialAfter);

    if (tunnelUrlBefore && tunnelUrlAfter && tunnelUrlAfter !== tunnelUrlBefore) {
      throw new Error('应用授权列表时隧道地址发生变化，已中止以避免 ChatGPT URL 变更');
    }
    if (credentialStability.credentialChanged) {
      throw new Error('应用授权列表时连接凭据发生变化，已中止以避免密码变更');
    }
    if (!isDevSpaceListening(7676)) {
      throw new Error('DevSpace 未接管端口 7676');
    }

    statusService.setConnected(mcpUrlAfter, tunnelUrlAfter);
    return {
      ok: true,
      restarted: true,
      mcpUrl: mcpUrlAfter,
      tunnelUrl: tunnelUrlAfter,
      devspacePid: processManager.getStatus().devspace && processManager.getStatus().devspace.pid,
      ...credentialStability,
    };
  } catch (err) {
    statusService.setError(err.message, '请停止后重新一键启动');
    emitProgress(0, '应用授权列表失败', false, err.message);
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
  restartDevSpace,
  onProgress,
  isLaunching,
};
