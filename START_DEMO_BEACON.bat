@echo off
cd /d "%~dp0"
echo ====================================================================
echo  SEHAT SAATHI — Starting with Physical Ultrasonic Beacon Enabled
echo  Emits 19.2 kHz acoustic sine wave through laptop speaker
echo ====================================================================
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start_demo.ps1" -EnableBeacon %*
if errorlevel 1 pause
