# SongwriterAI — AI Songwriter Studio (Milestone 1)

A local-first, offline lyric-writing studio for Windows 11 x64, designed to run from `D:\SongwriterAI` with zero paid APIs and zero cloud AI dependencies.

## Hardware Target
- **OS:** Windows 11 x64
- **CPU:** Intel Core i7-8700 (CPU-first inference via AVX2)
- **RAM:** 32 GB DDR4
- **GPU:** NVIDIA GTX 1060 3 GB VRAM (unused in Milestone 1; 3 GB VRAM is too small for reliable full-context GPU offload of Qwen3-4B Q4_K_M + KV cache, so CPU inference is the safe default)

## Directory Layout (`D:\SongwriterAI`)
- `app\` — Python stdlib backend (`http.server` on `127.0.0.1:8765`) and local dark-mode studio UI
- `runtime\` — Portable Python 3.12 (`runtime\python`) and pinned `llama.cpp` `b12628` Windows x64 CPU binaries (`runtime\llama`)
- `models\` — Local GGUF model weights (`Qwen3-4B-Q4_K_M.gguf`)
- `env\` — Reserved for isolated Python virtual environment (Milestones 2+)
- `cache\` — Process-scoped caches (`pip`, `huggingface`, `torch`, `llama`, `pycache`)
- `temp\` — Application-managed temporary files (`TEMP` / `TMP` scoped here)
- `projects\` — Saved songwriting projects and imported instrumentals
- `logs\` — Application logs, `llama_server.log`, and `model_integrity.json`
- `downloads\` — Phone-transferred archives before extraction by `SETUP.bat`

## Offline Phone-to-PC Setup (No PC Hotspot Data Needed for Milestone 1)
Milestone 1's Python backend uses **only the Python 3.12 standard library**, so **no `pip install` downloads are required on your PC**.

1. Download the 3 exact files listed in `manifests/download_checklist.md` on your Samsung Galaxy S9.
2. Connect your phone to your PC via USB and copy the 3 downloaded files into `D:\SongwriterAI\downloads\`.
3. Double-click `SETUP.bat` (exits with code 1 if any required file, extraction, or architecture check fails).
4. Double-click `CHECK_APP.bat` to verify D: storage, paths, runtime checks, and unit/mocked tests.
5. Double-click `START_APP.bat` to launch the local studio at `http://127.0.0.1:8765`.

## What Still Writes Small Amounts to C:
Even with all application-managed files, caches, and temp directories directed to `D:\SongwriterAI`:
- Windows OS virtual memory / pagefile lives on `C:` unless configured otherwise in Windows.
- Your web browser (Edge/Chrome) keeps its user profile and HTTP/media playback buffer on `C:`.
- Windows USB/MTP file transfer or Windows Defender scanning may buffer briefly on `C:` during copy.
- Hardware/audio drivers operate from `C:\Windows\System32`.

## Updating or Swapping AI Models Anytime
You can upgrade or replace the local AI model whenever you want without reinstalling:
1. Copy any newer `.gguf` model file into `D:\SongwriterAI\models\` (for example a newer Qwen GGUF or Llama GGUF).
2. Open the **Diagnostics** tab in the app, click **Refresh Model List**, choose the model, and click **Switch Active Model** (the app automatically restarts `llama-server.exe` on the new weights).
3. You can also place a new `.gguf` in `D:\SongwriterAI\downloads\` and re-run `SETUP.bat`—it automatically moves it into `D:\SongwriterAI\models\`, records its SHA-256, and activates it if `Qwen3-4B-Q4_K_M.gguf` was replaced.
4. Hardware note for your GTX 1060 3 GB / 32 GB DDR4: CPU mode (`-ngl 0`, 6 threads) safely supports any ~2 GB–12 GB GGUF model inside your 32 GB system RAM without crashing the 3 GB VRAM GPU.

We do not claim absolutely zero `C:` writes by Windows itself; all application-managed files, caches, and temp files stay on `D:\SongwriterAI`.

