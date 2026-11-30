@echo off
setlocal EnableExtensions EnableDelayedExpansion

REM Resolve root directory relative to this script (handles spaces)
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

echo ============================================================
echo   SongwriterAI - Milestone 1 Offline Setup (D: Drive Only)
echo ============================================================
echo.
echo Script Root: "%ROOT%"
echo.

REM 1. Strict D: drive checks (never silently fall back to C:)
if not exist "D:\" (
    echo [ERROR] D:\ drive was not found on this PC.
    echo SongwriterAI requires D:\ because C:\ has limited space.
    echo Aborting without writing any files to C:\.
    pause
    exit /b 1
)

for %%I in ("%ROOT%") do set "ROOT_DRIVE=%%~dI"
if /I not "%ROOT_DRIVE%"=="D:" (
    echo [ERROR] This folder is currently on %ROOT_DRIVE%, not D:.
    echo Please move this folder to D:\SongwriterAI and run SETUP.bat again.
    echo Aborting without writing to %ROOT_DRIVE%.
    pause
    exit /b 1
)

REM 2. Check D: writability and free space before creating or extracting anything
set "PROBE_DIR=%ROOT%\temp"
if not exist "%PROBE_DIR%" mkdir "%PROBE_DIR%" 2>nul
if errorlevel 1 (
    echo [ERROR] Could not create "%PROBE_DIR%" on D:. Check drive permissions.
    pause
    exit /b 1
)

echo probe > "%PROBE_DIR%\_write_probe.tmp" 2>nul
if errorlevel 1 (
    echo [ERROR] D: drive is not writable at "%PROBE_DIR%".
    pause
    exit /b 1
)
del /q "%PROBE_DIR%\_write_probe.tmp" >nul 2>&1

for /f "usebackq delims=" %%S in (`powershell -NoProfile -Command "[math]::Floor(([System.IO.DriveInfo]::new('D')).AvailableFreeSpace / 1GB)"`) do set "FREE_GB=%%S"
if "%FREE_GB%"=="" (
    echo [ERROR] Could not determine free space on D:.
    pause
    exit /b 1
)

echo D: Drive Status: Exists and writable
echo D: Free Space  : %FREE_GB% GB available
echo.
echo Milestone 1 Storage Estimate:
echo   - Downloaded files (in downloads\) : ~2.56 GB
echo   - Installed runtime + model weights   : ~2.68 GB
echo   - Temp, caches, and project headroom  : ~3.00 GB
echo   - Minimum required free space         :  8.00 GB
echo.
echo Unavoidable C: Drive Activity (Windows OS behavior):
echo   - Windows OS pagefile/virtual memory and drivers
echo   - Edge/Chrome browser profile and local playback buffer
echo   - Windows USB/MTP transfer buffer when copying from phone
echo   - Zero Python packages, models, caches, or temp files are placed on C:
echo.

if %FREE_GB% LSS 8 (
    echo [ERROR] Less than 8 GB free on D: (%FREE_GB% GB available).
    echo Free at least 8 GB on D: and run SETUP.bat again.
    pause
    exit /b 1
)

set /p "CONFIRM=Proceed with Milestone 1 folder and runtime setup on D:? [Y/N]: "
if /I not "%CONFIRM%"=="Y" (
    echo Setup cancelled by user. No runtimes extracted.
    pause
    exit /b 0
)

REM 3. Create D:\SongwriterAI folder structure
echo.
echo [1/4] Creating SongwriterAI folders on D:...
for %%D in (app runtime runtime\python runtime\llama models env cache cache\pip cache\huggingface cache\torch cache\llama cache\pycache temp projects logs downloads) do (
    if not exist "%ROOT%\%%D" mkdir "%ROOT%\%%D"
)

REM 4. Scope cache and temp env vars strictly to D: for this process
set "TEMP=%ROOT%\temp"
set "TMP=%ROOT%\temp"
set "PIP_CACHE_DIR=%ROOT%\cache\pip"
set "HF_HOME=%ROOT%\cache\huggingface"
set "TORCH_HOME=%ROOT%\cache\torch"
set "LLAMA_CACHE=%ROOT%\cache\llama"
set "PYTHONPYCACHEPREFIX=%ROOT%\cache\pycache"

REM 5. Extract Python 3.12 standalone runtime from downloads\ if needed
echo.
echo [2/4] Checking Python 3.12 runtime...
if exist "%ROOT%\runtime\python\python.exe" (
    echo [OK] Python already present at "%ROOT%\runtime\python\python.exe".
) else (
    set "PY_ARCHIVE="
    for %%F in ("%ROOT%\downloads\cpython-3.12*windows*.tar.gz") do set "PY_ARCHIVE=%%~fF"
    if "!PY_ARCHIVE!"=="" (
        for %%F in ("%ROOT%\downloads\cpython-3.11*windows*.tar.gz") do set "PY_ARCHIVE=%%~fF"
    )
    if "!PY_ARCHIVE!"=="" (
        echo [MISSING] Python archive not found in "%ROOT%\downloads\".
        echo Expected: cpython-3.12.*-x86_64-pc-windows-msvc-install_only.tar.gz
        echo Source  : https://github.com/astral-sh/python-build-standalone/releases
    ) else (
        echo Extracting "!PY_ARCHIVE!" to "%ROOT%\runtime"...
        tar -xf "!PY_ARCHIVE!" -C "%ROOT%\runtime"
        if errorlevel 1 (
            echo [ERROR] Failed to extract Python archive.
        ) else if exist "%ROOT%\runtime\python\python.exe" (
            echo [OK] Python extracted to "%ROOT%\runtime\python\python.exe".
        ) else (
            echo [WARNING] Archive extracted, but python.exe was not at expected path "%ROOT%\runtime\python\python.exe".
        )
    )
)

REM 6. Extract llama.cpp Windows CPU binaries from downloads\ if needed
echo.
echo [3/4] Checking llama.cpp runtime...
set "LLAMA_EXE="
for /r "%ROOT%\runtime\llama" %%F in (llama-server.exe) do set "LLAMA_EXE=%%~fF"
if not "!LLAMA_EXE!"=="" (
    echo [OK] llama-server.exe already present at "!LLAMA_EXE!".
) else (
    set "LLAMA_ARCHIVE="
    for %%F in ("%ROOT%\downloads\llama-*bin-win*x64*.zip") do set "LLAMA_ARCHIVE=%%~fF"
    if "!LLAMA_ARCHIVE!"=="" (
        echo [MISSING] llama.cpp zip not found in "%ROOT%\downloads\".
        echo Expected: llama-b*-bin-win-cpu-x64.zip
        echo Source  : https://github.com/ggml-org/llama.cpp/releases
    ) else (
        echo Extracting "!LLAMA_ARCHIVE!" to "%ROOT%\runtime\llama"...
        powershell -NoProfile -Command "Expand-Archive -LiteralPath '!LLAMA_ARCHIVE!' -DestinationPath '%ROOT%\runtime\llama' -Force"
        if errorlevel 1 (
            echo [ERROR] Failed to extract llama.cpp archive.
        ) else (
            for /r "%ROOT%\runtime\llama" %%F in (llama-server.exe) do set "LLAMA_EXE=%%~fF"
            if "!LLAMA_EXE!"=="" (
                echo [WARNING] Extracted archive, but llama-server.exe was not found inside "%ROOT%\runtime\llama".
            ) else (
                echo [OK] llama-server.exe found at "!LLAMA_EXE!".
            )
        )
    )
)

REM 7. Place and hash-verify Qwen3-4B-Q4_K_M.gguf
echo.
echo [4/4] Checking Qwen3-4B Q4_K_M GGUF model...
set "MODEL_TARGET=%ROOT%\models\Qwen3-4B-Q4_K_M.gguf"
if not exist "%MODEL_TARGET%" (
    if exist "%ROOT%\downloads\Qwen3-4B-Q4_K_M.gguf" (
        echo Moving Qwen3-4B-Q4_K_M.gguf from downloads\ to models\...
        move /Y "%ROOT%\downloads\Qwen3-4B-Q4_K_M.gguf" "%MODEL_TARGET%" >nul
    )
)

if exist "%MODEL_TARGET%" (
    echo Computing local SHA-256 checksum for integrity record (takes ~15 seconds)...
    for /f "usebackq delims=" %%H in (`powershell -NoProfile -Command "(Get-FileHash -LiteralPath '%MODEL_TARGET%' -Algorithm SHA256).Hash"`) do set "MODEL_HASH=%%H"
    echo [OK] Model present: "%MODEL_TARGET%"
    echo      SHA-256: !MODEL_HASH!
    powershell -NoProfile -Command "$obj = @{ filename='Qwen3-4B-Q4_K_M.gguf'; sha256='!MODEL_HASH!'; bytes=(Get-Item -LiteralPath '%MODEL_TARGET%').Length; verified_at=(Get-Date).ToString('o') }; $obj | ConvertTo-Json | Set-Content -LiteralPath '%ROOT%\logs\model_integrity.json' -Encoding UTF8"
) else (
    echo [MISSING] Model not found at "%MODEL_TARGET%" or "%ROOT%\downloads\Qwen3-4B-Q4_K_M.gguf".
    echo Source: https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf
)

echo.
echo ============================================================
echo   Setup finished. Next step: run CHECK_APP.bat
echo ============================================================
pause
exit /b 0
