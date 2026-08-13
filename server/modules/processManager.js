// server/modules/processManager.js
const { spawn, execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const logger = require('./logger').getLogger('processManager');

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

function findListeningPids(port, host = '127.0.0.1') {
  if (process.platform !== 'win32') return [];
  try {
    const output = execFileSync('netstat.exe', ['-ano'], { encoding: 'utf8', timeout: 5000 });
    const endpoint = `${host}:${port}`;
    return [...new Set(output
      .split(/\r?\n/)
      .filter(line => line.includes(endpoint) && line.includes('LISTENING'))
      .map(line => parseInt(line.trim().split(/\s+/).pop(), 10))
      .filter(pid => Number.isInteger(pid) && pid > 0))];
  } catch {
    return [];
  }
}

function bindPortProcess(name, port, host = '127.0.0.1') {
  const entry = processes.get(name);
  if (!entry) return null;
  const pids = findListeningPids(port, host).filter(pid => pid !== process.pid);
  if (pids.length === 0) return null;
  entry.servicePid = pids[0];
  entry.servicePort = port;
  writePid(name, entry.servicePid);
  return entry.servicePid;
}

function getManagedPid(entry) {
  return entry.servicePid || entry.pid;
}

function isDevSpaceServeCommand(commandLine) {
  if (!commandLine) return false;
  return (
    // npx -y @waishnav/devspace serve
    /@waishnav[\\/]devspace/i.test(commandLine) && /\bserve\b/i.test(commandLine)
  ) ||
    // node ... node_modules/@waishnav/devspace/dist/cli.js serve
    (/node(?:\.exe)?["\s]+.*node_modules[\\/]@waishnav[\\/]devspace[\\/]dist[\\/]cli\.js/i.test(commandLine) && /\bserve\b/i.test(commandLine)) ||
    /(^|[\s"\\/])devspace(?:\.cmd|\.exe)?["\s]+serve\b/i.test(commandLine);
}

function selectDevSpaceServePids(processInfos) {
  return processInfos
    .filter(info => info && Number.isInteger(info.pid) && isDevSpaceServeCommand(info.commandLine))
    .map(info => info.pid);
}

function listProcessCommandLines() {
  if (process.platform !== 'win32') return [];
  try {
    const output = execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress',
    ], { encoding: 'utf8', timeout: 10000 });
    const parsed = JSON.parse(output || '[]');
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows.map(row => ({
      pid: Number(row.ProcessId),
      commandLine: row.CommandLine || '',
    })).filter(row => Number.isInteger(row.pid));
  } catch {
    return [];
  }
}

function getProcessCommandLine(pid) {
  if (process.platform !== 'win32' || !pid) return '';
  try {
    const output = execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
    ], { encoding: 'utf8', timeout: 5000 });
    return output.trim();
  } catch {
    return '';
  }
}

function getListeningProcessInfos(port, host = '127.0.0.1') {
  return findListeningPids(port, host).map(pid => ({
    pid,
    commandLine: getProcessCommandLine(pid),
  }));
}

function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], () => {});
    return;
  }
  try { process.kill(pid, 'SIGTERM'); } catch {}
}

function attachOutputCallback(entry, callback) {
  entry.process.stdout.on('data', (data) => callback(data.toString()));
  entry.process.stderr.on('data', (data) => callback(data.toString()));
}

function attachExitHandler(name, entry) {
  entry.process.on('exit', (code, signal) => {
    const e = processes.get(name);
    if (e && e._onExit) e._onExit(code, signal);
  });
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
  const spawnOptions = { ...defaultOptions, ...options };

  const child = spawn(command, args, spawnOptions);
  const entry = {
    process: child,
    pid: child.pid,
    command,
    args,
    options: spawnOptions,
    startTime: Date.now(),
    retryCount: 0,
    outputCallbacks: [],
  };

  processes.set(name, entry);
  writePid(name, child.pid);
  attachExitHandler(name, entry);

  return child;
}

/**
 * 注册 stdout 数据回调
 */
function onOutput(name, callback) {
  const entry = processes.get(name);
  if (!entry || !entry.process) return;
  entry.outputCallbacks.push(callback);
  attachOutputCallback(entry, callback);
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

    const managedPid = getManagedPid(entry);
    entry.stopping = true;
    const currentPid = readPid(name);
    if (currentPid !== null && currentPid !== managedPid) {
      removePid(name);
      processes.delete(name);
      return resolve();
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearInterval(checkTimer);
      clearTimeout(forceKillTimer);
      removePid(name);
      processes.delete(name);
      resolve();
    };

    const checkTimer = setInterval(() => {
      if (!isProcessAlive(managedPid)) finish();
    }, 300);

    const forceKillTimer = setTimeout(() => {
      killProcessTree(managedPid);
      setTimeout(finish, 1000);
    }, 3000);

    entry.process.once('exit', () => {
      if (!entry.servicePid || !isProcessAlive(entry.servicePid)) finish();
    });

    try { killProcessTree(managedPid); } catch {}
    if (!isProcessAlive(managedPid)) finish();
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
    const managedPid = getManagedPid(entry);
    result[name] = {
      pid: managedPid,
      running: isProcessAlive(managedPid),
      uptime: Date.now() - entry.startTime,
    };
  }
  return result;
}

function restartEntry(name, entry) {
  const child = spawn(entry.command, entry.args, entry.options);
  entry.process = child;
  entry.pid = child.pid;
  entry.servicePid = null;
  entry.servicePort = null;
  entry.startTime = Date.now();
  entry.stopping = false;
  writePid(name, child.pid);
  attachExitHandler(name, entry);
  for (const callback of entry.outputCallbacks) {
    attachOutputCallback(entry, callback);
  }
  return child;
}

/**
 * 子进程崩溃守护（自动重启）
 */
function guard(name, maxRetries = 1) {
  const entry = processes.get(name);
  if (!entry) return;

  entry._onExit = (code, signal) => {
    if (entry.stopping || code === 0 || signal === 'SIGTERM' || signal === 'SIGKILL') return;

    if (entry.retryCount < maxRetries) {
      entry.retryCount++;
      logger.warn(`"${name}" exited unexpectedly (code=${code}, signal=${signal}), retrying (${entry.retryCount}/${maxRetries})...`);
      restartEntry(name, entry);
      if (entry._onGuardTrigger) {
        entry._onGuardTrigger(name, code, signal, entry.retryCount);
      }
    } else if (entry.retryCount >= maxRetries) {
      logger.error(`"${name}" exceeded max retries (${maxRetries})`);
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

async function cleanupDevSpaceProcesses() {
  const entry = processes.get('devspace');
  if (entry) entry.stopping = true;

  const pids = selectDevSpaceServePids(listProcessCommandLines()).filter(pid => pid !== process.pid);
  let cleaned = false;

  for (const pid of pids) {
    logger.warn(`Found stale DevSpace serve process (pid: ${pid}), cleaning up...`);
    killProcessTree(pid);
    await new Promise(r => setTimeout(r, 1000));
    if (isProcessAlive(pid)) {
      killProcessTree(pid);
    }
    cleaned = true;
  }

  removePid('devspace');
  processes.delete('devspace');
  return cleaned;
}

async function cleanupDevSpacePort(port = 7676, host = '127.0.0.1') {
  const pids = findListeningPids(port, host).filter(pid => pid !== process.pid);
  let cleaned = false;

  for (const pid of pids) {
    const commandLine = getProcessCommandLine(pid);
    if (!isDevSpaceServeCommand(commandLine)) continue;

    logger.warn(`Found stale DevSpace listener on port ${port} (pid: ${pid}), cleaning up...`);
    killProcessTree(pid);
    await new Promise(r => setTimeout(r, 1000));
    if (isProcessAlive(pid)) {
      killProcessTree(pid);
    }
    cleaned = true;
  }

  return cleaned;
}

/**
 * 清理残留进程中（本工具启动的）
 */
async function cleanupStaleProcesses() {
  for (const name of ['devspace', 'cloudflared']) {
    const pid = readPid(name);
    if (pid !== null && isProcessAlive(pid)) {
      logger.warn(`Found stale "${name}" process (pid: ${pid}), cleaning up...`);
      try { killProcessTree(pid); } catch {}
      await new Promise(r => setTimeout(r, 1000));
      if (isProcessAlive(pid)) {
        killProcessTree(pid);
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
  cleanupDevSpaceProcesses,
  cleanupDevSpacePort,
  findListeningPids,
  getListeningProcessInfos,
  bindPortProcess,
  isDevSpaceServeCommand,
  selectDevSpaceServePids,
  isProcessAlive,
  readPid,
};
