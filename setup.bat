@echo off
cd /d "%~dp0"
title YuanRelay setup
echo YuanRelay setup - detects local AI CLIs, writes config.json
echo Press Ctrl+C to cancel.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\setup.ps1"
echo.
pause
