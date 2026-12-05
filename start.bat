@echo off
cd /d "%~dp0"
title YuanRelay

if not exist "%~dp0config.json" (
  echo [YuanRelay] config.json not found. Run setup.bat or YuanRelay.exe first.
  pause
  exit /b 1
)

echo ==========================================
echo   YuanRelay - local multi-channel AI CLI relay
echo   Engines : cc / dsh / agy / codex / opencode
echo   Channels: Feishu / Discord / QQ (OneBot) / Telegram (Beta)
echo   Stop    : Ctrl+C or close this window
echo ==========================================
echo.

if exist "%~dp0node.exe" (
  "%~dp0node.exe" src\index.js
) else (
  node src\index.js
)

echo.
echo Relay exited with code %errorlevel%
pause
