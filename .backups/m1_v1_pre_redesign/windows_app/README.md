# SongwriterAI (Milestone 1 — Offline Windows Lyric Studio)

A local-first, offline lyric-writing assistant for Windows 11 x64, designed to run entirely from `D:\SongwriterAI` with zero paid APIs and zero cloud AI dependencies.

## Hardware Target
- **OS:** Windows 11 x64
- **CPU:** Intel Core i7-8700 (CPU-first inference via AVX2)
- **RAM:** 32 GB DDR4
- **GPU:** NVIDIA GTX 1060 3 GB VRAM (optional/unused in Milestone 1; 3 GB VRAM is too small for reliable full-context GPU offload of Qwen3-4B Q4_K_M + KV cache, so CPU inference is used first)

## Directory Layout (`D:\SongwriterAI`)
- `app\` — Python backend (`http.server` on `127.0.0.1:8765`) and local HTML/CSS/JS studio UI
- `runtime\` — Portable Python 3.12 (`runtime\python`) and `llama.cpp` Windows CPU binaries (`runtime\llama`)
- `models\` — Verified local GGUF model weights (`Qwen3-4B-Q4_K_M.gguf`)
- `env\` — Reserved for isolated Python virtual environment (Milestones 2+)
- `cache\` — Process-scoped caches (`pip`, `huggingface`, `torch`, `llama`, `pycache`)
- `temp\` — Application-managed temporary files (`TEMP` / `TMP` scoped here)
- `projects\` — Saved songwriting projects and imported instrumentals
- `logs\` — Application and `llama-server.exe` logs
- `downloads\` — Phone-transferred archives before extraction by `SETUP.bat`

## Offline Phone-to-PC Setup (No PC Hotspot Data Needed for Milestone 1)
Milestone 1's Python backend uses **only the Python 3.12 standard library**, so **no `pip install` downloads are required on your PC**.

1. Download the 3 files listed in `manifests/download_checklist.md` on your Samsung Galaxy S9.
2. Connect your phone to your PC via USB and copy the 3 downloaded files into `D:\SongwriterAI\downloads\`.
3. Double-click `SETUP.bat` (does not require Administrator privileges).
4. Double-click `CHECK_APP.bat` to verify D: storage, paths, and runtime files.
5. Double-click `START_APP.bat` to launch the local studio at `http://127.0.0.1:8765`.

## What Still Writes Small Amounts to C:
Even with all application paths, caches, and temp directories directed to `D:\SongwriterAI`:
- Windows OS virtual memory / pagefile lives on `C:` unless configured otherwise in Windows.
- Your web browser (Edge/Chrome) keeps its user profile and standard HTTP/media playback cache on `C:`.
- Windows USB/MTP file transfer or Defender scanning may buffer briefly on `C:` during copy.
- Hardware/audio drivers operate from `C:\Windows\System32`.

All Python binaries, model weights, caches, logs, temp files, and projects stay on `D:\SongwriterAI`.
