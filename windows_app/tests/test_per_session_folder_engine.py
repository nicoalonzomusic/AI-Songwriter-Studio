import json
import shutil
import struct
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from app.config import AppPaths
from app.server import create_server
from app.session_manager import AISONG_SCHEMA_VERSION, MAX_SESSION_BACKUPS, SESSION_SUBFOLDERS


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


def _http_raw(method: str, url: str, payload: dict | None = None) -> tuple[int, dict[str, str], bytes]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if payload is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.status, dict(resp.headers.items()), resp.read()


class PerSessionFolderEngineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "app_root"
        self.paths = AppPaths.from_root(self.root)
        self.paths.ensure_managed_dirs()
        static_src = Path(__file__).resolve().parents[1] / "app" / "static"
        shutil.copytree(static_src, self.paths.static_dir, dirs_exist_ok=True)
        assets_src = Path(__file__).resolve().parents[1] / "assets"
        if assets_src.is_dir():
            shutil.copytree(assets_src, self.paths.assets_dir, dirs_exist_ok=True)

        self.httpd, self.ctx = create_server(self.paths, host="127.0.0.1", port=0)
        self.port = self.httpd.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

        self.usb_drive_e = Path(self.tmp.name) / "usb_E"
        self.usb_drive_e.mkdir(parents=True, exist_ok=True)

    def tearDown(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)
        self.tmp.cleanup()

    def test_01_blank_session_save_creates_all_subfolders_and_relative_aisong(self) -> None:
        status, blank = _http_json("POST", f"{self.base}/api/sessions/blank", {"sampleRate": 48000, "bitDepth": 24})
        self.assertEqual(status, 201)
        sid = blank["entry"]["id"]
        self.assertEqual(blank["entry"]["sessionName"], "Untitled (Unsaved)")
        self.assertTrue(blank["entry"]["isUnsaved"])

        proj = blank["project"]
        proj["brief"]["title"] = "Dark Knight"
        proj["brief"]["subject"] = "Midnight skyline drive"
        proj["lyricsText"] = "Neon reflection across wet chrome"
        proj["sheets"] = [
            {"id": "sheet-1", "sheetNumber": 1, "title": "Verse 1", "lyricsText": "Neon reflection across wet chrome"}
        ]
        proj["ignoredSpellingWords"] = ["skrrt"]

        # Saving blank session without Save-As asks for Save Location cleanly
        st_save, res_save = _http_json("POST", f"{self.base}/api/sessions/save", {"sessionId": sid, "project": proj})
        self.assertEqual(st_save, 200)
        self.assertFalse(res_save["ok"])
        self.assertTrue(res_save["needsLocation"])

        # Save As into custom drive root -> creates full 9-subfolder tree + <SessionName>.aisong
        st_sa, res_sa = _http_json(
            "POST",
            f"{self.base}/api/sessions/save-as",
            {
                "sessionId": sid,
                "sessionName": "Dark Knight",
                "saveRoot": str(self.usb_drive_e),
                "project": proj,
                "sampleRate": 96000,
                "bitDepth": 32,
            },
        )
        self.assertEqual(st_sa, 200)
        session_dir = Path(res_sa["folderPath"])
        aisong_path = Path(res_sa["aisongPath"])
        self.assertTrue(session_dir.is_dir())
        self.assertTrue(aisong_path.is_file())
        self.assertEqual(aisong_path.name, "Dark Knight.aisong")

        for sub in SESSION_SUBFOLDERS:
            self.assertTrue((session_dir / sub).is_dir(), f"Missing canonical subfolder: {sub}")

        manifest = json.loads(aisong_path.read_text(encoding="utf-8"))
        self.assertEqual(manifest["schema_version"], AISONG_SCHEMA_VERSION)
        self.assertEqual(manifest["sampleRate"], 96000)
        self.assertEqual(manifest["bitDepth"], 32)
        for rel_list_or_val in manifest["relativePaths"].values():
            if isinstance(rel_list_or_val, list):
                for item in rel_list_or_val:
                    self.assertNotIn(":\\", item)
                    self.assertFalse(item.startswith("/"))
            elif isinstance(rel_list_or_val, str):
                self.assertNotIn(":\\", rel_list_or_val)
                self.assertFalse(rel_list_or_val.startswith("/"))

        # Verify Text/ sheet sync and scratch cleanup
        self.assertTrue((session_dir / "Text" / "Verse 1.txt").is_file())
        self.assertIn("Neon reflection", (session_dir / "Text" / "Verse 1.txt").read_text(encoding="utf-8"))
        scratch_dir = self.ctx.sessions.scratch_root / sid
        self.assertFalse(scratch_dir.exists())

    def test_02_portability_copy_folder_and_open_from_new_location(self) -> None:
        st, created = _http_json(
            "POST",
            f"{self.base}/api/sessions/create",
            {
                "sessionName": "Portable Gem",
                "saveRoot": str(self.usb_drive_e),
                "sampleRate": 48000,
                "bitDepth": 24,
            },
        )
        self.assertEqual(st, 201)
        sid = created["entry"]["id"]
        src_dir = Path(created["folderPath"])

        # Upload a real minimal PCM WAV audio reference via HTTP into session folder
        import io
        import wave
        wav_buf = io.BytesIO()
        with wave.open(wav_buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(48000)
            wf.writeframes(b"\x00\x00" * 480)
        wav_bytes = wav_buf.getvalue()
        up_req = urllib.request.Request(
            f"{self.base}/api/projects/{sid}/references",
            data=wav_bytes,
            headers={"X-Filename": "vibe_clip.wav", "X-Audio-Type": "audio/wav"},
            method="POST",
        )
        with urllib.request.urlopen(up_req, timeout=15) as up_resp:
            self.assertEqual(up_resp.status, 200)
            updated_proj = json.loads(up_resp.read().decode("utf-8"))

        updated_proj["brief"]["subject"] = "Moved across drives cleanly"
        updated_proj["lyricsText"] = "Packing bags across town lines"
        updated_proj["sheets"] = [
            {"id": "sheet-1", "sheetNumber": 1, "title": "Verse 1", "lyricsText": "Packing bags across town lines"}
        ]
        daw_sess = created["dawSession"]
        daw_sess["bpm"] = 134.0
        st_sv, _ = _http_json(
            "POST",
            f"{self.base}/api/sessions/save",
            {"sessionId": sid, "project": updated_proj, "dawSession": daw_sess},
        )
        self.assertEqual(st_sv, 200)

        # Copy entire session folder to a completely different path and open its .aisong
        moved_root = Path(self.tmp.name) / "external_hdd_D" / "Moved"
        moved_dir = moved_root / "Portable Gem"
        shutil.copytree(src_dir, moved_dir)
        shutil.rmtree(src_dir)

        st_open, opened = _http_json(
            "POST",
            f"{self.base}/api/sessions/open",
            {"path": str(moved_dir / "Portable Gem.aisong")},
        )
        self.assertEqual(st_open, 200)
        self.assertEqual(Path(opened["folderPath"]).resolve(), moved_dir.resolve())
        self.assertEqual(opened["project"]["brief"]["subject"], "Moved across drives cleanly")
        self.assertEqual(opened["project"]["sheets"][0]["lyricsText"], "Packing bags across town lines")
        ref_rel = opened["project"]["audioReferences"][0]["relativePath"]
        self.assertTrue(ref_rel.startswith("Audio References/"))
        self.assertTrue((Path(opened["folderPath"]) / ref_rel).is_file())
        self.assertEqual(opened["dawSession"]["bpm"], 134.0)

    def test_03_atomic_save_rolling_backup_cap_and_exact_restore(self) -> None:
        st, created = _http_json(
            "POST",
            f"{self.base}/api/sessions/create",
            {"sessionName": "Backup Cap Test", "saveRoot": str(self.usb_drive_e), "sampleRate": 44100, "bitDepth": 16},
        )
        self.assertEqual(st, 201)
        sid = created["entry"]["id"]
        sdir = Path(created["folderPath"])
        proj = created["project"]
        daw_sess = created["dawSession"]

        for i in range(1, 14):
            proj["lyricsText"] = f"Revision line #{i}"
            proj["sheets"] = [{"id": "sheet-1", "sheetNumber": 1, "title": "Sheet 1", "lyricsText": f"Revision line #{i}"}]
            daw_sess["bpm"] = 100 + i
            st_sv, _ = _http_json("POST", f"{self.base}/api/sessions/save", {"sessionId": sid, "project": proj, "dawSession": daw_sess})
            self.assertEqual(st_sv, 200)

        backups = list((sdir / "Session Backups").glob("*.aisong"))
        self.assertLessEqual(len(backups), MAX_SESSION_BACKUPS)
        self.assertEqual(len(backups), MAX_SESSION_BACKUPS)

        st_open, opened = _http_json("POST", f"{self.base}/api/sessions/open", {"path": str(sdir / "Backup Cap Test.aisong")})
        self.assertEqual(st_open, 200)
        self.assertEqual(opened["project"]["sheets"][0]["lyricsText"], "Revision line #13")
        self.assertEqual(opened["dawSession"]["bpm"], 113)

    def test_04_multi_session_isolation_zero_bleed(self) -> None:
        _, sess_a = _http_json("POST", f"{self.base}/api/sessions/create", {"sessionName": "Session Alpha", "saveRoot": str(self.usb_drive_e)})
        _, sess_b = _http_json("POST", f"{self.base}/api/sessions/create", {"sessionName": "Session Beta", "saveRoot": str(self.usb_drive_e)})
        id_a = sess_a["entry"]["id"]
        id_b = sess_b["entry"]["id"]

        proj_a = sess_a["project"]
        proj_a["brief"]["subject"] = "Alpha Ocean"
        proj_a["lyricsText"] = "Alpha exclusive verse"
        proj_a["sheets"] = [{"id": "sheet-1", "sheetNumber": 1, "title": "Verse", "lyricsText": "Alpha exclusive verse"}]
        proj_a["ignoredSpellingWords"] = ["alphaword"]
        daw_a = sess_a["dawSession"]
        daw_a["bpm"] = 92.0
        _http_json("POST", f"{self.base}/api/sessions/save", {"sessionId": id_a, "project": proj_a, "dawSession": daw_a})
        _http_json("PUT", f"{self.base}/api/sessions/{id_a}/ai-data", {"notes": "Alpha AI context", "promptHistory": ["alpha prompt"]})

        proj_b = sess_b["project"]
        proj_b["brief"]["subject"] = "Beta Desert"
        proj_b["lyricsText"] = "Beta exclusive chorus"
        proj_b["sheets"] = [{"id": "sheet-1", "sheetNumber": 1, "title": "Chorus", "lyricsText": "Beta exclusive chorus"}]
        proj_b["ignoredSpellingWords"] = ["betaword"]
        daw_b = sess_b["dawSession"]
        daw_b["bpm"] = 148.0
        _http_json("POST", f"{self.base}/api/sessions/save", {"sessionId": id_b, "project": proj_b, "dawSession": daw_b})
        _http_json("PUT", f"{self.base}/api/sessions/{id_b}/ai-data", {"notes": "Beta AI context", "promptHistory": ["beta prompt"]})

        _, re_a = _http_json("POST", f"{self.base}/api/sessions/open", {"sessionId": id_a})
        _, ai_a = _http_json("GET", f"{self.base}/api/sessions/{id_a}/ai-data")
        self.assertEqual(re_a["project"]["brief"]["subject"], "Alpha Ocean")
        self.assertEqual(re_a["project"]["sheets"][0]["lyricsText"], "Alpha exclusive verse")
        self.assertEqual(re_a["project"]["ignoredSpellingWords"], ["alphaword"])
        self.assertEqual(re_a["dawSession"]["bpm"], 92.0)
        self.assertEqual(ai_a["notes"], "Alpha AI context")

        _, re_b = _http_json("POST", f"{self.base}/api/sessions/open", {"sessionId": id_b})
        _, ai_b = _http_json("GET", f"{self.base}/api/sessions/{id_b}/ai-data")
        self.assertEqual(re_b["project"]["brief"]["subject"], "Beta Desert")
        self.assertEqual(re_b["project"]["sheets"][0]["lyricsText"], "Beta exclusive chorus")
        self.assertEqual(re_b["project"]["ignoredSpellingWords"], ["betaword"])
        self.assertEqual(re_b["dawSession"]["bpm"], 148.0)
        self.assertEqual(ai_b["notes"], "Beta AI context")

    def test_05_delete_ai_data_folder_preserves_session_and_recreates_empty(self) -> None:
        _, created = _http_json("POST", f"{self.base}/api/sessions/create", {"sessionName": "Resilient Song", "saveRoot": str(self.usb_drive_e)})
        sid = created["entry"]["id"]
        sdir = Path(created["folderPath"])

        proj = created["project"]
        proj["brief"]["subject"] = "Keep song brief intact"
        proj["lyricsText"] = "Important verse remains safe"
        proj["sheets"] = [{"id": "sheet-1", "sheetNumber": 1, "title": "Verse", "lyricsText": "Important verse remains safe"}]
        daw_sess = created["dawSession"]
        daw_sess["bpm"] = 128.0
        _http_json("POST", f"{self.base}/api/sessions/save", {"sessionId": sid, "project": proj, "dawSession": daw_sess})
        _http_json("PUT", f"{self.base}/api/sessions/{sid}/ai-data", {"notes": "Temporary AI memory"})

        shutil.rmtree(sdir / "AI Data")
        self.assertFalse((sdir / "AI Data").exists())

        st_open, reopened = _http_json("POST", f"{self.base}/api/sessions/open", {"sessionId": sid})
        self.assertEqual(st_open, 200)
        self.assertTrue((sdir / "AI Data").is_dir())
        self.assertTrue((sdir / "AI Data" / "ai_data.json").is_file())
        self.assertEqual(reopened["project"]["brief"]["subject"], "Keep song brief intact")
        self.assertEqual(reopened["project"]["sheets"][0]["lyricsText"], "Important verse remains safe")
        self.assertEqual(reopened["dawSession"]["bpm"], 128.0)

        _, ai_after = _http_json("GET", f"{self.base}/api/sessions/{sid}/ai-data")
        self.assertEqual(ai_after["notes"], "")

    def test_06_disconnected_drive_status_reported_without_crash_or_deletion(self) -> None:
        _, created = _http_json("POST", f"{self.base}/api/sessions/create", {"sessionName": "External USB Song", "saveRoot": str(self.usb_drive_e)})
        sid = created["entry"]["id"]

        # Simulate external drive disconnect by renaming usb_E -> usb_E_unplugged
        unplugged_path = Path(self.tmp.name) / "usb_E_unplugged"
        self.usb_drive_e.rename(unplugged_path)

        st_dash, dash = _http_json("GET", f"{self.base}/api/sessions/dashboard")
        self.assertEqual(st_dash, 200)
        matches = [r for r in dash["recentSessions"] if r["id"] == sid]
        self.assertEqual(len(matches), 1)
        self.assertFalse(matches[0]["connected"])
        self.assertIn("Drive not connected", matches[0]["driveStatus"])

        # Attempting to open while disconnected returns 400 gracefully without deleting registry entry
        st_open_dis, err_open = _http_json("POST", f"{self.base}/api/sessions/open", {"sessionId": sid})
        self.assertEqual(st_open_dis, 400)
        self.assertIn("Drive not connected", err_open["error"])

        # Reconnect drive -> status becomes Ready and opens cleanly
        unplugged_path.rename(self.usb_drive_e)
        _, dash2 = _http_json("GET", f"{self.base}/api/sessions/dashboard")
        matches2 = [r for r in dash2["recentSessions"] if r["id"] == sid]
        self.assertTrue(matches2[0]["connected"])
        self.assertEqual(matches2[0]["driveStatus"], "Ready")

        st_open_ok, _ = _http_json("POST", f"{self.base}/api/sessions/open", {"sessionId": sid})
        self.assertEqual(st_open_ok, 200)

    def test_07_ico_header_and_lyrics_pdf_export_endpoint(self) -> None:
        ico_path = self.paths.assets_dir / "app_icon.ico"
        self.assertTrue(ico_path.is_file(), "Missing app_icon.ico in assets/")
        ico_bytes = ico_path.read_bytes()
        reserved, ico_type, count = struct.unpack("<HHH", ico_bytes[:6])
        self.assertEqual(reserved, 0)
        self.assertEqual(ico_type, 1)
        self.assertEqual(count, 6)
        sizes = []
        for idx in range(count):
            offset = 6 + idx * 16
            w, h = ico_bytes[offset], ico_bytes[offset + 1]
            sizes.append((256 if w == 0 else w, 256 if h == 0 else h))
        self.assertEqual(sizes, [(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])

        st_ico, hdrs_ico, srv_ico = _http_raw("GET", f"{self.base}/assets/app_icon.ico")
        self.assertEqual(st_ico, 200)
        self.assertIn("icon", hdrs_ico.get("Content-Type", "").lower())
        self.assertEqual(srv_ico, ico_bytes)

        _, created = _http_json("POST", f"{self.base}/api/sessions/create", {"sessionName": "PDF Ready", "saveRoot": str(self.usb_drive_e)})
        sid = created["entry"]["id"]
        st_pdf, hdrs_pdf, pdf_bytes = _http_raw(
            "POST",
            f"{self.base}/api/sessions/{sid}/export-lyrics-pdf",
            {
                "title": "PDF Ready",
                "bpm": "124",
                "musicalKey": "Am",
                "sheets": [{"sheetNumber": 1, "title": "Hook", "lyricsText": "City lights fading into morning gold"}],
            },
        )
        self.assertEqual(st_pdf, 200)
        self.assertEqual(hdrs_pdf.get("Content-Type"), "application/pdf")
        self.assertTrue(pdf_bytes.startswith(b"%PDF-1.4"))
        self.assertIn(b"%%EOF", pdf_bytes)


if __name__ == "__main__":
    unittest.main()
