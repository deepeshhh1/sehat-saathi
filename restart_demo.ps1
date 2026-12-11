param([switch]$NoBrowser, [switch]$EnableBeacon)
& (Join-Path $PSScriptRoot 'stop_demo.ps1')
& (Join-Path $PSScriptRoot 'start_demo.ps1') -NoBrowser:$NoBrowser -EnableBeacon:$EnableBeacon
