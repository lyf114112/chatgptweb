// server/modules/processManager.js
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const processes = new Map();
const PID_DIR = path.join(process.env.USERPROFILE || process.env.HOME, '.devspace', '.pids');

function ensurePidDir() {
  if (!fs.existsSync(PID_DIR)) {
    fs.mkdirSync(PID_DIR, { recursive: true });
  }
}

function writePid(name, pid) {
  ensurePidDir();
  fs.writeFileSync(path.join(PID_DIR, `${name}.pid`), String(pid));
}

function readPid(name) {
  const pidFile = path.join(PID_DIR, `${name}.pid`);
  if (!fs.existsSync(pidFile)) return null;
  return parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
}

function removePid(name) {
  const pidFile = path.join(PID_DIR, `${name}.pid`);
  if (fs.existsSync(pidFile)) fs.unlinkSync(pidFile);
}

function isProcessAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * 启动子进程
 * @param {string} name - 进程名称（如 'cloudflared', 'devspace'）
 * @param {string} command - 命令
 * @param {string[]} args - 参数列表
 * @param {object} options - spawn 选项
 * @returns {ChildProcess}
 */
function spawnProcess(name, command, args = [], options = {}) {
  if (processes.has(name) && isProcessAlive(processes.get(name).pid)) {
    throw new Error(`Process "${name}" is already running (pid: ${processes.get(name).pid})`);
  }

  const defaultOptions = {
    cwd: process.cwd(),
    env: { ...process.env },
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  };

  const child = spawn(command, args, { ...defaultOptions, ...options });
  const entry = { process: child, pid: child.pid, startTime: Date.now(), retryCount: 0 };

  processes.set(name, entry);
  writePid(name, child.pid);

  child.on('exit', (code, signal) => {
    const e = processes.get(name);
    if (e && e._onExit) e._onExit(code, signal);
  });

  return child;
}

/**
 * 注册 stdout 数据回调
 */
function onOutput(name, callback) {
  const entry = processes.get(name);
  if (!entry || !entry.process) return;
  entry.process.stdout.on('data', (data) => callback(data.toString()));
  entry.process.stderr.on('data', (data) => callback(data.toString()));
}

/**
 * 优雅终止子进程（SIGTERM → 3s → SIGKILL）
 * 只停止本工具启动的进程（通过 PID 校验）
 */
function stop(name) {
  return new Promise((resolve) => {
    const entry = processes.get(name);
    if (!entry || !entry.process) {
      removePid(name);
      return resolve();
    }

    const currentPid = readPid(name);
    if (currentPid !== null && currentPid !== entry.pid) {
      removePid(name);
      processes.delete(name);
      return resolve();
    }

    const child = entry.process;
    let killed = false;

    const forceKillTimer = setTimeout(() => {
      if (!killed) {
        try { child.kill('SIGKILL'); } catch {}
      }
    }, 3000);

    child.on('exit', () => {
      killed = true;
      clearTimeout(forceKillTimer);
      removePid(name);
      processes.delete(name);
      resolve();
    });

    try { child.kill('SIGTERM'); } catch {}
  });
}

/**
 * 停止所有本工具管理的子进程
 */
async function stopAll() {
  const names = [...processes.keys()];
  const order = ['devspace', 'cloudflared'];
  for (const name of order) {
    if (names.includes(name)) {
      await stop(name);
    }
  }
  for (const name of names) {
    if (!order.includes(name)) {
      await stop(name);
    }
  }
}

/**
 * 重启子进程
 */
async function restart(name, command, args, options) {
  await stop(name);
  return spawnProcess(name, command, args, options);
}

/**
 * 获取所有子进程状态
 */
function getStatus() {
  const result = {};
  for (const [name, entry] of processes) {
    result[name] = {
      pid: entry.pid,
      running: isProcessAlive(entry.pid),
      uptime: Date.now() - entry.startTime,
    };
  }
  return result;
}

/**
 * 子进程崩溃守护（自动重启）
 */
function guard(name, maxRetries = 1) {
  const entry = processes.get(name);
  if (!entry) return;

  entry._onExit = (code, signal) => {
    if (entry.retryCount < maxRetries && code !== 0 && signal !== 'SIGTERM' && signal !== 'SIGKILL') {
      entry.retryCount++;
      console.warn(`[processManager] "${name}" exited unexpectedly (code=${code}, signal=${signal}), retrying (${entry.retryCount}/${maxRetries})...`);
      if (entry._onGuardTrigger) {
        entry._onGuardTrigger(name, code, signal, entry.retryCount);
      }
    } else if (entry.retryCount >= maxRetries) {
      console.error(`[processManager] "${name}" exceeded max retries (${maxRetries})`);
      if (entry._onGuardExhausted) {
        entry._onGuardExhausted(name);
      }
    }
  };
}

/**
 * 注册守护回调
 */
function onGuardTrigger(name, callback) {
  const entry = processes.get(name);
  if (entry) entry._onGuardTrigger = callback;
}

function onGuardExhausted(name, callback) {
  const entry = processes.get(name);
  if (entry) entry._onGuardExhausted = callback;
}

/**
 * 清理残留进程中（本工具启动的）
 */
async function cleanupStaleProcesses() {
  for (const name of ['devspace', 'cloudflared']) {
    const pid = readPid(name);
    if (pid !== null && isProcessAlive(pid)) {
      console.warn(`[processManager] Found stale "${name}" process (pid: ${pid}), cleaning up...`);
      try { process.kill(pid, 'SIGTERM'); } catch {}
      await new Promise(r => setTimeout(r, 1000));
      if (isProcessAlive(pid)) {
        try { process.kill(pid, 'SIGKILL'); } catch {}
      }
    }
    removePid(name);
  }
}

module.exports = {
  spawnProcess,
  onOutput,
  stop,
  stopAll,
  restart,
  getStatus,
  guard,
  onGuardTrigger,
  onGuardExhausted,
  cleanupStaleProcesses,
  isProcessAlive,
  readPid,
};
