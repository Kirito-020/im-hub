@echo off
setlocal
title IM Hub 一键启动（MySQL / Redis / Kafka / 前端）

rem 前端工程与中间件都在 D:\im+hub，这里做快捷入口
set "SCRIPT=D:\im+hub\scripts\start-dev.ps1"
if not exist "%SCRIPT%" (
  echo [ERROR] 找不到启动脚本: %SCRIPT%
  pause
  exit /b 1
)

where pwsh.exe >nul 2>nul
if %errorlevel%==0 (
  pwsh.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" -ProjectRoot "D:\im+hub" %*
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" -ProjectRoot "D:\im+hub" %*
)

echo.
pause