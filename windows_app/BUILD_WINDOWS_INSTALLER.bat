@echo off
setlocal enabledelayedexpansion

REM ============================================================================
REM AI Songwriter Studio - Self-Contained Windows 11 x64 Installer Builder
REM Stages bundled Python 3.11 + CPU Torch + Chatterbox Nano + Kokoro 82M ONNX
REM and produces an offline NSIS installer defaulting to D:\MyAIApplication
REM ============================================================================

set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"

REM Keep ALL build caches off C: (uses sibling build cache on D: when run on D:)
set "BUILD_CACHE=%ROOT_DIR%\.build_cache"
set "TEMP=%BUILD_CACHE%\tmp"
set "TMP=%BUILD_CACHE%\tmp"
set "PIP_CACHE_DIR=%BUILD_CACHE%\pip"
set "HF_HOME=%BUILD_CACHE%\hf"
set "TORCH_HOME=%BUILD_CACHE%\torch"
set "npm_config_cache=%BUILD_CACHE%\npm"
set "ELECTRON_BUILDER_CACHE=%BUILD_CACHE%\electron_builder"
set "PYTHONNOUSERSITE=1"

mkdir "%TEMP%" 2>nul
mkdir "%PIP_CACHE_DIR%" 2>nul
mkdir "%HF_HOME%" 2>nul
mkdir "%TORCH_HOME%" 2>nul
mkdir "%ROOT_DIR%\runtime\python" 2>nul

echo [1/5] Preparing standalone embeddable Python 3.11.9 x64...
set "PY_DIR=%ROOT_DIR%\runtime\python"
set "PY_EXE=%PY_DIR%\python.exe"
if not exist "%PY_EXE%" (
  powershell -NoProfile -Command ^
    "$ProgressPreference='SilentlyContinue'; " ^
    "Invoke-WebRequest -Uri 'https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip' -OutFile '%BUILD_CACHE%\python-embed.zip'; " ^
    "Expand-Archive -Path '%BUILD_CACHE%\python-embed.zip' -DestinationPath '%PY_DIR%' -Force; " ^
    "$pth = Get-ChildItem '%PY_DIR%\python*._pth' | Select-Object -First 1; " ^
    "(Get-Content $pth.FullName) -replace '#import site','import site' | Set-Content $pth.FullName; " ^
    "Add-Content $pth.FullName '..\..'; " ^
    "Invoke-WebRequest -Uri 'https://bootstrap.pypa.io/get-pip.py' -OutFile '%BUILD_CACHE%\get-pip.py'"
  "%PY_EXE%" "%BUILD_CACHE%\get-pip.py" --no-warn-script-location
)

echo [2/5] Installing CPU-only PyTorch 2.6.0 & offline TTS dependencies...
"%PY_EXE%" -m pip install --upgrade pip setuptools wheel
"%PY_EXE%" -m pip install --index-url https://download.pytorch.org/whl/cpu torch==2.6.0 torchaudio==2.6.0
"%PY_EXE%" -m pip install -r "%ROOT_DIR%\requirements.txt"

echo [3/5] Staging & SHA256-verifying Chatterbox Nano + Kokoro 82M ONNX models...
"%PY_EXE%" "%ROOT_DIR%\STAGE_OFFLINE_MODELS.py" --dest "%ROOT_DIR%"
if errorlevel 1 (
  echo ERROR: Offline voice model staging or SHA256 check failed.
  exit /b 1
)

echo [4/5] Installing Electron & electron-builder...
pushd "%ROOT_DIR%\electron"
call npm install
if errorlevel 1 (
  popd
  echo ERROR: npm install in electron\ failed.
  exit /b 1
)

echo [5/5] Building Windows 11 x64 NSIS Installer (default: D:\MyAIApplication)...
call npm run dist
if errorlevel 1 (
  popd
  echo ERROR: electron-builder failed.
  exit /b 1
)
popd

echo.
echo SUCCESS! Installer generated under: "%ROOT_DIR%\dist_installer"
echo Default install path: D:\MyAIApplication (100%% offline, zero C: writes).
endlocal
