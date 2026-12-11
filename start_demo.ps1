param([switch]$NoBrowser, [switch]$EnableBeacon, [switch]$SilentBeacon, [switch]$SimulateArrival, [switch]$Foreground)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python) -or -not (Test-Path -LiteralPath '.env')) {
    & (Join-Path $PSScriptRoot 'setup_demo.ps1')
}
New-Item -ItemType Directory -Path '.runtime' -Force | Out-Null
$alreadyRunning = $false
if (Test-Path -LiteralPath '.runtime\status.json') {
    try {
        $state = Get-Content -Raw -LiteralPath '.runtime\status.json' | ConvertFrom-Json
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        $alreadyRunning = $state.running -and ($now - $state.updated_at -lt 12)
        if ($alreadyRunning) {
            $currentIsSilent = ($state.services.beacon.status -eq 'DISABLED')
            if ($SilentBeacon -and -not $currentIsSilent) {
                Write-Host '[INFO] Restarting SEHAT SAATHI in silent mode...'
                & (Join-Path $PSScriptRoot 'stop_demo.ps1')
                $alreadyRunning = $false
            } elseif (-not $SilentBeacon -and $currentIsSilent) {
                Write-Host '[INFO] Restarting SEHAT SAATHI in normal beacon mode (stale silent run detected)...'
                & (Join-Path $PSScriptRoot 'stop_demo.ps1')
                $alreadyRunning = $false
            }
        }
    } catch {}
}

# If not running through status.json, check if demo ports are held by previous demo instances
if (-not $alreadyRunning) {
    $demoPorts = @(8000, 5500, 9876)
    $conns = Get-NetTCPConnection -LocalPort $demoPorts -State Listen -ErrorAction SilentlyContinue
    if ($conns) {
        $hasDemoProc = $false
        foreach ($conn in $conns) {
            $p = Get-CimInstance Win32_Process -Filter "ProcessId = $($conn.OwningProcess)" -ErrorAction SilentlyContinue
            if ($p -and $p.CommandLine) {
                $cmd = $p.CommandLine
                if (($cmd -like "*$PSScriptRoot*") -or 
                    ($cmd -like "*backend.app.main*") -or 
                    ($cmd -like "*web_server.py*") -or 
                    ($cmd -like "*aaspas.proxy_server*") -or 
                    (($cmd -like "*http.server*") -and ($cmd -like "*5500*"))) {
                    $hasDemoProc = $true
                    break
                }
            }
        }
        if ($hasDemoProc) {
            Write-Host '[INFO] Cleaning up previous demo processes on ports 8000/5500/9876...'
            & (Join-Path $PSScriptRoot 'stop_demo.ps1')
        }
    }
}

if (-not $alreadyRunning) {
    Remove-Item -LiteralPath '.runtime\status.json' -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath '.runtime\launcher.log' -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath '.runtime\launcher-error.log' -Force -ErrorAction SilentlyContinue

    $script = Join-Path $PSScriptRoot 'runtime\run_demo.py'
    $runtimeArgs = @('-u', $script)
    if ($SilentBeacon) { $runtimeArgs += '--silent-beacon' }
    if ($Foreground) {
        & $python $runtimeArgs
        exit 0
    }
    $process = Start-Process -FilePath $python -ArgumentList $runtimeArgs -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru
    $process.Id | Set-Content -LiteralPath '.runtime\launcher.pid'
    $deadline = (Get-Date).AddSeconds(55)
    do {
        Start-Sleep -Milliseconds 500
        $process.Refresh()
        if ($process.HasExited) {
            Write-Host "[FAIL] Demo supervisor process exited unexpectedly (ExitCode: $($process.ExitCode))." -ForegroundColor Red
            if (Test-Path -LiteralPath '.runtime\launcher-error.log') {
                $errContent = Get-Content -LiteralPath '.runtime\launcher-error.log' -ErrorAction SilentlyContinue
                if ($errContent) {
                    Write-Host "--- Error Log ---" -ForegroundColor Red
                    $errContent | ForEach-Object { Write-Host $_ -ForegroundColor Red }
                }
            }
            if (Test-Path -LiteralPath '.runtime\launcher.log') {
                $logContent = Get-Content -LiteralPath '.runtime\launcher.log' -ErrorAction SilentlyContinue
                if ($logContent) {
                    Write-Host "--- Launcher Output ---"
                    $logContent | ForEach-Object { Write-Host $_ }
                }
            }
            throw 'Startup failed. See above error output; no unrelated process was stopped.'
        }
        try { $state = Get-Content -Raw -LiteralPath '.runtime\status.json' | ConvertFrom-Json } catch { $state = $null }
    } while ((-not $state -or $state.services.proxy.status -ne 'READY') -and (Get-Date) -lt $deadline)
    if (-not $state -or $state.services.proxy.status -ne 'READY') { throw 'Startup timed out. Inspect .runtime\launcher.log.' }
}

$port = $state.ports.frontend
Write-Host "[OK] SEHAT SAATHI: http://127.0.0.1:$port/#/login"
Write-Host "[INFO] Readiness: http://127.0.0.1:$port/runtime.html"
foreach ($address in $state.lan_addresses) { Write-Host "[PHONE] http://${address}:$port/#/login" }
if ($SimulateArrival) {
    Write-Host '[SIMULATING] Executing deterministic AASPAS cryptographic arrival...'
    & $python (Join-Path $PSScriptRoot 'tools\simulate_arrival.py')
} else {
    Write-Host '[WAIT] Physical phone arrival is pending until backend verification succeeds.'
}
if ($SilentBeacon) { Write-Host '[SILENT] Speaker beacon disabled for this run.' } else { Write-Host '[AASPAS] Physical ultrasonic beacon is enabled and remains active for the demo.' }
Write-Host '[STOP] Run .\stop_demo.ps1 or double-click STOP_DEMO.bat'
if (-not $NoBrowser) { Start-Process "http://127.0.0.1:$port/#/login" }
