// server/modules/authManager.js
const fs = require('fs');
const path = require('path');
const logger = require('./logger').getLogger('authManager');

const DEVSPACE_DIR = path.join(process.env.USERPROFILE || process.env.HOME, '.devspace');
const AUTH_PATH = path.join(DEVSPACE_DIR, 'auth.json');

function parseCredential(auth) {
  if (auth.owners && auth.owners.length > 0 && auth.owners[0].password) {
    return {
      value: auth.owners[0].password,
      source: 'owners[0].password',
      label: 'Owner 密码',
      reason: null,
    };
  }

  if (auth.password) {
    return {
      value: auth.password,
      source: 'password',
      label: 'Owner 密码',
      reason: null,
    };
  }

  if (auth.ownerToken) {
    return {
      value: auth.ownerToken,
      source: 'ownerToken',
      label: 'Owner Token',
      reason: null,
    };
  }

  return {
    value: null,
    source: null,
    label: '连接凭据',
    reason: 'auth.json 中未找到 owners[0].password、password 或 ownerToken',
  };
}

/**
 * 读取连接凭据
 */
function getCredential() {
  if (!fs.existsSync(AUTH_PATH)) {
    return {
      value: null,
      masked: '',
      length: 0,
      source: null,
      label: '连接凭据',
      exists: false,
      reason: '未找到 auth.json，请先启动或初始化 DevSpace',
      authPath: AUTH_PATH,
    };
  }

  try {
    const content = fs.readFileSync(AUTH_PATH, 'utf8');
    const auth = JSON.parse(content);
    const credential = parseCredential(auth);
    const value = credential.value;

    return {
      value,
      masked: value ? '•'.repeat(value.length) : '',
      length: value ? value.length : 0,
      source: credential.source,
      label: credential.label,
      exists: true,
      reason: credential.reason,
      authPath: AUTH_PATH,
    };
  } catch (err) {
    logger.error('Failed to read auth.json:', err.message);
    return {
      value: null,
      masked: '',
      length: 0,
      source: null,
      label: '连接凭据',
      exists: true,
      reason: 'auth.json 读取或解析失败',
      authPath: AUTH_PATH,
    };
  }
}

/**
 * 读取 Owner 密码
 * @returns {string|null}
 */
function getPassword() {
  return getCredential().value;
}

/**
 * 获取脱敏密码
 */
function getMaskedPassword() {
  return getCredential().masked;
}

/**
 * 获取密码长度
 */
function getPasswordLength() {
  return getCredential().length;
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
  getCredential,
  getPassword,
  getMaskedPassword,
  getPasswordLength,
  getMcpUrl,
  exists,
};
