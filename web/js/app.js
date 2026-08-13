// web/js/app.js
import { fetchStatus, launch, stop, fetchEnvCheck, fetchAuthorizedRoots, addAuthorizedRoot, pickAuthorizedRoot, applyAuthorizedRoots, removeAuthorizedRoot, fetchMcpUrl, fetchPassword, fetchResource, connectSSE, quitServer, fetchShellPolicy, setShellPolicyMode, approveShellCommand } from './api.js';

// ==========================================
// 状态
// ==========================================
let appState = {
  status: 'idle',
  mcpUrl: null,
  tunnelUrl: null,
  projectDir: null,
  authorizedRoots: [],
  passwordVisible: false,
  password: null,
};

// 审批浮层相关
let overlayVisible = false;
const pendingApprovals = new Map();
const countdownTimers = new Map();
const approvingIds = new Set();
const historyItems = [];

// ==========================================
// 初始化
// ==========================================
async function init() {
  try {
    const status = await fetchStatus();
    updateStatusUI(status);
  } catch {}

  try {
    const roots = await fetchAuthorizedRoots();
    updateAuthorizedRootsUI(roots);
  } catch {}

  connectSSE(handleSSEEvent);

  try {
    const envResult = await fetchEnvCheck();
    renderEnvCheck(envResult);
  } catch {}

  try {
    const resource = await fetchResource();
    updateResourceUI(resource);
  } catch {}

  try {
    const policy = await fetchShellPolicy();
    updateShellPolicyUI(policy);
  } catch {}

  initApprovalOverlay();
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
    case 'shell-approval':
      handleShellApprovalEvent(data);
      break;
    case 'shell-policy-state':
      updateShellPolicyUI(data);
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
  appState.authorizedRoots = status.authorizedRoots || (status.projectDir ? [status.projectDir] : []);

  const dot = document.getElementById('status-dot');
  const text = document.getElementById('status-text');
  const desc = document.getElementById('status-desc');
  const btnLaunch = document.getElementById('btn-launch');
  const btnStop = document.getElementById('btn-stop');
  const btnApplyRoots = document.getElementById('btn-apply-roots');
  const mcpDisplay = document.getElementById('mcp-url-display');
  const mcpHint = document.getElementById('mcp-hint');
  const bannerUrlChange = document.getElementById('banner-url-change');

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
      desc.textContent = '本地已同步；如 ChatGPT 端不可编辑 MCP，请删除旧连接后重新添加';
      break;
    case 'error':
      desc.textContent = status.error || '发生异常';
      if (status.suggestion) desc.textContent += ' · ' + status.suggestion;
      break;
    case 'stopped':
      desc.textContent = '服务已停止';
      break;
  }

  const isRunning = ['starting', 'connected', 'url-update-needed'].includes(status.state);
  btnLaunch.disabled = isRunning;
  btnStop.disabled = !isRunning;
  if (btnApplyRoots) {
    btnApplyRoots.disabled = !['connected', 'url-update-needed'].includes(status.state);
  }

  if (status.mcpUrl) {
    mcpDisplay.textContent = status.mcpUrl;
  } else {
    mcpDisplay.textContent = '尚未获取';
  }

  mcpHint.style.display = status.state === 'url-update-needed' ? 'block' : 'none';
  bannerUrlChange.style.display = status.state === 'url-update-needed' ? 'flex' : 'none';
  renderAuthorizedRoots(appState.authorizedRoots);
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

function updateAuthorizedRootsUI(result) {
  const roots = result.authorizedRoots || result.roots || [];
  appState.authorizedRoots = roots;
  renderAuthorizedRoots(roots);
}

function renderAuthorizedRoots(roots) {
  const list = document.getElementById('authorized-roots-list');
  if (!list) return;

  const safeRoots = Array.isArray(roots) ? roots.filter(Boolean) : [];
  list.innerHTML = '';

  if (safeRoots.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'project-dir-empty';
    empty.textContent = '未添加授权项目';
    list.appendChild(empty);
    return;
  }

  for (const root of safeRoots) {
    const item = document.createElement('div');
    item.className = 'authorized-root-item';

    const path = document.createElement('span');
    path.className = 'authorized-root-path';
    path.title = root;
    path.textContent = root;

    const removeButton = document.createElement('button');
    removeButton.className = 'btn btn-sm btn-subtle-danger';
    removeButton.type = 'button';
    removeButton.textContent = '移除';
    removeButton.addEventListener('click', () => handleRemoveRoot(root));

    item.append(path, removeButton);
    list.appendChild(item);
  }
}

function setProjectStatus(message, type = 'ok') {
  const status = document.getElementById('project-dir-status');
  status.innerHTML = '';
  if (!message) return;

  const span = document.createElement('span');
  span.className = type;
  span.textContent = message;
  status.appendChild(span);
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
// Shell 策略 UI
// ==========================================
const SHELL_APPROVAL_MODES = {
  REQUIRE_APPROVAL: 'require-approval',
  AGENT_APPROVED: 'agent-approved',
  FULL_ACCESS: 'full-access',
};

const SHELL_MODE_META = {
  [SHELL_APPROVAL_MODES.REQUIRE_APPROVAL]: {
    label: '要求核准',
    badgeClass: 'policy-badge policy-badge-review',
    status: '只读命令自动放行；目录创建、移动、删除、脚本等非只读命令会弹出核准请求',
  },
  [SHELL_APPROVAL_MODES.AGENT_APPROVED]: {
    label: '代我核准',
    badgeClass: 'policy-badge policy-badge-agent',
    status: '低风险写入自动放行；移动、删除、脚本、未知命令仍逐次确认',
  },
  [SHELL_APPROVAL_MODES.FULL_ACCESS]: {
    label: '完整存取权',
    badgeClass: 'policy-badge policy-badge-full',
    status: '授权根目录内命令默认放行；敏感路径和越界访问仍会被阻止',
  },
};

function updateShellPolicyUI(policy) {
  const card = document.getElementById('shell-policy-card');
  const badge = document.getElementById('shell-policy-badge');
  const statusText = document.getElementById('shell-policy-status');

  if (!card) return;

  const mode = policy.approvalMode || (policy.writeSessionEnabled ? SHELL_APPROVAL_MODES.AGENT_APPROVED : SHELL_APPROVAL_MODES.REQUIRE_APPROVAL);
  const meta = SHELL_MODE_META[mode] || SHELL_MODE_META[SHELL_APPROVAL_MODES.REQUIRE_APPROVAL];
  if (badge) {
    badge.textContent = meta.label;
    badge.className = meta.badgeClass;
  }
  if (statusText) statusText.textContent = policy.defaultDecision || meta.status;

  document.querySelectorAll('[data-shell-mode]').forEach((button) => {
    const active = button.dataset.shellMode === mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function handleShellApprovalEvent(data) {
  if (data.type === 'new') {
    addPendingApproval(data);
    if (!overlayVisible) {
      openApprovalOverlay({ silent: false });
    }
    playAlertSound();
    notifyApprovalIfNeeded(data);
  } else if (data.type === 'resolved') {
    resolvePendingApproval(data);
  }
}

// ==========================================
// 审批浮层管理
// ==========================================
function initApprovalOverlay() {
  // 请求通知权限
  if ('Notification' in window && Notification.permission === 'default') {
    try {
      Notification.requestPermission().catch(() => {});
    } catch {}
  }
}

window.openApprovalOverlay = function (options = {}) {
  const { silent = false } = options;
  const overlay = document.getElementById('approval-overlay');
  if (!overlay) return;

  overlayVisible = true;
  overlay.style.display = 'flex';
  renderApprovals();
  renderHistory();

  if (!silent) {
    playAlertSound();
  }
};

window.closeApprovalOverlay = function () {
  const overlay = document.getElementById('approval-overlay');
  if (!overlay) return;

  overlayVisible = false;
  overlay.style.display = 'none';
};

function addPendingApproval(data, options = {}) {
  const id = data.approvalId || data.id;
  if (!id) return;

  clearApprovalTimer(id);
  const timeoutMs = data.timeoutMs || 120000;
  const createdAt = data.createdAt || Date.now();
  const entry = {
    ...data,
    approvalId: id,
    timeoutMs,
    createdAt,
    remainingMs: Math.max(0, timeoutMs - (Date.now() - createdAt)),
  };

  pendingApprovals.set(id, entry);
  countdownTimers.set(id, setInterval(() => {
    const current = pendingApprovals.get(id);
    if (!current) return;

    current.remainingMs = Math.max(0, current.timeoutMs - (Date.now() - current.createdAt));
    updateApprovalCountdown(id, current.remainingMs);
    if (current.remainingMs <= 0) {
      clearApprovalTimer(id);
      pendingApprovals.delete(id);
      addHistoryItem({ ...current, status: 'timeout', decision: 'deny' });
      renderApprovals();

      // 超时后如果没有待审批项了，自动关闭浮层
      if (pendingApprovals.size === 0 && overlayVisible) {
        setTimeout(() => {
          if (pendingApprovals.size === 0) {
            closeApprovalOverlay();
          }
        }, 1500);
      }
    }
  }, 1000));

  renderApprovals();
}

function resolvePendingApproval(data) {
  const id = data.approvalId || data.id;
  if (!id) return;

  const entry = pendingApprovals.get(id) || data;
  clearApprovalTimer(id);
  pendingApprovals.delete(id);
  addHistoryItem({ ...entry, ...data });
  renderApprovals();

  // 如果没有待审批项了，自动关闭浮层
  if (pendingApprovals.size === 0 && overlayVisible) {
    setTimeout(() => {
      if (pendingApprovals.size === 0) {
        closeApprovalOverlay();
      }
    }, 1500); // 延迟1.5秒后关闭，让用户看到结果
  }

  if (data.status !== 'timeout') {
    playTone(data.decision === 'allow' ? 660 : 330, 0.1);
  }
}

function clearApprovalTimer(id) {
  const timer = countdownTimers.get(id);
  if (timer) clearInterval(timer);
  countdownTimers.delete(id);
}

function renderApprovals() {
  const list = document.getElementById('overlay-approval-list');
  const empty = document.getElementById('overlay-approval-empty');
  if (!list || !empty) return;

  list.innerHTML = '';
  const approvals = Array.from(pendingApprovals.values())
    .sort((a, b) => a.createdAt - b.createdAt);

  empty.style.display = approvals.length ? 'none' : 'grid';

  for (const approval of approvals) {
    list.appendChild(createApprovalCard(approval));
  }
}

function createApprovalCard(req) {
  const id = req.approvalId;
  const card = document.createElement('article');
  card.className = 'approval-item approval-popup-card';
  card.dataset.approvalId = id;

  const header = document.createElement('div');
  header.className = 'approval-header';

  const risk = document.createElement('span');
  risk.className = `approval-risk ${req.risk === 'destructive' ? 'risk-destructive' : `risk-${req.risk || 'unknown'}`}`;
  risk.textContent = req.risk || 'unknown';

  const category = document.createElement('span');
  category.className = 'approval-category';
  category.textContent = req.category || 'unknown';

  header.append(risk, category);

  const commandWrap = document.createElement('div');
  commandWrap.className = 'approval-command';
  const code = document.createElement('code');
  const command = req.command || '';
  code.textContent = command.length > 160 ? command.slice(0, 157) + '...' : command;
  commandWrap.appendChild(code);

  const cwd = document.createElement('div');
  cwd.className = 'approval-meta';
  cwd.textContent = `CWD: ${req.cwd || '?'}`;

  card.append(header, commandWrap, cwd);

  if (Array.isArray(req.affectedPaths) && req.affectedPaths.length) {
    const paths = document.createElement('div');
    paths.className = 'approval-paths';
    for (const affectedPath of req.affectedPaths) {
      const item = document.createElement('span');
      item.className = `approval-path ${affectedPath.exists ? 'path-exists' : 'path-new'}`;
      item.textContent = `${affectedPath.path}${affectedPath.exists ? ' (存在)' : ''}`;
      paths.appendChild(item);
    }
    card.appendChild(paths);
  }

  const remainingSec = Math.ceil((req.remainingMs || 0) / 1000);
  const countdown = document.createElement('div');
  countdown.className = 'approval-countdown' + (remainingSec <= 15 ? ' urgent' : '');
  countdown.id = `approval-countdown-${id}`;
  countdown.textContent = `⏱ 剩余 ${remainingSec} 秒`;

  const actions = document.createElement('div');
  actions.className = 'approval-actions';

  const approveButton = document.createElement('button');
  approveButton.className = 'btn btn-sm btn-approve';
  approveButton.type = 'button';
  approveButton.textContent = '允许一次';
  approveButton.addEventListener('click', () => handleApprovalAction(id, 'approve'));

  const rejectButton = document.createElement('button');
  rejectButton.className = 'btn btn-sm btn-reject';
  rejectButton.type = 'button';
  rejectButton.textContent = '拒绝';
  rejectButton.addEventListener('click', () => handleApprovalAction(id, 'reject'));

  actions.append(approveButton, rejectButton);
  card.append(countdown, actions);
  return card;
}

function updateApprovalCountdown(approvalId, remainingMs) {
  const el = document.getElementById(`approval-countdown-${approvalId}`);
  if (!el) return;

  const sec = Math.ceil(remainingMs / 1000);
  el.textContent = `⏱ 剩余 ${sec} 秒`;
  el.className = 'approval-countdown' + (sec <= 15 ? ' urgent' : '');
}

async function handleApprovalAction(approvalId, action) {
  if (approvingIds.has(approvalId)) return;
  approvingIds.add(approvalId);
  setApprovalButtonsDisabled(approvalId, true);

  try {
    const result = await approveShellCommand(
      approvalId,
      action,
      action === 'reject' ? '用户拒绝' : undefined
    );
    if (!result.ok) {
      showToast(result.error || '操作失败');
      setApprovalButtonsDisabled(approvalId, false);
    }
  } catch (err) {
    showToast(err.message || '操作失败');
    setApprovalButtonsDisabled(approvalId, false);
  } finally {
    approvingIds.delete(approvalId);
  }
}

function setApprovalButtonsDisabled(approvalId, disabled) {
  const card = document.querySelector(`[data-approval-id="${approvalId}"]`);
  if (!card) return;
  card.querySelectorAll('button').forEach(button => {
    button.disabled = disabled;
  });
}

function addHistoryItem(item) {
  const command = item.command || '';
  historyItems.unshift({
    decision: item.decision,
    status: item.status,
    command: command.length > 80 ? command.slice(0, 77) + '...' : command,
  });
  historyItems.splice(10);
  renderHistory();
}

function renderHistory() {
  const list = document.getElementById('overlay-history-list');
  if (!list) return;

  list.innerHTML = '';
  if (!historyItems.length) {
    const empty = document.createElement('div');
    empty.className = 'approval-history-empty';
    empty.textContent = '暂无记录';
    list.appendChild(empty);
    return;
  }

  for (const item of historyItems) {
    const row = document.createElement('div');
    const status = item.status === 'timeout' ? 'timeout' : (item.decision === 'allow' ? 'approved' : 'rejected');
    row.className = `approval-history-item ${status}`;
    row.textContent = `${getHistoryIcon(status)} ${item.command || '(空命令)'}`;
    list.appendChild(row);
  }
}

function getHistoryIcon(status) {
  if (status === 'approved') return '✓';
  if (status === 'timeout') return '⏱';
  return '✗';
}

function playTone(frequency, volume) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = frequency;
    osc.type = 'sine';
    gain.gain.value = volume;
    osc.start();
    gain.gain.setValueAtTime(volume, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.stop(ctx.currentTime + 0.28);
  } catch {}
}

window.openApprovalPopup = window.openApprovalOverlay;


function notifyApprovalIfNeeded(data) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  if (overlayVisible) return;

  const command = data.command || '';
  const cmdPreview = command.length > 60 ? command.slice(0, 57) + '...' : command;
  try {
    const notif = new Notification('Shell 审批请求', {
      body: cmdPreview,
      icon: '/favicon.ico',
      tag: `devspace-approval-${data.approvalId || 'main'}`,
      requireInteraction: true,
    });
    notif.onclick = () => {
      openApprovalOverlay({ silent: true });
      window.focus();
      notif.close();
    };
  } catch {}
}

function playAlertSound() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 880;
    osc.type = 'sine';
    gain.gain.value = 0.12;
    osc.start();
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
    osc.stop(ctx.currentTime + 0.3);
  } catch {}
}

window.setShellMode = async function (mode) {
  const meta = SHELL_MODE_META[mode];
  if (!meta) return;

  if (mode === SHELL_APPROVAL_MODES.AGENT_APPROVED) {
    const confirmed = confirm(
      '切换为“代我核准”？\n\n' +
      'DevSpace 会自动放行授权项目内的低风险写入，例如创建目录或新文件。\n\n' +
      '移动、删除、脚本执行、复合命令、未知命令仍会逐次请求确认。'
    );
    if (!confirmed) return;
  }

  if (mode === SHELL_APPROVAL_MODES.FULL_ACCESS) {
    const confirmed = confirm(
      '切换为“完整存取权”？\n\n' +
      '授权项目目录内的命令将默认放行，不再为移动、删除、脚本等操作逐次弹窗。\n\n' +
      '敏感路径、越界路径和无效认证仍会被阻止。'
    );
    if (!confirmed) return;
  }

  const result = await setShellPolicyMode(mode);
  if (result.ok) {
    updateShellPolicyUI(result);
    showToast(`Shell 审批模式已切换为${meta.label}`);
  } else {
    showToast(result.error || '切换 Shell 审批模式失败');
  }
};

window.toggleShellWrite = async function () {
  const policy = await fetchShellPolicy();
  const nextMode = policy.writeSessionEnabled
    ? SHELL_APPROVAL_MODES.REQUIRE_APPROVAL
    : SHELL_APPROVAL_MODES.AGENT_APPROVED;
  await window.setShellMode(nextMode);
};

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

function getApiError(result) {
  if (!result || !result.error) return null;
  const warnings = result.inspection && Array.isArray(result.inspection.warnings)
    ? result.inspection.warnings
    : [];
  const details = warnings.length ? `：${warnings.join('；')}` : '';
  return new Error(result.error + details);
}

function handleAddRootResult(result) {
  const apiError = getApiError(result);
  if (apiError) throw apiError;

  updateAuthorizedRootsUI(result);

  const warnings = result.inspection && Array.isArray(result.inspection.warnings)
    ? result.inspection.warnings
    : [];
  const messages = [];
  if (result.alreadyExists) {
    messages.push('该目录已在授权列表中');
  } else if (result.inspection && result.inspection.isLikelyProjectRoot) {
    messages.push('已添加授权项目');
  } else {
    messages.push('已添加授权项目，请确认目录是否正确');
  }
  if (warnings.length) {
    messages.push(warnings.join('；'));
  }
  if (result.requiresRestart) {
    messages.push('DevSpace 正在运行，需要应用授权列表后生效');
  }
  setProjectStatus(messages.join('；'), result.requiresRestart || warnings.length ? 'warn' : 'ok');
  return Boolean(result.requiresRestart);
}

function getCredentialStabilityMessage(result) {
  if (!result || result.credentialStable === undefined) return '';
  const label = result.credentialLabel || '连接凭据';

  if (result.credentialChanged === true) {
    return `；${label}已变化，请重新复制`;
  }
  if (result.credentialStable === true) {
    return `；${label}未变化`;
  }
  if (result.credentialAvailable === false) {
    return `；未找到${label}`;
  }
  return `；${label}未能确认是否变化`;
}

async function applyAuthorizedRootsNow(confirmFirst = true) {
  if (confirmFirst) {
    const confirmed = confirm(
      'DevSpace 需要重启后才能读取新的授权列表。\n\n' +
      '现在只重启 DevSpace 吗？MCP 地址保持不变；连接凭据按设计不会被改写，完成后会自动校验。\n\n' +
      'ChatGPT 连接会短暂断开。'
    );
    if (!confirmed) {
      setProjectStatus('已保存授权列表；稍后点击“应用授权列表”或重新一键启动后生效', 'warn');
      return false;
    }
  }

  const btn = document.getElementById('btn-apply-roots');
  if (btn) btn.disabled = true;
  setProjectStatus('正在应用授权列表，MCP 地址和连接凭据将保持不变...', 'warn');

  try {
    const result = await applyAuthorizedRoots();
    if (result.error) throw new Error(result.error);

    if (result.mcpUrl) {
      appState.mcpUrl = result.mcpUrl;
      document.getElementById('mcp-url-display').textContent = result.mcpUrl;
    }
    const credentialMessage = getCredentialStabilityMessage(result);
    const statusType = result.credentialChanged === true ? 'warn' : 'ok';
    if (result.restarted) {
      setProjectStatus(`授权列表已应用；MCP 地址未变化${credentialMessage}；请在 ChatGPT 里重试访问目录`, statusType);
    } else {
      setProjectStatus(`DevSpace 未运行，授权列表会在下次启动时生效${credentialMessage}`, statusType);
    }
    return true;
  } catch (err) {
    const message = err.message || '操作失败';
    setProjectStatus(`应用授权列表失败：${message}`, 'warn');
    alert('应用授权列表失败：' + message);
    return false;
  } finally {
    if (btn) {
      btn.disabled = !['connected', 'url-update-needed'].includes(appState.status);
    }
  }
}

async function maybeApplyAuthorizedRoots(result) {
  if (!result || !result.requiresRestart) return false;
  return applyAuthorizedRootsNow(true);
}

async function addRootByManualPath() {
  const dirPath = window.prompt('系统文件夹选择器打不开，请粘贴项目目录完整路径：');
  if (!dirPath || !dirPath.trim()) return false;
  const result = await addAuthorizedRoot(dirPath.trim());
  handleAddRootResult(result);
  await maybeApplyAuthorizedRoots(result);
  return true;
}

window.handleAddRoot = async function () {
  const btn = document.getElementById('btn-add-root');
  btn.disabled = true;
  setProjectStatus('正在打开系统文件夹选择器...', 'warn');

  try {
    const result = await pickAuthorizedRoot();
    const apiError = getApiError(result);
    if (apiError) throw apiError;
    if (result.cancelled) {
      setProjectStatus('', 'ok');
      return;
    }
    handleAddRootResult(result);
    await maybeApplyAuthorizedRoots(result);
  } catch (err) {
    try {
      const added = await addRootByManualPath();
      if (!added) {
        setProjectStatus('未添加授权项目', 'warn');
      }
    } catch (manualErr) {
      alert('添加授权项目失败：' + (manualErr.message || err.message || '目录无效'));
    }
  } finally {
    btn.disabled = false;
  }
};

async function handleRemoveRoot(dir) {
  const confirmed = confirm(`确定要移除这个授权项目吗？\n${dir}\n\n如果 DevSpace 正在运行，需要应用授权列表后才会生效；MCP 地址和连接凭据按设计不变。`);
  if (!confirmed) return;

  try {
    const result = await removeAuthorizedRoot(dir);
    if (result.error) throw new Error(result.error);
    updateAuthorizedRootsUI(result);
    const message = result.requiresRestart
      ? '已从配置移除；DevSpace 正在运行，需要应用授权列表后生效'
      : '已移除授权项目';
    setProjectStatus(message, result.requiresRestart ? 'warn' : 'ok');
    await maybeApplyAuthorizedRoots(result);
  } catch (err) {
    alert('移除授权项目失败：' + (err.message || '操作失败'));
  }
}

window.handleApplyRoots = async function () {
  await applyAuthorizedRootsNow(true);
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
    const credential = result.credential || result.password;
    if (credential) {
      await navigator.clipboard.writeText(credential);
      showToast(`${result.label || '连接凭据'}已复制，60 秒后自动清空剪贴板`);
      setTimeout(() => { navigator.clipboard.writeText(''); }, 60000);
    } else {
      showToast(result.reason || '未找到连接凭据');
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
      const credential = result.credential || result.password;
      if (credential) {
        display.textContent = credential;
        btn.textContent = '👁 隐藏';
        appState.passwordVisible = true;
      } else {
        display.textContent = result.reason || '未找到连接凭据';
      }
    } catch {}
  }
};

window.toggleEnvCheck = function () {
  const list = document.getElementById('env-check-list');
  list.style.display = list.style.display === 'none' ? 'block' : 'none';
};

// 完全退出控制台
window.handleQuit = async function () {
  const confirmed = confirm('确定要完全退出 DevSpace 控制台吗？\n这将停止所有服务并关闭控制台。');
  if (!confirmed) return;
  try {
    await quitServer();
    document.body.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;min-height:100vh;flex-direction:column;color:#666;"><p style="font-size:1.2rem;">⏻ 控制台已退出</p><p style="font-size:0.85rem;margin-top:8px;">可以关闭此页面</p></div>';
  } catch {}
};

function showToast(msg) {
  let toast = document.getElementById('toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast';
    toast.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#333;color:#fff;padding:8px 20px;border-radius:6px;font-size:0.85rem;z-index:9999;pointer-events:none;';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.style.display = 'block';
  setTimeout(() => { toast.style.display = 'none'; }, 2000);
}

// 启动
init();
