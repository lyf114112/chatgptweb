# DevSpace 控制台 MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现 DevSpace 控制台 MVP（F1-F7），让非技术用户一键将 ChatGPT 接入本地电脑操控项目代码。

**Architecture:** 单体分层架构 — 单 Node.js 进程，内部分路由层（Express）、服务层（业务编排）、模块层（7 个独立功能模块）。Web UI 静态文件由 Express 托管，前后端通过 REST + SSE 通信。

**Tech Stack:** Node.js + Express (后端)，原生 HTML + CSS + Vanilla JS (前端)，child_process.spawn (进程管理)，pidusage (资源监控)

---

## File Structure

```
chatgptweb/
├── server/
│   ├── index.js                # 入口：启动 Express，注册路由，打开浏览器
│   ├── api/
│   │   └── router.js           # 路由层：所有 REST + SSE 端点
│   ├── services/
│   │   ├── launchService.js     # 一键启停编排
│   │   ├── statusService.js    # 状态总览管理
│   │   └── envCheckService.js  # 环境自检
│   └── modules/
│       ├── processManager.js   # 子进程启停/守护/输出捕获
│       ├── tunnelParser.js     # cloudflared 输出→URL 提取
│       ├── configManager.js    # config.json 备份/读写/回滚
│       ├── authManager.js      # auth.json 读取/脱敏
│       ├── projectInspector.js # 目录特征扫描与体检
│       ├── healthChecker.js    # 进程/端口/MCP 连通性
│       └── resourceMonitor.js  # CPU/内存占用采集
├── web/
│   ├── index.html              # 主页面
│   ├── css/
│   │   └── style.css           # 全局样式
│   └── js/
│       ├── app.js              # 应用入口 & 状态管理
│       ├── api.js              # REST/SSE 通信封装
│       └── components/
│           ├── statusBar.js    # 顶部状态灯
│           ├── launchPanel.js  # 启动/停止按钮 + 分步进度
│           ├── projectDir.js   # 项目目录选择与体检
│           ├── credential.js   # MCP 地址 & 密码复制
│           └── resourceInfo.js # 资源占用显示
├── package.json
├── start.bat                   # Windows 一键启动脚本
└── docs/
    └── superpowers/
        └── specs/
            └── 2026-06-20-devspace-console-design.md
```

---

### Task 1: 项目初始化 & package.json

**Files:**
- Create: `package.json`
- Create: `start.bat`

- [ ] **Step 1: 创建 package.json**

```json
{
  "name": "devspace-console",
  "version": "0.1.0",
  "description": "DevSpace 控制台 - 一键将 ChatGPT 接入本地电脑",
  "main": "server/index.js",
  "scripts": {
    "start": "node server/index.js",
    "dev": "nodemon server/index.js"
  },
  "dependencies": {
    "express": "^4.21.0",
    "pidusage": "^3.0.2",
    "open": "^10.1.0"
  },
  "devDependencies": {
    "nodemon": "^3.1.0"
  }
}
```

- [ ] **Step 2: 创建 start.bat**

```bat
@echo off
node server/index.js
pause
```

- [ ] **Step 3: 安装依赖**

Run: `cd E:\AI\PPT\chatgptweb && npm install`
Expected: 成功安装 express, pidusage, open 及其依赖

- [ ] **Step 4: 验证安装**

Run: `cd E:\AI\PPT\chatgptweb && node -e "require('express'); console.log('OK')"`
Expected: 输出 "OK"

- [ ] **Step 5: 提交**

```bash
git add package.json package-lock.json start.bat
git commit -m "chore: initialize project with dependencies"
```

---

### Task 2: processManager — 子进程启停/守护/输出捕获

**Files:**
- Create: `server/modules/processManager.js`

这是所有后续模块的基础，必须最先实现。

- [ ] **Step 1: 编写 processManager 模块**

```js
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
      // PID 不匹配，不是本工具启动的进程，不杀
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
  // 按序停止：devspace → cloudflared
  const order = ['devspace', 'cloudflared'];
  for (const name of order) {
    if (names.includes(name)) {
      await stop(name);
    }
  }
  // 停止其他未在 order 中的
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
      // 注意：实际重启需要在 launchService 层处理，这里只发出事件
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
      // 等待一小段时间确认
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
```

- [ ] **Step 2: 验证模块可加载**

Run: `cd E:\AI\PPT\chatgptweb && node -e "const pm = require('./server/modules/processManager'); console.log('processManager OK:', Object.keys(pm).join(', '))"`
Expected: 输出 "processManager OK: spawnProcess, onOutput, stop, stopAll, restart, getStatus, guard, onGuardTrigger, onGuardExhausted, cleanupStaleProcesses, isProcessAlive, readPid"

- [ ] **Step 3: 提交**

```bash
git add server/modules/processManager.js
git commit -m "feat: add processManager module for child process lifecycle"
```

---

### Task 3: tunnelParser — cloudflared 输出→URL 提取

**Files:**
- Create: `server/modules/tunnelParser.js`

- [ ] **Step 1: 编写 tunnelParser 模块**

```js
// server/modules/tunnelParser.js
const TUNNEL_URL_REGEX = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
const CAPTURE_TIMEOUT_MS = 30000;

let currentUrl = null;
let urlChangeCallback = null;
let timeoutCallback = null;
let parseFailCallback = null;
let watching = false;
let outputBuffer = '';
let captureTimer = null;

/**
 * 开始监听 cloudflared 子进程输出
 * @param {ChildProcess} childProcess - processManager 启动的 cloudflared 进程
 */
function startWatching(childProcess) {
  stopWatching();
  watching = true;
  outputBuffer = '';
  currentUrl = null;

  childProcess.stdout.on('data', onData);
  childProcess.stderr.on('data', onData);

  // 启动超时计时器
  captureTimer = setTimeout(() => {
    if (!currentUrl && timeoutCallback) {
      console.warn('[tunnelParser] Timeout: no tunnel URL captured within 30s');
      timeoutCallback();
    }
  }, CAPTURE_TIMEOUT_MS);
}

function onData(chunk) {
  if (!watching) return;
  const text = chunk.toString();
  outputBuffer += text;

  const match = text.match(TUNNEL_URL_REGEX);
  if (match) {
    const newUrl = match[0];
    if (newUrl !== currentUrl) {
      const oldUrl = currentUrl;
      currentUrl = newUrl;
      clearTimeout(captureTimer);
      console.log(`[tunnelParser] Tunnel URL captured: ${currentUrl}`);
      if (urlChangeCallback) {
        urlChangeCallback(currentUrl, oldUrl);
      }
    }
  }
}

/**
 * 停止监听
 */
function stopWatching() {
  watching = false;
  if (captureTimer) {
    clearTimeout(captureTimer);
    captureTimer = null;
  }
}

/**
 * 获取当前隧道 URL
 */
function getCurrentUrl() {
  return currentUrl;
}

/**
 * 手动设置 URL（用于手动输入模式）
 */
function setManualUrl(url) {
  if (url && !url.startsWith('https://')) {
    url = 'https://' + url;
  }
  const oldUrl = currentUrl;
  currentUrl = url;
  if (urlChangeCallback && url !== oldUrl) {
    urlChangeCallback(currentUrl, oldUrl);
  }
}

/**
 * URL 变化回调注册
 */
function onUrlChange(callback) {
  urlChangeCallback = callback;
}

/**
 * 超时回调注册
 */
function onTimeout(callback) {
  timeoutCallback = callback;
}

/**
 * 解析失败回调注册
 */
function onParseFail(callback) {
  parseFailCallback = callback;
}

/**
 * 重置所有状态
 */
function reset() {
  stopWatching();
  currentUrl = null;
  outputBuffer = '';
}

module.exports = {
  startWatching,
  stopWatching,
  getCurrentUrl,
  setManualUrl,
  onUrlChange,
  onTimeout,
  onParseFail,
  reset,
};
```

- [ ] **Step 2: 验证模块可加载**

Run: `cd E:\AI\PPT\chatgptweb && node -e "const tp = require('./server/modules/tunnelParser'); console.log('tunnelParser OK:', Object.keys(tp).join(', '))"`
Expected: 输出 "tunnelParser OK: startWatching, stopWatching, getCurrentUrl, setManualUrl, onUrlChange, onTimeout, onParseFail, reset"

- [ ] **Step 3: 提交**

```bash
git add server/modules/tunnelParser.js
git commit -m "feat: add tunnelParser module for cloudflared URL extraction"
```

---

### Task 4: configManager — config.json 备份/读写/回滚

**Files:**
- Create: `server/modules/configManager.js`

- [ ] **Step 1: 编写 configManager 模块**

```js
// server/modules/configManager.js
const fs = require('fs');
const path = require('path');

const DEVSPACE_DIR = path.join(process.env.USERPROFILE || process.env.HOME, '.devspace');
const CONFIG_PATH = path.join(DEVSPACE_DIR, 'config.json');
const MAX_BACKUPS = 5;

function ensureDevSpaceDir() {
  if (!fs.existsSync(DEVSPACE_DIR)) {
    fs.mkdirSync(DEVSPACE_DIR, { recursive: true });
  }
}

/**
 * 读取 config.json
 */
function read() {
  if (!fs.existsSync(CONFIG_PATH)) {
    return { allowedRoots: [], publicBaseUrl: '' };
  }
  try {
    const content = fs.readFileSync(CONFIG_PATH, 'utf8');
    return JSON.parse(content);
  } catch (err) {
    console.error('[configManager] Failed to read config.json:', err.message);
    return { allowedRoots: [], publicBaseUrl: '' };
  }
}

/**
 * 备份当前 config
 * @returns {string} 备份文件路径
 */
function backup() {
  if (!fs.existsSync(CONFIG_PATH)) return null;
  ensureDevSpaceDir();

  const timestamp = Date.now();
  const backupPath = path.join(DEVSPACE_DIR, `config.json.bak.${timestamp}`);
  fs.copyFileSync(CONFIG_PATH, backupPath);

  // 清理旧备份，只保留 MAX_BACKUPS 个
  const backupFiles = fs.readdirSync(DEVSPACE_DIR)
    .filter(f => f.startsWith('config.json.bak.'))
    .sort()
    .map(f => path.join(DEVSPACE_DIR, f));

  while (backupFiles.length > MAX_BACKUPS) {
    fs.unlinkSync(backupFiles.shift());
  }

  console.log(`[configManager] Backup created: ${backupPath}`);
  return backupPath;
}

/**
 * 写入 config.json（合并写入，写前自动备份）
 * @param {object} partial - 要合并的配置字段
 */
function write(partial) {
  ensureDevSpaceDir();
  const current = read();
  const merged = { ...current, ...partial };

  // 先备份
  backup();

  // 写入
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf8');

  // 校验写入
  try {
    const verify = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    if (verify.publicBaseUrl !== merged.publicBaseUrl || 
        JSON.stringify(verify.allowedRoots) !== JSON.stringify(merged.allowedRoots)) {
      throw new Error('Config verification failed: written data does not match');
    }
  } catch (err) {
    console.error('[configManager] Write verification failed, rolling back:', err.message);
    // 使用最近的备份回滚 — 因为我们刚写之前已经备份了
    rollback();
    throw err;
  }

  console.log('[configManager] Config written successfully');
}

/**
 * 从最近备份恢复 config
 * @param {string} backupPath - 可选，指定备份路径
 */
function rollback(backupPath) {
  ensureDevSpaceDir();

  let sourcePath = backupPath;
  if (!sourcePath) {
    // 找最近的备份
    const backupFiles = fs.readdirSync(DEVSPACE_DIR)
      .filter(f => f.startsWith('config.json.bak.'))
      .sort();
    if (backupFiles.length === 0) {
      console.warn('[configManager] No backup found for rollback');
      return;
    }
    sourcePath = path.join(DEVSPACE_DIR, backupFiles[backupFiles.length - 1]);
  }

  if (!fs.existsSync(sourcePath)) {
    console.error('[configManager] Backup file not found:', sourcePath);
    return;
  }

  fs.copyFileSync(sourcePath, CONFIG_PATH);
  console.log(`[configManager] Config rolled back from: ${sourcePath}`);
}

/**
 * 更新 allowedRoots
 */
function updateAllowedRoots(dirs) {
  write({ allowedRoots: Array.isArray(dirs) ? dirs : [dirs] });
}

/**
 * 更新 publicBaseUrl
 */
function updatePublicBaseUrl(url) {
  write({ publicBaseUrl: url });
}

/**
 * 获取 config.json 路径
 */
function getConfigPath() {
  return CONFIG_PATH;
}

/**
 * 获取 .devspace 目录路径
 */
function getDevSpaceDir() {
  return DEVSPACE_DIR;
}

module.exports = {
  read,
  write,
  backup,
  rollback,
  updateAllowedRoots,
  updatePublicBaseUrl,
  getConfigPath,
  getDevSpaceDir,
};
```

- [ ] **Step 2: 验证模块可加载**

Run: `cd E:\AI\PPT\chatgptweb && node -e "const cm = require('./server/modules/configManager'); console.log('configManager OK:', Object.keys(cm).join(', '))"`
Expected: 输出 "configManager OK: read, write, backup, rollback, updateAllowedRoots, updatePublicBaseUrl, getConfigPath, getDevSpaceDir"

- [ ] **Step 3: 提交**

```bash
git add server/modules/configManager.js
git commit -m "feat: add configManager module for config.json backup/read/write/rollback"
```

---

### Task 5: authManager — auth.json 读取/脱敏

**Files:**
- Create: `server/modules/authManager.js`

- [ ] **Step 1: 编写 authManager 模块**

```js
// server/modules/authManager.js
const fs = require('fs');
const path = require('path');

const DEVSPACE_DIR = path.join(process.env.USERPROFILE || process.env.HOME, '.devspace');
const AUTH_PATH = path.join(DEVSPACE_DIR, 'auth.json');

/**
 * 读取 Owner 密码
 * @returns {string|null}
 */
function getPassword() {
  if (!fs.existsSync(AUTH_PATH)) return null;
  try {
    const content = fs.readFileSync(AUTH_PATH, 'utf8');
    const auth = JSON.parse(content);
    // auth.json 结构: { owners: [{ name: "owner", password: "xxx" }] }
    if (auth.owners && auth.owners.length > 0) {
      return auth.owners[0].password || null;
    }
    // 也可能直接有 password 字段
    if (auth.password) {
      return auth.password;
    }
    return null;
  } catch (err) {
    console.error('[authManager] Failed to read auth.json:', err.message);
    return null;
  }
}

/**
 * 获取脱敏密码
 */
function getMaskedPassword() {
  const pwd = getPassword();
  if (!pwd) return '';
  return '•'.repeat(pwd.length);
}

/**
 * 获取密码长度
 */
function getPasswordLength() {
  const pwd = getPassword();
  return pwd ? pwd.length : 0;
}

/**
 * 获取完整 MCP 地址（含 /mcp）
 * @param {string} tunnelUrl - 隧道域名，如 https://xxx.trycloudflare.com
 */
function getMcpUrl(tunnelUrl) {
  if (!tunnelUrl) return null;
  // 确保末尾没有斜杠，再拼 /mcp
  return tunnelUrl.replace(/\/+$/, '') + '/mcp';
}

/**
 * 检查 auth.json 是否存在
 */
function exists() {
  return fs.existsSync(AUTH_PATH);
}

module.exports = {
  getPassword,
  getMaskedPassword,
  getPasswordLength,
  getMcpUrl,
  exists,
};
```

- [ ] **Step 2: 验证模块可加载**

Run: `cd E:\AI\PPT\chatgptweb && node -e "const am = require('./server/modules/authManager'); console.log('authManager OK:', Object.keys(am).join(', '))"`
Expected: 输出 "authManager OK: getPassword, getMaskedPassword, getPasswordLength, getMcpUrl, exists"

- [ ] **Step 3: 提交**

```bash
git add server/modules/authManager.js
git commit -m "feat: add authManager module for auth.json read and password masking"
```

---

### Task 6: projectInspector — 目录特征扫描与体检

**Files:**
- Create: `server/modules/projectInspector.js`

- [ ] **Step 1: 编写 projectInspector 模块**

```js
// server/modules/projectInspector.js
const fs = require('fs');
const path = require('path');

const PROJECT_MARKERS = ['.git', 'package.json', 'pyproject.toml', 'src', 'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle'];
const INVALID_FILES = ['nul', 'NUL', 'Thumbs.db', '.DS_Store', 'desktop.ini'];

/**
 * 扫描目录特征，体检项目目录合法性
 * @param {string} dir - 目录路径
 * @returns {InspectionResult}
 */
function inspect(dir) {
  if (!dir || !fs.existsSync(dir)) {
    return {
      dir: dir || '',
      isEmpty: false,
      hasInvalidFiles: false,
      hasProjectMarkers: false,
      markers: [],
      suggestedDirs: [],
      isLikelyProjectRoot: false,
      warnings: ['目录不存在或路径无效'],
    };
  }

  const stat = fs.statSync(dir);
  if (!stat.isDirectory()) {
    return {
      dir,
      isEmpty: false,
      hasInvalidFiles: false,
      hasProjectMarkers: false,
      markers: [],
      suggestedDirs: [],
      isLikelyProjectRoot: false,
      warnings: ['选择的路径不是目录'],
    };
  }

  const entries = fs.readdirSync(dir);
  const files = entries.filter(e => {
    try { return fs.statSync(path.join(dir, e)).isFile(); } catch { return false; }
  });
  const dirs = entries.filter(e => {
    try { return fs.statSync(path.join(dir, e)).isDirectory(); } catch { return false; }
  });

  const warnings = [];

  // 规则 1：空目录
  const isEmpty = entries.length === 0;
  if (isEmpty) {
    warnings.push('这是空目录，ChatGPT 连接后看不到任何代码');
  }

  // 规则 2：仅有无效文件
  const validFiles = files.filter(f => !INVALID_FILES.includes(f));
  const hasInvalidFiles = entries.length > 0 && validFiles.length === 0 && dirs.length === 0;
  if (hasInvalidFiles) {
    warnings.push('目录中无有效项目文件，ChatGPT 连接后看不到任何代码');
  }

  // 规则 3：发现的项目特征标记
  const markers = entries.filter(e => PROJECT_MARKERS.includes(e));
  const hasProjectMarkers = markers.length > 0;

  if (!hasProjectMarkers && !isEmpty && !hasInvalidFiles) {
    warnings.push('未发现 .git、package.json、pyproject.toml、src 等项目特征，可能不是项目根目录');
  }

  // 规则 4：候选子目录建议
  const suggestedDirs = [];
  for (const sub of dirs) {
    const subPath = path.join(dir, sub);
    try {
      const subEntries = fs.readdirSync(subPath);
      const subMarkers = subEntries.filter(e => PROJECT_MARKERS.includes(e));
      if (subMarkers.length > 0) {
        suggestedDirs.push({ name: sub, path: subPath, markers: subMarkers });
      }
    } catch {}
  }

  if (suggestedDirs.length > 0 && !hasProjectMarkers) {
    const names = suggestedDirs.map(s => s.name).join(', ');
    warnings.push(`子目录 ${names} 中发现了项目特征，你可能想选择其中一个`);
  }

  // 综合判断
  const isLikelyProjectRoot = hasProjectMarkers;

  return {
    dir,
    isEmpty,
    hasInvalidFiles,
    hasProjectMarkers,
    markers,
    suggestedDirs,
    isLikelyProjectRoot,
    warnings,
  };
}

module.exports = {
  inspect,
};
```

- [ ] **Step 2: 验证模块可加载**

Run: `cd E:\AI\PPT\chatgptweb && node -e "const pi = require('./server/modules/projectInspector'); console.log('projectInspector OK'); const r = pi.inspect('E:\\\\AI\\\\PPT\\\\chatgptweb'); console.log('Inspect result:', JSON.stringify(r.warnings))"`
Expected: 输出 projectInspector OK 及当前目录的体检结果

- [ ] **Step 3: 提交**

```bash
git add server/modules/projectInspector.js
git commit -m "feat: add projectInspector module for directory validation"
```

---

### Task 7: healthChecker — 进程/端口/MCP 连通性检查

**Files:**
- Create: `server/modules/healthChecker.js`

- [ ] **Step 1: 编写 healthChecker 模块**

```js
// server/modules/healthChecker.js
const net = require('net');
const http = require('http');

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
    const urlObj = new URL(mcpUrl);

    const req = http.request({
      hostname: urlObj.hostname,
      port: urlObj.port || 443,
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
    const result = await checkFn();
    if (healthChangeCallback) {
      healthChangeCallback(result);
    }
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
  checkMcpReachable,
  startPolling,
  stopPolling,
  onHealthChange,
};
```

- [ ] **Step 2: 验证模块可加载**

Run: `cd E:\AI\PPT\chatgptweb && node -e "const hc = require('./server/modules/healthChecker'); console.log('healthChecker OK:', Object.keys(hc).join(', '))"`
Expected: 输出 "healthChecker OK: check, checkPort, checkMcpReachable, startPolling, stopPolling, onHealthChange"

- [ ] **Step 3: 提交**

```bash
git add server/modules/healthChecker.js
git commit -m "feat: add healthChecker module for process/port/MCP health polling"
```

---

### Task 8: resourceMonitor — CPU/内存占用采集

**Files:**
- Create: `server/modules/resourceMonitor.js`

- [ ] **Step 1: 编写 resourceMonitor 模块**

```js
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
    // pidusage 失败时使用 process.memoryUsage 回退
    const mem = process.memoryUsage();
    memoryMB = parseFloat((mem.rss / 1024 / 1024).toFixed(1));
    cpuPercent = 0;
  }

  return {
    cpuPercent,
    memoryMB,
    childProcesses: 0, // 将在集成时由 processManager 补充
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
      // 采集子进程资源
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
```

- [ ] **Step 2: 验证模块可加载**

Run: `cd E:\AI\PPT\chatgptweb && node -e "const rm = require('./server/modules/resourceMonitor'); rm.snapshot().then(r => console.log('resourceMonitor OK:', JSON.stringify(r)))"`
Expected: 输出类似 "resourceMonitor OK: {"cpuPercent":0,"memoryMB":xx,"childProcesses":0}"

- [ ] **Step 3: 提交**

```bash
git add server/modules/resourceMonitor.js
git commit -m "feat: add resourceMonitor module for CPU/memory usage tracking"
```

---

### Task 9: envCheckService — 环境自检

**Files:**
- Create: `server/services/envCheckService.js`

- [ ] **Step 1: 编写 envCheckService 模块**

```js
// server/services/envCheckService.js
const { exec } = require('child_process');
const util = require('util');
const execAsync = util.promisify(exec);
const healthChecker = require('../modules/healthChecker');

const CHECKS = [
  {
    name: 'Node.js',
    minVersion: '20.12.0',
    checkCmd: 'node --version',
    versionRegex: /v(\d+\.\d+\.\d+)/,
    downloadUrl: 'https://nodejs.org/',
    installGuide: '前往 nodejs.org 下载 LTS 版本安装',
  },
  {
    name: 'npm',
    checkCmd: 'npm --version',
    versionRegex: /(\d+\.\d+\.\d+)/,
    downloadUrl: 'https://nodejs.org/',
    installGuide: 'npm 随 Node.js 一起安装，请重新安装 Node.js',
  },
  {
    name: 'Git Bash',
    checkCmd: 'git --exec-prefix',
    versionRegex: null,
    downloadUrl: 'https://git-scm.com/',
    installGuide: '前往 git-scm.com 下载安装 Git for Windows',
    extraCheck: 'bash.exe',
    extraCheckCmd: 'where bash.exe',
  },
  {
    name: 'cloudflared',
    checkCmd: 'cloudflared --version',
    versionRegex: /cloudflared\s+version\s+([\w.-]+)/,
    downloadUrl: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/',
    installGuide: '前往 Cloudflare 官方文档下载 cloudflared',
  },
];

/**
 * 执行环境自检
 */
async function check() {
  const items = [];

  for (const check of CHECKS) {
    const result = {
      name: check.name,
      installed: false,
      version: null,
      downloadUrl: check.downloadUrl,
      installGuide: check.installGuide,
    };

    try {
      const { stdout } = await execAsync(check.checkCmd, { timeout: 5000 });
      result.installed = true;
      if (check.versionRegex) {
        const match = stdout.match(check.versionRegex);
        if (match) result.version = match[1];
      }

      // Git Bash 额外验证 bash.exe 可执行路径
      if (check.extraCheck && check.extraCheckCmd) {
        try {
          await execAsync(check.extraCheckCmd, { timeout: 5000 });
        } catch {
          result.installed = false;
          result.installGuide += '（bash.exe 未找到，请确认 Git 安装时选择了添加到 PATH）';
        }
      }
    } catch {
      result.installed = false;
    }

    items.push(result);
  }

  // 端口 7676 可用性检查
  const portAvailable = !(await healthChecker.checkPort(7676));
  items.push({
    name: '7676 端口',
    installed: portAvailable,
    version: null,
    downloadUrl: '',
    installGuide: portAvailable ? '' : '端口 7676 被占用，请关闭占用进程或稍后重试',
  });

  // Node.js 版本检查
  const nodeItem = items.find(i => i.name === 'Node.js');
  if (nodeItem && nodeItem.installed && nodeItem.version) {
    const [major, minor] = nodeItem.version.split('.').map(Number);
    const [reqMajor, reqMinor] = CHECKS[0].minVersion.split('.').map(Number);
    if (major < reqMajor || (major === reqMajor && minor < reqMinor)) {
      nodeItem.installed = false;
      nodeItem.installGuide = `需要 Node.js ≥ ${CHECKS[0].minVersion}，当前版本 ${nodeItem.version}`;
    }
  }

  return {
    items,
    allPassed: items.every(i => i.installed),
    missingItems: items.filter(i => !i.installed),
  };
}

module.exports = {
  check,
};
```

- [ ] **Step 2: 验证模块可加载**

Run: `cd E:\AI\PPT\chatgptweb && node -e "const ec = require('./server/services/envCheckService'); ec.check().then(r => console.log('envCheck OK, allPassed:', r.allPassed, ', missing:', r.missingItems.map(i=>i.name).join(', ')))"`
Expected: 输出环境自检结果

- [ ] **Step 3: 提交**

```bash
git add server/services/envCheckService.js
git commit -m "feat: add envCheckService for environment prerequisite checking"
```

---

### Task 10: statusService — 状态总览管理

**Files:**
- Create: `server/services/statusService.js`

- [ ] **Step 1: 编写 statusService 模块**

```js
// server/services/statusService.js
const EventEmitter = require('events');

const STATES = {
  IDLE: 'idle',
  STARTING: 'starting',
  CONNECTED: 'connected',
  URL_UPDATE_NEEDED: 'url-update-needed',
  ERROR: 'error',
  STOPPED: 'stopped',
};

const stateEmitter = new EventEmitter();

let currentState = {
  state: STATES.IDLE,
  message: '未启动',
  error: null,
  suggestion: null,
  mcpUrl: null,
  tunnelUrl: null,
  projectDir: null,
  timestamp: Date.now(),
};

/**
 * 获取当前状态
 */
function getStatus() {
  return { ...currentState };
}

/**
 * 更新状态并发射事件
 */
function setState(update) {
  currentState = {
    ...currentState,
    ...update,
    timestamp: Date.now(),
  };
  stateEmitter.emit('state-change', currentState);
}

/**
 * 设置为启动中
 */
function setStarting(message = '启动中...') {
  setState({ state: STATES.STARTING, message, error: null, suggestion: null });
}

/**
 * 设置为已连接
 */
function setConnected(mcpUrl, tunnelUrl) {
  setState({
    state: STATES.CONNECTED,
    message: '已连接',
    error: null,
    suggestion: null,
    mcpUrl,
    tunnelUrl,
  });
}

/**
 * 设置为需更新 ChatGPT 地址
 */
function setUrlUpdateNeeded(mcpUrl, tunnelUrl) {
  setState({
    state: STATES.URL_UPDATE_NEEDED,
    message: '需更新 ChatGPT 地址',
    error: null,
    suggestion: '本地已自动同步，请在 ChatGPT 应用配置中更新 MCP 地址',
    mcpUrl,
    tunnelUrl,
  });
}

/**
 * 设置为异常
 */
function setError(error, suggestion = null) {
  setState({
    state: STATES.ERROR,
    message: '异常',
    error: String(error),
    suggestion,
  });
}

/**
 * 设置为已停止
 */
function setStopped() {
  setState({
    state: STATES.STOPPED,
    message: '已停止',
    error: null,
    suggestion: null,
    mcpUrl: null,
    tunnelUrl: null,
  });
}

/**
 * 设置为空闲
 */
function setIdle() {
  setState({
    state: STATES.IDLE,
    message: '未启动',
    error: null,
    suggestion: null,
    mcpUrl: null,
    tunnelUrl: null,
  });
}

/**
 * 更新项目目录
 */
function setProjectDir(dir) {
  setState({ projectDir: dir });
}

/**
 * 监听状态变化
 */
function onStateChange(callback) {
  stateEmitter.on('state-change', callback);
}

/**
 * 移除监听
 */
function offStateChange(callback) {
  stateEmitter.off('state-change', callback);
}

module.exports = {
  getStatus,
  setState,
  setStarting,
  setConnected,
  setUrlUpdateNeeded,
  setError,
  setStopped,
  setIdle,
  setProjectDir,
  onStateChange,
  offStateChange,
  STATES,
};
```

- [ ] **Step 2: 验证模块可加载**

Run: `cd E:\AI\PPT\chatgptweb && node -e "const ss = require('./server/services/statusService'); console.log('statusService OK, states:', Object.values(ss.STATES).join(', '))"`
Expected: 输出 "statusService OK, states: idle, starting, connected, url-update-needed, error, stopped"

- [ ] **Step 3: 提交**

```bash
git add server/services/statusService.js
git commit -m "feat: add statusService for centralized state management"
```

---

### Task 11: launchService — 一键启停编排（核心）

**Files:**
- Create: `server/services/launchService.js`

- [ ] **Step 1: 编写 launchService 模块**

```js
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
      // 监听 devspace 输出以捕获启动完成信号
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
```

- [ ] **Step 2: 验证模块可加载**

Run: `cd E:\AI\PPT\chatgptweb && node -e "const ls = require('./server/services/launchService'); console.log('launchService OK:', Object.keys(ls).join(', '))"`
Expected: 输出 "launchService OK: startup, shutdown, onProgress, isLaunching"

- [ ] **Step 3: 提交**

```bash
git add server/services/launchService.js
git commit -m "feat: add launchService for one-click start/stop orchestration"
```

---

### Task 12: Express 路由层 — REST + SSE 端点

**Files:**
- Create: `server/api/router.js`

- [ ] **Step 1: 编写路由层**

```js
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

  const clientId = Date.now();
  res._clientId = clientId;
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
  // 自动更新配置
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
    // 异步执行，不阻塞响应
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

module.exports = { router, broadcastSSE };
```

- [ ] **Step 2: 验证模块可加载**

Run: `cd E:\AI\PPT\chatgptweb && node -e "const r = require('./server/api/router'); console.log('router OK:', typeof r.router, typeof r.broadcastSSE)"`
Expected: 输出 "router OK: function function"

- [ ] **Step 3: 提交**

```bash
git add server/api/router.js
git commit -m "feat: add Express router with REST + SSE endpoints"
```

---

### Task 13: Express 入口 — server/index.js

**Files:**
- Create: `server/index.js`

- [ ] **Step 1: 编写入口文件**

```js
// server/index.js
const express = require('express');
const path = require('path');
const open = require('open');
const { router } = require('./api/router');
const processManager = require('./modules/processManager');
const statusService = require('./services/statusService');
const resourceMonitor = require('./modules/resourceMonitor');
const healthChecker = require('./modules/healthChecker');
const launchService = require('./services/launchService');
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
  healthChecker.startPolling(async () => {
    const processStatus = processManager.getStatus();
    const tunnelParser = require('./modules/tunnelParser');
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
app.listen(CONTROL_PORT, '127.0.0.1', async () => {
  console.log(`[DevSpace 控制台] 服务已启动: http://127.0.0.1:${CONTROL_PORT}`);
  await init();
  open(`http://127.0.0.1:${CONTROL_PORT}`);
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
```

- [ ] **Step 2: 验证入口文件语法**

Run: `cd E:\AI\PPT\chatgptweb && node -c server/index.js`
Expected: 无错误输出

- [ ] **Step 3: 提交**

```bash
git add server/index.js
git commit -m "feat: add Express entry point with lifecycle management"
```

---

### Task 14: 前端 — HTML 主页面 + CSS

**Files:**
- Create: `web/index.html`
- Create: `web/css/style.css`

- [ ] **Step 1: 编写 HTML 主页面**

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>DevSpace 控制台</title>
  <link rel="stylesheet" href="/css/style.css">
</head>
<body>
  <div class="container">
    <!-- 头部 -->
    <header class="header">
      <h1 class="header-title">DevSpace 控制台</h1>
      <span class="header-version">v0.1.0</span>
    </header>

    <!-- 状态灯 -->
    <section class="status-section">
      <div class="status-indicator" id="status-indicator">
        <span class="status-dot" id="status-dot"></span>
        <span class="status-text" id="status-text">未启动</span>
      </div>
      <p class="status-desc" id="status-desc">点击下方按钮一键启动</p>
    </section>

    <!-- 启动面板 -->
    <section class="launch-section">
      <div class="launch-buttons">
        <button class="btn btn-primary" id="btn-launch" onclick="handleLaunch()">🔘 一键启动</button>
        <button class="btn btn-danger" id="btn-stop" onclick="handleStop()" disabled>⏹ 停止</button>
      </div>
      <!-- 分步进度 -->
      <div class="progress-steps" id="progress-steps" style="display:none;">
        <div class="step" id="step-1">☐ 环境自检</div>
        <div class="step" id="step-2">☐ 目录体检</div>
        <div class="step" id="step-3">☐ 启动隧道</div>
        <div class="step" id="step-4">☐ 抓取公网地址</div>
        <div class="step" id="step-5">☐ 同步配置</div>
        <div class="step" id="step-6">☐ 启动 DevSpace</div>
        <div class="step" id="step-7">☐ 健康检查</div>
      </div>
    </section>

    <!-- 地址变更横幅 -->
    <div class="banner banner-warning" id="banner-url-change" style="display:none;">
      ⚠ 地址已更新，请在 ChatGPT 中重连。
      <button class="btn btn-sm" onclick="copyMcpUrl()">📋 复制新 MCP 地址</button>
    </div>

    <!-- 项目目录 -->
    <section class="card">
      <div class="card-header">📁 项目目录</div>
      <div class="card-body">
        <div class="project-dir-row">
          <span class="project-dir-path" id="project-dir-path">未选择</span>
          <button class="btn btn-sm" id="btn-change-dir" onclick="handleChangeDir()">📂 更换文件夹</button>
        </div>
        <div class="project-dir-status" id="project-dir-status"></div>
      </div>
    </section>

    <!-- MCP 地址 -->
    <section class="card">
      <div class="card-header">🌐 给 ChatGPT 填的地址</div>
      <div class="card-body">
        <code class="mcp-url" id="mcp-url-display">尚未获取</code>
        <button class="btn btn-primary btn-sm" id="btn-copy-mcp" onclick="copyMcpUrl()">📋 一键复制 MCP 地址</button>
        <p class="hint" id="mcp-hint" style="display:none;">⚠ 地址变化后需在 ChatGPT 端更新</p>
      </div>
    </section>

    <!-- 连接密码 -->
    <section class="card">
      <div class="card-header">🔑 连接密码（ChatGPT 弹窗时填）</div>
      <div class="card-body">
        <div class="password-row">
          <span class="password-masked" id="password-display">••••••••</span>
          <button class="btn btn-sm" id="btn-toggle-pwd" onclick="togglePassword()">👁 显示</button>
          <button class="btn btn-sm" onclick="copyPassword()">📋 复制</button>
        </div>
      </div>
    </section>

    <!-- 环境自检 -->
    <section class="card" id="env-check-section">
      <div class="card-header" onclick="toggleEnvCheck()">🔍 环境自检 ▾</div>
      <div class="card-body env-check-list" id="env-check-list" style="display:none;">
        <!-- 动态填充 -->
      </div>
    </section>

    <!-- 资源占用 -->
    <section class="card card-small">
      <div class="card-body resource-row">
        🪶 资源占用：<span id="resource-cpu">CPU 0%</span> · <span id="resource-mem">内存 0MB</span>
      </div>
    </section>
  </div>

  <input type="file" id="dir-picker" webkitdirectory directory style="display:none;" onchange="handleDirPicked(event)">

  <script type="module" src="/js/app.js"></script>
</body>
</html>
```

- [ ] **Step 2: 编写 CSS 样式**

```css
/* web/css/style.css */
:root {
  --color-bg: #f5f5f7;
  --color-surface: #ffffff;
  --color-primary: #4f6ef7;
  --color-primary-hover: #3b5bdb;
  --color-danger: #e74c3c;
  --color-danger-hover: #c0392b;
  --color-success: #27ae60;
  --color-warning: #f39c12;
  --color-error: #e74c3c;
  --color-text: #2c3e50;
  --color-text-light: #7f8c8d;
  --color-border: #e0e0e0;
  --radius: 8px;
  --shadow: 0 1px 3px rgba(0,0,0,0.08);
}

* { margin: 0; padding: 0; box-sizing: border-box; }

body {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  background: var(--color-bg);
  color: var(--color-text);
  line-height: 1.6;
  min-height: 100vh;
}

.container {
  max-width: 560px;
  margin: 0 auto;
  padding: 20px 16px 40px;
}

/* Header */
.header {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 20px;
}
.header-title { font-size: 1.4rem; font-weight: 700; }
.header-version { font-size: 0.75rem; color: var(--color-text-light); }

/* Status */
.status-section {
  text-align: center;
  padding: 28px 16px;
  background: var(--color-surface);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  margin-bottom: 16px;
}
.status-indicator {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 1.3rem;
  font-weight: 700;
}
.status-dot {
  display: inline-block;
  width: 14px; height: 14px;
  border-radius: 50%;
  background: var(--color-text-light);
  transition: background 0.3s;
}
.status-dot.idle { background: var(--color-text-light); }
.status-dot.starting { background: var(--color-warning); animation: blink 1s infinite; }
.status-dot.connected { background: var(--color-success); }
.status-dot.url-update-needed { background: var(--color-warning); }
.status-dot.error { background: var(--color-danger); }
.status-dot.stopped { background: var(--color-text-light); }
@keyframes blink { 50% { opacity: 0.4; } }
.status-desc { color: var(--color-text-light); margin-top: 6px; font-size: 0.9rem; }

/* Buttons */
.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 10px 20px;
  border: none;
  border-radius: 6px;
  font-size: 0.95rem;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s, opacity 0.15s;
}
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.btn-primary { background: var(--color-primary); color: #fff; }
.btn-primary:hover:not(:disabled) { background: var(--color-primary-hover); }
.btn-danger { background: var(--color-danger); color: #fff; }
.btn-danger:hover:not(:disabled) { background: var(--color-danger-hover); }
.btn-sm { padding: 6px 12px; font-size: 0.82rem; }

/* Launch section */
.launch-section { margin-bottom: 16px; }
.launch-buttons { display: flex; gap: 12px; }

/* Progress steps */
.progress-steps {
  margin-top: 16px;
  padding: 14px;
  background: var(--color-surface);
  border-radius: var(--radius);
  font-size: 0.88rem;
}
.step { padding: 3px 0; color: var(--color-text-light); }
.step.done { color: var(--color-success); }
.step.done::before { content: '☑ '; }
.step:not(.done)::before { content: '☐ '; }
.step.active { color: var(--color-primary); font-weight: 600; }
.step.error-step { color: var(--color-danger); }

/* Banner */
.banner {
  padding: 12px 16px;
  border-radius: var(--radius);
  margin-bottom: 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.9rem;
}
.banner-warning { background: #fff3cd; color: #856404; border: 1px solid #ffc107; }

/* Cards */
.card {
  background: var(--color-surface);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  margin-bottom: 12px;
}
.card-small { box-shadow: none; background: transparent; }
.card-header {
  padding: 12px 16px;
  font-weight: 600;
  font-size: 0.95rem;
  border-bottom: 1px solid var(--color-border);
  cursor: default;
}
.card-body { padding: 14px 16px; }

/* Project dir */
.project-dir-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.project-dir-path { font-family: 'Consolas', monospace; font-size: 0.88rem; word-break: break-all; flex: 1; }
.project-dir-status { margin-top: 8px; font-size: 0.82rem; }
.project-dir-status .ok { color: var(--color-success); }
.project-dir-status .warn { color: var(--color-warning); }

/* Credential */
.mcp-url {
  display: block;
  padding: 8px 12px;
  background: #f0f0f0;
  border-radius: 6px;
  font-family: 'Consolas', monospace;
  font-size: 0.85rem;
  word-break: break-all;
  margin-bottom: 10px;
}
.hint { font-size: 0.8rem; color: var(--color-warning); }

/* Password */
.password-row { display: flex; align-items: center; gap: 10px; }
.password-masked { font-family: 'Consolas', monospace; font-size: 0.9rem; letter-spacing: 2px; }

/* Env check */
.env-check-list { font-size: 0.85rem; }
.env-check-item { padding: 4px 0; display: flex; gap: 8px; align-items: center; }
.env-check-item .icon { font-size: 1rem; }
.env-check-item .ok { color: var(--color-success); }
.env-check-item .fail { color: var(--color-danger); }
.env-check-item a { color: var(--color-primary); text-decoration: underline; }

/* Resource */
.resource-row { font-size: 0.82rem; color: var(--color-text-light); display: flex; gap: 4px; }
```

- [ ] **Step 3: 提交**

```bash
git add web/index.html web/css/style.css
git commit -m "feat: add Web UI HTML and CSS for DevSpace console"
```

---

### Task 15: 前端 — API 通信封装 & 应用入口

**Files:**
- Create: `web/js/api.js`
- Create: `web/js/app.js`

- [ ] **Step 1: 编写 API 通信封装**

```js
// web/js/api.js
const BASE_URL = '';

export async function fetchStatus() {
  const res = await fetch(`${BASE_URL}/api/status`);
  return res.json();
}

export async function launch() {
  const res = await fetch(`${BASE_URL}/api/launch`, { method: 'POST' });
  return res.json();
}

export async function stop() {
  const res = await fetch(`${BASE_URL}/api/stop`, { method: 'POST' });
  return res.json();
}

export async function fetchEnvCheck() {
  const res = await fetch(`${BASE_URL}/api/env-check`);
  return res.json();
}

export async function inspectDir(dir) {
  const res = await fetch(`${BASE_URL}/api/project/inspect?dir=${encodeURIComponent(dir)}`);
  return res.json();
}

export async function setProjectDir(dir) {
  const res = await fetch(`${BASE_URL}/api/project/dir`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dir }),
  });
  return res.json();
}

export async function fetchMcpUrl() {
  const res = await fetch(`${BASE_URL}/api/credential/mcp-url`);
  return res.json();
}

export async function fetchPassword() {
  const res = await fetch(`${BASE_URL}/api/credential/password`);
  return res.json();
}

export async function fetchResource() {
  const res = await fetch(`${BASE_URL}/api/resource`);
  return res.json();
}

export function connectSSE(onEvent) {
  const source = new EventSource(`${BASE_URL}/api/events`);

  source.addEventListener('status', (e) => {
    onEvent('status', JSON.parse(e.data));
  });
  source.addEventListener('progress', (e) => {
    onEvent('progress', JSON.parse(e.data));
  });
  source.addEventListener('tunnel-url', (e) => {
    onEvent('tunnel-url', JSON.parse(e.data));
  });
  source.addEventListener('health', (e) => {
    onEvent('health', JSON.parse(e.data));
  });
  source.addEventListener('resource', (e) => {
    onEvent('resource', JSON.parse(e.data));
  });
  source.addEventListener('error', (e) => {
    onEvent('error', JSON.parse(e.data));
  });

  source.onerror = () => {
    console.warn('[SSE] Connection lost, will retry...');
  };

  return source;
}
```

- [ ] **Step 2: 编写应用入口**

```js
// web/js/app.js
import { fetchStatus, launch, stop, fetchEnvCheck, setProjectDir, fetchMcpUrl, fetchPassword, fetchResource, connectSSE } from './api.js';

// ==========================================
// 状态
// ==========================================
let appState = {
  status: 'idle',
  mcpUrl: null,
  tunnelUrl: null,
  projectDir: null,
  passwordVisible: false,
  password: null,
};

// ==========================================
// 初始化
// ==========================================
async function init() {
  // 加载当前状态
  try {
    const status = await fetchStatus();
    updateStatusUI(status);
  } catch {}

  // 连接 SSE
  connectSSE(handleSSEEvent);

  // 加载环境自检
  try {
    const envResult = await fetchEnvCheck();
    renderEnvCheck(envResult);
  } catch {}

  // 加载资源
  try {
    const resource = await fetchResource();
    updateResourceUI(resource);
  } catch {}
}

// ==========================================
// SSE 事件处理
// ==========================================
function handleSSEEvent(type, data) {
  switch (type) {
    case 'status':
      updateStatusUI(data);
      break;
    case 'progress':
      updateProgressUI(data);
      break;
    case 'tunnel-url':
      updateTunnelUrlUI(data);
      break;
    case 'resource':
      updateResourceUI(data);
      break;
    case 'health':
      // 健康 status 可选展示
      break;
  }
}

// ==========================================
// UI 更新
// ==========================================
function updateStatusUI(status) {
  appState.status = status.state;
  appState.mcpUrl = status.mcpUrl;
  appState.tunnelUrl = status.tunnelUrl;
  appState.projectDir = status.projectDir;

  const dot = document.getElementById('status-dot');
  const text = document.getElementById('status-text');
  const desc = document.getElementById('status-desc');
  const btnLaunch = document.getElementById('btn-launch');
  const btnStop = document.getElementById('btn-stop');
  const mcpDisplay = document.getElementById('mcp-url-display');
  const mcpHint = document.getElementById('mcp-hint');
  const dirPath = document.getElementById('project-dir-path');
  const bannerUrlChange = document.getElementById('banner-url-change');

  // 状态灯
  dot.className = 'status-dot ' + status.state;
  text.textContent = status.message;

  switch (status.state) {
    case 'idle':
      desc.textContent = '点击下方按钮一键启动';
      break;
    case 'starting':
      desc.textContent = '正在启动，请稍候...';
      break;
    case 'connected':
      desc.textContent = 'ChatGPT 可以操控你的电脑了';
      break;
    case 'url-update-needed':
      desc.textContent = '本地已同步，ChatGPT 端需手动更新地址';
      break;
    case 'error':
      desc.textContent = status.error || '发生异常';
      if (status.suggestion) desc.textContent += ' · ' + status.suggestion;
      break;
    case 'stopped':
      desc.textContent = '服务已停止';
      break;
  }

  // 按钮状态
  const isRunning = ['starting', 'connected', 'url-update-needed'].includes(status.state);
  btnLaunch.disabled = isRunning;
  btnStop.disabled = !isRunning;

  // MCP 地址
  if (status.mcpUrl) {
    mcpDisplay.textContent = status.mcpUrl;
  } else {
    mcpDisplay.textContent = '尚未获取';
  }

  // 地址变更提示
  mcpHint.style.display = status.state === 'url-update-needed' ? 'block' : 'none';
  bannerUrlChange.style.display = status.state === 'url-update-needed' ? 'flex' : 'none';

  // 项目目录
  if (status.projectDir) {
    dirPath.textContent = status.projectDir;
  }
}

function updateProgressUI(progress) {
  const container = document.getElementById('progress-steps');
  container.style.display = 'block';

  const stepEl = document.getElementById(`step-${progress.step}`);
  if (!stepEl) return;

  if (progress.done) {
    stepEl.className = 'step done';
  } else if (progress.error) {
    stepEl.className = 'step error-step';
  } else {
    stepEl.className = 'step active';
  }
}

function updateTunnelUrlUI(data) {
  // 地址变化时更新 MCP 显示
  if (data.newUrl) {
    document.getElementById('mcp-url-display').textContent = data.newUrl + '/mcp';
  }
}

function updateResourceUI(info) {
  if (info.cpuPercent !== undefined) {
    document.getElementById('resource-cpu').textContent = `CPU ${info.cpuPercent}%`;
  }
  if (info.memoryMB !== undefined) {
    document.getElementById('resource-mem').textContent = `内存 ${info.memoryMB}MB`;
  }
}

function renderEnvCheck(envResult) {
  const list = document.getElementById('env-check-list');
  let html = '';
  for (const item of envResult.items) {
    const icon = item.installed ? '✓' : '✗';
    const cls = item.installed ? 'ok' : 'fail';
    let extra = '';
    if (!item.installed && item.downloadUrl) {
      extra = ` · <a href="${item.downloadUrl}" target="_blank">下载安装</a>`;
    }
    if (item.version) {
      extra += ` (v${item.version})`;
    }
    html += `<div class="env-check-item">
      <span class="icon ${cls}">${icon}</span>
      <span>${item.name}${extra}</span>
    </div>`;
  }
  list.innerHTML = html;
}

// ==========================================
// 交互处理
// ==========================================
window.handleLaunch = async function () {
  const btn = document.getElementById('btn-launch');
  btn.disabled = true;
  try {
    await launch();
  } catch (err) {
    alert('启动失败：' + err.message);
  }
};

window.handleStop = async function () {
  try {
    await stop();
  } catch (err) {
    alert('停止失败：' + err.message);
  }
};

window.handleChangeDir = function () {
  document.getElementById('dir-picker').click();
};

window.handleDirPicked = async function (event) {
  const files = event.target.files;
  if (!files || files.length === 0) return;
  const dir = files[0].path || files[0].webkitRelativePath;
  if (!dir) return;
  // 取目录路径（去掉文件名部分）
  const dirPath = dir.includes('\\') ? dir.substring(0, dir.lastIndexOf('\\')) : dir.substring(0, dir.lastIndexOf('/'));
  try {
    const result = await setProjectDir(dirPath);
    if (result.inspection) {
      const status = document.getElementById('project-dir-status');
      if (result.inspection.isLikelyProjectRoot) {
        status.innerHTML = '<span class="ok">✓ 已识别为项目目录</span>';
      } else if (result.inspection.warnings.length) {
        status.innerHTML = '<span class="warn">⚠ ' + result.inspection.warnings.join('; ') + '</span>';
      }
    }
    document.getElementById('project-dir-path').textContent = dirPath;
  } catch (err) {
    alert('设置目录失败：' + (err.message || '目录无效'));
  }
};

window.copyMcpUrl = async function () {
  try {
    const result = await fetchMcpUrl();
    if (result.mcpUrl) {
      await navigator.clipboard.writeText(result.mcpUrl);
      showToast('MCP 地址已复制');
    }
  } catch {}
};

window.copyPassword = async function () {
  try {
    const result = await fetchPassword();
    if (result.password) {
      await navigator.clipboard.writeText(result.password);
      showToast('密码已复制，60 秒后自动清空剪贴板');
      setTimeout(() => { navigator.clipboard.writeText(''); }, 60000);
    }
  } catch {}
};

window.togglePassword = async function () {
  const display = document.getElementById('password-display');
  const btn = document.getElementById('btn-toggle-pwd');
  if (appState.passwordVisible) {
    display.textContent = '••••••••';
    btn.textContent = '👁 显示';
    appState.passwordVisible = false;
  } else {
    try {
      const result = await fetchPassword();
      if (result.password) {
        display.textContent = result.password;
        btn.textContent = '👁 隐藏';
        appState.passwordVisible = true;
      } else {
        display.textContent = '未找到密码';
      }
    } catch {}
  }
};

window.toggleEnvCheck = function () {
  const list = document.getElementById('env-check-list');
  list.style.display = list.style.display === 'none' ? 'block' : 'none';
};

function showToast(msg) {
  let toast = document.getElementById('toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast';
    toast.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#333;color:#fff;padding:8px 20px;border-radius:6px;font-size:0.85rem;z-index:9999;';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.style.display = 'block';
  setTimeout(() => { toast.style.display = 'none'; }, 2000);
}

// 启动
init();
```

- [ ] **Step 3: 提交**

```bash
git add web/js/api.js web/js/app.js
git commit -m "feat: add frontend API layer and app entry with SSE integration"
```

---

### Task 16: 集成验证 & 启动测试

**Files:**
- Modify: `server/index.js` (如有问题修复)

- [ ] **Step 1: 启动控制台服务**

Run: `cd E:\AI\PPT\chatgptweb && node server/index.js`
Expected: 服务在 `http://127.0.0.1:3456` 启动，浏览器自动打开

- [ ] **Step 2: 验证静态页面加载**

在浏览器中访问 `http://127.0.0.1:3456`，确认：
- 页面正常渲染，显示「DevSpace 控制台」标题
- 状态灯显示「未启动」
- 「一键启动」按钮可用
- 环境自检显示检测结果

- [ ] **Step 3: 验证 REST API**

Run: `curl http://127.0.0.1:3456/api/status`
Expected: 返回 JSON 状态数据

Run: `curl http://127.0.0.1:3456/api/env-check`
Expected: 返回环境自检结果

Run: `curl http://127.0.0.1:3456/api/resource`
Expected: 返回 CPU/内存数据

- [ ] **Step 4: 提交**

```bash
git add -A
git commit -m "chore: integration verification and initial working build"
```

---

### Task 17: 最终完善 — 启动脚本 & .gitignore

**Files:**
- Create: `.gitignore`
- Modify: `start.bat` (如有需要)

- [ ] **Step 1: 创建 .gitignore**

```
node_modules/
.superpowers/
*.log
.env
```

- [ ] **Step 2: 最终完整启动测试**

Run: `cd E:\AI\PPT\chatgptweb && npm start`
Expected: 服务正常启动，浏览器打开控制台

- [ ] **Step 3: 提交**

```bash
git add .gitignore
git commit -m "chore: add .gitignore and finalize project setup"
```
