@echo off
setlocal
cd /d "%~dp0"
pwsh.exe -NoProfile -File "%~dp0scripts\setup.ps1" %*
if errorlevel 1 (
  echo Installation did not finish. Review the message above.
  pause
  exit /b 1
)
echo Ready. Open Kokoro Studio.exe to begin.
exit /b 0
