@echo off
setlocal EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "TEMP_DIR=%ROOT%\temp"

echo ============================================================
echo   SongwriterAI - Safe Temp Cleanup
echo ============================================================
echo This ONLY removes temporary scratch files inside:
echo   "%TEMP_DIR%"
echo.
echo Your projects, instrumentals, models, and downloads are NEVER touched.
echo.

if not exist "%TEMP_DIR%" (
    echo Temp folder does not exist. Nothing to clean.
    pause
    exit /b 0
)

set /p "CONFIRM=Clean "%TEMP_DIR%"? [Y/N]: "
if /I not "%CONFIRM%"=="Y" (
    echo Cleanup cancelled.
    pause
    exit /b 0
)

del /q /f /s "%TEMP_DIR%\*" >nul 2>&1
for /d %%D in ("%TEMP_DIR%\*") do rd /s /q "%%D" >nul 2>&1
echo [OK] Temporary files cleaned safely.
pause
exit /b 0
