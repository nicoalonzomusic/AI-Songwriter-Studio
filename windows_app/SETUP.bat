@echo off
setlocal EnableExtensions EnableDelayedExpansion

REM Resolve root directory relative to this script (handles spaces)
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

set "PINNED_LLAMA_ZIP=llama-b12628-bin-win-cpu-x64.zip"
set "SETUP_FAILED=0"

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
echo   - Windows OS pagefile/virtual memory and hardware drivers
echo   - Edge/Chrome browser profile and media playback buffer
echo   - Windows USB/MTP transfer buffer when copying from phone
echo   - Application-managed files, caches, and temp stay on D:\SongwriterAI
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
    exit /b 1
)

REM 3. Create D:\SongwriterAI folder structure
echo.
echo [1/5] Creating SongwriterAI folders on D:...
for %%D in (app assets bin runtime runtime\python runtime\llama runtime\foobar2000 models models\stt models\tts models\tts\chatterbox-turbo models\tts\kokoro-82m models\llm models\image models\image\flux2-klein-4b models\image\flux3-image-klein models\upscalers voices env cache cache\pip cache\huggingface cache\torch cache\llama cache\pycache temp projects logs downloads) do (
    if not exist "%ROOT%\%%D" (
        mkdir "%ROOT%\%%D"
        if errorlevel 1 (
            echo [ERROR] Failed to create "%ROOT%\%%D".
            pause
            exit /b 1
        )
    )
)

REM 4. Scope cache and temp env vars strictly to D: for this process
set "TEMP=%ROOT%\temp"
set "TMP=%ROOT%\temp"
set "PIP_CACHE_DIR=%ROOT%\cache\pip"
set "HF_HOME=%ROOT%\cache\huggingface"
set "TORCH_HOME=%ROOT%\cache\torch"
set "LLAMA_CACHE=%ROOT%\cache\llama"
set "PYTHONPYCACHEPREFIX=%ROOT%\cache\pycache"

REM 5. Extract and validate Python 3.12 x86_64 Windows runtime (no arbitrary architectures)
echo.
echo [2/5] Checking Python 3.12 x86_64 Windows runtime...
set "PY_EXE=%ROOT%\runtime\python\python.exe"
if not exist "%PY_EXE%" (
    set "PY_ARCHIVE="
    set "PY_COUNT=0"
    for %%F in ("%ROOT%\downloads\cpython-3.12.*-x86_64-pc-windows-msvc-install_only.tar.gz") do (
        set "PY_ARCHIVE=%%~fF"
        set /a PY_COUNT+=1
    )
    if !PY_COUNT! EQU 0 (
        echo [FAIL] Exact Python 3.12 Windows x86_64 archive not found in "%ROOT%\downloads\".
        echo Expected: cpython-3.12.*-x86_64-pc-windows-msvc-install_only.tar.gz
        echo Source  : https://github.com/astral-sh/python-build-standalone/releases
        set "SETUP_FAILED=1"
    ) else if !PY_COUNT! GTR 1 (
        echo [FAIL] Multiple matching Python archives found in "%ROOT%\downloads\". Keep only one valid Python 3.12 x86_64 archive.
        set "SETUP_FAILED=1"
    ) else (
        echo Extracting "!PY_ARCHIVE!" to "%ROOT%\runtime"...
        tar -xf "!PY_ARCHIVE!" -C "%ROOT%\runtime"
        if errorlevel 1 (
            echo [FAIL] Failed to extract Python archive.
            set "SETUP_FAILED=1"
        )
    )
)

if exist "%PY_EXE%" (
    "%PY_EXE%" -c "import sys, platform; assert sys.version_info[:2]==(3,12), f'Expected 3.12, got {sys.version}'; assert platform.machine().lower() in ('amd64','x86_64'), f'Expected x64, got {platform.machine()}'; assert sys.maxsize > 2**32, 'Expected 64-bit Python'"
    if errorlevel 1 (
        echo [FAIL] Python runtime failed 3.12 x86_64 validation at "%PY_EXE%".
        set "SETUP_FAILED=1"
    ) else (
        echo [OK] Verified Python 3.12 x86_64 at "%PY_EXE%".
    )
) else (
    echo [FAIL] Expected Python executable missing: "%PY_EXE%".
    set "SETUP_FAILED=1"
)

REM 6. Extract and validate pinned llama.cpp Windows x64 CPU release (no arbitrary ZIPs)
echo.
echo [3/5] Checking pinned llama.cpp Windows x64 CPU release (%PINNED_LLAMA_ZIP%)...
set "LLAMA_EXE="
for /r "%ROOT%\runtime\llama" %%F in (llama-server.exe) do set "LLAMA_EXE=%%~fF"
if "!LLAMA_EXE!"=="" (
    set "LLAMA_ARCHIVE=%ROOT%\downloads\%PINNED_LLAMA_ZIP%"
    if not exist "!LLAMA_ARCHIVE!" (
        echo [FAIL] Required pinned llama.cpp release not found:
        echo   "!LLAMA_ARCHIVE!"
        echo Do not rename or substitute arbitrary ZIPs.
        echo Source: https://github.com/ggml-org/llama.cpp/releases/download/b12628/%PINNED_LLAMA_ZIP%
        set "SETUP_FAILED=1"
    ) else (
        echo Extracting "!LLAMA_ARCHIVE!" to "%ROOT%\runtime\llama"...
        powershell -NoProfile -Command "Expand-Archive -LiteralPath '!LLAMA_ARCHIVE!' -DestinationPath '%ROOT%\runtime\llama' -Force"
        if errorlevel 1 (
            echo [FAIL] Failed to extract "%PINNED_LLAMA_ZIP%".
            set "SETUP_FAILED=1"
        ) else (
            for /r "%ROOT%\runtime\llama" %%F in (llama-server.exe) do set "LLAMA_EXE=%%~fF"
        )
    )
)

if "!LLAMA_EXE!"=="" (
    echo [FAIL] Expected executable llama-server.exe not found inside "%ROOT%\runtime\llama".
    set "SETUP_FAILED=1"
) else (
    REM Verify PE64 (0x8664 AMD64) machine header if Python is available
    if exist "%PY_EXE%" (
        "%PY_EXE%" -c "import struct; d=open(r'!LLAMA_EXE!','rb').read(4096); pe=struct.unpack_from('<I',d,60)[0]; m=struct.unpack_from('<H',d,pe+4)[0]; assert d[:2]==b'MZ' and m==0x8664, f'Unexpected PE machine 0x{m:x}'"
        if errorlevel 1 (
            echo [FAIL] llama-server.exe failed Windows x64 PE binary validation.
            set "SETUP_FAILED=1"
        ) else (
            echo [OK] Verified Windows x64 llama-server.exe at "!LLAMA_EXE!".
        )
    ) else (
        echo [OK] Found llama-server.exe at "!LLAMA_EXE!".
    )
)

REM 7. Place GGUF model (default or updated .gguf) and record SHA-256 checksum
echo.
echo [4/5] Checking GGUF AI model (default Qwen3-4B-Q4_K_M.gguf or any .gguf update)...
for %%M in ("%ROOT%\downloads\*.gguf") do (
    if not exist "%ROOT%\models\%%~nxM" (
        echo Moving %%~nxM from downloads\ to models\...
        move /Y "%%~fM" "%ROOT%\models\%%~nxM" >nul
        if errorlevel 1 (
            echo [FAIL] Could not move "%%~nxM" to "%ROOT%\models\%%~nxM".
            set "SETUP_FAILED=1"
        )
    )
)

set "MODEL_TARGET=%ROOT%\models\Qwen3-4B-Q4_K_M.gguf"
set "MODEL_NAME=Qwen3-4B-Q4_K_M.gguf"
if not exist "%MODEL_TARGET%" (
    set "MODEL_TARGET="
    set "MODEL_NAME="
    for /f "delims=" %%F in ('dir /b /a-d /o-d "%ROOT%\models\*.gguf" 2^>nul') do (
        if "!MODEL_TARGET!"=="" (
            set "MODEL_TARGET=%ROOT%\models\%%F"
            set "MODEL_NAME=%%F"
        )
    )
)

if defined MODEL_TARGET (
    if exist "!MODEL_TARGET!" (
        echo Active GGUF model found: "!MODEL_NAME!"
        echo Computing local SHA-256 checksum ^(takes ~15 seconds^)...
        set "SW_SETUP_ROOT=%ROOT%"
        set "SW_MODEL_TARGET=!MODEL_TARGET!"
        set "SW_MODEL_NAME=!MODEL_NAME!"
        for /f "usebackq delims=" %%H in (`powershell -NoProfile -Command "(Get-FileHash -LiteralPath $env:SW_MODEL_TARGET -Algorithm SHA256).Hash"`) do set "MODEL_HASH=%%H"
        if "!MODEL_HASH!"=="" (
            echo [FAIL] Failed to compute SHA-256 checksum for "!MODEL_TARGET!".
            set "SETUP_FAILED=1"
        ) else (
            set "SW_MODEL_HASH=!MODEL_HASH!"
            powershell -NoProfile -Command "$root=$env:SW_SETUP_ROOT; $modelPath=$env:SW_MODEL_TARGET; $modelName=$env:SW_MODEL_NAME; $hash=$env:SW_MODEL_HASH; $manifestPath=Join-Path $root 'manifests\models.json'; $manifest=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json; $expected=$null; if ($modelName -eq $manifest.default_lyric_model.filename) { $expected=$manifest.default_lyric_model.expected_sha256 }; $verified=$false; $status='checksum recorded; integrity not verified'; if ($expected -and ($expected -ne '')) { if ($expected.ToUpper() -eq $hash.ToUpper()) { $verified=$true; $status='integrity verified' } else { Write-Error 'Model SHA-256 mismatch against expected_sha256 in manifests/models.json'; exit 2 } }; $obj=@{ filename=$modelName; sha256=$hash; expected_sha256=$expected; verified_against_expected=$verified; status=$status; bytes=(Get-Item -LiteralPath $modelPath).Length; recorded_at=(Get-Date).ToString('o') }; $obj | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'logs\model_integrity.json') -Encoding UTF8; if ($modelName -ne $manifest.default_lyric_model.filename) { @{ filename=$modelName; updated_at=(Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'models\active_model.json') -Encoding UTF8 }; Write-Host ('[INFO] Model: ' + $modelName + ' | Status: ' + $status + ' (SHA-256: ' + $hash + ')')"
            if errorlevel 1 (
                echo [FAIL] Model checksum verification failed.
                set "SETUP_FAILED=1"
            )
        )
    ) else (
        echo [FAIL] No .gguf model found in "%ROOT%\models\" or "%ROOT%\downloads\".
        echo Default Source: https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf
        set "SETUP_FAILED=1"
    )
) else (
    echo [FAIL] No .gguf model found in "%ROOT%\models\" or "%ROOT%\downloads\".
    echo Default Source: https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf
    set "SETUP_FAILED=1"
)

REM 8. Install official Foobar2000 v2.x x64 in portable mode on D: + optional foo_beefweb REST bridge
echo.
echo [5/5] Checking Foobar2000 v2.x x64 portable audio engine on D:...
set "FB_DIR=%ROOT%\runtime\foobar2000"
set "FB_EXE=%FB_DIR%\foobar2000.exe"
if not exist "%FB_EXE%" (
    set "FB_INSTALLER="
    for /f "delims=" %%F in ('dir /b /a-d /o-d "%ROOT%\downloads\foobar2000-x64_v2*.exe" 2^>nul') do (
        if "!FB_INSTALLER!"=="" set "FB_INSTALLER=%ROOT%\downloads\%%F"
    )
    if "!FB_INSTALLER!"=="" (
        for /f "delims=" %%F in ('dir /b /a-d /o-d "%ROOT%\downloads\foobar2000_v2*.exe" 2^>nul') do (
            if "!FB_INSTALLER!"=="" set "FB_INSTALLER=%ROOT%\downloads\%%F"
        )
    )
    if defined FB_INSTALLER (
        echo Installing Foobar2000 silently to "%FB_DIR%" ^(portable D: mode^)...
        if not exist "%FB_DIR%" mkdir "%FB_DIR%" >nul 2>&1
        type nul > "%FB_DIR%\portable_mode_enabled"
        start /wait "" "!FB_INSTALLER!" /S /D=%FB_DIR%
        if not exist "%FB_EXE%" (
            echo [WARN] Foobar2000 installer finished without finding "%FB_EXE%".
        )
    )
)

if exist "%FB_EXE%" (
    if not exist "%FB_DIR%\portable_mode_enabled" type nul > "%FB_DIR%\portable_mode_enabled"
    if exist "%PY_EXE%" (
        "%PY_EXE%" -c "import struct; d=open(r'%FB_EXE%','rb').read(4096); pe=struct.unpack_from('<I',d,60)[0]; m=struct.unpack_from('<H',d,pe+4)[0]; assert d[:2]==b'MZ' and m==0x8664, f'Unexpected PE machine 0x{m:x}'"
        if errorlevel 1 (
            echo [WARN] foobar2000.exe is not Windows x64 ^(expected 64-bit build from foobar2000.org^).
        ) else (
            echo [OK] Verified Windows x64 portable foobar2000.exe at "%FB_EXE%".
        )
    ) else (
        echo [OK] Found portable foobar2000.exe at "%FB_EXE%".
    )
    set "BEEF_PKG="
    for /f "delims=" %%B in ('dir /b /a-d /o-d "%ROOT%\downloads\foo_beefweb*.fb2k-component" "%ROOT%\downloads\foo_beefweb*.zip" 2^>nul') do (
        if "!BEEF_PKG!"=="" set "BEEF_PKG=%ROOT%\downloads\%%B"
    )
    if defined BEEF_PKG (
        set "SW_BEEF_PKG=!BEEF_PKG!"
        set "SW_BEEF_DEST=%FB_DIR%\profile\user-components-x64\foo_beefweb"
        powershell -NoProfile -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; $dest=$env:SW_BEEF_DEST; New-Item -ItemType Directory -Force -Path $dest | Out-Null; $zip=[System.IO.Compression.ZipFile]::OpenRead($env:SW_BEEF_PKG); try { $x64Dll=$zip.Entries | Where-Object { $_.FullName -ieq 'x64/foo_beefweb.dll' -or $_.FullName -like 'x64/*' }; if ($x64Dll) { foreach ($e in $x64Dll) { if (-not $e.FullName.EndsWith('/')) { $name=Split-Path $e.FullName -Leaf; [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, (Join-Path $dest $name), $true) } } } else { $rootDll=$zip.Entries | Where-Object { $_.FullName -ieq 'foo_beefweb.dll' }; foreach ($e in $rootDll) { [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, (Join-Path $dest 'foo_beefweb.dll'), $true) } }; $webEntries=$zip.Entries | Where-Object { $_.FullName -like 'beefweb.root/*' -and -not $_.FullName.EndsWith('/') }; foreach ($e in $webEntries) { $rel=$e.FullName.Replace('/', '\'); $outPath=Join-Path $dest $rel; New-Item -ItemType Directory -Force -Path (Split-Path $outPath -Parent) | Out-Null; [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, $outPath, $true) } } finally { $zip.Dispose() }"
        if exist "%FB_DIR%\profile\user-components-x64\foo_beefweb\foo_beefweb.dll" (
            if exist "%PY_EXE%" (
                "%PY_EXE%" -c "import struct; d=open(r'%FB_DIR%\profile\user-components-x64\foo_beefweb\foo_beefweb.dll','rb').read(4096); pe=struct.unpack_from('<I',d,60)[0]; m=struct.unpack_from('<H',d,pe+4)[0]; assert d[:2]==b'MZ' and m==0x8664, f'Unexpected DLL PE machine 0x{m:x}'"
                if errorlevel 1 (
                    echo [WARN] foo_beefweb.dll is not 64-bit x64 ^(expected x64/foo_beefweb.dll from foo_beefweb component^).
                ) else (
                    echo [OK] Verified and installed x64 foo_beefweb REST bridge for full Foobar2000 seek/volume/loop sync.
                )
            ) else (
                echo [OK] Installed foo_beefweb x64 REST bridge for full Foobar2000 seek/volume/loop sync.
            )
        ) else (
            echo [WARN] Extracted foo_beefweb archive, verify foo_beefweb.dll inside "%FB_DIR%\profile\user-components-x64\foo_beefweb".
        )
    ) else if exist "%FB_DIR%\profile\user-components-x64\foo_beefweb\foo_beefweb.dll" (
        echo [OK] Verified foo_beefweb x64 component installed.
    ) else (
        echo [INFO] foo_beefweb not found yet ^(running Foobar2000 in CLI mode^). Download from https://www.foobar2000.org/components/view/foo_beefweb into downloads\ for full seek/volume sync.
    )
    if exist "%FB_DIR%\profile\user-components-x64\foo_beefweb\foo_beefweb.dll" (
        if not exist "%FB_DIR%\profile\beefweb\config.json" (
            set "SW_BEEF_CFG=%FB_DIR%\profile\beefweb\config.json"
            powershell -NoProfile -Command "$p=$env:SW_BEEF_CFG; New-Item -ItemType Directory -Force -Path (Split-Path $p -Parent) | Out-Null; $cfg=@{ port=8880; allowRemote=$false; authRequired=$false; permissions=@{ changePlaylists=$true; changeOutput=$true; changeClientConfig=$true } }; $cfg | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $p -Encoding UTF8"
            echo [OK] Configured foo_beefweb strictly on loopback 127.0.0.1:8880.
        )
    )
) else (
    echo [INFO] Foobar2000 x64 not yet in "%FB_DIR%" ^(browser bit-transparent audio fallback remains active^).
    echo       Place foobar2000-x64_v2*.exe ^(from https://www.foobar2000.org/windows^) and optional foo_beefweb*.fb2k-component in "%ROOT%\downloads\" and re-run SETUP.bat.
)

REM 9. Install Studio DAW audio, MIDI & AI-pitch packages strictly onto D:
if exist "%PY_EXE%" (
    if exist "%ROOT%\requirements.txt" (
        echo.
        echo [Studio DAW] Checking pedalboard, sounddevice, soundfile, numpy, onnxruntime, mido, python-rtmidi on D:...
        "%PY_EXE%" -c "import pedalboard, sounddevice, soundfile, numpy, onnxruntime, mido, rtmidi" >nul 2>&1
        if errorlevel 1 (
            if exist "%ROOT%\downloads\wheels" (
                echo Installing Studio DAW packages from offline "%ROOT%\downloads\wheels"...
                "%PY_EXE%" -m pip install --no-index --find-links "%ROOT%\downloads\wheels" --cache-dir "%PIP_CACHE_DIR%" -r "%ROOT%\requirements.txt"
            ) else (
                echo Installing Studio DAW packages from requirements.txt using cache on D:...
                "%PY_EXE%" -m pip install --cache-dir "%PIP_CACHE_DIR%" -r "%ROOT%\requirements.txt"
            )
            if errorlevel 1 (
                echo [WARN] Optional Studio DAW pip packages not installed yet ^(built-in DSP, WAV capture, and YIN fallback remain available; stage offline wheels in downloads\wheels\ or run with internet once^).
            ) else (
                echo [OK] Studio DAW packages installed on D:.
            )
        ) else (
            echo [OK] Studio DAW packages already ready.
        )
    )
)

REM 10. Generate app_icon.ico, create Desktop Shortcut, and register .aisong File Association (HKCU)
echo.
echo [6/6] Configuring Desktop Icon and .aisong File Association...
set "ICON_PATH=%ROOT%\assets\app_icon.ico"
if exist "%PY_EXE%" (
    pushd "%ROOT%"
    "%PY_EXE%" -m app.icon_generator >nul 2>&1
    popd
)
if exist "%ICON_PATH%" (
    set "SW_ICON_PATH=%ICON_PATH%"
    set "SW_START_BAT=%ROOT%\START_APP.bat"
    set "SW_ROOT_DIR=%ROOT%"
    powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $desk = [Environment]::GetFolderPath('Desktop'); $lnk = $ws.CreateShortcut((Join-Path $desk 'AI Songwriter Studio.lnk')); $lnk.TargetPath = $env:SW_START_BAT; $lnk.WorkingDirectory = $env:SW_ROOT_DIR; $lnk.IconLocation = ($env:SW_ICON_PATH + ',0'); $lnk.Description = 'Launch AI Songwriter Studio'; $lnk.Save(); Write-Host '[OK] Created Desktop shortcut: AI Songwriter Studio.lnk'"
    reg add "HKCU\Software\Classes\.aisong" /ve /d "SongwriterAI.Session" /f >nul 2>&1
    reg add "HKCU\Software\Classes\SongwriterAI.Session" /ve /d "AI Songwriter Studio Session" /f >nul 2>&1
    reg add "HKCU\Software\Classes\SongwriterAI.Session\DefaultIcon" /ve /d "\"%ICON_PATH%\",0" /f >nul 2>&1
    reg add "HKCU\Software\Classes\SongwriterAI.Session\shell\open\command" /ve /d "\"%ROOT%\START_APP.bat\" \"%%1\"" /f >nul 2>&1
    if errorlevel 1 (
        echo [WARN] Could not register .aisong association in HKCU.
    ) else (
        echo [OK] Registered .aisong file association -> Double-clicking .aisong files opens them in AI Songwriter Studio.
    )
) else (
    echo [WARN] app_icon.ico not found at "%ICON_PATH%". Run "%PY_EXE% -m app.icon_generator" once Python is ready.
)

REM 11. Optional Offline Local Image Engine (stable-diffusion.cpp + FLUX.2 [klein] 4B + FLUX.3 Image Klein + RealESRGAN 4K)
echo.
echo [Optional] Local Offline Image Generation ^& 4K Editing (D:\SongwriterAI only)
echo   - Binary folder       : "%ROOT%\bin\" (sd-cli.exe CUDA/Vulkan Windows x64)
echo   - Default model slot  : "%ROOT%\models\image\flux2-klein-4b\" (FLUX.2 [klein] 4B GGUF + Qwen3-4B + flux2_ae.safetensors)
echo   - Optional high-detail: "%ROOT%\models\image\flux3-image-klein\" (FLUX.3 Image Klein GGUF + Qwen3-VL-4B)
echo   - 4K Upscaler folder  : "%ROOT%\models\upscalers\" (RealESRGAN_x4plus.pth)
set /p "INSTALL_SD=Set up / download stable-diffusion.cpp + FLUX.2 [klein] 4B + RealESRGAN 4K onto D:? [Y/N]: "
if /I "%INSTALL_SD%"=="Y" (
    set "SW_IMG_ROOT=%ROOT%"
    echo.
    echo [1/3] Checking stable-diffusion.cpp (sd-cli.exe) in "%ROOT%\bin\"...
    if not exist "%ROOT%\bin\sd-cli.exe" (
        echo Place the latest Windows x64 CUDA or Vulkan release zip of stable-diffusion.cpp inside "%ROOT%\downloads\"
        echo Release page: https://github.com/leejet/stable-diffusion.cpp/releases
        for %%Z in ("%ROOT%\downloads\sd-*-bin-win-*.zip") do (
            echo Extracting "%%~fZ" to "%ROOT%\bin\"...
            powershell -NoProfile -Command "Expand-Archive -LiteralPath '%%~fZ' -DestinationPath '%ROOT%\bin' -Force"
        )
        if not exist "%ROOT%\bin\sd-cli.exe" (
            echo Attempting download of latest Windows Vulkan/CUDA release metadata from GitHub...
            powershell -NoProfile -Command "try { $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/leejet/stable-diffusion.cpp/releases/latest' -Headers @{ 'User-Agent'='SongwriterAI-Setup' }; $asset = $rel.assets | Where-Object { $_.name -match 'win.*(vulkan|cuda).*x64.*\.zip$' } | Select-Object -First 1; if ($asset) { $zip = Join-Path $env:SW_IMG_ROOT ('downloads\' + $asset.name); Write-Host ('Downloading ' + $asset.name + ' to D:...'); Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip; Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $env:SW_IMG_ROOT 'bin') -Force; Write-Host '[OK] Extracted sd-cli.exe to D:\SongwriterAI\bin\' } else { Write-Host '[INFO] Download manually from https://github.com/leejet/stable-diffusion.cpp/releases into D:\SongwriterAI\downloads\' } } catch { Write-Host ('[INFO] Offline or GitHub unreachable: ' + $_.Exception.Message) }"
        )
    ) else (
        echo [OK] Found "%ROOT%\bin\sd-cli.exe".
    )

    echo.
    echo [2/3] FLUX.2 [klein] 4B (Default Slot) + RealESRGAN 4x Upscaler on D:...
    powershell -NoProfile -Command "try { $ups = Join-Path $env:SW_IMG_ROOT 'models\upscalers\RealESRGAN_x4plus.pth'; if (-not (Test-Path $ups)) { Write-Host 'Downloading RealESRGAN_x4plus.pth to D:\SongwriterAI\models\upscalers\...'; Invoke-WebRequest -Uri 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth' -OutFile $ups }; Write-Host '[OK] RealESRGAN_x4plus.pth ready.' } catch { Write-Host ('[INFO] Download RealESRGAN_x4plus.pth manually to models\upscalers\: ' + $_.Exception.Message) }"
    powershell -NoProfile -Command "Write-Host 'Place FLUX.2 [klein] 4B GGUF files in D:\SongwriterAI\models\image\flux2-klein-4b\:'; Write-Host '  - flux2-klein-4b-Q4_K_M.gguf (or matching .gguf)'; Write-Host '  - Qwen3-4B-Q4_K_M.gguf (auto-reuses models\llm\Qwen3-4B*.gguf if present)'; Write-Host '  - flux2_ae.safetensors'"
    set /p "DL_FLUX2=Attempt direct Hugging Face download for FLUX.2 [klein] 4B + VAE now? [Y/N]: "
    if /I "!DL_FLUX2!"=="Y" (
        powershell -NoProfile -Command "try { $d = Join-Path $env:SW_IMG_ROOT 'models\image\flux2-klein-4b'; Invoke-WebRequest -Uri 'https://huggingface.co/unsloth/FLUX.2-klein-4B-GGUF/resolve/main/flux-2-klein-4b-Q4_K_M.gguf' -OutFile (Join-Path $d 'flux2-klein-4b-Q4_K_M.gguf'); Invoke-WebRequest -Uri 'https://huggingface.co/Comfy-Org/flux2-dev/resolve/main/split_files/vae/flux2-vae.safetensors' -OutFile (Join-Path $d 'flux2_ae.safetensors'); Write-Host '[OK] FLUX.2 [klein] 4B downloaded to D:.' } catch { Write-Host ('[INFO] Download failed or URL changed; place GGUF + flux2_ae.safetensors manually into models\image\flux2-klein-4b\: ' + $_.Exception.Message) }"
    )

    echo.
    echo [3/3] Optional High-Detail Slot: FLUX.3 Image Klein (5.6B, Q4_K_M, up to 10 refs)
    set /p "DL_FLUX3=Create/download FLUX.3 Image Klein GGUF instructions for D:\SongwriterAI\models\image\flux3-image-klein\? [Y/N]: "
    if /I "!DL_FLUX3!"=="Y" (
        echo Place these files in "%ROOT%\models\image\flux3-image-klein\":
        echo   - flux3_image_klein-Q4_K_M.gguf
        echo   - Qwen3-VL-4B-Q4_K_M.gguf
        echo   - flux2_ae.safetensors ^(auto-shared from flux2-klein-4b\ if already present^)
    )
)

REM 12. Optional Offline Speech-to-Text (faster-whisper large-v3-turbo int8 + sounddevice on D:\SongwriterAI\models\stt\)
echo.
echo [Optional] Offline Transcribe Audio Engine (faster-whisper large-v3-turbo int8 on D:)
echo   - STT model folder    : "%ROOT%\models\stt\faster-whisper-large-v3-turbo-int8\"
echo   - Zero API cost ($0), unlimited, 100%% offline (CUDA GTX 1060 3GB with auto CPU RAM fallback)
echo   - Auto-detects Apollo Twin USB / pro audio interfaces via sounddevice (WASAPI)
set /p "INSTALL_STT=Install faster-whisper + download large-v3-turbo (int8) onto D:\SongwriterAI\models\stt\? [Y/N]: "
if /I "%INSTALL_STT%"=="Y" (
    if exist "%PY_EXE%" (
        echo Installing faster-whisper and sounddevice into D: Python runtime...
        "%PY_EXE%" -m pip install --cache-dir "%PIP_CACHE_DIR%" faster-whisper sounddevice
        if errorlevel 1 (
            echo [WARN] Could not install faster-whisper/sounddevice now. Run with internet once or stage wheels in downloads\wheels\.
        ) else (
            echo [OK] faster-whisper and sounddevice installed on D:.
            set "SW_STT_DIR=%ROOT%\models\stt\faster-whisper-large-v3-turbo-int8"
            "%PY_EXE%" -c "import os; from huggingface_hub import snapshot_download; d=os.environ['SW_STT_DIR']; os.makedirs(d, exist_ok=True); snapshot_download(repo_id='Systran/faster-whisper-large-v3-turbo', local_dir=d, local_dir_use_symlinks=False); print('[OK] Downloaded faster-whisper-large-v3-turbo to', d)"
            if errorlevel 1 (
                echo [WARN] Model download failed or offline. Drop any CTranslate2 faster-whisper folder ^(containing model.bin^) into "%ROOT%\models\stt\".
            )
        )
    ) else (
        echo [WARN] Python runtime missing at "%PY_EXE%". Complete step 2 first.
    )
)

REM 13. Optional Offline Create Voice Engine (Chatterbox-Turbo 350M strictly on D:\SongwriterAI\)
echo.
echo [Optional] Offline Create Voice Engine (Chatterbox-Turbo 350M on D:)
echo   - Model weights folder : "%ROOT%\models\tts\chatterbox-turbo\"
echo   - Global voices folder : "%ROOT%\voices\"
echo   - License              : MIT (ResembleAI/chatterbox-turbo, 350M single-step distilled)
echo   - Zero API cost ($0), unlimited, 100%% offline (GTX 1060 3GB VRAM guard + auto CPU RAM fallback)
set /p "INSTALL_TURBO=Install chatterbox-tts + download Chatterbox-Turbo (350M) onto D:\SongwriterAI\models\tts\chatterbox-turbo\? [Y/N]: "
if /I "%INSTALL_TURBO%"=="Y" (
    if exist "%PY_EXE%" (
        echo Installing chatterbox-tts and Hugging Face Hub into D: Python runtime...
        "%PY_EXE%" -m pip install --cache-dir "%PIP_CACHE_DIR%" chatterbox-tts huggingface_hub soundfile
        if errorlevel 1 (
            echo [WARN] Could not install chatterbox-tts now. Run with internet once or stage wheels in downloads\wheels\.
        ) else (
            echo [OK] chatterbox-tts installed on D:.
            set "SW_TURBO_DIR=%ROOT%\models\tts\chatterbox-turbo"
            "%PY_EXE%" -c "import os; from huggingface_hub import snapshot_download; d=os.environ['SW_TURBO_DIR']; os.makedirs(d, exist_ok=True); snapshot_download(repo_id='ResembleAI/chatterbox-turbo', local_dir=d, local_dir_use_symlinks=False); print('[OK] Downloaded ResembleAI/chatterbox-turbo weights to', d)"
            if errorlevel 1 (
                echo [WARN] Model download failed or offline. Place ResembleAI/chatterbox-turbo weights directly into "%ROOT%\models\tts\chatterbox-turbo\".
            )
        )
    ) else (
        echo [WARN] Python runtime missing at "%PY_EXE%". Complete step 2 first.
    )
)

echo.
if "%SETUP_FAILED%"=="1" (
    echo ============================================================
    echo   [FAIL] Setup did NOT complete. Fix the errors above.
    echo ============================================================
    pause
    exit /b 1
)

echo ============================================================
echo   [OK] Milestone 1 setup ready. Next step: run CHECK_APP.bat
echo ============================================================
pause
exit /b 0
