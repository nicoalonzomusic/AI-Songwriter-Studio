"""Clean-room Pro Tools 2021 (.ptx) and Session Info Text (.txt) importer.

Reads Pro Tools .ptx binary container strings/metadata and Pro Tools
"Export Session Info as Text" (.txt) exports alongside an optional Audio Files/
folder to import track names, order, sample rate, bit depth, memory locations,
and WAV/AIFF audio clips cleanly.

Binary AAX plugin presets inside .ptx files are proprietary and cannot be
automatically translated into VST3 presets; detected AAX plugin names are
reported in a checklist so the user can load matching VST3s once and save a
Studio template.
"""

from __future__ import annotations

from pathlib import Path
import re
import struct
from typing import Any
import uuid

from .daw_engine import (
    DEFAULT_TRACK_COLORS,
    _make_empty_insert_slots,
    _make_empty_send_slots,
    default_buses,
    inspect_audio_file_channels,
)

AAX_NOTICE = (
    "Binary AAX plugin settings inside .ptx files cannot be automatically translated "
    "into VST3 presets. Review the detected tracks and AAX plugins checklist below, "
    "load your matching VST3 plugins once, and save a Studio template for instant recall."
)


def parse_export_info_text(text: str, audio_files_dir: Path | None = None) -> dict[str, Any]:
    """Parse Avid Pro Tools 'Export Session Info as Text' (.txt) cleanly."""
    lines = text.splitlines()
    session_name = "Imported Pro Tools Session"
    sample_rate = 48000
    bit_depth = 24
    tracks: list[dict[str, Any]] = []
    markers: list[dict[str, Any]] = []
    detected_aax: list[dict[str, str]] = []
    clip_files_found: list[str] = []

    section = ""
    current_track: dict[str, Any] | None = None

    for raw_ln in lines:
        ln = raw_ln.strip()
        if not ln:
            continue
        m_name = re.match(r"^SESSION NAME:\s*(.+)$", ln, re.IGNORECASE)
        if m_name:
            session_name = m_name.group(1).strip()
            continue
        m_sr = re.match(r"^SAMPLE RATE:\s*([0-9.]+)", ln, re.IGNORECASE)
        if m_sr:
            sr_val = int(round(float(m_sr.group(1))))
            if sr_val in (44100, 48000, 88200, 96000, 192000):
                sample_rate = sr_val
            continue
        m_bd = re.match(r"^BIT DEPTH:\s*(\d+)", ln, re.IGNORECASE)
        if m_bd:
            bd_val = int(m_bd.group(1))
            if bd_val in (16, 24, 32):
                bit_depth = bd_val
            continue

        if re.match(r"^T R A C K\s+L I S T I N G", ln, re.IGNORECASE) or ln.upper().startswith("TRACK NAME:"):
            section = "tracks"
            if ln.upper().startswith("TRACK NAME:"):
                t_name = ln.split(":", 1)[1].strip()
                current_track = {
                    "id": f"trk-ptx-{uuid.uuid4().hex[:8]}",
                    "name": t_name,
                    "type": "aux" if "aux" in t_name.lower() else ("master" if "master" in t_name.lower() else "audio"),
                    "channelFormat": "stereo" if re.search(r"(\.st|stereo|bus|master|beat|inst)", t_name, re.I) else "mono",
                    "color": DEFAULT_TRACK_COLORS[len(tracks) % len(DEFAULT_TRACK_COLORS)],
                    "mute": False,
                    "solo": False,
                    "soloSafe": False,
                    "recordArm": False,
                    "recordSafe": False,
                    "inputMonitor": False,
                    "volumeDb": 0.0,
                    "pan": 0.0,
                    "panR": 1.0,
                    "inputSource": "In 1",
                    "outputBusId": "master",
                    "inserts": _make_empty_insert_slots(),
                    "sends": _make_empty_send_slots(),
                    "clips": [],
                    "playlistView": "waveform",
                    "heightPx": 84,
                    "groupIds": [],
                }
                tracks.append(current_track)
            continue

        if re.match(r"^M A R K E R S\s+L I S T I N G", ln, re.IGNORECASE):
            section = "markers"
            continue

        if re.match(r"^O N L I N E\s+F I L E S", ln, re.IGNORECASE) or re.match(r"^F I L E S\s+I N\s+S E S S I O N", ln, re.IGNORECASE):
            section = "files"
            continue

        if re.match(r"^P L U G - I N S\s+L I S T I N G", ln, re.IGNORECASE):
            section = "plugins"
            continue

        if section == "tracks":
            m_plug = re.match(r"^PLUG-INS?:\s*(.+)$", ln, re.IGNORECASE)
            if m_plug and current_track is not None:
                for p in [x.strip() for x in m_plug.group(1).split(",") if x.strip()]:
                    detected_aax.append({"trackName": current_track["name"], "pluginName": p})
                continue
            m_fmt = re.match(r"^(?:FORMAT|CHANNEL WIDTH):\s*(mono|stereo)", ln, re.IGNORECASE)
            if m_fmt and current_track is not None:
                current_track["channelFormat"] = m_fmt.group(1).lower()
                continue
            m_type = re.match(r"^TRACK TYPE:\s*(audio|aux|master)", ln, re.IGNORECASE)
            if m_type and current_track is not None:
                current_track["type"] = m_type.group(1).lower()
                continue
            # Tab-separated clip rows: Channel \t Event \t Clip Name \t Start Time ...
            cols = [c.strip() for c in raw_ln.split("\t") if c.strip()]
            if len(cols) >= 3 and current_track is not None and not ln.upper().startswith(("CHANNEL", "PLUG-INS", "COMMENTS")):
                clip_name = cols[2] if len(cols) >= 3 else cols[0]
                if clip_name and not clip_name.startswith("("):
                    matched_path = _find_matching_audio_file(clip_name, audio_files_dir)
                    start_sec = _parse_protools_time_to_sec(cols[3] if len(cols) >= 4 else "0:00.000")
                    dur_sec = _parse_protools_time_to_sec(cols[5] if len(cols) >= 6 else "0:04.000") or 4.0
                    clip_fmt = current_track["channelFormat"]
                    if matched_path is not None:
                        try:
                            info = inspect_audio_file_channels(matched_path)
                            dur_sec = info["durationSec"] or dur_sec
                            clip_fmt = info["channelFormat"]
                            current_track["channelFormat"] = clip_fmt
                        except Exception:
                            pass
                        clip_files_found.append(matched_path.name)
                    current_track["clips"].append({
                        "id": f"clip-ptx-{uuid.uuid4().hex[:8]}",
                        "name": clip_name,
                        "fileRelPath": f"abs:{matched_path.resolve()}" if matched_path else "",
                        "isOriginalInstrumental": False,
                        "startSec": max(0.0, start_sec),
                        "durationSec": max(0.25, dur_sec),
                        "trimStartSec": 0.0,
                        "gainDb": 0.0,
                        "fadeInSec": 0.003,
                        "fadeOutSec": 0.003,
                        "muted": False,
                        "channelFormat": clip_fmt,
                        "color": current_track["color"],
                    })

        elif section == "plugins":
            cols = [c.strip() for c in raw_ln.split("\t") if c.strip()]
            if cols and not ln.upper().startswith(("MANUFACTURER", "PLUG-IN")):
                detected_aax.append({"trackName": "(Session)", "pluginName": " ".join(cols[:2])})

        elif section == "markers":
            cols = [c.strip() for c in raw_ln.split("\t") if c.strip()]
            if len(cols) >= 3 and cols[0].isdigit():
                markers.append({
                    "id": f"mkr-ptx-{cols[0]}",
                    "number": int(cols[0]),
                    "timeSec": _parse_protools_time_to_sec(cols[1]),
                    "name": cols[-1],
                })

    if audio_files_dir and audio_files_dir.is_dir() and not tracks:
        tracks = _build_tracks_from_audio_folder(audio_files_dir)

    return {
        "ok": True,
        "sourceFormat": "ptx_export_txt",
        "sessionName": session_name,
        "sampleRate": sample_rate,
        "bitDepth": bit_depth,
        "tracks": tracks,
        "buses": default_buses(),
        "memoryLocations": markers,
        "detectedAaxPlugins": detected_aax,
        "matchedAudioFiles": clip_files_found,
        "aaxNotice": AAX_NOTICE,
    }


def parse_ptx_binary(raw_bytes: bytes, filename: str = "Session.ptx", audio_files_dir: Path | None = None) -> dict[str, Any]:
    """Best-effort clean-room Pro Tools .ptx reader (reads binary header + ASCII/UTF-16 track, marker & plugin strings)."""
    if not raw_bytes or len(raw_bytes) < 16:
        raise ValueError("Empty or invalid .ptx file.")
    # Pro Tools .ptx header starts with '\x030010111100101011' or 'PTX' container bytes
    sample_rate = 48000
    for cand in (44100, 48000, 88200, 96000, 192000):
        if struct.pack("<I", cand) in raw_bytes[:4096]:
            sample_rate = cand
            break

    # Extract readable ASCII/UTF-8 strings safely from binary structure
    ascii_tokens = [m.group(0).decode("latin1") for m in re.finditer(rb"[A-Za-z0-9][A-Za-z0-9 _().#-]{2,64}", raw_bytes)]
    wav_refs: list[str] = []
    seen_wavs: set[str] = set()
    aax_hits: list[dict[str, str]] = []
    seen_aax: set[str] = set()
    track_names: list[str] = []
    seen_tracks: set[str] = set()

    aax_keywords = (
        "pro-q", "pro-c", "pro-l", "pro-r", "eq3", "dyn3", "d-verb", "mod delay",
        "auto-tune", "autotune", "melodyne", "cla-2a", "cla-76", "rcomp", "rvox",
        "valhalla", "decapitator", "echoboy", "ozone", "nectar", "neutron", "maxim",
    )
    track_hints = ("vox", "vocal", "lead", "adlib", "beat", "inst", "drum", "808", "bass", "aux", "master", "hook", "verse", "audio")

    for tok in ascii_tokens:
        clean = tok.strip()
        low = clean.lower()
        if re.search(r"\.(wav|aif|aiff|mp3|flac|m4a)$", low):
            if low not in seen_wavs:
                seen_wavs.add(low)
                wav_refs.append(clean)
            continue
        if any(k in low for k in aax_keywords):
            if low not in seen_aax:
                seen_aax.add(low)
                aax_hits.append({"trackName": "(Detected in .ptx)", "pluginName": clean})
            continue
        if len(clean) <= 36 and any(h in low for h in track_hints) and not any(x in low for x in ("pro tools", "digidesign", "avid")):
            if low not in seen_tracks:
                seen_tracks.add(low)
                track_names.append(clean)

    tracks: list[dict[str, Any]] = []
    matched_files: list[str] = []
    used_wavs: set[str] = set()

    for idx, tname in enumerate(track_names[:128]):
        t_type = "aux" if "aux" in tname.lower() else ("master" if "master" in tname.lower() else "audio")
        ch_fmt = "stereo" if re.search(r"(beat|inst|aux|master|st|stereo|verb|delay)", tname, re.I) else "mono"
        clips: list[dict[str, Any]] = []
        # Pair WAV refs whose stem overlaps track name
        stem_words = [w for w in re.split(r"[^a-z0-9]+", tname.lower()) if len(w) >= 3]
        for wref in wav_refs:
            if wref in used_wavs:
                continue
            wlow = wref.lower()
            if any(sw in wlow for sw in stem_words):
                used_wavs.add(wref)
                matched = _find_matching_audio_file(wref, audio_files_dir)
                dur = 4.0
                if matched is not None:
                    try:
                        info = inspect_audio_file_channels(matched)
                        dur = info["durationSec"] or 4.0
                        ch_fmt = info["channelFormat"]
                    except Exception:
                        pass
                    matched_files.append(matched.name)
                clips.append({
                    "id": f"clip-ptx-{uuid.uuid4().hex[:8]}",
                    "name": wref,
                    "fileRelPath": f"abs:{matched.resolve()}" if matched else "",
                    "isOriginalInstrumental": False,
                    "startSec": 0.0,
                    "durationSec": dur,
                    "trimStartSec": 0.0,
                    "gainDb": 0.0,
                    "fadeInSec": 0.003,
                    "fadeOutSec": 0.003,
                    "muted": False,
                    "channelFormat": ch_fmt,
                    "color": DEFAULT_TRACK_COLORS[idx % len(DEFAULT_TRACK_COLORS)],
                })
                break

        tracks.append({
            "id": f"trk-ptx-{uuid.uuid4().hex[:8]}",
            "name": tname,
            "type": t_type,
            "channelFormat": ch_fmt,
            "color": DEFAULT_TRACK_COLORS[idx % len(DEFAULT_TRACK_COLORS)],
            "mute": False,
            "solo": False,
            "soloSafe": False,
            "recordArm": False,
            "recordSafe": False,
            "inputMonitor": False,
            "volumeDb": 0.0,
            "pan": -1.0 if ch_fmt == "stereo" else 0.0,
            "panR": 1.0 if ch_fmt == "stereo" else 0.0,
            "inputSource": "In 1-2" if ch_fmt == "stereo" else "In 1",
            "outputBusId": "master" if t_type != "master" else "out-1-2",
            "inserts": _make_empty_insert_slots(),
            "sends": [] if t_type == "master" else _make_empty_send_slots(),
            "clips": clips,
            "playlistView": "waveform",
            "heightPx": 84,
            "groupIds": [],
        })

    # Add remaining unmatched WAV clips or scan Audio Files/ folder
    for wref in wav_refs:
        if wref in used_wavs:
            continue
        matched = _find_matching_audio_file(wref, audio_files_dir)
        dur = 4.0
        ch_fmt = "stereo"
        if matched is not None:
            try:
                info = inspect_audio_file_channels(matched)
                dur = info["durationSec"] or 4.0
                ch_fmt = info["channelFormat"]
            except Exception:
                pass
            matched_files.append(matched.name)
        idx = len(tracks)
        color = DEFAULT_TRACK_COLORS[idx % len(DEFAULT_TRACK_COLORS)]
        tracks.append({
            "id": f"trk-ptx-{uuid.uuid4().hex[:8]}",
            "name": Path(wref).stem[:24],
            "type": "audio",
            "channelFormat": ch_fmt,
            "color": color,
            "mute": False,
            "solo": False,
            "soloSafe": False,
            "recordArm": False,
            "recordSafe": False,
            "inputMonitor": False,
            "volumeDb": 0.0,
            "pan": -1.0 if ch_fmt == "stereo" else 0.0,
            "panR": 1.0 if ch_fmt == "stereo" else 0.0,
            "inputSource": "In 1-2" if ch_fmt == "stereo" else "In 1",
            "outputBusId": "master",
            "inserts": _make_empty_insert_slots(),
            "sends": _make_empty_send_slots(),
            "clips": [{
                "id": f"clip-ptx-{uuid.uuid4().hex[:8]}",
                "name": wref,
                "fileRelPath": f"abs:{matched.resolve()}" if matched else "",
                "isOriginalInstrumental": False,
                "startSec": 0.0,
                "durationSec": dur,
                "trimStartSec": 0.0,
                "gainDb": 0.0,
                "fadeInSec": 0.003,
                "fadeOutSec": 0.003,
                "muted": False,
                "channelFormat": ch_fmt,
                "color": color,
            }],
            "playlistView": "waveform",
            "heightPx": 84,
            "groupIds": [],
        })

    if audio_files_dir and audio_files_dir.is_dir() and not tracks:
        tracks = _build_tracks_from_audio_folder(audio_files_dir)

    return {
        "ok": True,
        "sourceFormat": "ptx_binary",
        "sessionName": Path(filename).stem,
        "sampleRate": sample_rate,
        "bitDepth": 24,
        "tracks": tracks,
        "buses": default_buses(),
        "memoryLocations": [],
        "detectedAaxPlugins": aax_hits,
        "matchedAudioFiles": matched_files,
        "aaxNotice": AAX_NOTICE,
    }


def _build_tracks_from_audio_folder(audio_dir: Path) -> list[dict[str, Any]]:
    tracks: list[dict[str, Any]] = []
    for idx, f in enumerate(sorted(audio_dir.iterdir())):
        if not f.is_file() or f.suffix.lower() not in (".wav", ".wave", ".aif", ".aiff", ".flac", ".mp3", ".m4a"):
            continue
        info = inspect_audio_file_channels(f)
        ch_fmt = info["channelFormat"]
        color = DEFAULT_TRACK_COLORS[idx % len(DEFAULT_TRACK_COLORS)]
        tracks.append({
            "id": f"trk-ptx-{uuid.uuid4().hex[:8]}",
            "name": f.stem[:24],
            "type": "audio",
            "channelFormat": ch_fmt,
            "color": color,
            "mute": False,
            "solo": False,
            "soloSafe": False,
            "recordArm": False,
            "recordSafe": False,
            "inputMonitor": False,
            "volumeDb": 0.0,
            "pan": -1.0 if ch_fmt == "stereo" else 0.0,
            "panR": 1.0 if ch_fmt == "stereo" else 0.0,
            "inputSource": "In 1-2" if ch_fmt == "stereo" else "In 1",
            "outputBusId": "master",
            "inserts": _make_empty_insert_slots(),
            "sends": _make_empty_send_slots(),
            "clips": [{
                "id": f"clip-ptx-{uuid.uuid4().hex[:8]}",
                "name": f.name,
                "fileRelPath": f"abs:{f.resolve()}",
                "isOriginalInstrumental": False,
                "startSec": 0.0,
                "durationSec": float(info["durationSec"] or 4.0),
                "trimStartSec": 0.0,
                "gainDb": 0.0,
                "fadeInSec": 0.003,
                "fadeOutSec": 0.003,
                "muted": False,
                "channelFormat": ch_fmt,
                "color": color,
            }],
            "playlistView": "waveform",
            "heightPx": 84,
            "groupIds": [],
        })
    return tracks


def _find_matching_audio_file(clip_name: str, audio_dir: Path | None) -> Path | None:
    if audio_dir is None or not audio_dir.is_dir():
        return None
    clean = Path(clip_name.strip()).name.lower()
    stem = Path(clean).stem
    for f in audio_dir.iterdir():
        if not f.is_file():
            continue
        if f.name.lower() == clean or f.stem.lower() == stem:
            return f
    return None


def _parse_protools_time_to_sec(txt: str) -> float:
    clean = str(txt or "").strip()
    m = re.match(r"^(\d+):(\d+(?:\.\d+)?)$", clean)
    if m:
        return int(m.group(1)) * 60.0 + float(m.group(2))
    m_hms = re.match(r"^(\d+):(\d+):(\d+(?:\.\d+)?)$", clean)
    if m_hms:
        return int(m_hms.group(1)) * 3600.0 + int(m_hms.group(2)) * 60.0 + float(m_hms.group(3))
    return 0.0
