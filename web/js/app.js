// web/js/app.js
import { fetchStatus, launch, stop, fetchEnvCheck, setProjectDir, fetchMcpUrl, fetchPassword, fetchResource, connectSSE, quitServer } from './api.js';

// ==========================================
// 状态
// ==========================================
let appState = {
  status: 'idle',
  mcpUrl: null,
  tunnelUrl: null,
  projectDir: null,
  passwordVisible: false,
  password: null,
};

// ==========================================
// 初始化
// ==========================================
async function init() {
  try {
    const status = await fetchStatus();
    updateStatusUI(status);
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

  const dot = document.getElementById('status-dot');
  const text = document.getElementById('status-text');
  const desc = document.getElementById('status-desc');
  const btnLaunch = document.getElementById('btn-launch');
  const btnStop = document.getElementById('btn-stop');
  const mcpDisplay = document.getElementById('mcp-url-display');
  const mcpHint = document.getElementById('mcp-hint');
  const dirPath = document.getElementById('project-dir-path');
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
      desc.textContent = '本地已同步，ChatGPT 端需手动更新地址';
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

  if (status.mcpUrl) {
    mcpDisplay.textContent = status.mcpUrl;
  } else {
    mcpDisplay.textContent = '尚未获取';
  }

  mcpHint.style.display = status.state === 'url-update-needed' ? 'block' : 'none';
  bannerUrlChange.style.display = status.state === 'url-update-needed' ? 'flex' : 'none';

  if (status.projectDir) {
    dirPath.textContent = status.projectDir;
  }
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

window.handleChangeDir = function () {
  document.getElementById('dir-picker').click();
};

window.handleDirPicked = async function (event) {
  const files = event.target.files;
  if (!files || files.length === 0) return;
  // 取第一项的路径，提取目录部分
  const firstPath = files[0].path || '';
  if (!firstPath) return;
  const lastSep = Math.max(firstPath.lastIndexOf('\\'), firstPath.lastIndexOf('/'));
  const dirPath = lastSep >= 0 ? firstPath.substring(0, lastSep) : firstPath;
  try {
    const result = await setProjectDir(dirPath);
    if (result.inspection) {
      const status = document.getElementById('project-dir-status');
      if (result.inspection.isLikelyProjectRoot) {
        status.innerHTML = '<span class="ok">✓ 已识别为项目目录</span>';
      } else if (result.inspection.warnings.length) {
        status.innerHTML = '<span class="warn">⚠ ' + result.inspection.warnings.join('; ') + '</span>';
      }
    }
    document.getElementById('project-dir-path').textContent = dirPath;
  } catch (err) {
    alert('设置目录失败：' + (err.message || '目录无效'));
  }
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
    if (result.password) {
      await navigator.clipboard.writeText(result.password);
      showToast('密码已复制，60 秒后自动清空剪贴板');
      setTimeout(() => { navigator.clipboard.writeText(''); }, 60000);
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
      if (result.password) {
        display.textContent = result.password;
        btn.textContent = '👁 隐藏';
        appState.passwordVisible = true;
      } else {
        display.textContent = '未找到密码';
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
