// web/js/api.js
const BASE_URL = '';

export async function fetchStatus() {
  const res = await fetch(`${BASE_URL}/api/status`);
  return res.json();
}

export async function launch() {
  const res = await fetch(`${BASE_URL}/api/launch`, { method: 'POST' });
  return res.json();
}

export async function stop() {
  const res = await fetch(`${BASE_URL}/api/stop`, { method: 'POST' });
  return res.json();
}

export async function fetchEnvCheck() {
  const res = await fetch(`${BASE_URL}/api/env-check`);
  return res.json();
}

export async function inspectDir(dir) {
  const res = await fetch(`${BASE_URL}/api/project/inspect?dir=${encodeURIComponent(dir)}`);
  return res.json();
}

export async function fetchAuthorizedRoots() {
  const res = await fetch(`${BASE_URL}/api/project/roots`);
  return res.json();
}

export async function addAuthorizedRoot(dir) {
  const res = await fetch(`${BASE_URL}/api/project/roots`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dir }),
  });
  return res.json();
}

export async function pickAuthorizedRoot() {
  const res = await fetch(`${BASE_URL}/api/project/pick-root`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  return res.json();
}

export async function applyAuthorizedRoots() {
  const res = await fetch(`${BASE_URL}/api/project/apply-roots`, { method: 'POST' });
  return res.json();
}

export async function removeAuthorizedRoot(dir) {
  const res = await fetch(`${BASE_URL}/api/project/roots`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dir }),
  });
  return res.json();
}

export async function setProjectDir(dir) {
  return addAuthorizedRoot(dir);
}

export async function fetchMcpUrl() {
  const res = await fetch(`${BASE_URL}/api/credential/mcp-url`);
  return res.json();
}

export async function fetchPassword() {
  const res = await fetch(`${BASE_URL}/api/credential/password`);
  return res.json();
}

export async function fetchResource() {
  const res = await fetch(`${BASE_URL}/api/resource`);
  return res.json();
}

export async function quitServer() {
  const res = await fetch(`${BASE_URL}/api/quit`, { method: 'POST' });
  return res.json();
}

export async function fetchShellPolicy() {
  const res = await fetch(`${BASE_URL}/api/shell-policy`);
  return res.json();
}

export async function setShellSession(enabled) {
  const res = await fetch(`${BASE_URL}/api/shell-policy/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  return res.json();
}

export async function setShellPolicyMode(mode) {
  const res = await fetch(`${BASE_URL}/api/shell-policy/mode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  return res.json();
}

export async function fetchPendingApprovals() {
  const res = await fetch(`${BASE_URL}/api/shell-policy/approvals/pending`);
  return res.json();
}

export async function approveShellCommand(approvalId, action, reason) {
  const res = await fetch(`${BASE_URL}/api/shell-policy/approvals/${approvalId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, reason }),
  });
  return res.json();
}

export function connectSSE(onEvent) {
  const source = new EventSource(`${BASE_URL}/api/events`);

  source.addEventListener('status', (e) => {
    onEvent('status', JSON.parse(e.data));
  });
  source.addEventListener('progress', (e) => {
    onEvent('progress', JSON.parse(e.data));
  });
  source.addEventListener('tunnel-url', (e) => {
    onEvent('tunnel-url', JSON.parse(e.data));
  });
  source.addEventListener('health', (e) => {
    onEvent('health', JSON.parse(e.data));
  });
  source.addEventListener('resource', (e) => {
    onEvent('resource', JSON.parse(e.data));
  });
  source.addEventListener('shell-approval', (e) => {
    onEvent('shell-approval', JSON.parse(e.data));
  });
  source.addEventListener('shell-policy-state', (e) => {
    onEvent('shell-policy-state', JSON.parse(e.data));
  });

  source.onerror = () => {
    console.warn('[SSE] Connection lost, will retry...');
  };

  return source;
}
