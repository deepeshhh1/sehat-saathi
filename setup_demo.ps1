param([switch]$Dev)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    Write-Host '[SETUP] Creating project Python environment'
    & python -m venv .venv
    if ($LASTEXITCODE -ne 0) { throw 'Python 3.12+ is required. Install Python and retry.' }
}
$requirements = if ($Dev) { 'requirements-dev.txt' } else { 'requirements.txt' }
& $python -c 'import sys; sys.exit(0 if sys.version_info >= (3, 12) else 1)'
if ($LASTEXITCODE -ne 0) { throw 'These pinned dependencies require Python 3.12+. Install it and recreate the project virtual environment.' }
& $python -m pip install -r $requirements
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed. Check internet connection and retry setup_demo.ps1.' }
& $python tools\setup_local.py
if ($LASTEXITCODE -ne 0) { throw 'Local setup failed; see the error above.' }
Write-Host '[OK] Setup complete. Double-click START_DEMO.bat or run .\start_demo.ps1.'
