@echo off
setlocal
title IM Hub 一键启动

set "SCRIPT=%~dp0scripts\start-dev.ps1"
if not exist "%SCRIPT%" (
  echo [ERROR] 找不到启动脚本: %SCRIPT%
  pause
  exit /b 1
)

rem 默认以本文件所在目录为项目根；中间件目录由脚本自动探测（tools\ 或 D:\im+hub\tools）
where pwsh.exe >nul 2>nul
if %errorlevel%==0 (
  pwsh.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" -ProjectRoot "%~dp0." %*
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" -ProjectRoot "%~dp0." %*
)

echo.
pause