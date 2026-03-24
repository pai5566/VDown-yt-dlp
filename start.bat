@echo off
chcp 65001 >nul
title 视频下载器 VDown
echo.
echo  ╔══════════════════════════════════════╗
echo  ║       VDown 视频下载器  v1.0         ║
echo  ╚══════════════════════════════════════╝
echo.
echo  [1/2] 检查并安装依赖...
pip install -q -r requirements.txt
if %errorlevel% neq 0 (
    echo  [错误] pip 安装失败，请确保 Python 已安装。
    pause
    exit /b
)
echo  [2/2] 启动服务器...
echo.
python app.py
pause
