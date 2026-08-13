// server/modules/tunnelParser.js
const TUNNEL_URL_REGEX = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
const CAPTURE_TIMEOUT_MS = 30000;
const processManager = require('./processManager');
const logger = require('./logger').getLogger('tunnelParser');

let currentUrl = null;
const urlChangeCallbacks = new Set();
const timeoutCallbacks = new Set();
let watching = false;
let captureTimer = null;

/**
 * 开始监听 cloudflared 输出
 * @param {ChildProcess} childProcess - processManager 启动的 cloudflared 进程
 */
function startWatching() {
  stopWatching();
  watching = true;
  currentUrl = null;

  processManager.onOutput('cloudflared', onData);

  captureTimer = setTimeout(() => {
    if (!currentUrl) {
      logger.warn('Timeout: no tunnel URL captured within 30s');
      for (const callback of timeoutCallbacks) {
        try { callback(); } catch {}
      }
    }
  }, CAPTURE_TIMEOUT_MS);
}

function onData(chunk) {
  if (!watching) return;
  const text = chunk.toString();

  const match = text.match(TUNNEL_URL_REGEX);
  if (match) {
    const newUrl = match[0];
    if (newUrl !== currentUrl) {
      const oldUrl = currentUrl;
      currentUrl = newUrl;
      clearTimeout(captureTimer);
      logger.info(`Tunnel URL captured: ${currentUrl}`);
      for (const callback of urlChangeCallbacks) {
        try { callback(currentUrl, oldUrl); } catch {}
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
  if (url !== oldUrl) {
    for (const callback of urlChangeCallbacks) {
      try { callback(currentUrl, oldUrl); } catch {}
    }
  }
}

/**
 * URL 变化回调注册
 */
function onUrlChange(callback) {
  urlChangeCallbacks.add(callback);
  return () => urlChangeCallbacks.delete(callback);
}

function onceUrlChange(callback) {
  const off = onUrlChange((newUrl, oldUrl) => {
    off();
    callback(newUrl, oldUrl);
  });
  return off;
}

/**
 * 超时回调注册
 */
function onTimeout(callback) {
  timeoutCallbacks.add(callback);
  return () => timeoutCallbacks.delete(callback);
}

/**
 * 重置所有状态
 */
function reset() {
  stopWatching();
  currentUrl = null;
}

module.exports = {
  startWatching,
  stopWatching,
  getCurrentUrl,
  setManualUrl,
  onUrlChange,
  onceUrlChange,
  onTimeout,
  reset,
};
