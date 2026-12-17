@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

REM Enforce D: drive root
for %%I in ("%ROOT%") do set "ROOT_DRIVE=%%~dI"
if /I not "%ROOT_DRIVE%"=="D:" (
    echo [ERROR] SongwriterAI must run from D:\SongwriterAI, not %ROOT_DRIVE%.
    pause
    exit /b 1
)

REM Process-scoped D: cache and temp paths (no system-wide changes)
set "SONGWRITER_ROOT=%ROOT%"
set "TEMP=%ROOT%\temp"
set "TMP=%ROOT%\temp"
set "PIP_CACHE_DIR=%ROOT%\cache\pip"
set "HF_HOME=%ROOT%\cache\huggingface"
set "TORCH_HOME=%ROOT%\cache\torch"
set "LLAMA_CACHE=%ROOT%\cache\llama"
set "PYTHONPYCACHEPREFIX=%ROOT%\cache\pycache"

set "PYTHON_EXE=%ROOT%\runtime\python\python.exe"
if not exist "%PYTHON_EXE%" (
    echo [ERROR] Portable Python runtime not found at:
    echo   "%PYTHON_EXE%"
    echo Please run SETUP.bat after placing the Python archive in "%ROOT%\downloads\".
    pause
    exit /b 1
)

set "OPEN_AISONG=%~1"
set "OPEN_URL=http://127.0.0.1:8765"
if defined OPEN_AISONG (
    set "SONGWRITER_OPEN_AISONG=%OPEN_AISONG%"
    for /f "usebackq delims=" %%U in (`powershell -NoProfile -Command "[System.Uri]::EscapeDataString($env:OPEN_AISONG)"`) do set "OPEN_URL=http://127.0.0.1:8765/?open_aisong=%%U"
)

REM Prevent duplicate backend processes on 127.0.0.1:8765
powershell -NoProfile -Command "try { $c = New-Object System.Net.Sockets.TcpClient('127.0.0.1', 8765); $c.Close(); exit 0 } catch { exit 1 }"
if %errorlevel%==0 (
    echo SongwriterAI backend is already running on http://127.0.0.1:8765.
    if defined OPEN_AISONG (
        echo Queuing session: "%OPEN_AISONG%" ...
        powershell -NoProfile -Command "try { $body = @{ path=$env:OPEN_AISONG; queuePending=$true } | ConvertTo-Json; Invoke-RestMethod -Uri 'http://127.0.0.1:8765/api/sessions/open' -Method POST -Body $body -ContentType 'application/json' | Out-Null } catch {}"
    )
    echo Opening browser without starting a duplicate process...
    start "" "%OPEN_URL%"
    exit /b 0
)

echo Starting SongwriterAI local server on http://127.0.0.1:8765 ...
echo Keep this window open while writing. Press Ctrl+C to stop cleanly.
echo.

REM Open browser after a short delay in the background, then run server in foreground
start "" cmd /c "timeout /t 2 /nobreak >nul && start "" "%OPEN_URL%""
pushd "%ROOT%"
"%PYTHON_EXE%" -m app.server
set "EXIT_CODE=%errorlevel%"
popd

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [ERROR] Server exited with code %EXIT_CODE%. Check "%ROOT%\logs\".
    pause
)
exit /b %EXIT_CODE%
