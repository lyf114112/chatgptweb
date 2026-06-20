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
    if (auth.owners && auth.owners.length > 0) {
      return auth.owners[0].password || null;
    }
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
