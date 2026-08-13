@echo off
chcp 65001 >nul 2>&1
title DevSpace 控制台

echo.
echo  ╔══════════════════════════════════════╗
echo  ║       DevSpace 控制台 v0.1.0        ║
echo  ║   一键将 ChatGPT 接入你的电脑       ║
echo  ╚══════════════════════════════════════╝
echo.

:: 检查 Node.js
where node >nul 2>&1
if errorlevel 1 (
    echo  [错误] 未检测到 Node.js，请先安装: https://nodejs.org/
    echo.
    pause
    exit /b 1
)

:: 补充 Git Bash 常见路径，避免双击启动时 PATH 未生效
if exist "C:\Program Files\Git\usr\bin\bash.exe" set "PATH=C:\Program Files\Git\usr\bin;%PATH%"
if exist "C:\Program Files\Git\bin\bash.exe" set "PATH=C:\Program Files\Git\bin;%PATH%"
if exist "C:\Program Files (x86)\Git\usr\bin\bash.exe" set "PATH=C:\Program Files (x86)\Git\usr\bin;%PATH%"
if exist "C:\Program Files (x86)\Git\bin\bash.exe" set "PATH=C:\Program Files (x86)\Git\bin;%PATH%"

:: 检查依赖
if not exist "%~dp0node_modules" (
    echo  [信息] 首次运行，正在安装依赖...
    call npm install
    if errorlevel 1 (
        echo  [错误] 依赖安装失败，请检查网络连接
        pause
        exit /b 1
    )
    echo.
)

:: 尝试添加 Defender 排除项（需管理员权限，无权限时静默跳过）
set "_DS_SQLITE=%~dp0node_modules\better-sqlite3\build\Release\better_sqlite3.node"
if exist "%_DS_SQLITE%" powershell -NoProfile -ExecutionPolicy Bypass -Command "try{Add-MpPreference -ExclusionPath '%_DS_SQLITE%' -ErrorAction Stop;Write-Host ' [信息] 已添加 Windows Defender 排除项（防止 DevSpace 启动延迟）'}catch{Write-Host ' [提示] 如遇 DevSpace 启动超时，建议以管理员身份运行此脚本'}" 2>nul

echo  [启动] 控制台服务启动中...
echo  [提示] 浏览器将自动打开，关闭此窗口将停止服务
echo  [提示] 如需后台运行，请最小化此窗口
echo.

node "%~dp0server\index.js"

echo.
echo  [信息] 控制台服务已停止
pause
