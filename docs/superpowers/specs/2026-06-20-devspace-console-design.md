# DevSpace 控制台 · 软件设计文档（SDD）

| 项目 | 内容 |
| --- | --- |
| 产品名称 | DevSpace 控制台 |
| 文档版本 | v1.1 |
| 架构方案 | 单体分层架构 |
| 前端技术 | 原生 HTML + Vanilla JS（ES Modules） |
| 后端技术 | Express |
| 进程管理 | child_process.spawn + 流式 stdout |
| 前后端通信 | REST + SSE |
| 目标平台 | Windows |
| 控制端口 | 3456（避免与 devspace 7676 冲突） |
| MVP 范围 | P0（F1–F7）+ Shell 审批策略 + 审批弹窗 |

> **v1.1 更新**：新增 Shell 审批策略（shellPolicy / shellApprovalService）和审批弹窗（approval-popup）模块。详细设计见 [Shell 审批弹窗 SDD](./2026-06-22-shell-approval-popup-design.md)。

---

## 1. 系统架构

### 1.1 架构总览

采用单体分层架构，单 Node.js 进程运行全部逻辑，内部分三层：

```
┌─────────────────────────────────────────────────────────┐
│                    Web UI（浏览器）                       │
│          原生 HTML + CSS + Vanilla JS (ESM)             │
│        通过 REST API + SSE 与后端通信                     │
└────────────────────┬────────────────────────────────────┘
                     │ HTTP / SSE
┌────────────────────▼────────────────────────────────────┐
│                  路由层（Express）                        │
│   api/router.js ─── 定义所有 REST 端点与 SSE 端点         │
└────────────────────┬────────────────────────────────────┘
                     │ 函数调用
┌────────────────────▼────────────────────────────────────┐
│                  服务层（Service）                        │
│   控制台核心业务逻辑，协调底层模块                          │
│   ├── launchService   一键启停编排                        │
│   ├── statusService   状态总览管理                        │
│   └── envCheckService 环境自检                            │
└────────────────────┬────────────────────────────────────┘
                     │ 函数调用
┌────────────────────▼────────────────────────────────────┐
│                  模块层（Modules）                        │
│   独立可测试的功能模块                                     │
│   ├── processManager  子进程启停/守护/输出捕获             │
│   ├── tunnelParser    cloudflared 输出→URL 提取           │
│   ├── configManager   config.json 备份/读写/回滚          │
│   ├── authManager     auth.json 读取/脱敏展示             │
│   ├── projectInspector 目录特征扫描与体检                  │
│   ├── healthChecker   进程/端口/MCP 连通性检查            │
│   ├── resourceMonitor CPU/内存占用采集                    │
│   ├── shellPolicy     ★ Shell 命令分类/风险评估/决策       │
│   └── shellApprovalService ★ Shell 审批队列/超时/备份/审计 │
└─────────────────────────────────────────────────────────┘
```

### 1.2 进程模型

```
DevSpace 控制台（Node.js 主进程）
  ├── Express HTTP Server (127.0.0.1:<control-port>)
  ├── cloudflared 子进程（spawn 管理）
  └── devspace serve 子进程（spawn 管理）
```

- 主进程管理所有子进程的生命周期
- 子进程 stdout/stderr 流式实时捕获
- 子进程 PID 记录，确保只停止本工具启动的进程
- 子进程崩溃自动重启一次，连续失败则置异常

### 1.3 数据流

#### 启动流程
```
用户点击「一键启动」
  → REST POST /api/launch
  → launchService.startup()
    → 1. envCheckService.check()         → 环境自检
    → 2. projectInspector.inspect(dir)   → 目录体检
    → 3. processManager.spawn('cloudflared')
    → 4. tunnelParser.watch(stdout)       → 正则抓取 URL
    → 5. configManager.backup() + configManager.write({publicBaseUrl, allowedRoots})
    → 6. processManager.spawn('devspace')
    → 7. healthChecker.check()           → 健康检查
  → SSE 推送进度更新到前端
```

#### 地址变更流程
```
cloudflared 输出新 URL
  → tunnelParser 回调触发
  → configManager.backup() + configManager.write({publicBaseUrl: newUrl})
  → processManager.restart('devspace')
  → statusService 更新状态 → SSE 推送「需更新 ChatGPT 地址」
```

---

## 2. 目录结构

```
chatgptweb/
├── server/                    # Node.js 后端
│   ├── index.js               # 入口：启动 Express
│   ├── api/
│   │   └── router.js          # 路由层：所有 REST + SSE 端点
│   ├── services/
│   │   ├── launchService.js   # 一键启停编排
│   │   ├── statusService.js   # 状态总览管理
│   │   ├── envCheckService.js # 环境自检
│   │   └── shellApprovalService.js # ★ Shell 审批服务
│   └── modules/
│       ├── processManager.js  # 子进程启停/守护/输出捕获
│       ├── tunnelParser.js    # cloudflared 输出→URL 提取
│       ├── configManager.js   # config.json 备份/读写/回滚
│       ├── authManager.js     # auth.json 读取/脱敏
│       ├── projectInspector.js# 目录特征扫描与体检
│       ├── healthChecker.js   # 进程/端口/MCP 连通性
│       ├── resourceMonitor.js # CPU/内存占用采集
│       └── shellPolicy.js     # ★ Shell 命令分类引擎
├── web/                       # 前端静态文件
│   ├── index.html             # 主页面
│   ├── approval-popup.html    # ★ 审批弹窗页面
│   ├── css/
│   │   └── style.css          # 全局样式
│   └── js/
│       ├── app.js             # 应用入口 & 状态管理 & 弹窗管理
│       ├── api.js             # REST/SSE 通信封装
│       └── approval-popup.js  # ★ 审批弹窗逻辑
├── patches/
│   └── @waishnav+devspace+1.0.2.patch  # ★ DevSpace preflight 补丁
├── test/                       # 单元测试
│   ├── shellPolicy.test.js    # ★ Shell 分类测试（39项）
│   ├── shellApprovalService.test.js # ★ 审批服务测试（8项）
│   ├── devspacePatch.test.js  # ★ DevSpace 补丁测试（4项）
│   ├── configManager.test.js  # 配置管理测试
│   ├── processManager.test.js # 进程管理测试
│   └── launchService.test.js  # 启动服务测试
├── package.json
├── start.bat                  # Windows 一键启动脚本
└── docs/
    └── superpowers/
        └── specs/
            ├── 2026-06-20-devspace-console-design.md     # 本文档
            └── 2026-06-22-shell-approval-popup-design.md # ★ Shell 审批弹窗 SDD
```

---

## 3. API 设计

### 3.1 REST 端点

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/status` | 获取当前状态（状态灯 + 各模块信息） |
| POST | `/api/launch` | 一键启动（触发完整链路） |
| POST | `/api/stop` | 停止所有子进程 |
| GET | `/api/env-check` | 环境自检 |
| GET | `/api/project/inspect?dir=...` | 目录体检 |
| GET | `/api/project/roots` | 获取已授权项目列表 |
| POST | `/api/project/roots` | 添加授权项目（body: `{dir}`） |
| POST | `/api/project/apply-roots` | 只重启 DevSpace 以应用 allowedRoots，保留 tunnel/MCP URL，并返回连接凭据是否变化 |
| DELETE | `/api/project/roots` | 移除授权项目（body: `{dir}`） |
| POST | `/api/project/dir` | 兼容旧接口：添加授权项目（body: `{dir}`） |
| GET | `/api/credential/mcp-url` | 获取 MCP 地址 |
| GET | `/api/credential/password` | 获取 Owner 密码 |
| GET | `/api/health` | 健康检查 |
| GET | `/api/resource` | 资源占用 |
| GET | `/api/shell-policy` | 获取当前 shell 审批模式与待审批数 |
| POST | `/api/shell-policy/mode` | 设置审批模式（body: `{mode}`） |
| POST | `/api/shell-policy/session` | 开启/关闭写入授权（body: `{enabled}`） |
| POST | `/api/shell-policy/preflight` | DevSpace preflight：询问命令是否可执行 |
| POST | `/api/shell-policy/approvals/:id` | 允许或拒绝待审批命令（body: `{action, reason}`） |

### 3.2 SSE 端点

| 路径 | 说明 |
| --- | --- |
| `GET /api/events` | SSE 事件流，推送状态变化、启动进度、地址变更等 |

SSE 事件类型：
```
event: status        # 状态灯变化（未启动/启动中/已连接/需更新地址/异常/已停止）
event: progress      # 启动分步进度（step: 1-6, label, done）
event: tunnel-url    # 隧道地址变化
event: health        # 健康检查结果
event: resource      # 资源占用更新
event: shell-approval # ★ Shell 审批事件（new/resolved + approvalId/command/risk...）
event: shell-policy-state # ★ Shell 审批模式状态变化
event: error         # 异常通知（message + suggestion）
```

---

## 4. 核心模块设计

### 4.1 processManager.js

**职责**：管理 cloudflared 和 devspace 子进程的启停、守护和输出捕获。

```
接口：
  spawn(name, command, args, options) → ChildProcess
    启动子进程，记录 PID，绑定 stdout/stderr 流

  stop(name) → Promise<void>
    优雅终止指定子进程（SIGTERM → 3s → SIGKILL）
    只停止本工具启动的进程（通过 PID 校验）

  stopAll() → Promise<void>
    按序停止 cloudflared → devspace

  restart(name) → Promise<void>
    停止后重新启动

  getStatus() → {name: {pid, running, uptime}}
    获取所有子进程状态

  onOutput(name, callback)
    注册 stdout/stderr 数据回调

  guard(name, maxRetries=1)
    子进程崩溃自动重启（最多 maxRetries 次）

状态管理：
  内部维护 processes = Map(name → {process, pid, startTime, retryCount})

PID 追踪：
  启动时将 PID 写入 ~/.devspace/.pids/<name>.pid
  停止时校验当前 PID 是否仍为本工具启动的那个
  启动前检查残留 PID 文件，清理僵尸进程
```

### 4.2 tunnelParser.js

**职责**：监听 cloudflared stdout，提取公网 URL。

```
接口：
  startWatching(childProcess) → void
    绑定 stdout data 事件，实时扫描

  stopWatching() → void
    解绑监听

  getCurrentUrl() → string | null
    返回最近一次抓到的 URL

  onUrlChange(callback) → void
    URL 变化时触发回调（首次抓到也算变化）

正则模式：
  /https:\/\/[a-z0-9-]+\.trycloudflare\.com/

容错：
  启动后 30s 未抓到 URL → 触发 'timeout' 事件
  输出格式变化导致匹配失败 → 触发 'parse-fail' 事件
```

### 4.3 configManager.js

**职责**：管理 `~/.devspace/config.json` 的备份、读写和回滚。

```
接口：
  read() → Object
    读取并解析 config.json

  write(partial) → void
    合并写入，写入前自动备份
    写入后校验 JSON 合法性

  backup() → string
    备份当前 config 到 config.json.bak.<timestamp>
    返回备份路径

  rollback(backupPath?) → void
    从最近备份恢复（或指定备份路径）

  updateAllowedRoots(dirs) → void
    更新 allowedRoots

  updatePublicBaseUrl(url) → void
    更新 publicBaseUrl

安全策略：
  写前备份 → 写入 → 读取校验 → 失败则回滚
  最多保留 5 个备份文件
```

### 4.4 authManager.js

**职责**：读取 `~/.devspace/auth.json` 的 Owner 密码，脱敏展示。

```
接口：
  getPassword() → string | null
    读取 auth.json，返回 Owner 密码明文

  getMaskedPassword() → string
    返回脱敏密码（如 "••••••••"）

  getPasswordLength() → number
    返回密码长度（用于 UI 显示）

安全约束：
  密码不写入任何日志
  密码不上传任何外部服务
  只在 127.0.0.1 本地接口返回
```

### 4.5 projectInspector.js

**职责**：扫描目录特征，体检项目目录合法性。

```
接口：
  inspect(dir) → InspectionResult

InspectionResult:
  {
    dir: string,
    isEmpty: boolean,           // 空目录
    hasInvalidFiles: boolean,    // 仅有 nul 等无效文件
    hasProjectMarkers: boolean,  // 包含 .git/package.json/pyproject.toml/src/
    markers: string[],           // 发现的项目特征
    suggestedDirs: string[],     // 候选子目录建议
    isLikelyProjectRoot: boolean,
    warnings: string[]           // 警告信息列表
  }

体检规则：
  1. 空目录（0个文件）→ 警告："这是空目录"
  2. 仅有 nul/Thumbs.db 等系统文件 → 警告："目录无有效项目文件"
  3. 无 .git/package.json/pyproject.toml/src/ → 警告："可能不是项目根目录"
  4. 子目录中有含项目特征的 → 建议候选目录
  5. 父目录检查避免误选上级目录
```

### 4.6 healthChecker.js

**职责**：周期性检查进程、端口与 MCP 可连接性。

```
接口：
  check() → HealthResult
    立即执行一次检查

  startPolling(intervalMs=20000) → void
    启动周期探活

  stopPolling() → void
    停止探活

  onHealthChange(callback) → void
    健康状态变化回调

HealthResult:
  {
    cloudflared: {running: boolean, pid: number|null},
    devspace: {running: boolean, pid: number|null},
    port7676: boolean,           // 7676 端口是否在监听
    mcpReachable: boolean|null,  // MCP 端点是否可达（null=未测试）
    timestamp: number
  }

探活策略：
  进程：通过 PID 检查进程是否存活
  端口：net.Server.listen 试探或 net.connect 试探
  MCP：HEAD/FETCH 请求 /mcp 端点（不打开根路径）
  频率：默认 20 秒，不做高频刷屏
```

### 4.7 resourceMonitor.js

**职责**：采集本控制台进程的 CPU 和内存占用。

```
接口：
  snapshot() → ResourceInfo
    返回当前资源快照

  startMonitoring(intervalMs=10000) → void
    启动周期采集

  stopMonitoring() → void
    停止采集

  onResourceUpdate(callback) → void
    资源变化回调

ResourceInfo:
  {
    cpuPercent: number,    // CPU 占用百分比
    memoryMB: number,      // 内存占用 MB
    childProcesses: number // 子进程数量
  }

实现：
  使用 process.memoryUsage() 获取主进程内存
  使用 pidusage 库获取跨平台 CPU/内存（含子进程）
  仅在 127.0.0.1 接口返回，不上报
```

---

## 4.8 shellPolicy.js — Shell 命令分类引擎 ★

**职责**：对 shell 命令进行 8 步风险分类，生成审批决策建议。

```
接口：
  classifyShellCommand(command, cwd, allowedRoots) → Classification
    8 步分类流水线：shell写入 → 元语法 → 只读 → find → 路径提取 → 路径越界 → 写命令 → 未知

  buildShellDecision(classification, policyState) → Decision
    根据分类 + 审批模式生成 allow/deny/approval 决策

  extractPaths(command, cwd) → Array<{path, exists, isDirectory}>
    最佳努力提取命令中的文件路径参数

  isPathInsideAllowedRoots(targetPath, allowedRoots) → boolean
    检查路径是否在任一授权根目录内（防路径前缀碰撞）

  isSensitivePath(targetPath) → boolean
    检查路径是否匹配敏感目录模式

审批模式：
  require-approval — 只读自动放行，其他逐次确认
  agent-approved   — 低风险写入自动放行，高风险逐次确认
  full-access      — 授权根内默认放行，敏感/越界仍阻断

详细设计见 [Shell 审批弹窗 SDD §5.1](./2026-06-22-shell-approval-popup-design.md)
```

---

## 4.9 shellApprovalService.js — Shell 审批服务 ★

**职责**：管理审批队列、超时计时器、备份机制、审计日志。

```
接口：
  createPreflight(command, classification, options) → {approvalId, status}
    创建待审批请求，启动超时计时器，发射 new-approval 事件

  waitForApproval(approvalId) → Promise<Decision>
    挂起直到审批/拒绝/超时

  approveApproval(approvalId, actor) → Promise<Result>
    批准请求（rm/mv 先备份，失败则改为拒绝）

  rejectApproval(approvalId, reason, actor) → Promise<Result>
    拒绝请求

  setApprovalMode(mode) → State
    切换审批模式；进入 require-approval 时自动拒绝所有待审批

  getState() / getPublicState() → State
    获取状态（后者不暴露 session token）

  validateToken(token) → boolean
    校验 DevSpace preflight 的 session token

  logPreflightDecision(type, data) → void
    统一审计日志入口

审计日志：
  路径: ~/.devspace-console/shell-audit.jsonl
  格式: 每行一条 JSON（type/command/cwd/risk/decision/timestamp）
  安全: 不记录命令输出和凭据，命令截断到 500 字符

备份机制：
  路径: ~/.devspace-console/shell-backups/<approvalId>/
  触发: rm/mv 审批通过后、resolve preflight 前
  失败策略: 备份失败 → 改为拒绝（安全优先）

详细设计见 [Shell 审批弹窗 SDD §5.2](./2026-06-22-shell-approval-popup-design.md)
```

---

## 5. 服务层设计

### 5.1 launchService.js — 一键启停编排

```
启动编排（startup）：
  Step 1: envCheckService.check()
    → 缺失项 → 抛异常，返回安装指引
  Step 2: projectInspector.inspect(authorizedRoots[])
    → 严重警告 → 暂停，等用户确认
  Step 3: processManager.spawn('cloudflared', ...)
    → 启动 cloudflared tunnel --url http://127.0.0.1:7676
  Step 4: tunnelParser.startWatching(cloudflaredProcess)
    → 等待 URL 抓取（最多 30s 超时）
    → 超时 → 标记为手动输入模式
  Step 5: configManager.backup()
         configManager.write({publicBaseUrl, allowedRoots})
  Step 6: processManager.spawn('devspace', ...)
    → npx -y @waishnav/devspace serve（或全局 devspace serve）
  Step 7: healthChecker.check()
    → 通过 → 状态置「已连接」
    → 失败 → 状态置「异常」+ 原因

  每步 via SSE 推送 progress 事件

停止编排（shutdown）：
  processManager.stopAll()
  → 状态置「已停止」
  → SSE 推送 status 事件

回滚策略：
  任意一步失败 → 停止已启动的子进程
  → configManager.rollback()
  → 状态置「异常」+ 原因 + 修复建议
```

### 5.2 statusService.js — 状态总览

```
状态机（与 PRD 9.2 一致）：
  未启动 → 启动中 → 已连接
  启动中 → 异常
  已连接 → 需更新 ChatGPT 地址（地址变化）
  任意 → 已停止

状态数据：
  {
    state: 'idle'|'starting'|'connected'|'url-update-needed'|'error'|'stopped',
    message: string,          // 状态描述
    error: string|null,       // 异常原因
    suggestion: string|null,  // 修复建议
    mcpUrl: string|null,      // 当前 MCP 地址（含 /mcp）
    tunnelUrl: string|null,   // 当前隧道域名
    authorizedRoots: string[], // 当前已授权项目列表
    projectDir: string|null,  // 兼容字段，指向授权列表第一项
    timestamp: number
  }

状态变化时自动通过 SSE 推送
```

### 5.3 envCheckService.js — 环境自检

```
检测项：
  1. Node.js ≥ 20.12       → node --version
  2. npm                    → npm --version
  3. Git Bash (bash.exe)   → where bash.exe / git --exec-prefix
  4. cloudflared            → cloudflared --version
  5. 7676 端口可用性        → net.connect 试探

结果：
  {
    items: [
      {name, installed, version, downloadUrl, installGuide}
    ],
    allPassed: boolean,
    missingItems: [...]
  }

安装指引：
  Node → https://nodejs.org/
  Git → https://git-scm.com/
  cloudflared → https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
```

---

## 6. 前端设计

### 6.1 UI 组件

- **statusBar** — 顶部状态灯 + 文字描述
- **launchPanel** — 一键启动 / 停止 按钮 + 分步进度
- **authorizedRoots** — 授权项目列表展示 + 添加/移除 + 体检结果
- **credential** — MCP 地址复制 + 密码显示/复制
- **shellPolicy** — ★ Shell 审批模式选择 + 待审批命令列表 + 审批操作
- **approvalPopup** — ★ 审批弹窗（独立窗口，浮在 ChatGPT 上方）
- **envCheck** — 环境自检结果 + 安装指引
- **resourceInfo** — CPU / 内存占用

### 6.2 交互流程

1. 打开页面 → 自动调用 `/api/status` 恢复状态
2. 连接 SSE `/api/events` 接收实时推送
3. 点「一键启动」→ POST `/api/launch` → SSE 推送 progress
4. 启动完成 → 自动显示 MCP 地址 + 密码
5. 地址变化 → SSE 推送 → 状态变为「需更新 ChatGPT 地址」+ 横幅
6. ChatGPT 触发 Shell 写命令 → DevSpace preflight → 创建审批请求 → SSE 广播
7. 审批弹窗接收事件 → 显示审批卡片 + 声音提示 + 浏览器通知
8. 用户在弹窗点击允许/拒绝 → REST API → 审批结果返回 DevSpace
9. 点「停止」→ POST `/api/stop`

### 6.3 样式原则

- 无构建工具，纯 CSS（无预处理器）
- 无 JavaScript 框架依赖
- 无复杂动画（符合低资源约束）
- 无第三方 UI 库（字体图标除外）
- 响应式布局，最小宽度 360px
- 浏览器打开即用，无安装步骤

---

## 7. 安全设计

- 控制服务只监听 `127.0.0.1`，不暴露到公网
- 密码默认隐藏，不写日志，不上传
- 修改配置前自动备份，失败可回滚
- 只授权用户明确选择的目录
- 子进程 PID 追踪，只停止本工具启动的进程
- CORS 不开放，只允许本地同源访问
- ★ Shell 审批 fail-closed：preflight 网络错误/异常响应一律拒绝执行
- ★ Session token 认证：DevSpace preflight 请求必须携带有效 token
- ★ 路径边界检查：防止命令操作授权根目录外的文件
- ★ 敏感目录阻断：C:\Windows、.devspace\auth.json 等路径硬阻止
- ★ 破坏性命令备份：rm/mv 审批通过后先备份再执行，备份失败则拒绝
- ★ 命令分类保守：未知命令一律需审批，不做善意假设

---

## 8. 异常处理策略

| 场景 | 处理 |
| --- | --- |
| Node/npm/Git Bash/cloudflared 缺失 | 红字 + 下载链接 + 安装步骤 |
| devspace 未全局安装 | 自动使用 npx -y @waishnav/devspace |
| 7676 被本工具旧进程占用 | 自动清理旧进程后重启 |
| 7676 被外部进程占用 | 展示进程信息，请求用户确认 |
| 子进程崩溃 | 自动重启 1 次，连续失败置异常 |
| 隧道 URL 抓取超时 | 提供手动输入框 |
| config.json 损坏 | 备份原文件后重建默认配置 |
| config 写入失败 | 回滚到最近备份 |
| auth.json 缺失 | 引导重新生成 |
| 并发点击启动/停止 | 按钮态锁定，防重复 |

---

## 9. 资源约束策略

- 空闲内存目标 ≤ 100MB
- 空闲 CPU ≤ 1%
- 健康检查默认 20s 间隔
- 日志缺省保留最近 500 行
- 无高频 DOM 操作 / 无实时图表
- 浏览器页面关闭不影响后端服务

---

## 10. 依赖清单

### 生产依赖
- `express` — HTTP 服务
- `pidusage` — 跨平台进程资源监控
- `open` — 自动打开浏览器
- `patch-package` — ★ DevSpace preflight 补丁注入
- `@waishnav/devspace` — ★ DevSpace MCP Server（被补丁修改）

### 开发依赖
- `nodemon` — 开发热重载

### 无依赖
- 前端：零构建工具、零框架、零包管理
- 子进程管理：Node.js 内置 `child_process`
- SSE：Express 原生支持
- 配置管理：Node.js 内置 `fs` / `path`

---

## 11. 启动脚本

`start.bat`:
```bat
@echo off
node server/index.js
```

用户双击 `start.bat` → Node.js 控制服务启动 → 自动打开浏览器 → 进入控制台。
