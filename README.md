# DevSpace 控制台

> 一键将 ChatGPT 接入本地电脑，远程操控你的项目代码。

## 快速启动

### 方式一：双击启动（推荐）

```
双击 start.bat
```

控制台服务自动启动，浏览器自动打开 `http://127.0.0.1:3456`。

### 方式二：命令行启动

```bash
# 1. 安装依赖（首次运行）
npm install

# 2. 启动
npm start
```

### 方式三：开发模式（热重载）

```bash
npm run dev
```

## 使用流程

1. 打开控制台 → 环境自检自动运行
2. 点击「📂 添加授权项目」选择一个或多个项目目录
3. 点击「🔘 一键启动」→ 等待 7 步进度完成
4. 🟢 已连接 → 复制 MCP 地址 + 密码
5. 粘贴到 ChatGPT 应用配置 → 连接 → 输入密码
6. 开始使用！

> 已授权项目列表中的所有目录都会写入 DevSpace allowedRoots，ChatGPT 可能访问列表里的每个目录。连接中添加或移除目录时，MCP 地址不会变，连接凭据按设计也不会被改写；如果 DevSpace 正在运行，请点击「🔁 应用授权列表」让 DevSpace 重新读取 allowedRoots，页面会自动校验凭据是否变化。

## 环境要求

| 依赖 | 最低版本 | 安装地址 |
|------|---------|---------|
| Node.js | ≥ 20.12 | https://nodejs.org/ |
| Git (含 bash.exe) | 任意 | https://git-scm.com/ |
| cloudflared | 任意 | https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ |

> 控制台自带环境自检，缺失项会自动提示安装指引。

## 项目结构

```
chatgptweb/
├── server/                     # Node.js 后端
│   ├── index.js                # 入口：启动 Express + 打开浏览器
│   ├── api/router.js           # 路由：REST 端点 + SSE 事件流
│   ├── services/               # 业务编排层
│   │   ├── launchService.js    # 一键启停（7 步编排 + 失败回滚）
│   │   ├── statusService.js   # 状态机管理
│   │   └── envCheckService.js  # 环境自检
│   └── modules/                # 功能模块层
│       ├── processManager.js   # 子进程启停/守护/PID 追踪
│       ├── tunnelParser.js     # cloudflared URL 自动抓取
│       ├── configManager.js    # config.json 备份/读写/回滚
│       ├── authManager.js      # 密码读取/脱敏/MCP 地址拼接
│       ├── projectInspector.js # 目录体检/项目特征识别
│       ├── healthChecker.js    # 端口/MCP 健康探活
│       └── resourceMonitor.js  # CPU/内存资源监控
├── web/                        # 前端（零构建、零框架）
│   ├── index.html              # 控制台主页面
│   ├── css/style.css           # 全局样式
│   └── js/
│       ├── api.js              # REST/SSE 通信封装
│       └── app.js              # 应用入口 + UI 状态管理
├── package.json
├── start.bat                   # Windows 一键启动脚本
└── README.md
```

## 技术栈

- **后端**：Node.js + Express（单体分层架构）
- **前端**：原生 HTML + CSS + Vanilla JS（ES Modules）
- **进程管理**：child_process.spawn + 流式 stdout
- **实时通信**：REST + SSE（Server-Sent Events）
- **资源监控**：pidusage

## 常见问题

**Q: 端口 3456 被占用怎么办？**
A: 控制台启动时会自动检测并清理旧进程，无需手动处理。

**Q: 端口 7676 被占用怎么办？**
A: 环境自检会提示端口被占用，并显示占用进程信息，需确认后处理。

**Q: 关闭浏览器页面后服务还在吗？**
A: 是的，控制台作为本地服务持续运行。需通过页面上的「⏹ 停止」按钮停止服务。

**Q: 隧道地址变了怎么办？**
A: 控制台自动检测地址变化并更新本地配置，页面会提示你复制新地址去 ChatGPT 更新。

## 许可证

Private
