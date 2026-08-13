@echo off
chcp 65001 > nul
echo.
echo ============================================
echo   DevSpace 审批助手 - 浏览器扩展安装
echo ============================================
echo.
echo 本扩展可以在任意网页的右下角显示审批窗口
echo 无论在 ChatGPT、工作台还是其他网站都能看到
echo.
echo ============================================
echo   安装步骤
echo ============================================
echo.
echo 1. 打开 Chrome 或 Edge 浏览器
echo 2. 访问 chrome://extensions/ 或 edge://extensions/
echo 3. 开启右上角的"开发者模式"
echo 4. 点击"加载已解压的扩展程序"
echo 5. 选择目录: %~dp0
echo 6. 安装完成！
echo.
echo ============================================
echo   使用说明
echo ============================================
echo.
echo - 有审批请求时会自动在右下角弹出
echo - 审批完成后会自动关闭
echo - 在任何网页都能看到审批窗口
echo - 不需要手动打开审批面板
echo.
echo 按任意键打开扩展目录...
pause > nul

explorer "%~dp0"

echo.
echo 目录已打开，请按照上述步骤安装扩展
echo.
pause
