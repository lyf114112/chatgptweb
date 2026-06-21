// server/modules/tunnelParser.js
const TUNNEL_URL_REGEX = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
const CAPTURE_TIMEOUT_MS = 30000;
const processManager = require('./processManager');

let currentUrl = null;
let urlChangeCallback = null;
let timeoutCallback = null;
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
    if (!currentUrl && timeoutCallback) {
      console.warn('[tunnelParser] Timeout: no tunnel URL captured within 30s');
      timeoutCallback();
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
  onTimeout,
  reset,
};
