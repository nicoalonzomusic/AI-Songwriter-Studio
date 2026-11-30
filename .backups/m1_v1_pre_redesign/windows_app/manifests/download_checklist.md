# Official Phone-to-PC Download Checklist (Milestone 1)

Download these **3 files** on your Samsung Galaxy S9 (unlimited mobile data), then copy them via USB cable into:
`D:\SongwriterAI\downloads\`

| # | Item | Official Source Link | File Pattern to Download | Approx. Download Size | Installed Size | License | Purpose |
|---|---|---|---|---|---|---|---|
| 1 | **Portable Python 3.12** | https://github.com/astral-sh/python-build-standalone/releases | `cpython-3.12.*-x86_64-pc-windows-msvc-install_only.tar.gz` (pick latest 3.12 release for `x86_64-pc-windows-msvc-install_only.tar.gz`) | ~28 MB | ~90 MB | PSF-2.0 | Isolated Python 3.12 runtime on `D:\SongwriterAI\runtime\python` |
| 2 | **llama.cpp CPU (Windows x64)** | https://github.com/ggml-org/llama.cpp/releases | `llama-b*-bin-win-cpu-x64.zip` (latest release asset for Windows CPU x64) | ~35 MB | ~85 MB | MIT | Local LLM server (`llama-server.exe`) on `127.0.0.1` |
| 3 | **Qwen3-4B Q4_K_M GGUF** | https://huggingface.co/Qwen/Qwen3-4B-GGUF | `Qwen3-4B-Q4_K_M.gguf` (direct: `https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf`) | ~2.50 GB | ~2.50 GB | Apache-2.0 | Offline lyric generation model weights |

### Optional (Only Needed Starting Milestone 2)
- **FFmpeg Essentials (Windows x64):** https://www.gyan.dev/ffmpeg/builds/ (`ffmpeg-release-essentials.zip`, ~85 MB download / ~140 MB installed, GPL-3.0). Milestone 1 plays MP3, WAV, and M4A directly through your Windows browser without FFmpeg.

### Total Storage Budget on `D:` (Milestone 1)
- **Total Downloads:** ~2.56 GB
- **Total Installed Size (after extraction):** ~2.68 GB (if you delete the archives in `downloads\` afterward, or ~5.24 GB while keeping downloads)
- **Temporary & Project Headroom Recommended:** ~3.0 GB
- **Minimum Free Space Checked by `SETUP.bat`:** **8 GB** free on `D:`
- **PC Internet Required for Milestone 1:** **0 MB** (once the 3 files above are copied via USB to `D:\SongwriterAI\downloads\`).
