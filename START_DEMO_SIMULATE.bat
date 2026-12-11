@echo off
cd /d "%~dp0"
echo ====================================================================
echo  SEHAT SAATHI — Starting with Deterministic Arrival Simulation
echo  Exercises live HMAC challenge-response verification via proxy
echo ====================================================================
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start_demo.ps1" -SimulateArrival %*
if errorlevel 1 pause
