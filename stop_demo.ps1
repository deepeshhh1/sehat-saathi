$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

if (-not (Test-Path -LiteralPath '.runtime')) {
    Write-Host 'SEHAT SAATHI is not running.'
    exit 0
}

# 1. Graceful supervisor shutdown if running
if (Test-Path -LiteralPath '.runtime\status.json') {
    Set-Content -LiteralPath '.runtime\stop-request' -Value 'stop'
    $deadline = (Get-Date).AddSeconds(10)
    do {
        Start-Sleep -Milliseconds 500
        try {
            $state = Get-Content -Raw -LiteralPath '.runtime\status.json' | ConvertFrom-Json
        } catch { break }
    } while ($state.running -and (Get-Date) -lt $deadline)
    Remove-Item -LiteralPath '.runtime\stop-request' -Force -ErrorAction SilentlyContinue
}

# 2. Stop supervisor launcher process if still alive
if (Test-Path -LiteralPath '.runtime\launcher.pid') {
    try {
        $launcherPid = [int](Get-Content -LiteralPath '.runtime\launcher.pid')
        $launcherProc = Get-Process -Id $launcherPid -ErrorAction SilentlyContinue
        if ($launcherProc -and ($launcherProc.ProcessName -like "*python*")) {
            Stop-Process -Id $launcherPid -Force -ErrorAction SilentlyContinue
        }
    } catch {}
    Remove-Item -LiteralPath '.runtime\launcher.pid' -Force -ErrorAction SilentlyContinue
}

# 3. Clean up any orphaned Sehat Saathi demo processes listening on demo ports
$demoPorts = @(8000, 5500, 9876)
$conns = Get-NetTCPConnection -LocalPort $demoPorts -State Listen -ErrorAction SilentlyContinue
foreach ($conn in $conns) {
    try {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $($conn.OwningProcess)" -ErrorAction SilentlyContinue
        if ($proc -and $proc.CommandLine) {
            $cmd = $proc.CommandLine
            $isDemoProcess = ($cmd -like "*$PSScriptRoot*") -or 
                             ($cmd -like "*backend.app.main*") -or 
                             ($cmd -like "*web_server.py*") -or 
                             ($cmd -like "*aaspas.proxy_server*") -or 
                             (($cmd -like "*http.server*") -and ($cmd -like "*5500*"))
            if ($isDemoProcess) {
                Write-Host "[INFO] Stopping demo process on port $($conn.LocalPort) (PID $($proc.ProcessId))..."
                Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {}
}

# 4. Clean up runtime state files
Remove-Item -LiteralPath '.runtime\status.json' -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath '.runtime\supervisor.lock' -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath '.runtime\stop-request' -Force -ErrorAction SilentlyContinue

Write-Host '[OK] SEHAT SAATHI services stopped.'
