$ErrorActionPreference = 'Continue'
Set-Location -LiteralPath $PSScriptRoot

$started = Get-Date
$reports = Join-Path $PSScriptRoot 'artifacts\reports'
New-Item -ItemType Directory -Force -Path $reports | Out-Null
$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
$skipped = @()

if (-not (Test-Path -LiteralPath $python)) {
    $skipped += 'backend suite: Python virtual environment unavailable'
    $backendExit = 1
} else {
    & $python tools\test_all.py
    $backendExit = $LASTEXITCODE
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    $skipped += 'browser suite: npm unavailable'
    $browserExit = 1
} else {
    npm run test:browser
    $browserExit = $LASTEXITCODE
}

$backend = @()
$backendReport = Join-Path $reports 'test-results.json'
if (Test-Path $backendReport) {
    try {
        # ConvertFrom-Json can yield one collection object; enumerate it so
        # every suite is counted rather than treating the whole matrix as one.
        $backendRaw = Get-Content -Raw $backendReport | ConvertFrom-Json
        foreach ($suite in $backendRaw) { $backend += $suite }
    } catch { $skipped += 'backend suite: result report unreadable' }
} else { $skipped += 'backend suite: result report missing' }

$browser = $null
$browserReport = Join-Path $reports 'browser-results.json'
if (Test-Path $browserReport) {
    try { $browser = Get-Content -Raw $browserReport | ConvertFrom-Json } catch { $skipped += 'browser suite: result report unreadable' }
} else { $skipped += 'browser suite: result report missing' }

$backendPassed = @($backend | Where-Object { $_.passed }).Count
$backendFailed = @($backend | Where-Object { -not $_.passed }).Count
$browserPassed = if ($browser -and $browser.complete) { @($browser.passed).Count } else { 0 }
$browserFailed = if ($browser -and -not $browser.complete) { 1 } else { 0 }
$passed = $backendPassed + $browserPassed
$failed = $backendFailed + $browserFailed
$duration = [Math]::Round(((Get-Date) - $started).TotalSeconds, 2)
$summary = [ordered]@{
    generated_at = (Get-Date).ToUniversalTime().ToString('o')
    passed = $passed
    failed = $failed
    skipped = @($skipped)
    duration_seconds = $duration
    backend_exit_code = $backendExit
    browser_exit_code = $browserExit
    complete = ($backendExit -eq 0 -and $browserExit -eq 0 -and $failed -eq 0 -and $skipped.Count -eq 0)
}
$summary | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $reports 'final-regression-summary.json') -Encoding utf8
$summary | ConvertTo-Json -Depth 5

if (-not $summary.complete) { exit 1 }
