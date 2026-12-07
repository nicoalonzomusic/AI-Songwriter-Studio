import hashlib
import json
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

from app.config import AppPaths, apply_process_cache_env
from app.llama_manager import (
    _strip_model_reasoning_and_tokens,
    extract_apply_mode_and_text,
    parse_multi_sheet_updates,
)
from app.project_store import ProjectStore
from app.server import create_server


def _minimal_wav(tag: bytes = b"A") -> bytes:
    payload = tag * 64
    return (
        b"RIFF"
        + (36 + len(payload)).to_bytes(4, "little")
        + b"WAVEfmt "
        + (16).to_bytes(4, "little")
        + (1).to_bytes(2, "little")
        + (1).to_bytes(2, "little")
        + (44100).to_bytes(4, "little")
        + (88200).to_bytes(4, "little")
        + (2).to_bytes(2, "little")
        + (16).to_bytes(2, "little")
        + b"data"
        + len(payload).to_bytes(4, "little")
        + payload
    )


def _minimal_png(tag: bytes = b"P") -> bytes:
    return b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x02\x00\x00\x00\x02\x08\x02\x00\x00\x00" + (tag * 32)


def _http_json(url: str, method: str = "GET", body: dict | list | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=10) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


class TestUnifiedUndoRedoAndModels(unittest.TestCase):
    def test_project_store_stash_and_repeated_undo_redo_media_and_state(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            apply_process_cache_env(paths)
            store = ProjectStore(paths)

            proj = store.create_project("Initial Horizon")
            pid = proj["id"]
            pdir = paths.projects_dir / pid

            inst_a = _minimal_wav(b"1")
            inst_b = _minimal_wav(b"2")
            ref_1 = _minimal_wav(b"R")
            ref_1_edited = _minimal_wav(b"E")
            png_1 = _minimal_png(b"C")

            # Step 1: Attach instrumental, audio reference, artwork, custom metadata, sheets, and lyricist
            lyr = store.create_lyricist("Night Poet", personality="Moody evocative couplets")
            store.attach_instrumental(pid, "beat_alpha.wav", inst_a)
            store.update_instrumental_metadata(
                pid,
                {"vibeSummary": "92 BPM · Am · dusty piano", "userLockedVibe": True, "lyricsText": "Beat intro cue"},
            )
            p_ref = store.attach_audio_reference(pid, "vocal_idea.wav", ref_1)
            ref_id = p_ref["audioReferences"][0]["id"]
            store.update_audio_reference_metadata(
                pid,
                ref_id,
                {"lyricsText": "Echoes in the hallway", "vibeSummary": "94 BPM · Am · raw vocal", "userLockedVibe": True},
            )
            store.attach_image_reference(
                pid,
                "cover_v1.png",
                png_1,
                content_type="image/png",
                client_analysis={"description": "Rain on neon glass", "dimensionsText": "(800x800)", "width": 800, "height": 800},
            )
            store.update_image_reference_metadata(
                pid,
                {
                    "crop": {"zoom": 1.75, "panX": 0.15, "panY": -0.1},
                    "metaLayout": {"above": ["title"], "below": ["description", "filename"]},
                    "userLockedDescription": True,
                },
            )
            snap_full = store.save_project(
                pid,
                {
                    "brief": {**proj["brief"], "title": "Midnight Signal"},
                    "instrumental": {"manualBpm": "92", "manualKey": "Am", "loopStart": 2.5, "loopEnd": 14.5},
                    "lyricsText": "[Verse 1]\nNeon pooling on the street\nHeartline steady with the beat",
                    "lockedLines": ["Neon pooling on the street"],
                    "sheets": [
                        {
                            "id": "sheet-1",
                            "sheetNumber": 1,
                            "title": "Main Draft",
                            "lyricsText": "[Verse 1]\nNeon pooling on the street\nHeartline steady with the beat",
                            "lockedLines": ["Neon pooling on the street"],
                            "width": 560,
                            "minimized": False,
                        }
                    ],
                    "activeLyricistIds": [lyr["id"]],
                },
            )

            inst_rel = snap_full["instrumental"]["relativePath"]
            ref_rel = snap_full["audioReferences"][0]["relativePath"]
            img_rel = snap_full["imageReference"]["relativePath"]
            self.assertTrue((pdir / inst_rel).is_file())
            self.assertTrue((pdir / ref_rel).is_file())
            self.assertTrue((pdir / img_rel).is_file())

            # Step 2: Mutate everything (remove instrumental & image, replace & remove reference, clear title/BPM/Key/lyricist/lyrics)
            store.replace_audio_reference_audio(pid, ref_id, "vocal_edited.wav", ref_1_edited, content_type="audio/wav")
            store.remove_audio_reference(pid, ref_id)
            store.remove_instrumental(pid)
            store.remove_image_reference(pid)
            snap_cleared = store.save_project(
                pid,
                {
                    "brief": {**snap_full["brief"], "title": ""},
                    "instrumental": {"manualBpm": "", "manualKey": "", "loopStart": None, "loopEnd": None},
                    "lyricsText": "",
                    "lockedLines": [],
                    "sheets": [
                        {
                            "id": "sheet-1",
                            "sheetNumber": 1,
                            "title": "Sheet 1",
                            "lyricsText": "",
                            "lockedLines": [],
                            "width": 520,
                            "minimized": False,
                        }
                    ],
                    "activeLyricistIds": [],
                },
            )
            # Active paths must disappear on delete
            self.assertFalse((pdir / inst_rel).exists())
            self.assertFalse((pdir / img_rel).exists())
            self.assertEqual(snap_cleared["instrumental"]["status"], "none")
            self.assertEqual(snap_cleared["audioReferences"], [])
            self.assertIsNone(snap_cleared["imageReference"])

            # Attach a replacement instrumental to also verify swap-undo preserves bytes for both A & B
            snap_with_b = store.attach_instrumental(pid, "beat_beta.wav", inst_b)
            self.assertEqual(snap_with_b["instrumental"]["sha256"], hashlib.sha256(inst_b).hexdigest())

            # Step 3: UNDO back to snap_full -> exact bytes & metadata restored
            restored_full = store.restore_project_undo_state(pid, snap_full)
            self.assertEqual(restored_full["brief"]["title"], "Midnight Signal")
            self.assertEqual(restored_full["instrumental"]["status"], "ready")
            self.assertEqual((pdir / inst_rel).read_bytes(), inst_a)
            self.assertEqual(restored_full["instrumental"]["vibeSummary"], "92 BPM · Am · dusty piano")
            self.assertEqual(restored_full["instrumental"]["lyricsText"], "Beat intro cue")
            self.assertEqual(restored_full["instrumental"]["manualBpm"], "92")
            self.assertEqual(restored_full["instrumental"]["manualKey"], "Am")
            self.assertEqual(restored_full["instrumental"]["loopStart"], 2.5)
            self.assertEqual(len(restored_full["audioReferences"]), 1)
            self.assertEqual((pdir / ref_rel).read_bytes(), ref_1)
            self.assertEqual(restored_full["audioReferences"][0]["lyricsText"], "Echoes in the hallway")
            self.assertEqual(restored_full["imageReference"]["status"], "ready")
            self.assertEqual((pdir / img_rel).read_bytes(), png_1)
            self.assertEqual(restored_full["imageReference"]["crop"]["zoom"], 1.75)
            self.assertEqual(restored_full["imageReference"]["metaLayout"], {"above": ["title"], "below": ["description", "filename"]})
            self.assertEqual(restored_full["lockedLines"], ["Neon pooling on the street"])
            self.assertEqual(restored_full["activeLyricistIds"], [lyr["id"]])

            # Step 4: REDO to snap_with_b -> inst_b restored, artwork removed
            redone_b = store.restore_project_undo_state(pid, snap_with_b)
            self.assertEqual(redone_b["instrumental"]["displayName"], "beat_beta.wav")
            self.assertEqual((pdir / redone_b["instrumental"]["relativePath"]).read_bytes(), inst_b)
            self.assertIsNone(redone_b["imageReference"])
            self.assertEqual(redone_b["audioReferences"], [])

            # Step 5: Repeated UNDO back to snap_full still works cleanly
            restored_again = store.restore_project_undo_state(pid, snap_full)
            self.assertEqual((pdir / inst_rel).read_bytes(), inst_a)
            self.assertEqual((pdir / ref_rel).read_bytes(), ref_1)
            self.assertEqual((pdir / img_rel).read_bytes(), png_1)

    def test_sync_custom_buttons_lyricists_and_http_restore_endpoint(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            apply_process_cache_env(paths)
            srv, _ctx = create_server(paths, port=0)
            thread = threading.Thread(target=srv.serve_forever, daemon=True)
            thread.start()
            base_url = f"http://127.0.0.1:{srv.server_address[1]}"
            try:
                status, proj = _http_json(f"{base_url}/api/projects", method="POST", body={"title": "HTTP Undo Song"})
                self.assertEqual(status, 201)
                pid = proj["id"]

                # Create, snapshot, edit, delete, and sync-restore custom AI buttons via HTTP
                _, btn1 = _http_json(
                    f"{base_url}/api/custom-buttons",
                    method="POST",
                    body={"label": "Punch Up Hook", "instruction": "Sharpen chorus rhyme and rhythm"},
                )
                _, btn_list_1 = _http_json(f"{base_url}/api/custom-buttons")
                orig_snapshot = btn_list_1["buttons"]
                self.assertEqual(len(orig_snapshot), 1)

                _http_json(
                    f"{base_url}/api/custom-buttons/{btn1['id']}",
                    method="PUT",
                    body={"label": "Changed Title", "instruction": "Changed body"},
                )
                _http_json(f"{base_url}/api/custom-buttons/{btn1['id']}", method="DELETE")
                _, empty_list = _http_json(f"{base_url}/api/custom-buttons")
                self.assertEqual(empty_list["buttons"], [])

                st_sync, synced = _http_json(
                    f"{base_url}/api/custom-buttons/sync",
                    method="PUT",
                    body={"buttons": orig_snapshot},
                )
                self.assertEqual(st_sync, 200)
                self.assertEqual(len(synced["buttons"]), 1)
                self.assertEqual(synced["buttons"][0]["id"], btn1["id"])
                self.assertEqual(synced["buttons"][0]["label"], "Punch Up Hook")
                self.assertEqual(synced["buttons"][0]["initialLabel"], "Punch Up Hook")

                # Sync lyricists via HTTP
                _, created_lyr = _http_json(
                    f"{base_url}/api/lyricists",
                    method="POST",
                    body={"name": "Synth Bard", "personality": "Metallic midnight imagery"},
                )
                _, lyr_list = _http_json(f"{base_url}/api/lyricists")
                saved_lyricists = lyr_list["lyricists"]
                _http_json(f"{base_url}/api/lyricists/{created_lyr['id']}", method="DELETE")
                _, after_del = _http_json(f"{base_url}/api/lyricists")
                self.assertEqual(after_del["lyricists"], [])
                st_lyr_sync, synced_lyrs = _http_json(
                    f"{base_url}/api/lyricists/sync",
                    method="PUT",
                    body={"lyricists": saved_lyricists},
                )
                self.assertEqual(st_lyr_sync, 200)
                self.assertEqual([x["id"] for x in synced_lyrs["lyricists"]], [created_lyr["id"]])

                # Upload artwork + restore-undo-state via HTTP & verify artwork GET serves exact bytes
                png_bytes = _minimal_png(b"H")
                up_req = urllib.request.Request(
                    f"{base_url}/api/projects/{pid}/image",
                    data=png_bytes,
                    headers={"Content-Type": "image/png", "X-Filename": "http_art.png"},
                    method="POST",
                )
                with urllib.request.urlopen(up_req, timeout=10) as r:
                    with_img = json.loads(r.read().decode("utf-8"))
                self.assertEqual(with_img["imageReference"]["status"], "ready")

                # Delete image via HTTP
                del_req = urllib.request.Request(f"{base_url}/api/projects/{pid}/image", method="DELETE")
                with urllib.request.urlopen(del_req, timeout=10) as r:
                    without_img = json.loads(r.read().decode("utf-8"))
                self.assertIsNone(without_img["imageReference"])

                # Restore via HTTP POST /restore-undo-state
                st_rest, restored = _http_json(
                    f"{base_url}/api/projects/{pid}/restore-undo-state",
                    method="POST",
                    body=with_img,
                )
                self.assertEqual(st_rest, 200)
                self.assertEqual(restored["imageReference"]["status"], "ready")
                with urllib.request.urlopen(f"{base_url}/api/projects/{pid}/image", timeout=10) as img_resp:
                    self.assertEqual(img_resp.read(), png_bytes)
            finally:
                _ctx.foobar.shutdown()
                srv.shutdown()
                srv.server_close()

    def test_model_agnostic_reasoning_stripping_and_tag_parsing(self) -> None:
        self.assertEqual(
            _strip_model_reasoning_and_tokens("<thought>Internal scratchpad</thought>\nLine one\nLine two"),
            "Line one\nLine two",
        )
        self.assertEqual(
            _strip_model_reasoning_and_tokens(
                "<|channel|>analysis<|message|>Plan chorus<|channel|>final<|message|>[Verse 1]\nCity hums beneath the snow<|return|>"
            ),
            "[Verse 1]\nCity hums beneath the snow",
        )
        self.assertEqual(
            _strip_model_reasoning_and_tokens("<thinking>Step 1...\nStep 2..."),
            "",
        )

        mode, body = extract_apply_mode_and_text(
            "<thinking>Check selection</thinking>\n- **[ APPLY : REPLACE_ALL ]**\n[Chorus]\nClean new chorus line",
            has_selection=False,
            lyrics_empty=False,
            action_mode="prompt",
        )
        self.assertEqual(mode, "replace_all")
        self.assertEqual(body, "[Chorus]\nClean new chorus line")

        vis = [
            {"id": "sheet-1", "sheetNumber": 1, "lyricsText": "Old 1"},
            {"id": "sheet-2", "sheetNumber": 2, "lyricsText": "Old 2"},
        ]
        updates = parse_multi_sheet_updates(
            "<think>Routing to sheets</think>\n### `[SHEET:sheet-1]`\n**[APPLY:APPEND]**\nLine A\n- [SHEET:sheet-2]\n`[APPLY:REPLACE_ALL]`\nLine B\n[SHEET:sheet-3]\n[APPLY:REPLACE_ALL]\nHidden sheet",
            visible_sheets=vis,
            action_mode="prompt",
        )
        self.assertEqual(
            updates,
            [
                {"sheetId": "sheet-1", "applyMode": "append", "lyrics": "Line A"},
                {"sheetId": "sheet-2", "applyMode": "replace_all", "lyrics": "Line B"},
            ],
        )


if __name__ == "__main__":
    unittest.main()
