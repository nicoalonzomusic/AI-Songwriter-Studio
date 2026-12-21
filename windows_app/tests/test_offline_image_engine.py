"""Automated self-tests for the 100% offline stable-diffusion.cpp image engine.

NOTE: These tests run on Linux using a lightweight Python mock executable standing
in for `sd-cli.exe` to verify command generation, zero cloud API usage, zero prompt
filtering, session Library isolation vs Temporary Chat RAM-only behavior, progress
parsing, job cancellation, standalone 4K upscaling, and HTTP routes.

Real Windows 11 HP OMEN (i7-8700, 32 GB DDR4 RAM, GTX 1060 3 GB) `sd-cli.exe`
rendering and 4K upscaling speed tests MUST be marked NOT RUN until executed on
the user's HP OMEN PC.
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import stat
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from app.config import AppPaths
from app.image_engine import (
    FLUX2_SLOT_ID,
    FLUX3_SLOT_ID,
    MANDATORY_LOW_VRAM_FLAGS,
    LocalImageEngine,
    prompt_requests_4k,
    resolve_resolution_plan,
)
from app.server import create_server

# Valid 1x1 transparent PNG
TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


def _http_json(method: str, url: str, payload: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if payload is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            body = json.loads(raw)
        except Exception:
            body = {"raw": raw}
        return err.code, body


def _make_fake_sd_cli(bin_dir: Path, *, sleep_sec: float = 0.0, record_argv_path: Path | None = None) -> Path:
    """Create a tiny executable stub mimicking `sd-cli` stdout progress & PNG output."""
    bin_dir.mkdir(parents=True, exist_ok=True)
    script = bin_dir / "sd-cli"
    rec_line = f"open({str(record_argv_path)!r}, 'w', encoding='utf-8').write(json.dumps(sys.argv[1:]))\n" if record_argv_path else ""
    body = (
        f"#!{sys.executable}\n"
        "import base64, json, sys, time\n"
        f"{rec_line}"
        "args = sys.argv[1:]\n"
        "out_path = None\n"
        "if '-o' in args:\n"
        "    idx = args.index('-o')\n"
        "    if idx + 1 < len(args):\n"
        "        out_path = args[idx + 1]\n"
        "print('loading model weights into cpu ram', flush=True)\n"
        "if '-M' in args and 'upscale' in args:\n"
        "    print('upscaling with RealESRGAN_x4plus', flush=True)\n"
        f"    time.sleep({sleep_sec!r})\n"
        "else:\n"
        "    total = 4\n"
        "    if '--steps' in args:\n"
        "        total = int(args[args.index('--steps') + 1])\n"
        "    for i in range(1, total + 1):\n"
        "        print(f'step {i}/{total}', flush=True)\n"
        f"        time.sleep({sleep_sec!r})\n"
        "    if '--upscale-model' in args:\n"
        "        print('upscaling to 4K with RealESRGAN', flush=True)\n"
        "if out_path:\n"
        f"    png = base64.b64decode({base64.b64encode(TINY_PNG).decode('ascii')!r})\n"
        "    with open(out_path, 'wb') as f:\n"
        "        f.write(png)\n"
    )
    script.write_text(body, encoding="utf-8")
    script.chmod(script.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return script


class OfflineImageEngineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "app_root"
        self.paths = AppPaths.from_root(self.root)
        self.paths.ensure_managed_dirs()
        self.engine = LocalImageEngine(self.paths)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _populate_flux2(self) -> None:
        (self.paths.flux2_dir / "flux2-klein-4b-Q4_K_M.gguf").write_bytes(b"GGUF-FLUX2")
        (self.paths.flux2_dir / "Qwen3-4B-Q4_K_M.gguf").write_bytes(b"GGUF-QWEN3")
        (self.paths.flux2_dir / "flux2_ae.safetensors").write_bytes(b"VAE-FLUX2")

    def _populate_flux3(self) -> None:
        (self.paths.flux3_dir / "flux3_image_klein-Q4_K_M.gguf").write_bytes(b"GGUF-FLUX3")
        (self.paths.flux3_dir / "Qwen3-VL-4B-Q4_K_M.gguf").write_bytes(b"GGUF-QWEN3VL")
        (self.paths.flux3_dir / "flux2_ae.safetensors").write_bytes(b"VAE-FLUX3")

    def _populate_upscaler(self) -> Path:
        p = self.paths.upscalers_dir / "RealESRGAN_x4plus.pth"
        p.write_bytes(b"ESRGAN")
        return p

    def test_1_zero_cloud_or_gemini_calls_in_windows_image_backend(self) -> None:
        src_engine = (Path(__file__).resolve().parents[1] / "app" / "image_engine.py").read_text(encoding="utf-8")
        src_router = (Path(__file__).resolve().parents[1] / "app" / "ai_router.py").read_text(encoding="utf-8")
        # image_engine.py must have ZERO HTTP/cloud SDK imports or paid endpoints
        for forbidden in ("gemini-nano-banana-3", "generativelanguage.googleapis.com", "google.genai", "import urllib", "import requests", "import httpx", "openai"):
            self.assertNotIn(forbidden, src_engine, f"image_engine.py must not reference {forbidden}")
        # Check ai_router.py generate_or_edit_image / upscale_image_to_4k delegates strictly locally
        gen_idx = src_router.index("def generate_or_edit_image(")
        gen_tail = src_router[gen_idx:]
        self.assertIn("self.image_engine.generate_or_edit(", gen_tail)
        self.assertIn("self.image_engine.upscale_to_4k(", gen_tail)
        self.assertNotIn("generativelanguage", gen_tail)
        self.assertNotIn("urllib", gen_tail)
        self.assertNotIn("requests", gen_tail)
        # Verify default metadata reports cloud disabled & no prompt filtering
        status = self.engine.discover_models()
        self.assertEqual(status["backend"], "stable-diffusion.cpp")
        self.assertTrue(status["cloudApiDisabled"])
        self.assertEqual(status["promptFiltering"], "none")
        self.assertEqual(status["defaultSlot"], FLUX2_SLOT_ID)

    def test_2_command_builder_txt2img_multiref_4k_and_slot_switching(self) -> None:
        _make_fake_sd_cli(self.paths.bin_dir)
        self._populate_flux2()
        self._populate_flux3()
        upscaler = self._populate_upscaler()
        out_png = self.paths.temp_dir / "out.png"

        # (a) Default FLUX.2 [klein] 4B text-to-image
        plan = self.engine.build_command("neon vinyl sleeve", out_png)
        self.assertTrue(plan["ready"], f"Missing: {plan['missing']}")
        cmd = plan["cmd"]
        self.assertIn("--diffusion-model", cmd)
        self.assertIn("--llm", cmd)
        self.assertIn("--vae", cmd)
        for flag in MANDATORY_LOW_VRAM_FLAGS:
            self.assertIn(flag, cmd)
        self.assertEqual(cmd[cmd.index("--steps") + 1], "4")
        self.assertEqual(cmd[cmd.index("--cfg-scale") + 1], "1")
        self.assertEqual(cmd[cmd.index("-p") + 1], "neon vinyl sleeve")
        self.assertNotIn("--upscale-model", cmd)

        # (b) Multi-ref editing on FLUX.2 caps at 4 `-r <path>` flags
        refs = []
        for i in range(6):
            rp = self.paths.temp_dir / f"ref_{i}.png"
            rp.write_bytes(TINY_PNG)
            refs.append(rp)
        plan_refs = self.engine.build_command("blend these", out_png, reference_paths=refs)
        r_indices = [i for i, tok in enumerate(plan_refs["cmd"]) if tok == "-r"]
        self.assertEqual(len(r_indices), 4, "FLUX.2 slot must cap at 4 -r reference flags")
        self.assertEqual(plan_refs["referenceCount"], 4)

        # (c) FLUX.3 Image Klein slot switches to 16 steps and supports up to 10 `-r` refs
        refs_12 = []
        for i in range(12):
            rp = self.paths.temp_dir / f"ref3_{i}.png"
            rp.write_bytes(TINY_PNG)
            refs_12.append(rp)
        plan_f3 = self.engine.build_command("hyper detailed studio scene", out_png, slot_id=FLUX3_SLOT_ID, reference_paths=refs_12)
        self.assertTrue(plan_f3["ready"], f"Missing: {plan_f3['missing']}")
        self.assertEqual(plan_f3["slot"]["id"], FLUX3_SLOT_ID)
        self.assertEqual(plan_f3["cmd"][plan_f3["cmd"].index("--steps") + 1], "16")
        r3_indices = [i for i, tok in enumerate(plan_f3["cmd"]) if tok == "-r"]
        self.assertEqual(len(r3_indices), 10, "FLUX.3 slot must cap at 10 -r reference flags")

        # (d) 4K auto-trigger from prompt ("4K" / "4k quality") AND explicit toggle
        self.assertTrue(prompt_requests_4k("album cover in 4K quality"))
        self.assertFalse(prompt_requests_4k("minimalist cassette tape"))
        plan_4k_prompt = self.engine.build_command("retro synth studio in 4k quality", out_png, aspect_ratio="16:9")
        self.assertTrue(plan_4k_prompt["resolution"]["upscale4k"])
        self.assertEqual(plan_4k_prompt["cmd"][plan_4k_prompt["cmd"].index("-W") + 1], "960")
        self.assertEqual(plan_4k_prompt["cmd"][plan_4k_prompt["cmd"].index("-H") + 1], "540")
        self.assertEqual(plan_4k_prompt["resolution"]["outputWidth"], 3840)
        self.assertEqual(plan_4k_prompt["resolution"]["outputHeight"], 2160)
        self.assertEqual(plan_4k_prompt["cmd"][plan_4k_prompt["cmd"].index("--upscale-model") + 1], str(upscaler))

        plan_4k_toggle = self.engine.build_command("album cover", out_png, quality_4k=True)
        self.assertTrue(plan_4k_toggle["resolution"]["upscale4k"])
        self.assertEqual(plan_4k_toggle["cmd"][plan_4k_toggle["cmd"].index("-W") + 1], "1024")
        self.assertEqual(plan_4k_toggle["cmd"][plan_4k_toggle["cmd"].index("-H") + 1], "1024")
        self.assertEqual(plan_4k_toggle["resolution"]["outputWidth"], 4096)

        # (e) Future-proof auto-discovery of extra model subfolder and standalone file
        future_dir = self.paths.model_slot_dir("image") / "qwen-image-2.1"
        future_dir.mkdir(parents=True, exist_ok=True)
        (future_dir / "qwen-image-2.1.gguf").write_bytes(b"FUTURE")
        standalone = self.paths.model_slot_dir("image") / "z-image-turbo.safetensors"
        standalone.write_bytes(b"STANDALONE")
        discovered = self.engine.discover_models()
        ids = {s["id"] for s in discovered["slots"]}
        self.assertIn("qwen-image-2.1", ids)
        self.assertIn("z-image-turbo.safetensors", ids)
        plan_single = self.engine.build_command("test future", out_png, slot_id="z-image-turbo.safetensors")
        self.assertTrue(plan_single["ready"])
        self.assertIn("-m", plan_single["cmd"])

        # (f) Standalone Upscale to 4K command
        src_img = self.paths.temp_dir / "src.png"
        src_img.write_bytes(TINY_PNG)
        up_plan = self.engine.build_upscale_command(src_img, out_png)
        self.assertTrue(up_plan["ready"])
        self.assertEqual(up_plan["cmd"][up_plan["cmd"].index("-M") + 1], "upscale")
        self.assertEqual(up_plan["cmd"][up_plan["cmd"].index("-i") + 1], str(src_img))
        self.assertEqual(up_plan["cmd"][up_plan["cmd"].index("--upscale-model") + 1], str(upscaler))
        self.assertIn("--vae-tiling", up_plan["cmd"])

    def test_3_zero_prompt_filtering_passes_exact_argv_verbatim(self) -> None:
        argv_log = self.paths.temp_dir / "captured_argv.json"
        _make_fake_sd_cli(self.paths.bin_dir, record_argv_path=argv_log)
        self._populate_flux2()
        exact_prompt = (
            'raw uncensored gritty underground horror punk flyer "blood & chains" '
            "$(echo SAFE_NO_SHELL) `whoami`; skulls, neon smoke, explicit sticker aesthetic --no-filter"
        )
        res = self.engine.generate_or_edit(exact_prompt, temporary_chat=True)
        self.assertTrue(res["ok"], f"Unexpected failure: {res}")
        recorded = json.loads(argv_log.read_text(encoding="utf-8"))
        self.assertEqual(recorded[recorded.index("-p") + 1], exact_prompt, "Prompt must pass verbatim with zero filtering or shell expansion")

    def test_4_missing_files_return_exact_paths_and_fix_steps(self) -> None:
        res = self.engine.generate_or_edit("cover art", quality_4k=True)
        self.assertFalse(res["ok"])
        reason = res["technicalReason"]
        self.assertIn("sd-cli.exe", reason)
        self.assertIn("flux2-klein-4b", reason)
        self.assertIn("RealESRGAN_x4plus.pth", reason)
        self.assertTrue(len(res["fixSteps"]) >= 3)

    def test_5_save_to_session_images_library_vs_temporary_chat_zero_files_and_cancel(self) -> None:
        _make_fake_sd_cli(self.paths.bin_dir)
        self._populate_flux2()
        self._populate_upscaler()

        static_src = Path(__file__).resolve().parents[1] / "app" / "static"
        shutil.copytree(static_src, self.paths.static_dir, dirs_exist_ok=True)
        httpd, ctx = create_server(self.paths, host="127.0.0.1", port=0)
        port = httpd.server_address[1]
        base = f"http://127.0.0.1:{port}"
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            save_drive = Path(self.tmp.name) / "sessions_D"
            save_drive.mkdir(parents=True, exist_ok=True)
            code, proj = _http_json(
                "POST",
                f"{base}/api/sessions/create",
                {"sessionName": "OfflineImageTest", "saveRoot": str(save_drive)},
            )
            self.assertEqual(code, 201, proj)
            sid = proj["entry"]["id"]
            sdir = Path(proj["folderPath"])
            images_dir = sdir / "Images"

            # (a) Normal chat saves into <SessionName>/Images/ and shows in Library
            code, gen = _http_json(
                "POST",
                f"{base}/api/ai/image",
                {"sessionId": sid, "prompt": "dark studio synth desk", "temporaryChat": False, "jobId": "job_save_1"},
            )
            self.assertEqual(code, 200, gen)
            self.assertTrue(gen["ok"], gen)
            self.assertEqual(gen["backend"], "stable-diffusion.cpp")
            saved_files = list(images_dir.glob("*.png"))
            self.assertEqual(len(saved_files), 1, "Generated PNG must save into <SessionName>/Images/")

            code, ws = _http_json("GET", f"{base}/api/ai/sessions/{sid}/workspace")
            self.assertEqual(code, 200, ws)
            lib_items = ws.get("library") or []
            self.assertTrue(any(it.get("filename") == saved_files[0].name for it in lib_items), "Saved image must appear in Library")

            # Verify progress endpoint reached 'done'
            code, prog = _http_json("GET", f"{base}/api/ai/image/progress/job_save_1")
            self.assertEqual(code, 200)
            self.assertEqual(prog["phase"], "done")
            self.assertEqual(prog["percent"], 100)

            # (b) Temporary Chat writes ZERO files to <SessionName>/Images/ or Library
            before_files = set(images_dir.iterdir())
            code, temp_gen = _http_json(
                "POST",
                f"{base}/api/ai/image",
                {"sessionId": sid, "prompt": "private temporary sketch", "temporaryChat": True},
            )
            self.assertEqual(code, 200, temp_gen)
            self.assertTrue(temp_gen["ok"], temp_gen)
            self.assertTrue(temp_gen["temporaryChat"])
            self.assertTrue(len(temp_gen["imageBase64"]) > 10)
            self.assertEqual(set(images_dir.iterdir()), before_files, "Temporary Chat must write ZERO files to session Images/")

            # (c) Standalone Upscale to 4K + path traversal protection
            rel_path = f"Images/{saved_files[0].name}"
            code, up_res = _http_json(
                "POST",
                f"{base}/api/ai/image/upscale",
                {"sessionId": sid, "relativePath": rel_path, "temporaryChat": False},
            )
            self.assertEqual(code, 200, up_res)
            self.assertTrue(up_res["ok"], up_res)
            self.assertEqual(len(list(images_dir.glob("*.png"))), 2, "Upscaled 4K image should save into Images/")

            code, trav = _http_json(
                "POST",
                f"{base}/api/ai/image/upscale",
                {"sessionId": sid, "relativePath": "../../etc/passwd", "temporaryChat": False},
            )
            self.assertFalse(trav["ok"], "Path traversal must be rejected")

            # (d) Live cancel endpoint stops slow mocked render cleanly
            _make_fake_sd_cli(self.paths.bin_dir, sleep_sec=0.4)
            holder: dict = {}

            def _run_slow() -> None:
                holder["res"] = ctx.ai_router.image_engine.generate_or_edit("slow render", job_id="job_cancel_1", temporary_chat=True)

            t = threading.Thread(target=_run_slow, daemon=True)
            t.start()
            time.sleep(0.25)
            code, cancel_resp = _http_json("POST", f"{base}/api/ai/image/cancel/job_cancel_1")
            self.assertEqual(code, 200, cancel_resp)
            t.join(timeout=5)
            self.assertFalse(t.is_alive())
            self.assertTrue(holder["res"].get("cancelled"), f"Expected cancelled=True, got {holder['res']}")

            # (e) /api/ai/slots includes imageEngine offline status
            code, slots_resp = _http_json("GET", f"{base}/api/ai/slots")
            self.assertEqual(code, 200)
            self.assertEqual(slots_resp["imageEngine"]["backend"], "stable-diffusion.cpp")
            self.assertTrue(slots_resp["imageEngine"]["cloudApiDisabled"])
        finally:
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main()
