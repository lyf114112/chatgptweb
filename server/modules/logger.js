// server/modules/logger.js
// 统一日志：双输出（终端 + 项目内 logs/ 文件）、按天滚动、14 天自动清理。
// 零第三方依赖，模块加载即完成初始化，文件写入全部容错（失败只降级到终端，绝不抛错阻断启动）。

const fs = require('fs');
const path = require('path');

// 项目根 logs/ 目录（server/modules/logger.js → 上两级）
const LOG_DIR = path.join(__dirname, '..', '..', 'logs');
const MAX_LOG_DAYS = 14;
const FILE_PREFIX = 'devspace-';

// 保留原始流引用，避免本模块自身重定向造成递归
const origStdout = process.stdout;
const origStderr = process.stderr;

// 当前日志文件流与所属日期（跨天切换）
let logStream = null;
let currentDate = '';

// 清理任务每日最多跑一次
let lastCleanupDate = '';

/**
 * 返回当天日期字符串 YYYY-MM-DD（本地时区）
 */
function today() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/**
 * 返回当前日志文件完整路径
 */
function currentLogPath() {
  return path.join(LOG_DIR, `${FILE_PREFIX}${today()}.log`);
}

/**
 * 切换/打开当天的日志文件流。跨天调用时关闭旧流。
 */
function rotateStreamIfNeeded() {
  const now = today();
  if (now === currentDate && logStream) return;

  if (logStream) {
    try { logStream.end(); } catch {}
    logStream = null;
  }

  try {
    if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
    logStream = fs.createWriteStream(currentLogPath(), { flags: 'a' });
    currentDate = now;
    logStream.on('error', () => { logStream = null; }); // 写失败降级，不抛
    cleanupOldLogs();
  } catch {
    logStream = null; // 目录/文件创建失败：仅终端输出
  }
}

/**
 * 删除超过 MAX_LOG_DAYS 天的 devspace-*.log 文件（每日最多执行一次）
 */
function cleanupOldLogs() {
  if (lastCleanupDate === today()) return;
  lastCleanupDate = today();

  let files;
  try {
    files = fs.readdirSync(LOG_DIR);
  } catch { return; }

  const cutoff = Date.now() - MAX_LOG_DAYS * 24 * 60 * 60 * 1000;
  for (const f of files) {
    if (!f.startsWith(FILE_PREFIX) || !f.endsWith('.log')) continue;
    try {
      const st = fs.statSync(path.join(LOG_DIR, f));
      if (st.mtimeMs < cutoff) fs.unlinkSync(path.join(LOG_DIR, f));
    } catch {}
  }
}

/**
 * 时间戳 YYYY-MM-DD HH:mm:ss.SSS
 */
function timestamp() {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/**
 * 写一条日志：文件 + 终端双输出
 * @param {'debug'|'info'|'warn'|'error'} level
 * @param {string} tag 模块标签
 * @param {...any} args 任意参数，按 console 规则拼接
 */
function log(level, tag, ...args) {
  const text = args.map((a) => {
    if (a instanceof Error) return a.stack || a.message;
    if (typeof a === 'object' && a !== null) {
      try { return JSON.stringify(a); } catch { return String(a); }
    }
    return String(a);
  }).join(' ');

  const line = `${timestamp()} [${level.toUpperCase()}] [${tag}] ${text}`;

  // 文件输出（容错）
  try {
    rotateStreamIfNeeded();
    if (logStream && logStream.writable) {
      logStream.write(line + '\n');
    }
  } catch {}

  // 终端输出：warn/error 走 stderr，其余 stdout
  const stream = (level === 'warn' || level === 'error') ? origStderr : origStdout;
  stream.write(line + '\n');
}

/**
 * 创建绑定模块标签的日志器
 * @param {string} tag 模块名，例如 'configManager'
 * @returns {{debug: Function, info: Function, warn: Function, error: Function}}
 */
function getLogger(tag) {
  return {
    debug: (...args) => log('debug', tag, ...args),
    info: (...args) => log('info', tag, ...args),
    warn: (...args) => log('warn', tag, ...args),
    error: (...args) => log('error', tag, ...args),
  };
}

// 模块加载时预创建目录，确保首条日志能落盘
try {
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
} catch {}

module.exports = {
  getLogger,
  debug: (...args) => log('debug', 'app', ...args),
  info: (...args) => log('info', 'app', ...args),
  warn: (...args) => log('warn', 'app', ...args),
  error: (...args) => log('error', 'app', ...args),
};
