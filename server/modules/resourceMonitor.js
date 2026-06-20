// server/modules/resourceMonitor.js
const pidusage = require('pidusage');

const DEFAULT_INTERVAL_MS = 10000;
let monitoringTimer = null;
let resourceUpdateCallback = null;

/**
 * 获取当前资源快照
 */
async function snapshot() {
  const mainPid = process.pid;
  let cpuPercent = 0;
  let memoryMB = 0;

  try {
    const stats = await pidusage(mainPid);
    cpuPercent = parseFloat(stats.cpu.toFixed(1));
    memoryMB = parseFloat((stats.memory / 1024 / 1024).toFixed(1));
  } catch (err) {
    const mem = process.memoryUsage();
    memoryMB = parseFloat((mem.rss / 1024 / 1024).toFixed(1));
    cpuPercent = 0;
  }

  return {
    cpuPercent,
    memoryMB,
    childProcesses: 0,
  };
}

/**
 * 启动周期采集
 */
function startMonitoring(getChildPids, intervalMs = DEFAULT_INTERVAL_MS) {
  stopMonitoring();
  monitoringTimer = setInterval(async () => {
    const info = await snapshot();
    if (getChildPids) {
      const childPids = getChildPids();
      info.childProcesses = childPids.length;
      for (const pid of childPids) {
        try {
          const stats = await pidusage(pid);
          info.cpuPercent += parseFloat(stats.cpu.toFixed(1));
          info.memoryMB += parseFloat((stats.memory / 1024 / 1024).toFixed(1));
        } catch {}
      }
      info.cpuPercent = parseFloat(info.cpuPercent.toFixed(1));
      info.memoryMB = parseFloat(info.memoryMB.toFixed(1));
    }
    if (resourceUpdateCallback) {
      resourceUpdateCallback(info);
    }
  }, intervalMs);
}

/**
 * 停止采集
 */
function stopMonitoring() {
  if (monitoringTimer) {
    clearInterval(monitoringTimer);
    monitoringTimer = null;
  }
}

/**
 * 资源变化回调
 */
function onResourceUpdate(callback) {
  resourceUpdateCallback = callback;
}

module.exports = {
  snapshot,
  startMonitoring,
  stopMonitoring,
  onResourceUpdate,
};
