@echo off
setlocal
cd /d "%~dp0"
set "PYTHON_EXE=python"
if exist ".venv\Scripts\python.exe" set "PYTHON_EXE=.venv\Scripts\python.exe"
if not exist "frontend\dist\index.html" goto :install
if not exist ".venv\Scripts\python.exe" if not exist "runtime.local.json" goto :install
"%PYTHON_EXE%" -X utf8 studio.py launch %*
if errorlevel 1 goto :failed
exit /b 0
:install
echo Run Install.cmd once, then open Kokoro Studio again.
pause
exit /b 1
:failed
echo Studio could not launch. Check logs\studio.log or run Install.cmd to repair dependencies.
pause
exit /b 1
