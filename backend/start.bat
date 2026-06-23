@echo off
REM Start the Python backend in Ubuntu WSL (Windows -> WSL connectivity test)

for /f "delims=" %%i in ('wsl -d Ubuntu-22.04 wslpath -a "%~dp0"') do set "WSL_DIR=%%i"

echo [Backend] Ubuntu WSL: %WSL_DIR%
echo.

wsl -d Ubuntu-22.04 bash -lc "cd '%WSL_DIR%' && chmod +x start.sh setup-wsl.sh && ./start.sh"

pause
