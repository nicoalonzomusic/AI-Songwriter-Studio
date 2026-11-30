@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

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
    echo [ERROR] Python not found at "%PYTHON_EXE%".
    echo Run SETUP.bat first.
    pause
    exit /b 1
)

echo ============================================================
echo   SongwriterAI - System Check & Unit Tests
echo ============================================================
echo.

pushd "%ROOT%"
"%PYTHON_EXE%" -m app.diagnostics --cli
echo.
echo Running unit and mocked integration tests...
"%PYTHON_EXE%" -m unittest discover -s tests -v
popd

echo.
pause
exit /b 0
