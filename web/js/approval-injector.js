// web/js/approval-injector.js
// 这个脚本可以注入到任意页面，在浏览器右下角显示审批浮层

(function () {
  'use strict';

  const DEVSPACE_API_BASE = 'http://127.0.0.1:3456';
  let overlayElement = null;
  let overlayVisible = false;
  const pendingApprovals = new Map();
  const countdownTimers = new Map();
  const approvingIds = new Set();
  const historyItems = [];
  let sseConnection = null;

  // 创建浮层 DOM
  function createOverlayDOM() {
    if (overlayElement) return overlayElement;

    const overlay = document.createElement('aside');
    overlay.id = 'devspace-approval-overlay';
    overlay.className = 'devspace-approval-overlay';
    overlay.style.cssText = `
      position: fixed;
      bottom: 20px;
      right: 20px;
      width: 420px;
      max-height: 580px;
      background: #ffffff;
      border-radius: 8px;
      box-shadow: 0 8px 32px rgba(0,0,0,0.16), 0 2px 8px rgba(0,0,0,0.08);
      z-index: 2147483647;
      display: none;
      flex-direction: column;
      overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      color: #2c3e50;
      animation: devspaceSlideInUp 0.25s ease-out;
    `;

    overlay.innerHTML = `
      <style>
        @keyframes devspaceSlideInUp {
          from { opacity: 0; transform: translateY(20px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .devspace-approval-overlay * { box-sizing: border-box; margin: 0; padding: 0; }
        .devspace-overlay-header {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 14px 16px;
          border-bottom: 1px solid #e0e0e0;
          background: #fafafa;
          flex-shrink: 0;
        }
        .devspace-overlay-header h2 {
          font-size: 1rem;
          font-weight: 700;
          flex: 1;
          margin: 0;
        }
        .devspace-overlay-connection {
          display: flex;
          align-items: center;
          gap: 6px;
          font-size: 0.72rem;
          color: #7f8c8d;
        }
        .devspace-overlay-connection-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: #27ae60;
        }
        .devspace-btn-close {
          background: none;
          border: none;
          font-size: 1.2rem;
          color: #7f8c8d;
          cursor: pointer;
          padding: 4px;
          line-height: 1;
          transition: color 0.15s;
        }
        .devspace-btn-close:hover { color: #2c3e50; }
        .devspace-overlay-region {
          flex: 1;
          overflow-y: auto;
          padding: 12px;
          min-height: 180px;
        }
        .devspace-overlay-list {
          display: grid;
          gap: 10px;
        }
        .devspace-approval-card {
          background: #f8f9fa;
          border-radius: 6px;
          padding: 10px;
          border: 1px solid #e0e0e0;
        }
        .devspace-approval-header {
          display: flex;
          gap: 6px;
          margin-bottom: 6px;
        }
        .devspace-approval-risk {
          font-size: 0.7rem;
          padding: 2px 6px;
          border-radius: 3px;
          background: #3498db;
          color: #fff;
          font-weight: 600;
        }
        .devspace-approval-risk.risk-write { background: #f39c12; }
        .devspace-approval-risk.risk-destructive { background: #e74c3c; }
        .devspace-approval-category {
          font-size: 0.7rem;
          padding: 2px 6px;
          border-radius: 3px;
          background: #ecf0f1;
          color: #7f8c8d;
        }
        .devspace-approval-command {
          background: #fff;
          padding: 6px;
          border-radius: 4px;
          margin: 6px 0;
          font-family: 'Consolas', 'Monaco', monospace;
          font-size: 0.8rem;
          word-break: break-all;
          border: 1px solid #e0e0e0;
        }
        .devspace-approval-meta {
          font-size: 0.72rem;
          color: #7f8c8d;
          margin: 4px 0;
        }
        .devspace-approval-countdown {
          font-size: 0.72rem;
          color: #f39c12;
          margin-top: 4px;
        }
        .devspace-approval-countdown.urgent {
          color: #e74c3c;
          font-weight: 600;
          animation: blink 0.8s infinite;
        }
        @keyframes blink { 50% { opacity: 0.4; } }
        .devspace-approval-actions {
          display: flex;
          gap: 6px;
          margin-top: 8px;
        }
        .devspace-btn {
          padding: 6px 12px;
          border-radius: 4px;
          border: none;
          cursor: pointer;
          font-size: 0.8rem;
          transition: all 0.15s;
          font-weight: 500;
        }
        .devspace-btn-approve {
          background: #27ae60;
          color: #fff;
          flex: 1;
        }
        .devspace-btn-approve:hover { background: #219a52; }
        .devspace-btn-reject {
          background: #e74c3c;
          color: #fff;
          flex: 1;
        }
        .devspace-btn-reject:hover { background: #c0392b; }
        .devspace-overlay-empty {
          display: none;
          place-items: center;
          text-align: center;
          padding: 40px 20px;
          color: #7f8c8d;
          font-size: 0.85rem;
        }
        .devspace-empty-icon {
          font-size: 2.5rem;
          margin-bottom: 8px;
          opacity: 0.5;
        }
        .devspace-overlay-history {
          flex-shrink: 0;
          padding: 12px;
          border-top: 1px solid #e0e0e0;
          background: #fafafa;
          max-height: 140px;
          overflow-y: auto;
        }
        .devspace-overlay-history h3 {
          font-size: 0.78rem;
          color: #7f8c8d;
          margin: 0 0 8px 0;
          font-weight: 600;
        }
        .devspace-history-list {
          display: grid;
          gap: 5px;
        }
        .devspace-history-item {
          padding: 4px 6px;
          border-left: 3px solid #e0e0e0;
          background: #fff;
          border-radius: 4px;
          font-size: 0.76rem;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .devspace-history-item.approved { border-left-color: #27ae60; }
        .devspace-history-item.rejected { border-left-color: #e74c3c; }
        .devspace-history-item.timeout { border-left-color: #7f8c8d; }
        @media (max-width: 480px) {
          .devspace-approval-overlay {
            width: calc(100vw - 24px);
            right: 12px;
            bottom: 12px;
          }
        }
      </style>
      <div class="devspace-overlay-content">
        <header class="devspace-overlay-header">
          <h2>⚡ Shell 审批</h2>
          <div class="devspace-overlay-connection">
            <span class="devspace-overlay-connection-dot"></span>
            <span>已连接</span>
          </div>
          <button class="devspace-btn-close" id="devspace-btn-close" title="关闭">✕</button>
        </header>
        <section class="devspace-overlay-region">
          <div class="devspace-overlay-list" id="devspace-overlay-list"></div>
          <div class="devspace-overlay-empty" id="devspace-overlay-empty">
            <div class="devspace-empty-icon">🛡</div>
            <div>暂无待审批命令</div>
          </div>
        </section>
        <section class="devspace-overlay-history">
          <h3>最近记录</h3>
          <div class="devspace-history-list" id="devspace-history-list">
            <div class="devspace-history-item">暂无记录</div>
          </div>
        </section>
      </div>
    `;

    document.body.appendChild(overlay);
    overlayElement = overlay;

    // 绑定关闭按钮
    const closeBtn = overlay.querySelector('#devspace-btn-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', closeOverlay);
    }

    return overlay;
  }

  // 显示浮层
  function showOverlay() {
    const overlay = createOverlayDOM();
    overlayVisible = true;
    overlay.style.display = 'flex';
    renderApprovals();
  }

  // 关闭浮层
  function closeOverlay() {
    if (overlayElement) {
      overlayVisible = false;
      overlayElement.style.display = 'none';
    }
  }

  // 渲染审批列表
  function renderApprovals() {
    const list = document.getElementById('devspace-overlay-list');
    const empty = document.getElementById('devspace-overlay-empty');
    if (!list || !empty) return;

    list.innerHTML = '';
    const approvals = Array.from(pendingApprovals.values())
      .sort((a, b) => a.createdAt - b.createdAt);

    if (approvals.length === 0) {
      empty.style.display = 'grid';
    } else {
      empty.style.display = 'none';
      for (const approval of approvals) {
        list.appendChild(createApprovalCard(approval));
      }
    }
  }

  // 创建审批卡片
  function createApprovalCard(req) {
    const id = req.approvalId;
    const card = document.createElement('article');
    card.className = 'devspace-approval-card';
    card.dataset.approvalId = id;

    const command = req.command || '';
    const displayCommand = command.length > 160 ? command.slice(0, 157) + '...' : command;
    const remainingSec = Math.ceil((req.remainingMs || 0) / 1000);
    const urgentClass = remainingSec <= 15 ? ' urgent' : '';

    card.innerHTML = `
      <div class="devspace-approval-header">
        <span class="devspace-approval-risk risk-${req.risk || 'unknown'}">${req.risk || 'unknown'}</span>
        <span class="devspace-approval-category">${req.category || 'unknown'}</span>
      </div>
      <div class="devspace-approval-command"><code>${displayCommand}</code></div>
      <div class="devspace-approval-meta">CWD: ${req.cwd || '?'}</div>
      <div class="devspace-approval-countdown${urgentClass}" id="devspace-countdown-${id}">⏱ 剩余 ${remainingSec} 秒</div>
      <div class="devspace-approval-actions">
        <button class="devspace-btn devspace-btn-approve" data-action="approve" data-id="${id}">允许一次</button>
        <button class="devspace-btn devspace-btn-reject" data-action="reject" data-id="${id}">拒绝</button>
      </div>
    `;

    // 绑定按钮事件
    const approveBtn = card.querySelector('[data-action="approve"]');
    const rejectBtn = card.querySelector('[data-action="reject"]');
    if (approveBtn) approveBtn.addEventListener('click', () => handleApprovalAction(id, 'approve'));
    if (rejectBtn) rejectBtn.addEventListener('click', () => handleApprovalAction(id, 'reject'));

    return card;
  }

  // 添加待审批项
  function addPendingApproval(data) {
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

    // 倒计时
    countdownTimers.set(id, setInterval(() => {
      const current = pendingApprovals.get(id);
      if (!current) return;

      current.remainingMs = Math.max(0, current.timeoutMs - (Date.now() - current.createdAt));
      updateCountdown(id, current.remainingMs);

      if (current.remainingMs <= 0) {
        clearApprovalTimer(id);
        pendingApprovals.delete(id);
        addHistoryItem({ ...current, status: 'timeout', decision: 'deny' });
        renderApprovals();

        if (pendingApprovals.size === 0) {
          setTimeout(() => {
            if (pendingApprovals.size === 0) closeOverlay();
          }, 1500);
        }
      }
    }, 1000));

    renderApprovals();
    showOverlay();
    playAlertSound();
  }

  // 解决审批
  function resolvePendingApproval(data) {
    const id = data.approvalId || data.id;
    if (!id) return;

    const entry = pendingApprovals.get(id) || data;
    clearApprovalTimer(id);
    pendingApprovals.delete(id);
    addHistoryItem({ ...entry, ...data });
    renderApprovals();

    if (pendingApprovals.size === 0 && overlayVisible) {
      setTimeout(() => {
        if (pendingApprovals.size === 0) closeOverlay();
      }, 1500);
    }

    if (data.status !== 'timeout') {
      playTone(data.decision === 'allow' ? 660 : 330, 0.1);
    }
  }

  // 清除定时器
  function clearApprovalTimer(id) {
    const timer = countdownTimers.get(id);
    if (timer) clearInterval(timer);
    countdownTimers.delete(id);
  }

  // 更新倒计时
  function updateCountdown(approvalId, remainingMs) {
    const el = document.getElementById(`devspace-countdown-${approvalId}`);
    if (!el) return;

    const sec = Math.ceil(remainingMs / 1000);
    el.textContent = `⏱ 剩余 ${sec} 秒`;
    el.className = 'devspace-approval-countdown' + (sec <= 15 ? ' urgent' : '');
  }

  // 处理审批操作
  async function handleApprovalAction(approvalId, action) {
    if (approvingIds.has(approvalId)) return;
    approvingIds.add(approvalId);

    try {
      const response = await fetch(`${DEVSPACE_API_BASE}/api/shell/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          approvalId,
          action,
          reason: action === 'reject' ? '用户拒绝' : undefined
        })
      });

      const result = await response.json();
      if (!result.ok) {
        alert(result.error || '操作失败');
      }
    } catch (err) {
      alert(err.message || '操作失败');
    } finally {
      approvingIds.delete(approvalId);
    }
  }

  // 添加历史记录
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

  // 渲染历史记录
  function renderHistory() {
    const list = document.getElementById('devspace-history-list');
    if (!list) return;

    list.innerHTML = '';
    if (!historyItems.length) {
      const empty = document.createElement('div');
      empty.className = 'devspace-history-item';
      empty.textContent = '暂无记录';
      list.appendChild(empty);
      return;
    }

    for (const item of historyItems) {
      const row = document.createElement('div');
      const status = item.status === 'timeout' ? 'timeout' : (item.decision === 'allow' ? 'approved' : 'rejected');
      row.className = `devspace-history-item ${status}`;
      row.textContent = `${getHistoryIcon(status)} ${item.command || '(空命令)'}`;
      list.appendChild(row);
    }
  }

  function getHistoryIcon(status) {
    if (status === 'approved') return '✓';
    if (status === 'timeout') return '⏱';
    return '✗';
  }

  // 播放提示音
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
    } catch (e) {}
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
    } catch (e) {}
  }

  // 连接 SSE
  function connectSSE() {
    if (sseConnection) return;

    try {
      const source = new EventSource(`${DEVSPACE_API_BASE}/api/events`);

      source.addEventListener('shell-approval', (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'new') {
            addPendingApproval(data);
          } else if (data.type === 'resolved') {
            resolvePendingApproval(data);
          }
        } catch (e) {
          console.error('[DevSpace] SSE 解析错误:', e);
        }
      });

      source.onopen = () => {
        console.log('[DevSpace] SSE 连接成功');
      };

      source.onerror = () => {
        console.log('[DevSpace] SSE 连接断开，尝试重连...');
        sseConnection = null;
        setTimeout(connectSSE, 3000);
      };

      sseConnection = source;
    } catch (e) {
      console.error('[DevSpace] SSE 连接失败:', e);
      setTimeout(connectSSE, 3000);
    }
  }

  // 初始化
  function init() {
    console.log('[DevSpace] 审批浮层注入器已加载');
    connectSSE();
  }

  // 启动
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
