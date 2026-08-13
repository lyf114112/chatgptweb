const assert = require('assert');
const test = require('node:test');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const webPath = (...parts) => path.join(root, 'web', ...parts);

function readWebFile(...parts) {
  return fs.readFileSync(webPath(...parts), 'utf8');
}

test('main page exposes approval popup launcher instead of rendering approval overlay', () => {
  const html = readWebFile('index.html');

  assert.ok(html.includes('id="btn-approval-popup"'), 'main page should include approval popup launcher');
  assert.ok(html.includes('openApprovalPopup'), 'main page should call popup launcher');
  assert.ok(!html.includes('id="shell-policy-pending"'), 'inline pending approval section should be removed');
  assert.ok(!html.includes('id="shell-approval-list"'), 'inline approval list should be removed');
  assert.ok(!html.includes('id="approval-overlay"'), 'main page should not render approvals inside itself');
});

test('main app opens and focuses a dedicated approval popup', () => {
  const app = readWebFile('js', 'app.js');

  assert.ok(app.includes('window.openApprovalPopup'), 'app should expose popup opener');
  assert.ok(app.includes('approval-popup.html'), 'app should open approval popup page');
  assert.ok(app.includes('devspace-approval-popup'), 'app should reuse a named popup window');
  assert.ok(app.includes('getApprovalPopupFeatures'), 'app should position the popup explicitly');
  assert.ok(app.includes('playAlertSound()'), 'new approvals should play an alert sound');
  assert.ok(!app.includes('function renderApprovalOverlay()'), 'app should not render approval cards on the main page');
  assert.ok(!app.includes("document.getElementById('approval-overlay')"), 'app should not target approval overlay');
  assert.ok(!app.includes('shell-approval-list'), 'app should not render into inline approval list');
  assert.ok(!app.includes('shell-policy-pending'), 'app should not toggle inline pending area');
});

test('approval popup files and styles exist', () => {
  const css = readWebFile('css', 'style.css');
  const popupHtml = readWebFile('approval-popup.html');
  const popupJs = readWebFile('js', 'approval-popup.js');

  assert.ok(fs.existsSync(webPath('approval-popup.html')), 'approval popup html should exist');
  assert.ok(fs.existsSync(webPath('js', 'approval-popup.js')), 'approval popup script should exist');
  assert.ok(css.includes('.btn-popup-launch'), 'stylesheet should define popup launch button');
  assert.ok(css.includes('body.approval-popup-page'), 'stylesheet should define popup page styles');
  assert.ok(popupHtml.includes('/js/approval-popup.js'), 'popup page should load popup script');
  assert.ok(popupJs.includes('fetchPendingApprovals'), 'popup should hydrate existing pending approvals');
  assert.ok(popupJs.includes('approveShellCommand'), 'popup should approve or reject commands');
  assert.ok(!css.includes('#approval-overlay'), 'stylesheet should not define main-page overlay');
  assert.ok(!css.includes('#shell-approval-list'), 'inline approval list styles should be removed');
  assert.ok(!css.includes('.shell-policy-pending'), 'inline pending section styles should be removed');
});

test('server exposes pending approvals for popup hydration', () => {
  const router = fs.readFileSync(path.join(root, 'server', 'api', 'router.js'), 'utf8');
  const service = fs.readFileSync(path.join(root, 'server', 'services', 'shellApprovalService.js'), 'utf8');
  const api = readWebFile('js', 'api.js');

  assert.ok(router.includes("/api/shell-policy/approvals/pending"), 'router should expose pending approvals endpoint');
  assert.ok(service.includes('function getPendingApprovals()'), 'service should expose pending approvals without token');
  assert.ok(api.includes('fetchPendingApprovals'), 'frontend api should fetch pending approvals');
});
