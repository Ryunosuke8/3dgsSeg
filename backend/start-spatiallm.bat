@echo off
REM Start backend with conda spatiallm (SpatialLM + FastAPI)

for /f "delims=" %%i in ('wsl -d Ubuntu-22.04 wslpath -a "%~dp0"') do set "WSL_DIR=%%i"

echo [SpatialLM Backend] %WSL_DIR%
echo.

wsl -d Ubuntu-22.04 bash -lc "cd '%WSL_DIR%' && sed -i 's/\r$//' start-spatiallm.sh && chmod +x start-spatiallm.sh && ./start-spatiallm.sh"

pause
