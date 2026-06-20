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

  for (const chk of CHECKS) {
    const result = {
      name: chk.name,
      installed: false,
      version: null,
      downloadUrl: chk.downloadUrl,
      installGuide: chk.installGuide,
    };

    try {
      const { stdout } = await execAsync(chk.checkCmd, { timeout: 5000 });
      result.installed = true;
      if (chk.versionRegex) {
        const match = stdout.match(chk.versionRegex);
        if (match) result.version = match[1];
      }

      // Git Bash 额外验证 bash.exe 可执行路径
      if (chk.extraCheck && chk.extraCheckCmd) {
        try {
          await execAsync(chk.extraCheckCmd, { timeout: 5000 });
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
