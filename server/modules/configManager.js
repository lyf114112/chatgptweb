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
 * @returns {string|null} 备份文件路径
 */
function backup() {
  if (!fs.existsSync(CONFIG_PATH)) return null;
  ensureDevSpaceDir();

  const timestamp = Date.now();
  const backupPath = path.join(DEVSPACE_DIR, `config.json.bak.${timestamp}`);
  fs.copyFileSync(CONFIG_PATH, backupPath);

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

  backup();

  fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf8');

  try {
    const verify = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    if (verify.publicBaseUrl !== merged.publicBaseUrl ||
        JSON.stringify(verify.allowedRoots) !== JSON.stringify(merged.allowedRoots)) {
      throw new Error('Config verification failed: written data does not match');
    }
  } catch (err) {
    console.error('[configManager] Write verification failed, rolling back:', err.message);
    rollback();
    throw err;
  }

  console.log('[configManager] Config written successfully');
}

/**
 * 从最近备份恢复 config
 * @param {string} [backupPath] - 可选，指定备份路径
 */
function rollback(backupPath) {
  ensureDevSpaceDir();

  let sourcePath = backupPath;
  if (!sourcePath) {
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

function normalizeRoots(roots) {
  return (Array.isArray(roots) ? roots : [])
    .filter(root => typeof root === 'string' && root.trim())
    .map(root => root.trim());
}

function addAllowedRootToConfig(config, dir) {
  const allowedRoots = normalizeRoots(config.allowedRoots);
  const nextDir = String(dir || '').trim();
  if (nextDir && !allowedRoots.includes(nextDir)) {
    allowedRoots.push(nextDir);
  }
  return { ...config, allowedRoots };
}

function removeAllowedRootFromConfig(config, dir) {
  const targetDir = String(dir || '').trim();
  const allowedRoots = normalizeRoots(config.allowedRoots).filter(root => root !== targetDir);
  return { ...config, allowedRoots };
}

/**
 * 追加一个授权根目录，不移除现有目录
 */
function addAllowedRoot(dir) {
  const nextConfig = addAllowedRootToConfig(read(), dir);
  write({ allowedRoots: nextConfig.allowedRoots });
  return nextConfig.allowedRoots;
}

/**
 * 移除一个授权根目录
 */
function removeAllowedRoot(dir) {
  const nextConfig = removeAllowedRootFromConfig(read(), dir);
  write({ allowedRoots: nextConfig.allowedRoots });
  return nextConfig.allowedRoots;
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
  normalizeRoots,
  addAllowedRootToConfig,
  removeAllowedRootFromConfig,
  addAllowedRoot,
  removeAllowedRoot,
  updateAllowedRoots,
  updatePublicBaseUrl,
  getConfigPath,
  getDevSpaceDir,
};
