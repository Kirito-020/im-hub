#Requires -Version 5.1
<#
.SYNOPSIS
    IM Hub 一键启动：MySQL + Redis + Kafka + 前端(Vite)

.DESCRIPTION
    幂等启动，已在运行的组件自动跳过。逐项说明：
      MySQL  检测 127.0.0.1:3306；未运行则启动 Windows 服务（需管理员，自动提权）
      Redis  tools/redis74 便携版（或 D:\develop\Redis-x64-*），后台常驻，日志 logs\redis.*.log
      Kafka  tools/kafka_2.13-*，KRaft 单节点 9092，首次自动 kafka-storage format
      前端   im-hub-web，Vite dev server（默认 5173，读取 vite.config.ts）

.PARAMETER ProjectRoot
    项目根（含 tools\ 与 im-hub-web\）。默认取本脚本父目录的上一级。

.PARAMETER WebPort
    前端端口，默认 5173。

.PARAMETER MysqlService
    MySQL 的 Windows 服务名，默认 MySQL；找不到时自动按名字模糊匹配。

.PARAMETER WithServer
    额外拉起后端 Spring Boot（8081）。默认不启动，方便在 IDEA 里调试。

.PARAMETER SkipMysql / SkipRedis / SkipKafka / SkipWeb
    跳过对应组件。

.PARAMETER NoElevate
    禁止自动提权（内部使用，防止递归）。

.EXAMPLE
    .\start-dev.ps1
    .\start-dev.ps1 -WithServer
    .\start-dev.ps1 -SkipKafka -WebPort 5199
#>
[CmdletBinding()]
param(
    [string]$ProjectRoot = '',
    [string]$ServerDir = '',
    [string]$ToolsRoot = '',
    [string]$MysqlService = 'MySQL',
    [int]$WebPort = 5173,
    [int]$TimeoutSec = 90,
    [switch]$WithServer,
    [switch]$SkipMysql,
    [switch]$SkipRedis,
    [switch]$SkipKafka,
    [switch]$SkipWeb,
    [switch]$NoElevate
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

# ============================ 输出 ============================
function Write-Section([string]$Text) { Write-Host ''; Write-Host "==> $Text" -ForegroundColor Cyan }
function Write-Pass([string]$Text)    { Write-Host "    [OK]  $Text" -ForegroundColor Green }
function Write-Skip([string]$Text)    { Write-Host "    [--]  $Text" -ForegroundColor DarkGray }
function Write-Caution([string]$Text) { Write-Host "    [!!]  $Text" -ForegroundColor Yellow }
function Write-Failure([string]$Text) { Write-Host "    [XX]  $Text" -ForegroundColor Red }
function Write-Info([string]$Text)    { Write-Host "    $Text" -ForegroundColor Gray }

# ============================ 工具函数 ============================
function Test-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($id)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-Port {
    param([int]$Port, [int]$TimeoutMs = 400)
    foreach ($addr in @('127.0.0.1', '::1')) {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $iar = $client.BeginConnect($addr, $Port, $null, $null)
            if ($iar.AsyncWaitHandle.WaitOne($TimeoutMs)) {
                $client.EndConnect($iar)
                return $true
            }
        } catch {
        } finally {
            try { $client.Close() } catch {}
        }
    }
    return $false
}

function Wait-PortReady {
    param([int]$Port, [int]$TimeoutSec = 90)
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (Test-Port -Port $Port) { return $true }
        Start-Sleep -Milliseconds 400
    }
    return $false
}

function Find-Executable {
    param([string[]]$Roots, [string]$FileName)
    foreach ($root in $Roots) {
        if ([string]::IsNullOrWhiteSpace($root)) { continue }
        $hit = Get-ChildItem -Path $root -Recurse -Depth 3 -File -Filter $FileName -ErrorAction SilentlyContinue |
               Select-Object -First 1 -ExpandProperty FullName
        if ($hit) { return $hit }
    }
    return $null
}

function Invoke-Elevate {
    $exe = (Get-Process -Id $PID).Path
    $argv = @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', $PSCommandPath,
        '-ProjectRoot', $ProjectRoot,
        '-WebPort', "$WebPort",
        '-MysqlService', $MysqlService,
        '-TimeoutSec', "$TimeoutSec",
        '-NoElevate'
    )
    if ($WithServer) { $argv += '-WithServer' }
    if ($SkipMysql)  { $argv += '-SkipMysql' }
    if ($SkipRedis)  { $argv += '-SkipRedis' }
    if ($SkipKafka)  { $argv += '-SkipKafka' }
    if ($SkipWeb)    { $argv += '-SkipWeb' }
    try {
        Start-Process -FilePath $exe -Verb RunAs -ArgumentList $argv
        Write-Info '已在新窗口中以管理员身份启动，本窗口即将关闭。'
        Start-Sleep -Seconds 1
        return $true
    } catch {
        Write-Failure "提权被取消或失败：$($_.Exception.Message)"
        return $false
    }
}

# ============================ 初始化 ============================
if ([string]::IsNullOrWhiteSpace($ProjectRoot)) {
    $ProjectRoot = Split-Path -Parent $PSScriptRoot
}
if (-not (Test-Path -LiteralPath $ProjectRoot)) {
    Write-Failure "项目根不存在：$ProjectRoot"
    exit 1
}
$ProjectRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path.TrimEnd('\')
if ([string]::IsNullOrWhiteSpace($ServerDir)) { $ServerDir = Join-Path $ProjectRoot 'im-hub-server' }

# 中间件目录：优先项目内的 tools\，其次兼容旧的 D:\im+hub\tools
if ([string]::IsNullOrWhiteSpace($ToolsRoot)) {
    foreach ($candidate in @((Join-Path $ProjectRoot 'tools'), 'D:\im+hub\tools')) {
        if (-not (Test-Path $candidate)) { continue }
        $hasContent = Get-ChildItem -Path $candidate -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($hasContent) { $ToolsRoot = $candidate; break }
    }
    if ([string]::IsNullOrWhiteSpace($ToolsRoot)) { $ToolsRoot = Join-Path $ProjectRoot 'tools' }
}
$LogDir = Join-Path $ProjectRoot 'logs'
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Force -Path $LogDir | Out-Null }

$isAdmin = Test-Admin

Write-Host ''
Write-Host '==============================================' -ForegroundColor DarkCyan
Write-Host '   IM Hub  一键启动  MySQL / Redis / Kafka / Web' -ForegroundColor White
Write-Host '==============================================' -ForegroundColor DarkCyan
Write-Info "项目根    $ProjectRoot"
Write-Info "中间件    $ToolsRoot"
Write-Info "日志目录  $LogDir"
Write-Info "管理员    $(if ($isAdmin) { '是' } else { '否' })"

$state = @{ Mysql = 'skipped'; Redis = 'skipped'; Kafka = 'skipped'; Web = 'skipped'; Server = 'skipped' }
$notes = @{ Mysql = ''; Redis = ''; Kafka = ''; Web = ''; Server = '' }

# ============================ 1. MySQL ============================
Write-Section 'MySQL'
if ($SkipMysql) {
    Write-Skip '按参数跳过'
} elseif (Test-Port 3306) {
    Write-Pass '已在运行（127.0.0.1:3306）'
    $state.Mysql = 'running'
} else {
    $svc = Get-Service -Name $MysqlService -ErrorAction SilentlyContinue
    if (-not $svc) {
        $svc = Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'mysql' } | Select-Object -First 1
    }
    if (-not $svc) {
        Write-Failure "未找到 MySQL 服务（已尝试：$MysqlService）"
        Write-Info '若 MySQL 是免安装版/非服务运行，请手动启动后再执行本脚本。'
        $state.Mysql = 'failed'
        $notes.Mysql = '未安装为服务'
    } elseif ($svc.Status -eq 'Running') {
        if (Wait-PortReady -Port 3306 -TimeoutSec 20) {
            Write-Pass "服务 $($svc.Name) 已就绪"
            $state.Mysql = 'running'
        } else {
            Write-Caution "服务 $($svc.Name) 是 Running 但 3306 未监听，可能在初始化中"
            $state.Mysql = 'failed'
            $notes.Mysql = '端口未就绪'
        }
    } elseif ($svc.StartType -eq 'Disabled') {
        Write-Failure "服务 $($svc.Name) 已被禁用（StartType=Disabled），请先改为手动/自动"
        $state.Mysql = 'failed'
        $notes.Mysql = '服务被禁用'
    } else {
        Write-Info "服务 $($svc.Name) 当前 $($svc.Status)，准备启动"
        if (-not $isAdmin -and -not $NoElevate) {
            Write-Caution '启动 MySQL 服务需要管理员权限，正在提权重启脚本…'
            if (Invoke-Elevate) { exit 0 }
            $state.Mysql = 'failed'
            $notes.Mysql = '提权失败'
        } else {
            try {
                Start-Service -Name $svc.Name -ErrorAction Stop
                Write-Pass "已启动服务 $($svc.Name)"
                $state.Mysql = 'starting'
            } catch {
                Write-Failure "启动失败：$($_.Exception.Message)"
                $state.Mysql = 'failed'
                $notes.Mysql = '启动异常'
            }
        }
    }
}

# ============================ 2. Redis ============================
Write-Section 'Redis'
if ($SkipRedis) {
    Write-Skip '按参数跳过'
} elseif (Test-Port 6379) {
    Write-Pass '已在运行（127.0.0.1:6379）'
    $state.Redis = 'running'
} else {
    $redisExe = Find-Executable -Roots @(
        (Join-Path $ToolsRoot 'redis*'),
        (Join-Path $ProjectRoot 'tools\redis*'),
        'D:\develop\Redis-x64-*',
        'C:\Program Files\Redis*'
    ) -FileName 'redis-server.exe'
    if (-not $redisExe) {
        $cmd = Get-Command redis-server -ErrorAction SilentlyContinue
        if ($cmd) { $redisExe = $cmd.Source }
    }
    if (-not $redisExe) {
        Write-Failure '未找到 redis-server.exe'
        Write-Info '把 Redis 便携版解压到 tools\redis74 后重试'
        $state.Redis = 'failed'
        $notes.Redis = '缺少可执行文件'
    } else {
        $redisDir = Split-Path -Parent $redisExe
        $conf = Join-Path $redisDir 'redis.conf'
        $pidFile = Join-Path $redisDir 'redis_6379.pid'
        if ((Test-Path $pidFile) -and -not (Test-Port 6379)) {
            Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
        }
        $outLog = Join-Path $LogDir 'redis.out.log'
        $errLog = Join-Path $LogDir 'redis.err.log'
        # MSYS2 版 redis-server 不认 Windows 绝对路径（会把 D:\ 拼成相对路径），
        # 必须切到 redis 目录后只传配置文件名。
        $redisArgs = if (Test-Path $conf) { 'redis.conf' } else { '--port 6379 --bind 127.0.0.1' }
        $cmdLine = 'cmd.exe /c ""' + $redisExe + '" ' + $redisArgs + ' > "' + $outLog + '" 2> "' + $errLog + '""'
        try {
            $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
                CommandLine      = $cmdLine
                CurrentDirectory = $redisDir
            }
            if ($created.ReturnValue -ne 0) {
                Write-Failure "创建 Redis 进程失败（ReturnValue=$($created.ReturnValue)）"
                $state.Redis = 'failed'
                $notes.Redis = '进程创建失败'
            } else {
                Set-Content -Path (Join-Path $LogDir 'redis.pid') -Value $created.ProcessId -Encoding ascii
                $confName = if (Test-Path $conf) { 'redis.conf' } else { '命令行参数' }
                Write-Pass "已启动（pid $($created.ProcessId)，$confName）"
                $state.Redis = 'starting'
            }
        } catch {
            Write-Failure "启动失败：$($_.Exception.Message)"
            $state.Redis = 'failed'
            $notes.Redis = '启动异常'
        }
    }
}

# ============================ 3. Kafka ============================
Write-Section 'Kafka'
if ($SkipKafka) {
    Write-Skip '按参数跳过'
} elseif (Test-Port 9092) {
    Write-Pass '已在运行（127.0.0.1:9092）'
    $state.Kafka = 'running'
} else {
    $kafkaHome = Get-ChildItem -Path $ToolsRoot -Directory -Filter 'kafka*' -ErrorAction SilentlyContinue |
                 Where-Object { Test-Path (Join-Path $_.FullName 'libs') } |
                 Select-Object -First 1 -ExpandProperty FullName
    if (-not $kafkaHome) {
        $kafkaHome = Get-ChildItem -Path (Join-Path $ProjectRoot 'tools') -Directory -Filter 'kafka*' -ErrorAction SilentlyContinue |
                     Where-Object { Test-Path (Join-Path $_.FullName 'libs') } |
                     Select-Object -First 1 -ExpandProperty FullName
    }
    if (-not $kafkaHome) {
        Write-Failure '未找到 Kafka（tools\kafka_*）'
        $state.Kafka = 'failed'
        $notes.Kafka = '缺少 Kafka 目录'
    } else {
        $props = Join-Path $kafkaHome 'config\hub-kraft.properties'
        if (-not (Test-Path $props)) { $props = Join-Path $kafkaHome 'config\server.properties' }
        if (-not (Test-Path $props)) {
            Write-Failure "配置文件不存在：$props"
            $state.Kafka = 'failed'
            $notes.Kafka = '缺少 properties'
        } else {
            # java 运行时
            $java = $null
            if ($env:JAVA_HOME) {
                $candidate = Join-Path $env:JAVA_HOME 'bin\java.exe'
                if (Test-Path $candidate) { $java = $candidate }
            }
            if (-not $java) {
                $cmd = Get-Command java -ErrorAction SilentlyContinue
                if ($cmd) { $java = $cmd.Source }
            }
            if (-not $java) {
                Write-Failure '未找到 java，请设置 JAVA_HOME 或把 java 加入 PATH'
                $state.Kafka = 'failed'
                $notes.Kafka = '缺少 java'
            } else {
                # 首次使用需 format（log.dirs 下没有 meta.properties）
                $logDirsLine = Select-String -Path $props -Pattern '^\s*log\.dirs\s*=' -ErrorAction SilentlyContinue | Select-Object -First 1
                $logDirs = ''
                if ($logDirsLine) { $logDirs = ($logDirsLine.Line -replace '^\s*log\.dirs\s*=\s*', '').Trim() }
                $firstLogDir = (($logDirs -split ',')[0]).Trim() -replace '/', '\'
                if ($firstLogDir -and -not (Test-Path (Join-Path $firstLogDir 'meta.properties'))) {
                    Write-Caution "Kafka 存储未格式化，执行 kafka-storage format（$firstLogDir）"
                    $storageBat = Join-Path $kafkaHome 'bin\windows\kafka-storage.bat'
                    if (Test-Path $storageBat) {
                        Push-Location $kafkaHome
                        $uuid = (& $storageBat 'random-uuid' 2>&1 | Select-Object -Last 1)
                        & $storageBat 'format' '-t' "$uuid".Trim() '-c' $props 2>&1 | Select-Object -Last 3 | ForEach-Object { Write-Info $_ }
                        Pop-Location
                    }
                }

                $outLog = Join-Path $LogDir 'kafka.out.log'
                $errLog = Join-Path $LogDir 'kafka.err.log'
                $javaArgs = @(
                    '-Xmx1G', '-Xms512m',
                    "-Dkafka.logs.dir=$(Join-Path $kafkaHome 'logs')",
                    '-cp', (Join-Path $kafkaHome 'libs\*'),
                    'kafka.Kafka', $props
                )
                $quotedArgs = ($javaArgs | ForEach-Object {
                    if ($_ -match '\s') { '"' + $_ + '"' } else { $_ }
                }) -join ' '
                $cmdLine = 'cmd.exe /c ""' + $java + '" ' + $quotedArgs + ' > "' + $outLog + '" 2> "' + $errLog + '""'

                $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
                    CommandLine    = $cmdLine
                    CurrentDirectory = $kafkaHome
                }
                if ($created.ReturnValue -ne 0) {
                    Write-Failure "创建 Kafka 进程失败（ReturnValue=$($created.ReturnValue)）"
                    $state.Kafka = 'failed'
                    $notes.Kafka = '进程创建失败'
                } else {
                    Set-Content -Path (Join-Path $LogDir 'kafka.pid') -Value $created.ProcessId -Encoding ascii
                    Write-Pass "已启动 KRaft broker（pid $($created.ProcessId)，$(Split-Path -Leaf $props)）"
                    $state.Kafka = 'starting'
                }
            }
        }
    }
}

# ============================ 4. 前端 ============================
Write-Section '前端 (Vite)'
if ($SkipWeb) {
    Write-Skip '按参数跳过'
} elseif (Test-Port $WebPort) {
    Write-Pass "已在运行（127.0.0.1:$WebPort）"
    $state.Web = 'running'
} else {
    $webDir = @(
        (Join-Path $ProjectRoot 'im-hub-web'),
        (Join-Path $ProjectRoot 'web'),
        (Join-Path $ProjectRoot 'frontend'),
        (Join-Path $ProjectRoot 'im-hub-frontend')
    ) | Where-Object { $_ -and (Test-Path (Join-Path $_ 'package.json')) } | Select-Object -First 1

    if (-not $webDir) {
        $webDir = Get-ChildItem -Path $ProjectRoot -Directory -ErrorAction SilentlyContinue |
                  Where-Object {
                      (Test-Path (Join-Path $_.FullName 'vite.config.ts')) -or
                      (Test-Path (Join-Path $_.FullName 'vite.config.js'))
                  } | Select-Object -First 1 -ExpandProperty FullName
    }

    if (-not $webDir) {
        Write-Failure '未找到前端工程（含 package.json / vite.config.*）'
        Write-Info '用 -ProjectRoot 指定前端所在的项目根，例如 -ProjectRoot "D:\im+hub"'
        $state.Web = 'failed'
        $notes.Web = '未找到前端目录'
    } else {
        Write-Info "前端目录 $webDir"
        if (-not (Test-Path (Join-Path $webDir 'node_modules\vite'))) {
            Write-Caution '依赖未安装，执行 npm install（首次约 1-3 分钟）…'
            Push-Location $webDir
            & npm install --no-audit --no-fund 2>&1 |
                Tee-Object -FilePath (Join-Path $LogDir 'web-npm-install.log') |
                Select-Object -Last 2 | ForEach-Object { Write-Info $_ }
            Pop-Location
        }
        $npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue).Source
        if (-not $npm) { $npm = (Get-Command npm -ErrorAction SilentlyContinue).Source }
        if (-not $npm) {
            Write-Failure '未找到 npm，请确认 Node.js 已安装并加入 PATH'
            $state.Web = 'failed'
            $notes.Web = '缺少 npm'
        } else {
            $webArgs = 'run dev'
            if ($WebPort -ne 5173) { $webArgs = "run dev -- --port $WebPort" }
            $outLog = Join-Path $LogDir 'web.out.log'
            $errLog = Join-Path $LogDir 'web.err.log'
            $cmdLine = 'cmd.exe /c ""' + $npm + '" ' + $webArgs + ' > "' + $outLog + '" 2> "' + $errLog + '""'
            try {
                $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
                    CommandLine      = $cmdLine
                    CurrentDirectory = $webDir
                }
                if ($created.ReturnValue -ne 0) {
                    Write-Failure "创建前端进程失败（ReturnValue=$($created.ReturnValue)）"
                    $state.Web = 'failed'
                    $notes.Web = '进程创建失败'
                } else {
                    Set-Content -Path (Join-Path $LogDir 'web.pid') -Value $created.ProcessId -Encoding ascii
                    Write-Pass "已启动 vite dev（pid $($created.ProcessId)）"
                    $state.Web = 'starting'
                }
            } catch {
                Write-Failure "启动失败：$($_.Exception.Message)"
                $state.Web = 'failed'
                $notes.Web = '启动异常'
            }
        }
    }
}

# ============================ 5. 后端（可选） ============================
Write-Section '后端 Spring Boot'
if (-not $WithServer) {
    Write-Skip '未指定 -WithServer，跳过（在 IDEA 里运行即可）'
} elseif (Test-Port 8081) {
    Write-Pass '已在运行（127.0.0.1:8081）'
    $state.Server = 'running'
} else {
    $mvn = (Get-Command mvn.cmd -ErrorAction SilentlyContinue).Source
    if (-not $mvn) { $mvn = (Get-Command mvn -ErrorAction SilentlyContinue).Source }
    if (-not $mvn) {
        Write-Failure '未找到 mvn，请确认 Maven 已加入 PATH'
        $state.Server = 'failed'
        $notes.Server = '缺少 mvn'
    } elseif (-not (Test-Path $ServerDir)) {
        Write-Failure "后端目录不存在：$ServerDir"
        $state.Server = 'failed'
        $notes.Server = '目录不存在'
    } else {
        $outLog = Join-Path $LogDir 'server.out.log'
        $errLog = Join-Path $LogDir 'server.err.log'
        $cmdLine = 'cmd.exe /c ""' + $mvn + '" -q -DskipTests spring-boot:run > "' + $outLog + '" 2> "' + $errLog + '""'
        try {
            $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
                CommandLine      = $cmdLine
                CurrentDirectory = $ServerDir
            }
            if ($created.ReturnValue -ne 0) {
                Write-Failure "创建后端进程失败（ReturnValue=$($created.ReturnValue)）"
                $state.Server = 'failed'
                $notes.Server = '进程创建失败'
            } else {
                Set-Content -Path (Join-Path $LogDir 'server.pid') -Value $created.ProcessId -Encoding ascii
                Write-Pass "已启动 spring-boot:run（pid $($created.ProcessId)）"
                $state.Server = 'starting'
            }
        } catch {
            Write-Failure "启动失败：$($_.Exception.Message)"
            $state.Server = 'failed'
            $notes.Server = '启动异常'
        }
    }
}

# ============================ 6. 等待就绪 ============================
Write-Section '等待端口就绪'
$pending = @()
if ($state.Mysql -eq 'starting') { $pending += @{ Key = 'Mysql'; Port = 3306; Label = 'MySQL' } }
if ($state.Redis -eq 'starting') { $pending += @{ Key = 'Redis'; Port = 6379; Label = 'Redis' } }
if ($state.Kafka -eq 'starting') { $pending += @{ Key = 'Kafka'; Port = 9092; Label = 'Kafka' } }
if ($state.Web -eq 'starting')   { $pending += @{ Key = 'Web'; Port = $WebPort; Label = '前端' } }
if ($state.Server -eq 'starting') { $pending += @{ Key = 'Server'; Port = 8081; Label = '后端' } }

if ($pending.Count -eq 0) {
    Write-Skip '没有需要等待的新进程'
} else {
    Write-Info ("等待端口：" + (($pending | ForEach-Object { "$($_.Label):$($_.Port)" }) -join '  '))
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ($pending.Count -gt 0 -and (Get-Date) -lt $deadline) {
        $still = @()
        foreach ($item in $pending) {
            if (Test-Port $item.Port) {
                $state[$item.Key] = 'running'
                Write-Pass "$($item.Label) 就绪（$($item.Port)）"
            } else {
                $still += $item
            }
        }
        $pending = $still
        if ($pending.Count -gt 0) { Start-Sleep -Milliseconds 700 }
    }
    foreach ($item in $pending) {
        $state[$item.Key] = 'failed'
        $notes[$item.Key] = "端口 $($item.Port) 在 ${TimeoutSec}s 内未就绪"
        Write-Failure "$($item.Label) 未就绪（$($item.Port)），见 logs"
    }
}

# ============================ 7. 汇总 ============================
function Format-State([string]$Value) {
    switch ($Value) {
        'running' { return 'RUNNING' }
        'failed'  { return 'FAILED ' }
        'skipped' { return 'SKIP   ' }
        default   { return $Value.ToUpper() }
    }
}

Write-Host ''
Write-Host '---------------- 启动结果 ----------------' -ForegroundColor DarkCyan
$rows = @(
    [pscustomobject]@{ 组件 = 'MySQL';  端口 = 3306;       状态 = (Format-State $state.Mysql);  备注 = $notes.Mysql }
    [pscustomobject]@{ 组件 = 'Redis';  端口 = 6379;       状态 = (Format-State $state.Redis);  备注 = $notes.Redis }
    [pscustomobject]@{ 组件 = 'Kafka';  端口 = 9092;       状态 = (Format-State $state.Kafka);  备注 = $notes.Kafka }
    [pscustomobject]@{ 组件 = '前端';   端口 = $WebPort;    状态 = (Format-State $state.Web);    备注 = $notes.Web }
    [pscustomobject]@{ 组件 = '后端';   端口 = 8081;       状态 = (Format-State $state.Server); 备注 = $notes.Server }
)
$rows | Format-Table -AutoSize | Out-String -Width 120 | Write-Host

Write-Host '---------------- 访问地址 ----------------' -ForegroundColor DarkCyan
Write-Host ("  前端      http://localhost:{0}" -f $WebPort)
Write-Host '  后端      http://localhost:8081    （-WithServer 时才启动）'
Write-Host '  Knife4j   http://localhost:8081/doc.html'
Write-Host '  Swagger   http://localhost:8081/swagger-ui.html'
Write-Host '  账号      demo / agent1 / supervisor / admin，密码 demo123'
Write-Host ''
Write-Host '  停止      .\scripts\stop-dev.ps1' -ForegroundColor Yellow
Write-Host '  日志      logs\redis.*.log  logs\kafka.*.log  logs\web.*.log' -ForegroundColor DarkGray

$failed = @($state.Values | Where-Object { $_ -eq 'failed' })
if ($failed.Count -gt 0) {
    Write-Host ''
    Write-Failure "$($failed.Count) 个组件启动失败，请查看上方提示与 logs 目录"
    exit 1
}
Write-Host ''
Write-Pass '全部组件就绪'
exit 0