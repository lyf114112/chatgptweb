// server/services/envCheckService.js
const { exec, execFile } = require('child_process');
const fs = require('fs');
const util = require('util');
const execAsync = util.promisify(exec);
const execFileAsync = util.promisify(execFile);
const healthChecker = require('../modules/healthChecker');
const processManager = require('../modules/processManager');
const devspaceStateStore = require('../modules/devspaceStateStore');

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
    checkCmd: 'bash.exe --version',
    versionRegex: /GNU bash, version\s+([\w.()-]+)/,
    downloadUrl: 'https://git-scm.com/',
    installGuide: '前往 git-scm.com 下载安装 Git for Windows',
    customCheck: checkGitBash,
  },
  {
    name: 'cloudflared',
    checkCmd: 'cloudflared --version',
    versionRegex: /cloudflared\s+version\s+([\w.-]+)/,
    downloadUrl: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/',
    installGuide: '前往 Cloudflare 官方文档下载 cloudflared',
  },
];

async function runVersionCommand(command, args = []) {
  const { stdout } = await execFileAsync(command, args, { timeout: 5000 });
  return stdout;
}

async function checkGitBash() {
  const candidates = [
    'bash.exe',
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\usr\\bin\\bash.exe',
  ];

  for (const command of candidates) {
    if (command !== 'bash.exe' && !fs.existsSync(command)) continue;
    try {
      const stdout = await runVersionCommand(command, ['--version']);
      return { stdout };
    } catch {}
  }

  throw new Error('bash.exe not found');
}

/**
 * 执行环境自检
 */
async function check() {
  const items = [];

  for (const chk of CHECKS) {
    const result = {
      name: chk.name,
      installed: false,
      version: null,
      downloadUrl: chk.downloadUrl,
      installGuide: chk.installGuide,
    };

    try {
      const { stdout } = chk.customCheck
        ? await chk.customCheck()
        : await execAsync(chk.checkCmd, { timeout: 5000 });
      result.installed = true;
      if (chk.versionRegex) {
        const match = stdout.match(chk.versionRegex);
        if (match) result.version = match[1];
      }
    } catch {
      result.installed = false;
    }

    items.push(result);
  }

  // 端口 7676 可用性检查。环境自检只观察，不清理运行中的 DevSpace。
  const portInUse = await healthChecker.checkPort(7676);
  const listeners = portInUse ? processManager.getListeningProcessInfos(7676) : [];
  const usedByDevSpace = listeners.some(info => processManager.isDevSpaceServeCommand(info.commandLine));
  const portAvailable = !portInUse || usedByDevSpace;
  items.push({
    name: '7676 端口',
    installed: portAvailable,
    version: null,
    downloadUrl: '',
    installGuide: portAvailable ? (usedByDevSpace ? '端口 7676 当前由 DevSpace 使用' : '') : '端口 7676 被其他程序占用，请关闭占用进程或稍后重试',
  });

  const persistence = devspaceStateStore.checkPersistenceSupport();
  let sqliteGuide = '';
  if (!persistence.sqliteAvailable) {
    sqliteGuide = `better-sqlite3 无法加载：${persistence.error || '未知错误'}；请运行 npm install 或 npm rebuild better-sqlite3`;
  } else if (!persistence.runtimeSupportsOAuth) {
    sqliteGuide = '当前 @waishnav/devspace 运行时代码缺少 SQLite OAuth 持久化文件，请重新 npm install';
  } else if (!persistence.databaseExists) {
    sqliteGuide = `首次启动后会自动创建：${persistence.paths.databasePath}`;
  } else if (!persistence.oauthReady) {
    sqliteGuide = 'SQLite 状态库存在，但尚未包含 OAuth 表；DevSpace 下次启动会尝试自动迁移';
  } else {
    sqliteGuide = `OAuth 状态库已就绪：${persistence.paths.databasePath}`;
  }
  items.push({
    name: 'DevSpace SQLite OAuth',
    installed: persistence.ok,
    version: persistence.sqliteVersion,
    downloadUrl: '',
    installGuide: sqliteGuide,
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
