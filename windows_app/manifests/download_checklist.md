# Official Phone-to-PC Download Checklist (Milestone 1)

Download these **3 exact files** on your Samsung Galaxy S9 (unlimited mobile data), then copy them via USB cable into:
`D:\SongwriterAI\downloads\`

| # | Item | Official Source Link | Exact Required Filename / Pattern | Approx. Download Size | Installed Size | License | Purpose |
|---|---|---|---|---|---|---|---|
| 1 | **Portable Python 3.12 (Windows x64)** | https://github.com/astral-sh/python-build-standalone/releases | `cpython-3.12.*-x86_64-pc-windows-msvc-install_only.tar.gz` (must be Python 3.12, `x86_64-pc-windows-msvc`, `install_only.tar.gz`) | ~28 MB | ~90 MB | PSF-2.0 | Isolated 64-bit Python 3.12 runtime on `D:\SongwriterAI\runtime\python` |
| 2 | **llama.cpp CPU (Pinned Build b12628)** | https://github.com/ggml-org/llama.cpp/releases/tag/b12628 | `llama-b12628-bin-win-cpu-x64.zip` (`https://github.com/ggml-org/llama.cpp/releases/download/b12628/llama-b12628-bin-win-cpu-x64.zip`) | ~35 MB | ~85 MB | MIT | Local CPU LLM server (`llama-server.exe`) on `127.0.0.1` |
| 3 | **Qwen3-4B Q4_K_M GGUF** | https://huggingface.co/Qwen/Qwen3-4B-GGUF | `Qwen3-4B-Q4_K_M.gguf` (`https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf`) | ~2.50 GB | ~2.50 GB | Apache-2.0 | Offline lyric generation model weights |

### Optional Model Checksum Verification
If you want strict cryptographic verification beyond file presence:
1. Open `https://huggingface.co/Qwen/Qwen3-4B-GGUF/blob/main/Qwen3-4B-Q4_K_M.gguf` on your phone.
2. Copy the official `oid sha256` listed on Hugging Face's LFS pointer page into `"expected_sha256"` inside `D:\SongwriterAI\manifests\models.json`.
3. Without a trusted expected hash, `SETUP.bat` and Diagnostics honestly report: **"checksum recorded; integrity not verified"**.

### Official Foobar2000 v2.x x64 Playback Engine (Recommended — ~8 MB total on `D:`)
To route Windows audio playback directly through **foobar2000.exe** on `D:\SongwriterAI\runtime\foobar2000` without altering any SongwriterAI screens:
- **foobar2000 v2.26.3+ (Windows 64-bit):** https://www.foobar2000.org/windows (`foobar2000-x64_v2.26.3.exe` or latest `foobar2000-x64_v2*.exe`, ~7.6 MB).
- **Beefweb Remote Control (`foo_beefweb` v0.10):** https://www.foobar2000.org/components/view/foo_beefweb (`foo_beefweb-0.10.fb2k-component`, ~1.1 MB — enables real-time Seek, Volume, Track Repeat Loop, and Timer sync via `127.0.0.1:8880`).
- Copy both into `D:\SongwriterAI\downloads\` and run `SETUP.bat` (auto-installs in strict `portable_mode_enabled` mode on `D:` and configures loopback-only `127.0.0.1:8880`).

### Optional (Only Needed Starting Milestone 2)
- **FFmpeg Essentials (Windows x64):** https://www.gyan.dev/ffmpeg/builds/ (`ffmpeg-release-essentials.zip`, ~85 MB download / ~140 MB installed, GPL-3.0). Milestone 1 plays MP3, WAV, and M4A directly through Foobar2000 or your Windows browser fallback without FFmpeg.

### Total Storage Budget on `D:` (Milestone 1)
- **Total Downloads:** ~2.57 GB
- **Total Installed Size (after extraction):** ~2.71 GB
- **Temporary & Project Headroom Recommended:** ~3.00 GB
- **Minimum Free Space Checked by `SETUP.bat`:** **8 GB** free on `D:`
- **PC Internet Required for Milestone 1:** **0 MB** (once the files above are copied via USB to `D:\SongwriterAI\downloads\`).
