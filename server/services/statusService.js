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
  authorizedRoots: [],
  timestamp: Date.now(),
};

function normalizeRoots(roots) {
  return (Array.isArray(roots) ? roots : [])
    .filter(root => typeof root === 'string' && root.trim())
    .map(root => root.trim());
}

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
 * 更新授权项目列表
 */
function setAuthorizedRoots(roots) {
  const authorizedRoots = normalizeRoots(roots);
  setState({
    authorizedRoots,
    projectDir: authorizedRoots[0] || null,
  });
}

/**
 * 更新项目目录（兼容旧调用）
 */
function setProjectDir(dir) {
  const nextDir = typeof dir === 'string' && dir.trim() ? dir.trim() : null;
  setState({
    projectDir: nextDir,
    authorizedRoots: nextDir ? [nextDir] : [],
  });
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
  setAuthorizedRoots,
  setProjectDir,
  onStateChange,
  offStateChange,
  STATES,
};
