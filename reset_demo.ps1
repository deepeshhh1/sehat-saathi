param([switch]$EnableBeacon)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

# One-action deterministic reset. It preserves the application and local
# tooling; it only reseeds the synthetic demonstration records and restarts
# the managed demo services. No physical-arrival result is manufactured.
& (Join-Path $PSScriptRoot 'stop_demo.ps1')

$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) { throw 'Python environment is missing. Run setup_demo.ps1 first.' }
& $python (Join-Path $PSScriptRoot 'backend\seed.py')
if ($LASTEXITCODE -ne 0) { throw 'Synthetic demo reseed failed.' }

if ($EnableBeacon) {
    & (Join-Path $PSScriptRoot 'start_demo.ps1') -NoBrowser -EnableBeacon
} else {
    & (Join-Path $PSScriptRoot 'start_demo.ps1') -NoBrowser -SilentBeacon
}
