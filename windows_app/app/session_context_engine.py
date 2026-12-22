"""Full real-time per-session context index & adaptive session memory engine.

Strictly confined inside `<SessionDir>\\AI Data\\`:
- `<SessionDir>\\AI Data\\session_context.json`
- `<SessionDir>\\AI Data\\session_memory.json`

ZERO cross-session leakage: every session writes/reads exclusively under its own
resolved `<SessionDir>\\AI Data\\` path. Works with ANY local or future hot-swapped LLM.

Tracks all 7 real-time data categories:
1. All 3 Lyrics sheets (full text, active sheet, line/word/syllable counts)
2. Song Setup & all Lyricist data / selected lyricist profiles
3. Main Instrumental audio file data (filename, duration, BPM, musical Key)
4. All uploaded/recorded Audio Files & Audio References (filenames + transcripts)
5. All Images uploaded (Image References\\), created, and edited (Images\\)
6. Complete Studio DAW state (tracks, colors, clips, playlists, inserts A-J,
   VST3 plugins used & available, sends A-J, buses, auxes, faders, pan, mute/solo, master bus)
7. All Studio Bot data, AI Chat threads, and AI Workspace state.
"""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .session_manager import SessionFolderManager, atomic_write_json

VOWEL_GROUP_RE = re.compile(r"[aeiouy]+", re.I)


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _estimate_syllables(text: str) -> int:
    total = 0
    for word in re.findall(r"[A-Za-z]+", str(text or "")):
        groups = VOWEL_GROUP_RE.findall(word)
        count = len(groups)
        if word.lower().endswith("e") and count > 1:
            count -= 1
        total += max(1, count)
    return total


def _truncate(val: Any, limit: int) -> str:
    s = str(val or "").strip()
    if len(s) <= limit:
        return s
    return s[: max(0, limit - 3)].rstrip() + "..."


def _detect_rhyme_density(lyrics_text: str) -> str:
    lines = [ln.strip() for ln in str(lyrics_text or "").splitlines() if ln.strip() and not ln.strip().startswith("[")]
    if len(lines) < 2:
        return "emerging"
    endings: list[str] = []
    for ln in lines:
        words = re.findall(r"[A-Za-z]+", ln.lower())
        if words:
            endings.append(words[-1][-2:] if len(words[-1]) >= 2 else words[-1])
    if not endings:
        return "emerging"
    unique_ratio = len(set(endings)) / max(1, len(endings))
    if unique_ratio <= 0.55:
        return "high (tight rhyme schemes)"
    if unique_ratio <= 0.8:
        return "balanced"
    return "loose / conversational"


def _extract_memory_insights(
    user_message: str,
    assistant_text: str,
    project: dict[str, Any] | None = None,
) -> dict[str, Any]:
    msg = str(user_message or "").strip()
    low = msg.lower()
    themes: list[str] = []
    for kw in (
        "heartbreak", "love", "late night", "hustle", "money", "city", "drive",
        "nostalgia", "pain", "hope", "faith", "party", "summer", "rain", "dreams",
        "loyalty", "betrayal", "freedom", "healing", "home",
    ):
        if kw in low:
            themes.append(kw)

    style_notes: list[str] = []
    for pat, label in (
        (r"\b(melodic|singing|sung)\b", "melodic vocal delivery"),
        (r"\b(fast|double[- ]?time|rapid)\b", "fast cadence / double-time"),
        (r"\b(laid[- ]?back|chill|relaxed|pocket)\b", "laid-back pocket flow"),
        (r"\b(dark|moody|gritty|raw)\b", "dark / gritty mood"),
        (r"\b(bright|uplifting|anthem|energetic)\b", "bright / anthemic energy"),
        (r"\b(punchline|wordplay|metaphor)\b", "dense wordplay & punchlines"),
        (r"\b(simple|catchy|minimal|hook)\b", "catchy minimal phrasing"),
    ):
        if re.search(pat, low):
            style_notes.append(label)

    vocal_mix_goals: list[str] = []
    for pat, label in (
        (r"\b(reverb|delay|space|wet)\b", "spatial vocal FX (reverb/delay)"),
        (r"\b(compress|punch|level|dyn3|limiting)\b", "tight vocal compression"),
        (r"\b(bright|air|presence|eq|high end)\b", "bright vocal presence / EQ"),
        (r"\b(warm|analog|saturation|tape)\b", "warm analog tone"),
        (r"\b(autotune|pitch|tune|harmon)\b", "tuned / harmonized vocals"),
        (r"\b(dry|intimate|upfront|close)\b", "upfront dry vocal"),
        (r"\b(apollo|mic|interface|record)\b", "Apollo Twin USB vocal tracking"),
    ):
        if re.search(pat, low):
            vocal_mix_goals.append(label)

    preference_signal: str | None = None
    if re.search(r"\b(love this|keep that|perfect|yes that|fire|dope|use this)\b", low):
        preference_signal = f"Liked: {_truncate(msg, 120)}"
    elif re.search(r"\b(don'?t like|hate|less |no more|skip|avoid|too cheesy|too generic|rewrite)\b", low):
        preference_signal = f"Avoid/Refine: {_truncate(msg, 120)}"

    lyrics_blob = ""
    if isinstance(project, dict):
        for sh in (project.get("sheets") or []):
            if isinstance(sh, dict):
                lyrics_blob += "\n" + str(sh.get("lyricsText") or "")

    return {
        "themes": themes,
        "styleNotes": style_notes,
        "vocalMixGoals": vocal_mix_goals,
        "preferenceSignal": preference_signal,
        "rhymeDensity": _detect_rhyme_density(lyrics_blob),
        "turnDigest": f"User: {_truncate(msg, 110)} -> AI: {_truncate(assistant_text, 110)}",
    }


def _default_memory(session_id: str) -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "sessionId": session_id,
        "updatedAt": _utc_now(),
        "turnCount": 0,
        "flowAndCadence": [],
        "rhymeDensity": "emerging",
        "themes": [],
        "likedEdits": [],
        "rejectedEdits": [],
        "vocalMixGoals": [],
        "recentDigests": [],
    }


def _merge_unique(existing: list[str], additions: list[str], cap: int = 16) -> list[str]:
    out = list(existing)
    seen = {str(x).lower() for x in out}
    for item in additions:
        clean = str(item or "").strip()
        if clean and clean.lower() not in seen:
            out.append(clean)
            seen.add(clean.lower())
    return out[-cap:]


class SessionContextEngine:
    """Maintains per-session live context JSON and adaptive session memory JSON."""

    def __init__(self, sessions: SessionFolderManager) -> None:
        self.sessions = sessions

    def _ai_data_dir(self, session_id: str) -> Path:
        entry = self.sessions.get_session_entry(session_id)
        if not entry or not entry.get("folderPath"):
            raise ValueError(f"Session '{session_id}' does not have a folder path.")
        session_dir = Path(entry["folderPath"]).resolve()
        ai_dir = (session_dir / "AI Data").resolve()
        if not str(ai_dir).startswith(str(session_dir) + os.sep):
            raise ValueError("Session AI Data path escapes session folder.")
        ai_dir.mkdir(parents=True, exist_ok=True)
        return ai_dir

    def context_path(self, session_id: str) -> Path:
        return self._ai_data_dir(session_id) / "session_context.json"

    def memory_path(self, session_id: str) -> Path:
        return self._ai_data_dir(session_id) / "session_memory.json"

    def _list_session_images(self, session_id: str) -> dict[str, list[dict[str, Any]]]:
        entry = self.sessions.get_session_entry(session_id)
        refs: list[dict[str, Any]] = []
        generated: list[dict[str, Any]] = []
        if not entry or not entry.get("folderPath"):
            return {"uploadedReferences": refs, "createdOrEdited": generated}
        session_dir = Path(entry["folderPath"]).resolve()
        for sub, target in (("Image References", refs), ("Images", generated)):
            folder = (session_dir / sub).resolve()
            if not folder.exists() or not str(folder).startswith(str(session_dir) + os.sep):
                continue
            for p in sorted(folder.iterdir(), key=lambda x: x.name.lower()):
                if p.is_file() and p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
                    target.append({
                        "filename": p.name,
                        "relativePath": f"{sub}/{p.name}",
                        "bytes": p.stat().st_size,
                    })
        # Check optional library metadata inside AI Data/library.json for prompts & edit history
        lib_meta: dict[str, dict[str, Any]] = {}
        lib_file = self._ai_data_dir(session_id) / "library.json"
        if lib_file.is_file():
            try:
                raw_lib = json.loads(lib_file.read_text(encoding="utf-8"))
                items = raw_lib if isinstance(raw_lib, list) else raw_lib.get("items", [])
                for item in items:
                    if isinstance(item, dict) and item.get("filename"):
                        lib_meta[str(item["filename"])] = item
            except Exception:
                pass
        for img in generated:
            meta = lib_meta.get(img["filename"], {})
            if meta.get("prompt"):
                img["prompt"] = _truncate(meta["prompt"], 220)
            if meta.get("editHistory"):
                img["editHistory"] = meta["editHistory"][-5:]
        return {"uploadedReferences": refs, "createdOrEdited": generated}

    def build_and_save_context(
        self,
        session_id: str,
        *,
        project: dict[str, Any] | None = None,
        daw_session: dict[str, Any] | None = None,
        lyricists: list[dict[str, Any]] | None = None,
        available_plugins: list[str] | None = None,
        studio_bots: list[dict[str, Any]] | None = None,
        ai_threads: list[dict[str, Any]] | None = None,
        ai_workspace_state: dict[str, Any] | None = None,
        extra_images: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Snapshot ALL 7 real-time session data categories into session_context.json."""
        proj = project if isinstance(project, dict) else {}
        brief = proj.get("brief") if isinstance(proj.get("brief"), dict) else {}

        # 1. All 3 Lyrics sheets
        sheets_summary: list[dict[str, Any]] = []
        raw_sheets = proj.get("sheets") if isinstance(proj.get("sheets"), list) else []
        active_sheet_num = int(proj.get("activeSheetNumber") or 1)
        for idx, sh in enumerate(raw_sheets[:3], start=1):
            if not isinstance(sh, dict):
                continue
            txt = str(sh.get("lyricsText") or "")
            non_empty = [ln for ln in txt.splitlines() if ln.strip()]
            words = re.findall(r"[A-Za-z0-9'’-]+", txt)
            sheets_summary.append({
                "sheetNumber": int(sh.get("sheetNumber") or idx),
                "title": str(sh.get("title") or ""),
                "isActive": int(sh.get("sheetNumber") or idx) == active_sheet_num,
                "lineCount": len(non_empty),
                "wordCount": len(words),
                "syllableCount": _estimate_syllables(txt),
                "text": _truncate(txt, 2400),
            })

        # 2. Song Setup & Lyricist profiles
        active_lyricists = lyricists if isinstance(lyricists, list) else (
            proj.get("activeLyricists") if isinstance(proj.get("activeLyricists"), list) else []
        )
        setup_and_lyricists = {
            "songTitle": str(brief.get("title") or proj.get("title") or ""),
            "subject": _truncate(brief.get("subject") or "", 300),
            "perspective": str(brief.get("perspective") or ""),
            "emotionalDirection": str(brief.get("emotionalDirection") or ""),
            "emotionalIntensity": str(brief.get("emotionalIntensity") or ""),
            "syllableTarget": brief.get("syllableTarget"),
            "lyricists": [
                {
                    "id": str(l.get("id") or ""),
                    "name": str(l.get("name") or ""),
                    "personality": str(l.get("personality") or l.get("styleNotes") or "").strip(),
                    "voiceProfile": _truncate(l.get("voiceProfile") or "", 400),
                    "sampleLyrics": _truncate(l.get("sampleLyrics") or "", 1200),
                }
                for l in active_lyricists
                if isinstance(l, dict)
            ],
        }

        # 3. Main Instrumental audio file data
        inst = proj.get("instrumental") if isinstance(proj.get("instrumental"), dict) else {}
        if not inst and isinstance(proj.get("audio"), dict):
            inst = proj["audio"]
        main_instrumental = {
            "filename": str(inst.get("displayName") or inst.get("filename") or inst.get("originalName") or ""),
            "durationSec": inst.get("durationSec") or inst.get("duration"),
            "bpm": brief.get("bpm") or inst.get("bpm"),
            "musicalKey": brief.get("key") or brief.get("musicalKey") or inst.get("musicalKey"),
            "vibeSummary": _truncate(inst.get("vibeSummary") or "", 240),
            "notes": _truncate(inst.get("notes") or "", 240),
            "transcript": _truncate(inst.get("detectedLyrics") or inst.get("transcript") or "", 800),
        }

        # 4. All uploaded/recorded Audio Files & Audio References + transcripts
        audio_refs_out: list[dict[str, Any]] = []
        raw_refs = proj.get("audioReferences") or proj.get("references") or []
        for ref in (raw_refs if isinstance(raw_refs, list) else [])[:16]:
            if not isinstance(ref, dict):
                continue
            audio_refs_out.append({
                "name": str(ref.get("name") or ref.get("filename") or ""),
                "source": str(ref.get("source") or "upload"),
                "durationSec": ref.get("durationSec") or ref.get("duration"),
                "bpm": ref.get("bpm"),
                "musicalKey": ref.get("musicalKey"),
                "vibeSummary": _truncate(ref.get("vibeSummary") or "", 180),
                "transcript": _truncate(ref.get("transcript") or ref.get("detectedLyrics") or "", 600),
            })

        # 5. All Images uploaded, created, and edited
        disk_images = self._list_session_images(session_id)
        if isinstance(extra_images, dict):
            for k in ("uploadedReferences", "createdOrEdited"):
                extra_list = extra_images.get(k)
                if isinstance(extra_list, list):
                    existing_names = {x.get("filename") for x in disk_images[k]}
                    for item in extra_list:
                        if isinstance(item, dict) and item.get("filename") not in existing_names:
                            disk_images[k].append(item)

        # 6. Complete Studio DAW state (tracks, plugins used/available, sends, buses, master)
        daw = daw_session if isinstance(daw_session, dict) else {}
        tracks_out: list[dict[str, Any]] = []
        used_plugins: set[str] = set()
        for idx, trk in enumerate((daw.get("tracks") or [])[:32]):
            if not isinstance(trk, dict):
                continue
            inserts = []
            for ins in (trk.get("inserts") or [])[:10]:
                if isinstance(ins, dict) and (ins.get("pluginName") or ins.get("name")):
                    pname = str(ins.get("pluginName") or ins.get("name"))
                    used_plugins.add(pname)
                    inserts.append({
                        "slot": ins.get("slot") or ins.get("index"),
                        "plugin": pname,
                        "bypassed": bool(ins.get("bypassed")),
                    })
            sends = []
            for snd in (trk.get("sends") or [])[:10]:
                if isinstance(snd, dict) and (snd.get("target") or snd.get("busId")):
                    sends.append({
                        "slot": snd.get("slot") or snd.get("index"),
                        "target": str(snd.get("target") or snd.get("busId")),
                        "level": snd.get("level"),
                    })
            clips = [
                {
                    "name": str(c.get("name") or "clip"),
                    "startSec": c.get("startSec") or c.get("startTime"),
                    "durationSec": c.get("durationSec") or c.get("duration"),
                    "transcript": _truncate(c.get("transcript") or "", 300),
                }
                for c in (trk.get("clips") or [])[:12]
                if isinstance(c, dict)
            ]
            tracks_out.append({
                "name": str(trk.get("name") or f"Track {idx + 1}"),
                "type": str(trk.get("type") or "audio"),
                "color": str(trk.get("color") or ""),
                "volume": trk.get("volume", 1.0),
                "pan": trk.get("pan", 0.0),
                "muted": bool(trk.get("muted")),
                "solo": bool(trk.get("solo")),
                "playlist": str(trk.get("activePlaylistName") or trk.get("playlist") or ""),
                "inserts": inserts,
                "sends": sends,
                "clips": clips,
            })

        avail_set = {str(p).strip() for p in (available_plugins or daw.get("availablePlugins") or []) if str(p).strip()}
        unused_plugins = sorted(avail_set - used_plugins)
        daw_summary = {
            "bpm": daw.get("bpm") or main_instrumental.get("bpm"),
            "sampleRate": daw.get("sampleRate") or 48000,
            "masterBus": daw.get("masterBus") or daw.get("master") or {},
            "tracks": tracks_out,
            "usedPlugins": sorted(used_plugins),
            "availableUnusedPlugins": unused_plugins[:40],
        }

        # 7. Studio Bot data, AI Chat threads & AI Workspace state
        bots_list = studio_bots if isinstance(studio_bots, list) else []
        threads_list = ai_threads if isinstance(ai_threads, list) else []
        if not threads_list:
            tfile = self._ai_data_dir(session_id) / "threads.json"
            if tfile.is_file():
                try:
                    loaded = json.loads(tfile.read_text(encoding="utf-8"))
                    if isinstance(loaded, list):
                        threads_list = loaded
                except Exception:
                    pass
        ai_summary = {
            "studioBots": [
                {
                    "name": str(b.get("name") or ""),
                    "description": _truncate(b.get("description") or "", 140),
                    "instructions": _truncate(b.get("instructions") or "", 200),
                }
                for b in bots_list[:8]
                if isinstance(b, dict)
            ],
            "threadCount": len(threads_list),
            "recentThreadTitles": [
                str(t.get("title") or "Untitled Chat")
                for t in threads_list[-8:]
                if isinstance(t, dict)
            ],
            "workspaceState": ai_workspace_state if isinstance(ai_workspace_state, dict) else {},
        }

        payload = {
            "schemaVersion": 1,
            "sessionId": session_id,
            "updatedAt": _utc_now(),
            "categories": {
                "lyricsSheets": sheets_summary,
                "setupAndLyricists": setup_and_lyricists,
                "mainInstrumental": main_instrumental,
                "audioFilesAndReferences": audio_refs_out,
                "images": disk_images,
                "studioDaw": daw_summary,
                "aiWorkspaceAndBots": ai_summary,
            },
        }
        atomic_write_json(self.context_path(session_id), payload)
        return payload

    def load_context(self, session_id: str) -> dict[str, Any] | None:
        path = self.context_path(session_id)
        if not path.is_file():
            return None
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return None

    def load_memory(self, session_id: str) -> dict[str, Any]:
        path = self.memory_path(session_id)
        if path.is_file():
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return data
            except Exception:
                pass
        return _default_memory(session_id)

    def update_memory_after_turn(
        self,
        session_id: str,
        *,
        user_message: str,
        assistant_text: str,
        project: dict[str, Any] | None = None,
        temporary_chat: bool = False,
    ) -> dict[str, Any]:
        """Adaptively update session_memory.json after a turn (skipped in Temporary Chat)."""
        mem = self.load_memory(session_id)
        if temporary_chat:
            return mem
        insights = _extract_memory_insights(user_message, assistant_text, project=project)
        mem["updatedAt"] = _utc_now()
        mem["turnCount"] = int(mem.get("turnCount") or 0) + 1
        mem["rhymeDensity"] = insights["rhymeDensity"]
        mem["themes"] = _merge_unique(list(mem.get("themes") or []), insights["themes"], cap=16)
        mem["flowAndCadence"] = _merge_unique(list(mem.get("flowAndCadence") or []), insights["styleNotes"], cap=12)
        mem["vocalMixGoals"] = _merge_unique(list(mem.get("vocalMixGoals") or []), insights["vocalMixGoals"], cap=12)
        sig = insights.get("preferenceSignal")
        if isinstance(sig, str):
            if sig.startswith("Liked:"):
                mem["likedEdits"] = _merge_unique(list(mem.get("likedEdits") or []), [sig], cap=12)
            else:
                mem["rejectedEdits"] = _merge_unique(list(mem.get("rejectedEdits") or []), [sig], cap=12)
        mem["recentDigests"] = (list(mem.get("recentDigests") or []) + [insights["turnDigest"]])[-10:]
        atomic_write_json(self.memory_path(session_id), mem)
        return mem

    def build_prompt_context_block(
        self,
        session_id: str,
        *,
        token_budget_chars: int = 6500,
    ) -> str:
        """Render a compact, token-budgeted context + adaptive memory block for ANY LLM."""
        ctx = self.load_context(session_id)
        mem = self.load_memory(session_id)
        parts: list[str] = []

        if ctx and isinstance(ctx.get("categories"), dict):
            cats = ctx["categories"]
            setup = cats.get("setupAndLyricists") or {}
            inst = cats.get("mainInstrumental") or {}
            parts.append(
                f"SONG: {setup.get('songTitle') or 'Untitled'} | BPM: {inst.get('bpm') or 'unknown'} | Key: {inst.get('musicalKey') or 'unknown'} | Main Inst: {inst.get('filename') or 'none'}"
            )
            if setup.get("lyricists"):
                lnames = ", ".join(l.get("name", "") for l in setup["lyricists"] if l.get("name"))
                parts.append(f"ACTIVE LYRICISTS: {lnames}")
            for sh in (cats.get("lyricsSheets") or []):
                tag = " (ACTIVE)" if sh.get("isActive") else ""
                parts.append(
                    f"SHEET {sh.get('sheetNumber')}{tag} ({sh.get('wordCount', 0)}w, {sh.get('syllableCount', 0)} syl): {_truncate(sh.get('text') or '', 700)}"
                )
            refs = cats.get("audioFilesAndReferences") or []
            if refs:
                ref_lines = [
                    f"{r.get('name')} ({r.get('bpm') or '?'} BPM, {r.get('musicalKey') or '?'})"
                    + (f" transcript: {_truncate(r.get('transcript'), 160)}" if r.get("transcript") else "")
                    for r in refs[:6]
                ]
                parts.append("AUDIO REFS: " + " | ".join(ref_lines))
            imgs = cats.get("images") or {}
            gen_n = len(imgs.get("createdOrEdited") or [])
            ref_n = len(imgs.get("uploadedReferences") or [])
            if gen_n or ref_n:
                parts.append(f"IMAGES: {ref_n} reference(s), {gen_n} created/edited")
            daw = cats.get("studioDaw") or {}
            trks = daw.get("tracks") or []
            if trks:
                used = ", ".join((daw.get("usedPlugins") or [])[:12]) or "none"
                unused = ", ".join((daw.get("availableUnusedPlugins") or [])[:10]) or "none"
                parts.append(
                    f"STUDIO DAW: {len(trks)} track(s) | Used plugins: {used} | Available unused: {unused}"
                )
            ai_ws = cats.get("aiWorkspaceAndBots") or {}
            bots = [b.get("name", "") for b in (ai_ws.get("studioBots") or []) if b.get("name")]
            if bots:
                parts.append(f"STUDIO BOTS: {', '.join(bots)}")

        if int(mem.get("turnCount") or 0) > 0:
            mem_bits = [f"turns={mem.get('turnCount')}", f"rhyme_density={mem.get('rhymeDensity')}"]
            if mem.get("themes"):
                mem_bits.append("themes=" + ",".join(mem["themes"][-6:]))
            if mem.get("flowAndCadence"):
                mem_bits.append("flow=" + ",".join(mem["flowAndCadence"][-5:]))
            if mem.get("vocalMixGoals"):
                mem_bits.append("mix_goals=" + ",".join(mem["vocalMixGoals"][-5:]))
            if mem.get("likedEdits"):
                mem_bits.append("liked=" + "; ".join(mem["likedEdits"][-3:]))
            if mem.get("rejectedEdits"):
                mem_bits.append("avoid=" + "; ".join(mem["rejectedEdits"][-3:]))
            parts.append("ADAPTIVE SESSION MEMORY: " + " | ".join(mem_bits))

        text = "\n".join(parts).strip()
        if len(text) > token_budget_chars:
            text = text[:token_budget_chars].rstrip() + "..."
        return text
