#Requires -Version 5.1
<#
.SYNOPSIS
    停止 IM Hub 本地开发进程（前端 / 后端 / Kafka / Redis）。
.DESCRIPTION
    MySQL 是 Windows 服务，这里不动它；需要停用请用 Restart-Service / Stop-Service。
.EXAMPLE
    .\stop-dev.ps1
#>
[CmdletBinding()]
param(
    [int]$WebPort = 5173,
    [switch]$StopMysqlService,
    [string]$MysqlService = 'MySQL'
)

$ErrorActionPreference = 'Continue'

function Write-Section([string]$Text) { Write-Host ''; Write-Host "==> $Text" -ForegroundColor Cyan }
function Write-Done([string]$Text)    { Write-Host "    [--]  $Text" -ForegroundColor Yellow }
function Write-Keep([string]$Text)    { Write-Host "    [OK]  $Text" -ForegroundColor DarkGray }

function Stop-ByPort {
    param([int]$Port, [string]$Label)
    $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if (-not $conns) {
        Write-Keep "$Label 未在运行（$Port）"
        return
    }
    $pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($processId in $pids) {
        $proc = Get-Process -Id $processId -ErrorAction SilentlyContinue
        if ($proc) {
            # 连带子进程（vite / npm / java 启动的 worker）
            $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$processId" -ErrorAction SilentlyContinue
            foreach ($child in $children) {
                Stop-Process -Id $child.ProcessId -Force -ErrorAction SilentlyContinue
            }
            Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
            Write-Done "$Label 已停止（$Port，pid $processId / $($proc.ProcessName)）"
        }
    }
}

Write-Host ''
Write-Host '================================' -ForegroundColor DarkCyan
Write-Host '   IM Hub  停止本地开发进程' -ForegroundColor White
Write-Host '================================' -ForegroundColor DarkCyan

Write-Section '前端 / 后端'
Stop-ByPort -Port $WebPort -Label '前端'
Stop-ByPort -Port 8081 -Label '后端 :8081'
Stop-ByPort -Port 8082 -Label '后端 :8082'

Write-Section 'Kafka'
Stop-ByPort -Port 9092 -Label 'Kafka broker'
Get-CimInstance Win32_Process -Filter "Name='java.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*kafka.Kafka*' } |
    ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        Write-Done "Kafka 残留进程已清理（pid $($_.ProcessId)）"
    }

Write-Section 'Redis'
Stop-ByPort -Port 6379 -Label 'Redis'
Get-Process redis-server -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
    Write-Done "Redis 残留进程已清理（pid $($_.Id)）"
}

Write-Section 'MySQL'
if ($StopMysqlService) {
    $svc = Get-Service -Name $MysqlService -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -eq 'Running') {
        try {
            Stop-Service -Name $svc.Name -Force -ErrorAction Stop
            Write-Done "MySQL 服务已停止（$($svc.Name)）"
        } catch {
            Write-Host "    [XX] 停止 MySQL 服务失败：$($_.Exception.Message)" -ForegroundColor Red
            Write-Host '         停止系统服务需要管理员权限' -ForegroundColor DarkGray
        }
    } else {
        Write-Keep 'MySQL 服务未运行'
    }
} else {
    Write-Keep 'MySQL 是 Windows 服务，默认保留（需要停用请加 -StopMysqlService）'
}

Write-Host ''
Write-Host '完成' -ForegroundColor Cyan