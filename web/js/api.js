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

export async function setProjectDir(dir) {
  const res = await fetch(`${BASE_URL}/api/project/dir`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dir }),
  });
  return res.json();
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

  source.onerror = () => {
    console.warn('[SSE] Connection lost, will retry...');
  };

  return source;
}
