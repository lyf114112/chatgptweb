// web/js/approval-popup.js
import { approveShellCommand, connectSSE, fetchPendingApprovals } from './api.js';

const POPUP_WIDTH = 460;
const POPUP_HEIGHT = 520;
const pendingApprovals = new Map();
const countdownTimers = new Map();
const approvingIds = new Set();
const historyItems = [];

function init() {
  positionWindowBottomRight();
  loadPendingApprovals();
  connectEvents();
  renderApprovals();
  renderHistory();
}

function positionWindowBottomRight() {
  try {
    const margin = 18;
    const availLeft = Number.isFinite(window.screen.availLeft) ? window.screen.availLeft : 0;
    const availTop = Number.isFinite(window.screen.availTop) ? window.screen.availTop : 0;
    const availWidth = window.screen.availWidth || POPUP_WIDTH;
    const availHeight = window.screen.availHeight || POPUP_HEIGHT;
    const left = Math.max(availLeft + margin, availLeft + availWidth - POPUP_WIDTH - margin);
    const top = Math.max(availTop + margin, availTop + availHeight - POPUP_HEIGHT - margin);
    window.resizeTo(POPUP_WIDTH, POPUP_HEIGHT);
    window.moveTo(Math.round(left), Math.round(top));
  } catch {}
}

async function loadPendingApprovals() {
  try {
    const result = await fetchPendingApprovals();
    const approvals = result.pendingApprovals || [];
    for (const approval of approvals) {
      addPendingApproval(approval, { silent: true });
    }
    renderApprovals();
  } catch {
    setConnectionState(false);
  }
}

function connectEvents() {
  const source = connectSSE((type, data) => {
    if (type === 'shell-approval') handleShellApprovalEvent(data);
  });

  source.onopen = () => setConnectionState(true);
  source.onerror = () => setConnectionState(false);
}

function setConnectionState(connected) {
  const container = document.getElementById('popup-connection');
  const text = document.getElementById('popup-connection-text');
  if (!container || !text) return;
  container.classList.toggle('connected', connected);
  text.textContent = connected ? '已连接' : '重连中';
}

function handleShellApprovalEvent(data) {
  if (data.type === 'new') {
    addPendingApproval(data);
    return;
  }

  if (data.type === 'resolved') {
    resolvePendingApproval(data);
  }
}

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
    }
  }, 1000));

  renderApprovals();
  if (!options.silent) {
    window.focus();
    playTone(880, 0.15);
    notifyApprovalIfNeeded(entry);
  }
}

function resolvePendingApproval(data) {
  const id = data.approvalId || data.id;
  if (!id) return;

  const entry = pendingApprovals.get(id) || data;
  clearApprovalTimer(id);
  pendingApprovals.delete(id);
  addHistoryItem({ ...entry, ...data });
  renderApprovals();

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
  const list = document.getElementById('approval-list');
  const empty = document.getElementById('approval-empty-state');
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
  const list = document.getElementById('approval-history-list');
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

function notifyApprovalIfNeeded(data) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;

  const command = data.command || '';
  const cmdPreview = command.length > 60 ? command.slice(0, 57) + '...' : command;
  try {
    const notif = new Notification('Shell 审批请求', {
      body: cmdPreview,
      icon: '/favicon.ico',
      tag: `devspace-approval-${data.approvalId || 'popup'}`,
      requireInteraction: true,
    });
    notif.onclick = () => {
      window.focus();
      notif.close();
    };
  } catch {}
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

function showToast(msg) {
  let toast = document.getElementById('popup-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'popup-toast';
    toast.className = 'popup-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.style.display = 'block';
  setTimeout(() => { toast.style.display = 'none'; }, 2000);
}

init();
