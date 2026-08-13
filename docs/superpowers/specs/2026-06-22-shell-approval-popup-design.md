# Shell 审批弹窗 · 软件设计文档（SDD）

| 项目 | 内容 |
| --- | --- |
| 产品名称 | DevSpace 控制台 — Shell 审批弹窗 |
| 文档版本 | v1.0 |
| 功能范围 | Shell 命令分类策略、审批流程、弹窗审批交互、DevSpace preflight 补丁 |
| 前端技术 | 原生 HTML + Vanilla JS（ES Modules）+ Browser Notification API + Web Audio API |
| 后端技术 | Express + SSE + EventEmitter |
| 目标浏览器 | Microsoft Edge（Chromium 内核） |
| 审批超时 | 默认 120 秒，可配置 [10s, 300s] |
| 审计日志 | JSONL 格式，存储于 `~/.devspace-console/shell-audit.jsonl` |

---

## 1. 功能概述

### 1.1 问题定义

DevSpace 控制台已实现 Shell 审批功能（`require-approval` / `agent-approved` / `full-access` 三档），但审批操作只能在本地图形界面（`http://127.0.0.1:3456`）的 Shell 审批模式卡片区域完成。用户使用 ChatGPT 时需频繁切换标签页到控制台进行审批，体验割裂。

### 1.2 设计目标

| 编号 | 目标 | 衡量标准 |
| --- | --- | --- |
| G-1 | 审批无需离开 ChatGPT 标签页 | 弹窗浮在 ChatGPT 上方，一次点击即可审批 |
| G-2 | 新审批到达时用户及时感知 | 声音提示 + 浏览器系统通知 + 倒计时 |
| G-3 | 审批超时不静默丢失 | 倒计时可视、≤15秒红色闪烁、超时自动拒绝 |
| G-4 | 审批结果可追溯 | JSONL 审计日志 + 弹窗内历史记录 |
| G-5 | 破坏性操作执行前有备份 | rm/mv 审批通过后先备份再放行 |
| G-6 | DevSpace 端 fail-closed | preflight 网络错误/异常响应一律拒绝执行 |

### 1.3 非目标

- 不实现批量审批（逐次确认是安全底线）
- 不实现审批委托/远程审批（仅本机 127.0.0.1）
- 不修改 DevSpace 上游代码（通过 patch-package 补丁注入 preflight）

---

## 2. 系统架构

### 2.1 审批流程全链路

```
┌──────────────┐    MCP/stdio     ┌──────────────────────────────────┐
│   ChatGPT    │ ──────────────▶  │  DevSpace (patched pi-tools.js)  │
│  (云端浏览器)  │                   │  runShellTool() → preflight 检查  │
└──────────────┘                   └─────────────┬────────────────────┘
                                                 │ HTTP POST
                                                 │ /api/shell-policy/preflight
                                                 ▼
                                   ┌──────────────────────────────────┐
                                   │  Express 后端 (127.0.0.1:3456)   │
                                   │  router.js → shellPolicy.js      │
                                   │  classifyShellCommand()          │
                                   │  buildShellDecision()            │
                                   └─────────────┬────────────────────┘
                                                 │
                              ┌──────────────────┼──────────────────┐
                              │ decision=allow   │ decision=deny    │ decision=approval
                              ▼                  ▼                  ▼
                         自动放行            自动拒绝         创建审批请求
                              │                  │                  │
                              │                  │           shellApprovalService
                              │                  │           .createPreflight()
                              │                  │           .waitForApproval()
                              │                  │                  │
                              │                  │         SSE 广播 shell-approval
                              │                  │                  │
                              │                  │     ┌────────────┴────────────┐
                              │                  │     ▼                         ▼
                              │                  │  ┌──────────────┐    ┌──────────────────┐
                              │                  │  │  主控制台页面  │    │  审批弹窗（新）   │
                              │                  │  │  index.html   │    │ approval-popup   │
                              │                  │  │  审批卡片      │    │ .html            │
                              │                  │  │  浏览器通知    │    │ 独立SSE连接       │
                              │                  │  └──────────────┘    │ 声音提示          │
                              │                  │                       │ 倒计时            │
                              │                  │                       │ 审批/拒绝按钮     │
                              │                  │                       └────────┬─────────┘
                              │                  │                                │
                              │                  │              POST /api/shell-policy/approvals/:id
                              │                  │                                │
                              │                  │                       ┌────────▼─────────┐
                              │                  │                       │ shellApproval     │
                              │                  │                       │ Service.resolve   │
                              │                  │                       │ Approval()        │
                              │                  │                       │ → 备份(rm/mv)     │
                              │                  │                       │ → 审计日志         │
                              │                  │                       └────────┬─────────┘
                              │                  │                                │
                              ▼                  ▼                                ▼
                         ┌──────────────────────────────────────────────────────────┐
                         │  preflight 端点返回                                      │
                         │  { ok: true, decision: 'allow' | 'deny', approvalId }   │
                         └────────────────────────┬─────────────────────────────────┘
                                                  │
                                                  ▼
                                    ┌──────────────────────────────────┐
                                    │  DevSpace patched pi-tools.js     │
                                    │  fail-closed: 只有                 │
                                    │  response.ok && result.ok===true  │
                                    │  && decision==='allow' 才执行      │
                                    └──────────────────────────────────┘
```

### 2.2 前端双窗口架构

```
┌─────────────────────────────────────────────────────────────┐
│                    浏览器（Edge）                              │
│                                                             │
│  ┌──────────────────────┐    ┌──────────────────────────┐   │
│  │  主控制台窗口          │    │  审批弹窗窗口（新）         │   │
│  │  http://127.0.0.1:3456│    │  window.open() 打开       │   │
│  │                      │    │  460×520, resizable       │   │
│  │  - 状态灯/启停面板    │    │                          │   │
│  │  - 授权项目管理       │    │  - 独立 SSE 连接          │   │
│  │  - MCP 地址/凭据      │    │  - 审批卡片 + 倒计时       │   │
│  │  - Shell 审批模式     │    │  - 允许/拒绝按钮          │   │
│  │  - 待审批命令列表     │    │  - 历史记录（最近10条）    │   │
│  │  - 🔔 打开审批弹窗   │    │  - 浏览器通知             │   │
│  │  - 浏览器通知(备用)   │    │  - 声音提示 (Web Audio)   │   │
│  │                      │    │                          │   │
│  │  SSE 连接 1          │    │  SSE 连接 2              │   │
│  └──────────┬───────────┘    └────────────┬─────────────┘   │
│             │                              │                 │
│             └──────────┬───────────────────┘                 │
│                        │                                     │
│                        ▼                                     │
│              /api/events (SSE)                               │
│              event: shell-approval                           │
│              event: shell-policy-state                       │
└─────────────────────────────────────────────────────────────┘
```

两个窗口各自维护独立的 SSE 连接，互不依赖。弹窗窗口关闭后，主控制台仍可审批。主控制台关闭后，弹窗窗口的 SSE 会断线重连。

---

## 3. 目录结构（更新后）

```
chatgptweb/
├── server/                         # Node.js 后端
│   ├── index.js                    # 入口：启动 Express
│   ├── api/
│   │   └── router.js              # 路由层：REST + SSE + Shell 策略端点
│   ├── services/
│   │   ├── launchService.js       # 一键启停编排
│   │   ├── statusService.js       # 状态总览管理
│   │   ├── envCheckService.js     # 环境自检
│   │   └── shellApprovalService.js # ★ Shell 审批服务（审批队列/超时/备份/审计）
│   └── modules/
│       ├── processManager.js      # 子进程启停/守护/输出捕获
│       ├── tunnelParser.js        # cloudflared 输出→URL 提取
│       ├── configManager.js       # config.json 备份/读写/回滚
│       ├── authManager.js         # auth.json 读取/脱敏
│       ├── projectInspector.js    # 目录特征扫描与体检
│       ├── healthChecker.js       # 进程/端口/MCP 连通性
│       ├── resourceMonitor.js     # CPU/内存占用采集
│       └── shellPolicy.js         # ★ Shell 命令分类引擎（8步分类流水线）
├── web/                            # 前端静态文件
│   ├── index.html                 # 主控制台页面
│   ├── approval-popup.html        # ★ 审批弹窗页面（独立窗口）
│   ├── css/
│   │   └── style.css             # 全局样式 + 审批样式 + 弹窗按钮样式
│   └── js/
│       ├── app.js                 # 主控制台逻辑 + 弹窗窗口管理
│       ├── api.js                 # REST/SSE 通信封装
│       └── approval-popup.js      # ★ 审批弹窗逻辑（SSE/通知/声音/倒计时）
├── patches/
│   └── @waishnav+devspace+1.0.2.patch  # ★ DevSpace preflight 补丁
├── test/
│   ├── shellPolicy.test.js        # ★ shellPolicy 分类测试（39 项）
│   ├── shellApprovalService.test.js # ★ 审批服务测试（8 项）
│   ├── devspacePatch.test.js      # ★ DevSpace 补丁测试（4 项）
│   ├── configManager.test.js      # 配置管理测试
│   ├── processManager.test.js     # 进程管理测试
│   └── launchService.test.js      # 启动服务测试
├── package.json
├── start.bat
└── docs/
    └── superpowers/
        └── specs/
            ├── 2026-06-20-devspace-console-design.md     # 基础架构 SDD
            └── 2026-06-22-shell-approval-popup-design.md # ★ 本文档
```

标 ★ 为本次新增或重大更新的文件。

---

## 4. API 设计（Shell 策略相关）

### 4.1 REST 端点

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/shell-policy` | 获取当前审批模式、待审批数、模式列表 |
| POST | `/api/shell-policy/mode` | 设置审批模式（body: `{mode}`） |
| POST | `/api/shell-policy/session` | 旧接口：开启/关闭写入授权（body: `{enabled}`） |
| POST | `/api/shell-policy/preflight` | DevSpace preflight：询问命令是否可执行 |
| POST | `/api/shell-policy/approvals/:id` | 允许或拒绝某个待审批命令（body: `{action, reason}`） |

### 4.2 SSE 事件

| 事件类型 | 触发时机 | 数据结构 |
| --- | --- | --- |
| `shell-approval` | 新审批请求创建 / 审批结果确定 | `{type: 'new'/'resolved', approvalId, command, cwd, risk, category, affectedPaths, decision, reason}` |
| `shell-policy-state` | 审批模式切换 / 待审批数量变化 | `{approvalMode, approvalModeLabel, writeSessionEnabled, sessionStartTime, pendingCount}` |

### 4.3 Preflight 请求/响应

**请求体**（由 DevSpace 补丁发送）：
```json
{
  "token": "hex-session-token",
  "command": "rm -rf old-build",
  "cwd": "E:\\AI\\PPT\\chatgptweb",
  "root": "E:\\AI\\PPT\\chatgptweb",
  "timeout": 30
}
```

**响应体**：
```json
// 自动放行
{ "ok": true, "decision": "allow", "approvalId": null }

// 自动拒绝
{ "ok": true, "decision": "deny", "reason": "目标路径不在授权根目录内", "approvalId": null }

// 审批通过
{ "ok": true, "decision": "allow", "approvalId": "uuid" }

// 审批拒绝/超时
{ "ok": true, "decision": "deny", "reason": "审批超时", "approvalId": "uuid" }
```

**Fail-closed 规则**（DevSpace 补丁侧）：
- HTTP 非 200 → 拒绝
- `result.ok !== true` → 拒绝
- `result.decision !== 'allow'` → 拒绝
- 网络错误/JSON 解析失败 → 拒绝

---

## 5. 核心模块设计

### 5.1 shellPolicy.js — 命令分类引擎

**职责**：对 shell 命令进行风险分类，生成决策建议。

#### 5.1.1 分类流水线（8 步）

```
输入: command, cwd, allowedRoots
  │
  ├─ Step 1: Shell 写入检测（重定向/tee/heredoc）
  │   匹配 SHELL_WRITE_REGEX → shell-write / high / 写入授权+审批
  │   路径越界/敏感目录 → blocked-outside / blocked-sensitive
  │
  ├─ Step 2: Shell 元语法检测（复合命令）
  │   匹配 SHELL_META_UNSAFE → compound-shell / high / 写入授权+审批
  │   含管道到解释器 (|bash, |sh, |python, |node...) 
  │   含命令替换 ($(), `) / 嵌入换行 / xargs / 后台(&)
  │   路径越界/敏感目录 → blocked
  │
  ├─ Step 3: 只读命令白名单
  │   匹配 READONLY_COMMAND_PATTERNS → readonly / none / 放行
  │
  ├─ Step 4: find 命令特殊处理
  │   含 -delete/-exec/-ok → find-destructive / destructive / 审批
  │   无破坏性标志 → find-safe / none / 放行
  │
  ├─ Step 5: 路径提取
  │   extractPaths() → affectedPaths[]
  │
  ├─ Step 6: 路径越界检查（对所有命令）
  │   敏感目录 → blocked-sensitive / destructive
  │   不在授权根内 → blocked-outside / destructive
  │
  ├─ Step 7: 已知写命令匹配
  │   WRITE_COMMAND_PATTERNS → category + risk + 写入授权
  │   mkdir=low, cp=medium, mv=high, rm/sed-in-place/script-write=high/destructive
  │
  └─ Step 8: 未知命令
      → unknown / unknown / 写入授权+审批（保守处理）
```

#### 5.1.2 关键正则表达式

```js
// Shell 元语法（危险控制流）
SHELL_META_UNSAFE = /(?:&&|\|\||;|\n|\r|\$\(|`|<\(|>\(|\s+&\s+|\|\s*(?:bash|sh|zsh|fish|cmd|powershell|pwsh|python|python3|node|ruby|perl)\b|\|\s*xargs\b)/i

// Shell 写入（重定向/tee/heredoc）
SHELL_WRITE_REGEX = /(?:^|\s)(?:>|>>|2>|1>|&>|tee\b|cat\s+<<[A-Za-z]|<<\s*['"]?[A-Z])/i
```

#### 5.1.3 只读命令白名单

| 命令类别 | 白名单规则 |
| --- | --- |
| 通用只读 | `pwd`, `ls`, `cat`, `head`, `tail`, `wc`, `sort`, `diff`, `echo`, `env`, `whoami`, `date` 等 |
| git 只读 | `git status/log/diff/show/describe/shortlog`；`git branch --list/-a/-v`；`git remote -v`；`git config --get/--list`；`git stash list`；`git tag --list/-l` |
| npm 只读 | `npm test/ls/list/audit/view/search`；`npm run test/lint/check/typecheck` |
| find | 无 `-delete/-exec/-ok` 标志 |
| grep/rg | 无 `--delete/--exec` 标志 |
| node | 仅 `--check/--test` |
| npx | 仅 `--help/--version` |

#### 5.1.4 决策矩阵

| 分类 | risk | requiresWriteAuth | requiresApproval | deny in require-approval | auto-allow in agent-approved |
| --- | --- | --- | --- | --- | --- |
| readonly | none | ✗ | ✗ | ✗ | ✓ |
| mkdir | low | ✓ | ✗ | 审批 | ✓ |
| cp | medium | ✓ | ✓ | 审批 | 审批 |
| mv | high | ✓ | ✓ | 审批 | 审批 |
| rm | destructive | ✓ | ✓ | 审批 | 审批 |
| shell-write | high | ✓ | ✓ | 审批 | 审批 |
| compound-shell | high | ✓ | ✓ | 审批 | 审批 |
| find-destructive | destructive | ✓ | ✓ | 审批 | 审批 |
| find-safe | none | ✗ | ✗ | ✗ | ✓ |
| blocked-* | destructive | ✓ | ✓ | 拒绝 | 拒绝 |
| unknown | unknown | ✓ | ✓ | 审批 | 审批 |

### 5.2 shellApprovalService.js — 审批服务

**职责**：管理审批队列、超时计时器、备份机制、审计日志。

#### 5.2.1 核心数据结构

```js
// 会话状态
sessionState = {
  approvalMode: 'require-approval' | 'agent-approved' | 'full-access',
  sessionToken: string,         // 随机 hex，用于 DevSpace preflight 认证
  sessionStartTime: number|null,
}

// 待审批请求
pendingApprovals = Map<approvalId, {
  id: string,                   // crypto.randomUUID()
  command: string,
  cwd: string,
  risk: string,
  category: string,
  affectedPaths: Array<{path, exists, isDirectory}>,
  createdAt: number,
  timeoutMs: number,            // 默认 120000
  status: 'pending' | 'approved' | 'rejected' | 'timeout',
  _timeout: setTimeout handle,
  _resolve: Promise resolve fn, // waitForApproval 的 resolve
}>
```

#### 5.2.2 核心接口

| 函数 | 说明 |
| --- | --- |
| `createPreflight(command, classification, options)` | 创建待审批请求，启动超时计时器，发射 `new-approval` 事件 |
| `waitForApproval(approvalId)` | 返回 Promise，挂起直到审批/拒绝/超时 |
| `approveApproval(approvalId, actor)` | 批准请求（rm/mv 先备份，失败则改为拒绝） |
| `rejectApproval(approvalId, reason, actor)` | 拒绝请求 |
| `setApprovalMode(mode)` | 切换审批模式；进入 require-approval 时自动拒绝所有待审批 |
| `getState()` / `getPublicState()` | 获取状态（后者不暴露 token） |
| `validateToken(token)` | 校验 DevSpace preflight 的 session token |

#### 5.2.3 备份机制

审批通过且命令类别为 `rm` 或 `mv` 时，在 resolve 前执行备份：

```
~/.devspace-console/shell-backups/<approvalId>/
  ├── <original-filename-1>
  └── <original-filename-2>
```

- 仅备份 `affectedPaths` 中 `exists=true` 的路径
- 备份失败 → 改为拒绝（安全优先）
- 目录使用 `fs.cpSync({recursive: true})`

#### 5.2.4 审计日志

```
~/.devspace-console/shell-audit.jsonl
```

每行一条 JSON，字段：
```json
{
  "type": "auto-allow|auto-deny|approval-created|approved|rejected|timeout",
  "command": "string (截断到500字符)",
  "cwd": "string",
  "risk": "string",
  "category": "string",
  "decision": "allow|deny|pending",
  "reason": "string|null",
  "approvalId": "string|null",
  "blocked": "boolean|undefined",
  "timestamp": "ISO 8601"
}
```

**安全约束**：不记录命令输出、不记录凭据、命令截断到 500 字符。

### 5.3 DevSpace Preflight 补丁

**文件**：`patches/@waishnav+devspace+1.0.2.patch`

**注入位置**：`node_modules/@waishnav/devspace/dist/pi-tools.js` → `runShellTool()` 函数开头

**补丁逻辑**：

```js
// 在 runShellTool() 函数体开头注入
const { DEVSPACE_CONSOLE_POLICY_URL, DEVSPACE_CONSOLE_POLICY_TOKEN } = process.env;
if (DEVSPACE_CONSOLE_POLICY_URL && DEVSPACE_CONSOLE_POLICY_TOKEN) {
  try {
    const response = await fetch(DEVSPACE_CONSOLE_POLICY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, command, cwd, root, timeout }),
    });
    // fail-closed: 只有 HTTP 200 + ok:true + decision:'allow' 才放行
    if (!response.ok) throw new Error(`Preflight HTTP ${response.status}`);
    const result = await response.json();
    if (!result || result.ok !== true || result.decision !== 'allow') {
      throw new Error(`Shell command blocked by policy: ${result?.reason || 'No allow decision'}`);
    }
  } catch (err) {
    if (err.message?.includes('blocked by policy')) throw err;
    // 网络/超时/解析错误 → 保守拒绝
    throw new Error(`Preflight check error, shell blocked for safety: ${err.message}`);
  }
}
// 如果未配置策略环境变量，或审批通过，正常执行命令
```

**同时修改 server.js**：放宽 shell 工具描述，允许目录级操作（mkdir/mv/rename/rmdir）但禁止 shell 写入文件内容。

---

## 6. 前端设计

### 6.1 审批弹窗页面

**文件**：`web/approval-popup.html`

**窗口规格**：
- 尺寸：460×520，可缩放
- 特性：`scrollbars=yes, resizable=yes`
- 窗口名：`devspace-approval-popup`（同名单窗口，不重复打开）

**页面结构**：

```
┌─────────────────────────────────────┐
│ ⚡ Shell 审批            🟢 已连接    │ ← popup-header
├─────────────────────────────────────┤
│ ┌─────────────────────────────────┐ │
│ │ destructive  rm     ← 风险/类别  │ │ ← approval-header
│ │                                 │ │
│ │ rm -rf old-build               │ │ ← command code
│ │ 📂 E:\AI\PPT\chatgptweb        │ │ ← cwd
│ │ E:\AI\PPT\chatgptweb\old-build  │ │ ← affectedPaths
│ │   (存在)                        │ │
│ │ ⏱ 剩余 87 秒                   │ │ ← countdown
│ │                                 │ │
│ │ [✅ 允许]    [❌ 拒绝]           │ │ ← actions
│ └─────────────────────────────────┘ │
│                                     │
│ 最近记录                             │ ← history
│ ✅ npm run build                    │
│ ❌ rm -rf temp                      │
│ ⏱️ mkdir -p lib                     │
└─────────────────────────────────────┘
```

### 6.2 弹窗 JS 模块

**文件**：`web/js/approval-popup.js`

**模块职责**：

| 组件 | 说明 |
| --- | --- |
| SSE 连接管理 | 独立连接 `/api/events`，监听 `shell-approval` 和 `shell-policy-state` 事件 |
| 审批卡片渲染 | 新审批到达时动态创建卡片，含风险徽章、命令代码、工作目录、路径标签、倒计时 |
| 倒计时计时器 | 每秒更新，≤15秒切换为红色闪烁 `urgent` 类名 |
| 审批操作 | 允许/拒绝按钮 → `POST /api/shell-policy/approvals/:id` |
| 浏览器通知 | 新审批时推送 `Notification`（需用户授权），点击通知聚焦弹窗 |
| 声音提示 | 新审批 → 880Hz 提示音；审批通过 → 660Hz；拒绝 → 330Hz |
| 历史记录 | 最近 10 条审批结果，按时间倒序，含图标和截断命令 |
| 连接状态 | 显示 SSE 连接状态指示灯（绿/红） |

**声音实现**：

```js
// 使用 Web Audio API，无需外部音频文件
const ctx = new AudioContext();
const osc = ctx.createOscillator();
const gain = ctx.createGain();
osc.connect(gain);
gain.connect(ctx.destination);
osc.frequency.value = 880;  // 新审批: 880Hz, 允许: 660Hz, 拒绝: 330Hz
osc.type = 'sine';
gain.gain.value = 0.15;
osc.start();
gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
osc.stop(ctx.currentTime + 0.3);
```

### 6.3 主控制台集成

**修改文件**：`web/index.html`、`web/js/app.js`

**新增元素**：

在 Shell 审批模式卡片的待审批区域下方新增：
```html
<div style="margin-top:10px;display:flex;gap:8px;align-items:center;">
  <button class="btn btn-sm btn-popup-launch" onclick="window.openApprovalPopup()">
    🔔 打开审批弹窗
  </button>
  <span class="hint">弹窗会浮在 ChatGPT 上方，无需切换标签</span>
</div>
```

**新增 JS 逻辑**（`app.js`）：

| 函数 | 说明 |
| --- | --- |
| `window.openApprovalPopup()` | 打开/聚焦弹窗窗口。若已打开则聚焦，否则 `window.open()` |
| `updatePopupButton()` | 根据弹窗是否打开更新按钮文案 |
| `requestPopupNotification()` | 请求浏览器通知权限 |
| `notifyApprovalIfNeeded(data)` | 弹窗未打开时，推送浏览器通知；点击通知打开弹窗 |

**弹窗窗口管理**：

```js
let approvalPopup = null;

window.openApprovalPopup = function () {
  if (approvalPopup && !approvalPopup.closed) {
    approvalPopup.focus();  // 已打开则聚焦
    return;
  }
  approvalPopup = window.open('/approval-popup.html', 'devspace-approval-popup', 'width=460,height=520,...');
};

// 每秒检测弹窗是否关闭，更新按钮状态
setInterval(() => {
  if (approvalPopup && approvalPopup.closed) {
    approvalPopup = null;
    updatePopupButton();
  }
}, 1000);
```

### 6.4 样式规格

| 组件 | 样式 |
| --- | --- |
| 弹窗按钮 | `btn-popup-launch`：白底蓝边，hover 时浅蓝背景 |
| 审批卡片 | 白底圆角 8px，阴影，入场动画 0.25s `card-appear` |
| 风险徽章 | `risk-low` 绿底、`risk-medium` 橙底、`risk-high` 粉底、`risk-destructive` 红底 |
| 倒计时 | 正常=橙色；≤15秒=红色+闪烁 `blink 0.8s` |
| 历史记录 | 左边框 3px 颜色编码：允许=绿、拒绝=红、超时=灰 |
| 空状态 | 盾牌图标 🛡️ + 提示文案 |

---

## 7. 安全设计

### 7.1 攻击面与防护

| 攻击面 | 风险 | 防护措施 |
| --- | --- | --- |
| DevSpace preflight 网络错误 | 攻击者阻断控制台网络使命令绕过审批 | fail-closed：HTTP 错误/JSON 异常/超时一律拒绝 |
| preflight 响应伪造 | 中间人返回 `{ok:true, decision:'allow'}` | 仅 127.0.0.1 通信 + session token 认证 |
| token 泄露 | 持有 token 可伪造 preflight 请求 | token 不写入日志，仅 `getPublicState()` 不返回 token |
| 只读白名单绕过 | `cat script.sh \| bash` 匹配 cat 前缀被归类只读 | SHELL_META_UNSAFE 优先于只读匹配；管道到解释器=高风险 |
| 嵌入换行绕过 | `ls\nrm -rf /` 匹配 ls 前缀被归类只读 | `\n` 和 `\r` 匹配 SHELL_META_UNSAFE |
| heredoc 误分类 | `cat <<EOF > file` 含 `\n` 被归为 compound-shell 而非 shell-write | Step 1 (shell-write) 优先于 Step 2 (SHELL_META_UNSAFE) |
| npm run 滥用 | `npm run clean` 删除文件 | 仅 `npm run test/lint/check/typecheck` 为只读 |
| git 写操作 | `git branch -D` / `git config user.name` / `git tag -d` | 每个子命令仅放行显式只读标志组合 |
| 路径穿越 | `rm -rf C:\Windows\System32` | SENSITIVE_DIR_PATTERNS + 授权根目录边界检查 |
| 审批超时静默 | 命令等待审批但超时后自动放行 | 超时=拒绝（保守策略） |

### 7.2 认证模型

```
DevSpace (patched)                    Express 后端
     │                                    │
     │  POST /api/shell-policy/preflight  │
     │  Body: { token, command, ... }     │
     │ ─────────────────────────────────▶ │
     │                                    │ validateToken(token)
     │                                    │ === sessionState.sessionToken
     │                                    │
     │              403 if invalid ◀──────│
     │              200 + decision ◀──────│
```

- Token 在控制台启动时生成（`crypto.randomBytes(32).toString('hex')`）
- Token 不持久化，控制台重启后自动更换
- 审批弹窗/主控制台通过 SSE 获取公共状态（不含 token）
- DevSpace 通过环境变量 `DEVSPACE_CONSOLE_POLICY_TOKEN` 获取 token

### 7.3 路径安全

```js
// 敏感目录模式（匹配即阻断）
SENSITIVE_DIR_PATTERNS = [
  /[\\/]\.devspace[\\/]auth\.json$/i,
  /[\\/]\.devspace[\\/]config\.json$/i,
  /^C:\\Windows[\\/]/i,
  /^C:\\Program Files[\\/]/i,
  /^C:\\ProgramData[\\/]/i,
  /^C:\\System32[\\/]/i,
  /[\\/]AppData[\\/]Roaming[\\/]\.devspace/i,
]

// 授权根目录边界
isPathInsideAllowedRoots(targetPath, allowedRoots) {
  // 确保以路径分隔符结尾，避免 E:\AI 匹配 E:\AI_OTHER
  const rootWithSep = absRoot.endsWith(path.sep) ? absRoot : absRoot + path.sep;
  return absTarget.startsWith(rootWithSep) || absTarget === absRoot;
}
```

---

## 8. 异常处理策略

| 场景 | 处理 |
| --- | --- |
| 审批超时（默认 120s） | 自动拒绝，审计日志记录 `timeout`，通知等待的 preflight |
| rm/mv 备份失败 | 改为拒绝（`finalStatus = 'rejected'`），日志记录原因 |
| preflight 请求超过 50 条 | 清理超时请求后仍超限则拒绝新请求 |
| 审批请求不存在/已处理 | `resolveApproval()` 返回 `{ok: false, error: '...'} ` |
| 重复审批同一请求 | 第二次返回 `{ok: false, error: '审批请求已处理（...）'}` |
| 弹窗 SSE 断线 | 显示红色断线指示灯，浏览器自动重连 EventSource |
| 弹窗被用户关闭 | 主控制台仍可审批；下次点击按钮重新打开 |
| 浏览器通知权限未授予 | 弹窗仍正常工作，仅不推送系统通知 |
| Web Audio API 不可用 | 静默忽略，不弹错误 |
| 审批模式切换为 require-approval | 所有待审批自动拒绝 |
| 审计日志写入失败 | `console.error` 记录，不阻塞审批流程 |

---

## 9. 测试策略

### 9.1 单元测试

| 测试文件 | 测试数量 | 覆盖范围 |
| --- | --- | --- |
| `shellPolicy.test.js` | 39 | 分类流水线、只读白名单、写命令分类、路径越界、shell 元语法绕过、npm/git 模式 |
| `shellApprovalService.test.js` | 8 | 默认模式、模式切换、创建/审批/拒绝 preflight、token 校验、备份失败安全回退 |
| `devspacePatch.test.js` | 4 | 补丁文件存在、preflight 环境变量、runShellTool 修改、fail-closed 逻辑、目录级操作指引 |

### 9.2 关键测试用例

#### Shell 元语法绕过（8 项）

| 命令 | 期望分类 | 期望 risk |
| --- | --- | --- |
| `cat script.sh \| bash` | compound-shell | high |
| `cat script.sh \| sh` | compound-shell | high |
| `echo $(rm -rf old-build)` | compound-shell | high |
| `ls \`rm -rf old-build\`` | compound-shell | high |
| `ls\nrm -rf old-build` | compound-shell | high |
| `grep x file \| xargs rm -f` | compound-shell | high |
| `cat data.json \| python3 process.py` | compound-shell | high |
| `echo hello & rm -rf old-build` | compound-shell | high |

所有绕过测试断言：`category !== 'readonly'`、`requiresWriteAuthorization === true`、在 require-approval 模式下被拒绝。

#### npm 模式（6 项）

| 命令 | 期望 |
| --- | --- |
| `npm run clean` | 非只读，拒绝 |
| `npm run build` | 非只读，拒绝 |
| `npm run lint` | 只读，放行 |
| `npm run typecheck` | 只读，放行 |
| `npm test` | 只读，放行 |
| `npm ls --depth=0` | 只读，放行 |

#### git 模式（11 项）

| 命令 | 期望 |
| --- | --- |
| `git branch -D feature` | 非只读，拒绝 |
| `git config user.name hacked` | 非只读，拒绝 |
| `git remote add origin URL` | 非只读，拒绝 |
| `git tag -d v1.0.0` | 非只读，拒绝 |
| `git remote -v` | 只读，放行 |
| `git remote` | 只读，放行 |
| `git branch --list` | 只读，放行 |
| `git branch -a` | 只读，放行 |
| `git config --list` | 只读，放行 |
| `git stash list` | 只读，放行 |
| `git tag --list` / `git tag -l` | 只读，放行 |

### 9.3 集成测试

| 场景 | 验证方式 |
| --- | --- |
| 打开弹窗 → ChatGPT 触发审批 → 弹窗显示卡片 | 手动：启动控制台，打开弹窗，用 ChatGPT 发送写命令 |
| 弹窗允许 → DevSpace 执行命令 | 观察 ChatGPT 对话中命令是否成功执行 |
| 弹窗拒绝 → DevSpace 不执行 | 观察 ChatGPT 对话中是否出现 `blocked by policy` 错误 |
| 超时自动拒绝 | 等待 120 秒，确认弹窗卡片消失且命令未执行 |
| 浏览器通知 | 弹窗在后台时，确认系统通知弹出 |
| 声音提示 | 新审批到达时确认听到提示音 |
| 关闭弹窗后主控制台仍可审批 | 关闭弹窗，在主控制台审批区域操作 |

---

## 10. 依赖清单

### 生产依赖

| 包 | 用途 | 版本 |
| --- | --- | --- |
| `express` | HTTP 服务 | `^4.21.0` |
| `pidusage` | 跨平台进程资源监控 | `^3.0.2` |
| `open` | 自动打开浏览器（优先 Edge） | `^10.1.0` |
| `patch-package` | DevSpace preflight 补丁注入 | `^8.0.0` |
| `@waishnav/devspace` | DevSpace MCP Server（被补丁修改） | `1.0.2` |

### 无新增依赖

审批弹窗的所有功能使用浏览器原生 API：

| API | 用途 |
| --- | --- |
| `EventSource` (SSE) | 实时接收审批事件 |
| `Notification` | 系统级通知推送 |
| `AudioContext` / `OscillatorNode` | 声音提示 |
| `window.open()` | 打开弹窗窗口 |
| `fetch` | REST API 调用（已有 api.js 封装） |

---

## 11. 配置项

| 环境变量 | 说明 | 默认值 |
| --- | --- | --- |
| `DEVSPACE_CONSOLE_POLICY_URL` | preflight 策略检查地址 | `http://127.0.0.1:3456/api/shell-policy/preflight` |
| `DEVSPACE_CONSOLE_POLICY_TOKEN` | preflight 认证 token | 控制台启动时自动生成并写入 DevSpace 环境变量 |
| `CONTROL_PORT` | 控制台监听端口 | `3456` |

| 运行时配置 | 说明 | 默认值 |
| --- | --- | --- |
| 审批超时 | `approvalTimeoutMs` | 120000ms (2分钟)，范围 [10000, 300000] |
| 最大待审批数 | `MAX_PENDING_APPROVALS` | 50 |
| 审计日志路径 | `AUDIT_LOG_PATH` | `~/.devspace-console/shell-audit.jsonl` |
| 备份目录 | `BACKUP_DIR` | `~/.devspace-console/shell-backups/` |
