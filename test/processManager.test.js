const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');

const processManager = require('../server/modules/processManager');

test('guard restarts an unexpectedly exited process once', async () => {
  const name = `guard-retry-${Date.now()}`;
  const marker = path.join(os.tmpdir(), `${name}.txt`);
  const scriptPath = path.join(os.tmpdir(), `${name}.js`);
  const script = `const fs=require('fs'); const marker=${JSON.stringify(marker)}; const count=fs.existsSync(marker) ? Number(fs.readFileSync(marker, 'utf8')) : 0; fs.writeFileSync(marker, String(count + 1)); process.exit(1);`;

  try {
    fs.writeFileSync(scriptPath, script, 'utf8');
    processManager.spawnProcess(name, process.execPath, [scriptPath]);
    processManager.guard(name, 1);

    await new Promise(resolve => setTimeout(resolve, 1500));

    const attempts = Number(fs.readFileSync(marker, 'utf8'));
    assert.strictEqual(attempts, 2);
  } finally {
    await processManager.stop(name);
    if (fs.existsSync(marker)) fs.unlinkSync(marker);
    if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
  }
});

test('selects only DevSpace serve processes for cleanup', () => {
  const processes = [
    { pid: 101, commandLine: 'cloudflared tunnel --url http://127.0.0.1:7676' },
    { pid: 102, commandLine: 'node server/index.js' },
    { pid: 103, commandLine: '"node" "C:\\npm\\_npx\\node_modules\\@waishnav\\devspace\\dist\\cli.js" serve' },
    { pid: 104, commandLine: 'npx -y @waishnav/devspace serve' },
    { pid: 105, commandLine: 'C:\\WINDOWS\\system32\\cmd.exe /d /s /c devspace serve' },
  ];

  assert.deepStrictEqual(processManager.selectDevSpaceServePids(processes), [103, 104, 105]);
});
