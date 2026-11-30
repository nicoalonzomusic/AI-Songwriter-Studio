import json
import tempfile
import unittest
from pathlib import Path

from app.config import AppPaths, MAX_AUDIO_UPLOAD_BYTES, apply_process_cache_env
from app.diagnostics import collect_diagnostics, format_text_report
from app.project_store import ProjectError, ProjectStore, validate_audio_bytes


def make_minimal_wav() -> bytes:
    # Valid 44-byte silent WAV header
    return (
        b"RIFF"
        + (36).to_bytes(4, "little")
        + b"WAVEfmt "
        + (16).to_bytes(4, "little")
        + (1).to_bytes(2, "little")
        + (1).to_bytes(2, "little")
        + (44100).to_bytes(4, "little")
        + (88200).to_bytes(4, "little")
        + (2).to_bytes(2, "little")
        + (16).to_bytes(2, "little")
        + b"data"
        + (0).to_bytes(4, "little")
    )


class TestProjectsAndLyrics(unittest.TestCase):
    def test_create_save_reopen_and_locked_line_preservation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            apply_process_cache_env(paths)
            store = ProjectStore(paths)

            proj = store.create_project("Midnight Rain")
            pid = proj["id"]
            proj["brief"]["subject"] = "Driving home after a long tour"
            proj["sections"][0]["lines"] = [
                {"id": "l1", "text": "Streetlights blur across the hood", "locked": True},
                {"id": "l2", "text": "Radio fading in the pines", "locked": False},
            ]
            store.save_project(pid, proj)

            # Attempt to overwrite the locked line without unlocking it
            tampered = store.load_project(pid)
            tampered["sections"][0]["lines"][0]["text"] = "OVERWRITTEN TEXT"
            tampered["sections"][0]["lines"][1]["text"] = "Updated unlocked line"
            saved = store.save_project(pid, tampered)

            self.assertEqual(saved["sections"][0]["lines"][0]["text"], "Streetlights blur across the hood")
            self.assertEqual(saved["sections"][0]["lines"][1]["text"], "Updated unlocked line")

            exported = store.export_plain_text(pid)
            self.assertIn("Midnight Rain", exported)
            self.assertIn("Streetlights blur across the hood", exported)

    def test_instrumental_upload_missing_and_corrupted_handling(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            store = ProjectStore(paths)
            proj = store.create_project("Audio Check")
            pid = proj["id"]

            # Corrupt WAV header rejected
            with self.assertRaises(ProjectError):
                store.attach_instrumental(pid, "broken.wav", b"not-a-wav")

            # Unsupported extension rejected
            with self.assertRaises(ProjectError):
                store.attach_instrumental(pid, "notes.txt", b"hello")

            # Valid WAV stored with project-relative path
            updated = store.attach_instrumental(pid, "My Beat!.wav", make_minimal_wav())
            rel = updated["instrumental"]["relativePath"]
            self.assertTrue(rel.startswith("media/"))
            self.assertEqual(updated["instrumental"]["status"], "ready")

            # Simulate moved/deleted media file
            (paths.projects_dir / pid / rel).unlink()
            reloaded = store.load_project(pid)
            self.assertEqual(reloaded["instrumental"]["status"], "missing")

    def test_upload_limit_enforced(self) -> None:
        with self.assertRaises(ProjectError):
            validate_audio_bytes("huge.wav", b"RIFF" + b"\x00" * MAX_AUDIO_UPLOAD_BYTES)

    def test_diagnostics_excludes_private_lyrics_and_filenames(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            apply_process_cache_env(paths)
            store = ProjectStore(paths)
            proj = store.create_project("Secret Song")
            proj["sections"][0]["lines"][0]["text"] = "SUPER_SECRET_PRIVATE_LYRIC_LINE"
            store.save_project(proj["id"], proj)
            store.attach_instrumental(proj["id"], "secret_demo_track.wav", make_minimal_wav())

            diag = collect_diagnostics(paths)
            report = format_text_report(diag)
            self.assertNotIn("SUPER_SECRET_PRIVATE_LYRIC_LINE", report)
            self.assertNotIn("secret_demo_track", report)
            self.assertIn("Offline acceptance not yet tested", report)
