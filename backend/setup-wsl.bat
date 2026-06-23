@echo off
REM One-time WSL setup: python3-venv, pip, virtualenv

for /f "delims=" %%i in ('wsl -d Ubuntu-22.04 wslpath -a "%~dp0"') do set "WSL_DIR=%%i"

echo [Setup] Ubuntu WSL: %WSL_DIR%
echo.

wsl -d Ubuntu-22.04 bash -lc "cd '%WSL_DIR%' && chmod +x setup-wsl.sh && ./setup-wsl.sh"

pause
