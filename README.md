# DevSpace 控制台

一键将 ChatGPT 接入本地电脑，提供 DevSpace 服务管理、隧道代理、连接凭据和 Shell 写入授权控制。

## 快速开始

```bash
npm install
npm start
```

控制台将自动在 http://127.0.0.1:3456 打开。

## Shell 写入授权

默认情况下，DevSpace 的 shell 运行环境（devspace.bash）**只允许只读和测试类命令**（如 `ls`、`cat`、`git status`、`node --test`）。

如需执行目录重组、批量修改等写入操作，可在控制台开启「Shell 写入授权」。

### 风险等级

| 等级 | 行为 |
|---|---|
| **只读** | `ls`、`pwd`、`cat`、`rg`、`git status/log/diff`、`node --check --test`、`npm test`、`find`（无 -delete/exec）等 |
| **低风险** | `mkdir`、`touch` — 写入授权开启后自动放行 |
| **中风险** | `cp -r` — 需用户逐次确认 |
| **高风险** | `mv`、`rm`、`sed -i`、`python/node -e` 脚本、重定向 `>`、`tee`、复合命令 `&&` `;` — 需用户逐次确认 |
| **破坏性** | `rm -rf`、`find -delete` — 需用户逐次确认 |
| **直接拒绝** | 操作目标位于 `.devspace/auth.json`、`C:\Windows`、授权根目录外等 |

### 使用说明

1. 控制台默认状态为「只读」
2. 点击「开启写入授权」开始本会话的写入权限
3. 确认对话框强调安全限制
4. 高风险命令会弹出审批卡片，需点击「允许一次」或「拒绝」
5. 会话关闭后写入授权自动失效

### 备份与审计

- **审计日志**：`~/.devspace-console/shell-audit.jsonl` — 记录命令、风险等级、决策、审批操作，不记录输出和凭据
- **备份目录**：`~/.devspace-console/shell-backups/` — 删除/移动操作审批通过后，执行前自动备份
- 如果备份失败，命令默认被拒绝以保障安全

### 重要限制

- 这是本地安全护栏，不是操作系统级沙箱
- 复杂 shell 展开和脚本内部行为只能保守审批，无法完美静态证明
- 开启写入授权仅对本会话有效，不影响 MCP URL 和连接凭据

## DevSpace 版本固定

`@waishnav/devspace@1.0.2` 是项目固定依赖，通过 `patch-package` 应用安全补丁。

- 补丁文件：`patches/@waishnav+devspace+1.0.2.patch`
- 补丁内容：修改 `dist/pi-tools.js` 的 `runShellTool()`，在执行前通过 `DEVSPACE_CONSOLE_POLICY_URL` 和 `DEVSPACE_CONSOLE_POLICY_TOKEN` 向控制台发起 preflight 检查
- 启动使用本地 CLI：`node node_modules/@waishnav/devspace/dist/cli.js serve`
- 如果本地 DevSpace 不存在，启动失败并提示运行 `npm install`