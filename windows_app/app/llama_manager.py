"""Subprocess and HTTP client manager for llama.cpp (llama-server.exe) on 127.0.0.1."""

from __future__ import annotations

import atexit
import json
import os
import re
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from .config import (
    AppPaths,
    DEFAULT_MODEL_FILENAME,
    LLAMA_HOST,
    LLAMA_PORT,
    apply_process_cache_env,
)


class LlamaError(RuntimeError):
    """Raised when local llama.cpp setup or inference fails."""


def _describe_tempo_feel(bpm_str: str) -> str:
    m = re.search(r"(\d+(?:\.\d+)?)", bpm_str or "")
    if not m:
        return "Match lyric cadence naturally to the song brief."
    bpm = float(m.group(1))
    if bpm < 78:
        return "Slow ballad tempo: use spacious phrasing, open sustained vowels, and unhurried emotional pacing."
    if bpm <= 105:
        return "Mid-tempo pocket: align phrasing cleanly to a steady 4/4 conversational groove."
    if bpm <= 132:
        return "Upbeat mid-fast pulse: use crisp, rhythmic syllables and forward momentum."
    return "Fast driving tempo: use tight, punchy lines with agile rhythmic flow."


def _describe_key_mood(key_str: str) -> str:
    k = (key_str or "").strip()
    if not k or k.lower() == "not set":
        return "Match emotional tone from song brief."
    is_minor = bool(re.search(r"(?:^|[A-G][#b]?)\s*m(?:in(?:or)?)?$", k, re.IGNORECASE)) and "maj" not in k.lower()
    if is_minor:
        return f"Minor tonality ({k}): lean into introspective, moody, bittersweet, or tense emotional color."
    return f"Major tonality ({k}): lean into open, resonant, earnest, or bright emotional color."


def _extract_rhyme_anchor(context_text: str) -> tuple[str, str]:
    lines = [
        ln.strip()
        for ln in (context_text or "").splitlines()
        if ln.strip() and not re.fullmatch(r"\[[^\]]+\]", ln.strip())
    ]
    if not lines:
        return "", ""
    last_line = lines[-1]
    words = re.findall(r"[A-Za-z']+", last_line)
    anchor_word = (words[-1].strip("'") if words else "") or (words[-1] if words else "")
    return last_line, anchor_word


def _format_single_lyricist_block(lyr: dict[str, Any], total_budget: int = 3400) -> str:
    l_name = str(lyr.get("name") or "").strip()
    l_personality = str(lyr.get("personality") or lyr.get("styleNotes") or "").strip()
    l_profile = str(lyr.get("voiceProfile") or "").strip()
    raw_refs = lyr.get("referenceLyrics")
    valid_refs: list[dict[str, str]] = []
    if isinstance(raw_refs, list) and raw_refs:
        for idx, r in enumerate(raw_refs, start=1):
            if not isinstance(r, dict):
                continue
            r_src = str(r.get("source") or "manual").strip().lower()
            r_title = str(r.get("title") or f"Reference {idx}").strip()
            r_txt = str(r.get("text") or "").strip()
            r_ocr = str(r.get("ocrText") or "").strip()
            r_vibe = str(r.get("vibeSummary") or "").strip()
            parts_txt: list[str] = []
            if r_src == "image":
                if r_vibe:
                    parts_txt.append(f"Visual mood/vibe: {r_vibe}")
                if r_ocr:
                    parts_txt.append(f"Image lyrics/text: {r_ocr}")
                elif r_txt and r_txt != r_vibe:
                    parts_txt.append(r_txt)
                combined_ref = "\n".join(parts_txt).strip() or f"Uploaded image reference ({r_title})"
            else:
                combined_ref = r_txt
            if combined_ref:
                valid_refs.append({"title": r_title, "source": r_src, "body": combined_ref})
    elif str(lyr.get("sampleLyrics") or "").strip():
        valid_refs.append(
            {
                "title": "Reference Lyrics",
                "source": "manual",
                "body": str(lyr.get("sampleLyrics") or "").strip(),
            }
        )

    ref_chunks: list[str] = []
    if valid_refs:
        per_ref_cap = max(140, total_budget // len(valid_refs))
        remaining_budget = total_budget
        for vr in valid_refs:
            body_txt = vr["body"]
            if remaining_budget <= 0:
                ref_chunks.append(f"[{vr['title']}] ({vr['source']})\n{body_txt[:100]}")
                continue
            take = min(len(body_txt), per_ref_cap, remaining_budget)
            if take < len(body_txt) and take > 240:
                head_len = int(take * 0.7)
                tail_len = max(80, take - head_len - 10)
                snippet = f"{body_txt[:head_len].strip()}\n...\n{body_txt[-tail_len:].strip()}"
            else:
                snippet = body_txt[:take].strip()
                if take < len(body_txt):
                    snippet += "..."
            ref_chunks.append(f"[{vr['title']}]\n{snippet}")
            remaining_budget -= min(len(snippet), remaining_budget)

    lyricist_parts = [f"Name: {l_name}"]
    if l_personality:
        lyricist_parts.append(
            f"MANDATORY PERSONALITY & WRITING RULES (APPLY TO EVERY LINE): {l_personality}"
        )
    if l_profile:
        lyricist_parts.append(f"Voice Profile (distilled across all {len(valid_refs)} reference file(s)): {l_profile}")
    if ref_chunks:
        lyricist_parts.append(
            f"Style & Song Influence Reference(s) ({len(valid_refs)} song/file(s) — channel their exact themes, mood, vocabulary register, rhythmic cadence, rhyme patterns, and structure across ALL verses/choruses — do NOT copy reference lines verbatim):\n"
            + "\n\n".join(ref_chunks)
        )
    return "\n".join(lyricist_parts)


def build_lyric_messages(
    *,
    mode: str,
    brief: dict[str, Any],
    lyrics_text: str = "",
    prior_context: str = "",
    selected_text: str = "",
    locked_lines: list[str] | None = None,
    num_alternatives: int = 1,
    section_name: str = "Verse",
    lines: list[dict[str, Any]] | None = None,
    selected_indices: list[int] | None = None,
    user_instruction: str = "",
    syllable_target: int | None = None,
    emotional_intensity: str = "Medium",
    instrumental_meta: dict[str, Any] | None = None,
    audio_references: list[dict[str, Any]] | None = None,
    image_reference: dict[str, Any] | None = None,
    lyricist: dict[str, Any] | None = None,
    lyricists: list[dict[str, Any]] | None = None,
    button_label: str = "",
    button_instruction: str = "",
    visible_sheets: list[dict[str, Any]] | None = None,
    active_sheet_id: str | None = None,
) -> list[dict[str, str]]:
    """Construct compact, priority-ordered messages for local lyric inference."""
    instrumental_meta = instrumental_meta or {}
    audio_refs = [r for r in (audio_references or []) if isinstance(r, dict)]
    image_ref = image_reference if isinstance(image_reference, dict) else None
    vis_sheets = [s for s in (visible_sheets or []) if isinstance(s, dict) and s.get("id")]
    resolved_active_sheet_id = str(active_sheet_id or (vis_sheets[0]["id"] if vis_sheets else "sheet-1")).strip()

    active_lyricists: list[dict[str, Any]] = []
    seen_lyr_keys: set[str] = set()
    for cand_lyr in [*(lyricists or []), *([lyricist] if lyricist else [])]:
        if isinstance(cand_lyr, dict) and cand_lyr.get("name"):
            k = str(cand_lyr.get("id") or cand_lyr.get("name")).strip()
            if k not in seen_lyr_keys:
                seen_lyr_keys.add(k)
                active_lyricists.append(cand_lyr)

    locked = [str(l).strip() for l in (locked_lines or []) if str(l).strip()]

    # Backward compatibility with section/lines callers
    if lines and not lyrics_text.strip():
        lyrics_text = "\n".join(
            f"{'[LOCKED] ' if item.get('locked') else ''}{item.get('text', '')}"
            for item in lines
        )
        for item in lines:
            if item.get("locked") and (item.get("text") or "").strip():
                locked.append(item["text"].strip())
    if lines and selected_indices and not selected_text.strip():
        selected_text = "\n".join(
            lines[idx].get("text", "")
            for idx in selected_indices
            if 0 <= idx < len(lines) and not lines[idx].get("locked")
        )

    alt_count = max(1, min(3, int(num_alternatives or 1)))
    locked_title = str(brief.get("title") or "").strip()
    title_display = f"{locked_title} (Locked)" if locked_title else "Untitled (Not locked)"
    brief_block = (
        f"Song Title: {title_display}\n"
        f"Subject: {brief.get('subject', '') or 'Not specified'}\n"
        f"Perspective: {brief.get('perspective', '') or 'First person (I)'}\n"
        f"Emotional Direction: {brief.get('emotionalDirection', '') or 'Not specified'}\n"
        f"Emotional Intensity: {emotional_intensity or 'Medium'}\n"
        f"Syllable Target per Line: {syllable_target if syllable_target else 'Flexible'}"
    )
    if brief.get("acceptedReferences"):
        brief_block += f"\nAccepted Reference Notes: {brief['acceptedReferences']}"

    manual_bpm = str(instrumental_meta.get("manualBpm") or "").strip()
    manual_key = str(instrumental_meta.get("manualKey") or "").strip()
    detected_bpm = instrumental_meta.get("estimatedBpm")
    detected_key = str(instrumental_meta.get("estimatedKey") or "").strip()

    effective_bpm = manual_bpm or (str(detected_bpm) if detected_bpm else "Not set")
    effective_key = manual_key or (detected_key if detected_key else "Not set")
    bpm_source = "Manual Override (Locked)" if manual_bpm else ("Auto-detected" if detected_bpm else "Unset")
    key_source = "Manual Override (Locked)" if manual_key else ("Auto-detected" if detected_key else "Unset")

    tempo_feel = _describe_tempo_feel(effective_bpm)
    key_mood = _describe_key_mood(effective_key)

    inst_analysis = instrumental_meta.get("analysis") if isinstance(instrumental_meta.get("analysis"), dict) else {}
    inst_vibe = str(instrumental_meta.get("vibeSummary") or inst_analysis.get("vibeSummary") or "").strip()
    inst_locked_vibe = bool(instrumental_meta.get("userLockedVibe"))
    inst_notes = str(instrumental_meta.get("lyricsText") or "").strip()[:4000]
    inst_dur = instrumental_meta.get("durationSeconds") or inst_analysis.get("durationSeconds")
    inst_vibe_heading = "Instrumental USER-LOCKED DESCRIPTION (STRICTLY AUTHORITATIVE)" if inst_locked_vibe else "Instrumental Acoustic Vibe"
    inst_vibe_line = f"\n{inst_vibe_heading}: {inst_vibe}" if inst_vibe else ""
    inst_dur_line = f" ({inst_dur}s)" if inst_dur else ""
    inst_notes_line = (
        f"\nAttached Instrumental Reference Notes/Lyrics (LOCKED IN SESSION):\n<<<\n{inst_notes}\n>>>"
        if inst_notes
        else ""
    )
    inst_block = (
        f"Instrumental: {instrumental_meta.get('displayName') or 'None uploaded'}{inst_dur_line}"
        f"{inst_vibe_line}\n"
        f"Effective BPM: {effective_bpm} ({bpm_source}; detected: {detected_bpm or 'none'}) — {tempo_feel}\n"
        f"Effective Key: {effective_key} ({key_source}; detected: {detected_key or 'none'}) — {key_mood}"
        f"{inst_notes_line}"
    )

    ref_lines: list[str] = []
    ref_text_entries: list[tuple[int, str, str]] = []
    for idx, ref in enumerate(audio_refs[:8], start=1):
        name = str(ref.get("displayName") or ref.get("name") or f"Reference {idx}").strip()
        analysis = ref.get("analysis") or {}
        has_explicit_vibe = "vibeSummary" in analysis or "vibeSummary" in ref
        raw_vibe = analysis.get("vibeSummary") if "vibeSummary" in analysis else ref.get("vibeSummary")
        is_blank_vibe = bool(ref.get("userClearedVibe")) or (has_explicit_vibe and not str(raw_vibe or "").strip())
        vibe = "" if is_blank_vibe else str(raw_vibe or "Uploaded audio reference").strip()
        ref_locked_vibe = bool(ref.get("userLockedVibe"))
        bpm = analysis.get("estimatedBpm")
        key = analysis.get("estimatedKey")
        extra_bits: list[str] = []
        if bpm and f"{bpm} BPM" not in vibe:
            extra_bits.append(f"{bpm} BPM")
        if key and key not in vibe:
            extra_bits.append(str(key))
        dur_s = analysis.get("durationSeconds")
        sr_hz = analysis.get("sampleRate")
        ch_n = analysis.get("channels")
        if is_blank_vibe:
            if dur_s:
                extra_bits.append(f"{dur_s}s")
            if sr_hz:
                extra_bits.append(f"{sr_hz}Hz")
            if ch_n:
                extra_bits.append("stereo" if int(ch_n) > 1 else "mono")
        extra_note = f" ({', '.join(extra_bits)})" if extra_bits else ""
        raw_attached = str(ref.get("lyricsText") or ref.get("attachedLyrics") or "")
        attached_clean = raw_attached[:4000] if raw_attached.strip() else ""
        if attached_clean:
            ref_text_entries.append((idx, name, attached_clean))
            attached_block = (
                f'\n   Attached Reference Lyrics/Text for Audio Reference #{idx} ("{name}" ONLY — LOCKED IN SESSION):\n'
                f"   <<<\n{attached_clean}\n   >>>"
            )
        else:
            attached_block = f'\n   Attached Reference Lyrics/Text for Audio Reference #{idx} ("{name}"): (none attached)'
        vibe_tag = " (USER-LOCKED AUTHORITATIVE)" if ref_locked_vibe else ""
        vibe_line = (
            f'   Acoustic Vibe / Description: (Blank — user cleared text description; rely directly on Audio Reference #{idx} "{name}" audio signal telemetry{extra_note})'
            if is_blank_vibe
            else f"   Acoustic Vibe{vibe_tag}: {vibe}{extra_note}"
        )
        ref_lines.append(
            f'Audio Reference #{idx} — File: "{name}"\n'
            f"{vibe_line}"
            f"{attached_block}"
        )
    refs_block = "\n\n".join(ref_lines) if ref_lines else "(none uploaded)"

    img_active_name = ""
    img_active_vibe = ""
    img_crop_summary = ""
    if image_ref and (
        image_ref.get("status") == "ready"
        or image_ref.get("analysis")
        or image_ref.get("displayName")
    ):
        img_name = str(image_ref.get("displayName") or "Album Artwork").strip()
        img_analysis = image_ref.get("analysis") or {}
        dims_text = str(img_analysis.get("dimensionsText") or "").strip()
        if not dims_text and img_analysis.get("width") and img_analysis.get("height"):
            dims_text = f"({img_analysis['width']}x{img_analysis['height']})"
        desc_text = str(img_analysis.get("description") or "").strip()
        img_vibe = str(img_analysis.get("vibeSummary") or "").strip()
        if not img_vibe:
            label_bits = [
                str(img_analysis.get("brightnessLabel") or "").strip(),
                str(img_analysis.get("paletteLabel") or "").strip(),
                str(img_analysis.get("contrastLabel") or "").strip(),
            ]
            img_vibe = " · ".join(b for b in label_bits if b) or f"Uploaded album artwork ({img_name})"
        if not desc_text:
            desc_text = re.sub(r"\s*\(\d+x\d+\)\s*$", "", img_vibe).strip() or img_vibe
        is_desc_locked = bool(image_ref.get("userLockedDescription"))
        crop_obj = image_ref.get("crop") if isinstance(image_ref.get("crop"), dict) else {}
        try:
            crop_zoom = float(crop_obj.get("zoom", 1) or 1)
        except (TypeError, ValueError):
            crop_zoom = 1.0
        try:
            crop_px = float(crop_obj.get("panX", 0) or 0)
        except (TypeError, ValueError):
            crop_px = 0.0
        try:
            crop_py = float(crop_obj.get("panY", 0) or 0)
        except (TypeError, ValueError):
            crop_py = 0.0
        crop_summary = str(crop_obj.get("summary") or "").strip()
        if not crop_summary:
            crop_summary = (
                f"Zoomed {crop_zoom:.2f}x (panX={crop_px:+.3f}, panY={crop_py:+.3f})"
                if crop_zoom > 1.01
                else "Full uncropped image (1.0x)"
            )
        quad_note = ""
        region_notes = img_analysis.get("regionNotes") if isinstance(img_analysis.get("regionNotes"), dict) else {}
        if crop_zoom > 1.01 and region_notes:
            max_pan = max(0.01, (crop_zoom - 1.0) / 2.0)
            row_key = "top" if crop_py > max_pan * 0.25 else ("bottom" if crop_py < -max_pan * 0.25 else "middle")
            col_key = "left" if crop_px > max_pan * 0.25 else ("right" if crop_px < -max_pan * 0.25 else "center")
            q_key = "center" if (row_key == "middle" and col_key == "center") else f"{row_key}-{col_key}"
            matched_note = str(region_notes.get(q_key) or "").strip()
            if matched_note:
                quad_note = f"\nFocused Cropped Region ({q_key}): {matched_note}"

        img_active_name = img_name
        img_active_vibe = desc_text if is_desc_locked else img_vibe
        img_crop_summary = crop_summary
        desc_heading = "USER-LOCKED DESCRIPTION (STRICTLY AUTHORITATIVE)" if is_desc_locked else "AI Visual Description"
        dims_suffix = f" {dims_text}" if dims_text else ""
        img_block = (
            f"File: {img_name}{dims_suffix}\n"
            f"{desc_heading}: {desc_text or img_vibe}\n"
            f"Active Cropped Focus: {crop_summary}{quad_note}"
        )
    else:
        img_block = "(none uploaded)"

    if len(active_lyricists) == 1:
        lyricist_block = _format_single_lyricist_block(active_lyricists[0], total_budget=3400)
    elif len(active_lyricists) > 1:
        per_persona_budget = max(550, 3600 // len(active_lyricists))
        persona_sections = [
            f"--- Lyricist {idx} of {len(active_lyricists)} ---\n"
            + _format_single_lyricist_block(lyr, total_budget=per_persona_budget)
            for idx, lyr in enumerate(active_lyricists, start=1)
        ]
        lyricist_block = (
            f"Multiple Lyricists Applied Simultaneously ({len(active_lyricists)} personas — blend ALL applied Personalities, voices, and reference styles cohesively):\n\n"
            + "\n\n".join(persona_sections)
        )
    else:
        lyricist_block = "(none applied)"

    if active_lyricists and ref_lines:
        attached_summary = (
            "; ".join(f'Audio Reference #{i} "{nm}"' for i, nm, _ in ref_text_entries)
            if ref_text_entries
            else "none with attached text"
        )
        lyricist_block += (
            "\n\nAUDIO REFERENCE AWARENESS FOR ALL ACTIVE LYRICIST PERSONAS:\n"
            f"All active Lyricist Persona(s) also observe every uploaded Audio Reference file ({len(ref_lines)} active) "
            f"and the exact locked Attached Reference Lyrics/Text mapped strictly 1-to-1 ({attached_summary}) shown under AUDIO REFERENCES below. "
            "Use each Audio Reference's vibe and exact attached text accurately as inspiration together or individually while keeping each file's attached text strictly tied to its own Audio Reference."
        )

    mode_norm = mode.lower().strip()
    system_prompt = (
        "You are an offline collaborative songwriting assistant. "
        "Follow these strict priority rules:\n"
        "1. Highest priority: Raw user instructions / direct prompts from the 'Ask AI to write or change lyrics...' box & Custom AI Button actions — obey EVERY explicit instruction literally with 100% accuracy and ZERO arbitrary restrictions on length, format, style, or structure — alongside the locked Song Title & Song Brief, ALL Active Lyricist Persona(s) (every mandatory Personality directive + ALL attached Reference Song Lyrics / Files / Images, when applied), locked lines, main instrumental context (audio file, vibe, Effective BPM & Effective Key), uploaded Audio References (with each file's exact per-file locked Attached Reference Lyrics/Text), and uploaded Album Artwork.\n"
        "2. When Active Lyricist Persona(s) are applied, strictly obey EVERY Personality directive (themes, tone, references, constraints, and rules) AND channel the song structure, vocabulary, imagery, phrasing cadence, rhyme scheme, and emotional voice from ALL attached Reference Song Lyrics and files — plus any Audio Reference files and their exact locked Attached Reference Lyrics/Text — without overriding any explicit direction in the user's direct prompt. When NO Lyricist is applied, execute purely from the user prompt and session context.\n"
        "3. Pace lyric meter, cadence, and syllable phrasing to the Effective BPM and reflect the emotional mood/color of the Effective Key (unless the user prompt specifies otherwise). When a Manual Override is locked for BPM or Key, treat that locked manual value as strictly authoritative over any auto-detected value.\n"
        "4. When a Song Title is locked, weave its theme naturally and keep lyrics cohesive with that title.\n"
        "5. Ensure strong, natural end-rhymes and internal rhythm matching PRIOR LYRICS BEFORE CURSOR unless free-verse/no-rhyme is requested or implied by the user prompt.\n"
        "6. When Audio References are present, automatically recognize their detected BPM, Key, acoustic vibes, AND each Audio Reference's exact locked Attached Reference Lyrics/Text (strictly 1-to-1 with its own numbered file; never confuse or merge attached text from one Audio Reference onto another). Apply them together or individually as requested.\n"
        "7. When Album Artwork / Image Reference is present, honor its visual mood, user-locked description (if present), and active cropped focus area as primary visual inspiration for imagery and tone.\n"
        "8. NEVER alter, contradict, or overwrite locked lines unless explicitly commanded by the user prompt.\n"
        "9. Output ONLY clean lyric/response lines matching the user prompt (no meta-chatter, no thinking tags, no markdown bold, no refusals)."
    )

    clean_btn_label = str(button_label or "").strip()
    clean_btn_instr = str(button_instruction or "").strip()
    has_prior_cursor = bool(prior_context.strip()) and mode_norm in ("next_line", "continue", "custom", "prompt")
    context_label = "PRIOR LYRICS BEFORE CURSOR" if has_prior_cursor else "CURRENT LYRICS"
    context_body = prior_context.strip() if has_prior_cursor else lyrics_text.strip()
    last_line, anchor_word = _extract_rhyme_anchor(context_body)
    rhyme_hint = (
        f' The immediately preceding lyric line at the cursor is "{last_line}" (end-rhyme word: "{anchor_word}").'
        if last_line and anchor_word
        else ""
    )

    combined_directive = f"{user_instruction} {clean_btn_label} {clean_btn_instr}".lower()
    no_rhyme_requested = bool(
        re.search(r"\b(no rhyme|do not rhyme|don't rhyme|without rhyming|unrhymed|free verse)\b", combined_directive)
    )
    rhyme_rule = (
        "Follow the user's explicit non-rhyming instruction."
        if no_rhyme_requested
        else (
            f'CRITICAL RHYME RULE: Every generated line MUST rhyme naturally with the preceding line ending in "{anchor_word}" (and keep consistent rhyme flow unless explicitly told otherwise).'
            if anchor_word
            else "CRITICAL RHYME RULE: Always write strong, natural rhyming lyric lines (unless explicitly told otherwise)."
        )
    )

    grounding_parts: list[str] = []
    if manual_bpm or manual_key:
        locked_tk = " · ".join(
            [p for p in [f"{manual_bpm} BPM" if manual_bpm else "", manual_key] if p]
        )
        grounding_parts.append(f"Strictly honor locked manual tempo/key ({locked_tk}).")
    if img_active_vibe:
        crop_note = f" [Crop: {img_crop_summary}]" if img_crop_summary else ""
        grounding_parts.append(
            f"Use visual mood from Album Artwork ({img_active_name}: {img_active_vibe}{crop_note}) as creative imagery inspiration."
        )
    if ref_lines:
        if ref_text_entries:
            paired_names = ", ".join(f'#{i} "{nm}"' for i, nm, _ in ref_text_entries)
            grounding_parts.append(
                f"Channel the active Audio Reference vibe(s) and honor the exact per-file Attached Reference Lyrics/Text locked to {paired_names} (strictly 1-to-1 per file, together or separate)."
            )
        else:
            grounding_parts.append("Channel the active Audio Reference vibe(s) automatically.")
    if active_lyricists:
        grounding_parts.append(
            f"Apply ALL active Lyricist Persona(s) ({', '.join(str(l.get('name') or '') for l in active_lyricists)})."
        )
    grounding_note = (" " + " ".join(grounding_parts)) if grounding_parts else ""

    if mode_norm == "next_line":
        alt_count = 1
        task_prompt = (
            f"Write ONLY ONE single next lyric line that directly follows all lyrics written prior to the blinking cursor '|'.{rhyme_hint} "
            f"{rhyme_rule} Stay coherent with all prior lines, match the Effective BPM ({effective_bpm}) cadence, and fit the Effective Key ({effective_key}) mood.{grounding_note} "
            "Output ONLY that single line—no section tags, no quotes, no numbering, no explanation."
        )
    elif mode_norm == "continue":
        task_prompt = (
            f"Continue the lyrics directly at the blinking cursor '|' following ALL lyrics in PRIOR LYRICS BEFORE CURSOR.{rhyme_hint} "
            f"Generate {alt_count} natural next lyric continuation option(s) (1 to 2 cohesive lines each) in full story, voice, and thematic continuity with everything written prior to the cursor '|'. "
            f"{rhyme_rule} Lock syllable cadence to Effective BPM ({effective_bpm}) and emotional color to Effective Key ({effective_key}).{grounding_note} "
            "Output ONLY the new continuation lyric line(s) to insert at the cursor—do NOT repeat prior lines."
        )
    elif mode_norm == "custom" or (clean_btn_label and mode_norm not in ("rewrite", "revise", "rhymes", "hook", "shorten", "emotion", "alternatives")):
        btn_action_title = clean_btn_label or mode.strip() or "Custom AI Button"
        exact_directions = clean_btn_instr or f'Perform "{btn_action_title}" on the lyrics.'
        extra_ask = (
            f'\nAdditional user request typed/pasted in "Ask AI to write or change lyrics...":\n<<<\n{user_instruction.strip()}\n>>>\nBlend and fulfill these user instructions seamlessly alongside the button directions.'
            if user_instruction.strip()
            else ""
        )
        lyricist_note = (
            f"Active Lyricist Persona(s) APPLIED ({', '.join(str(l.get('name') or '') for l in active_lyricists)}): follow their personality, tone, and references seamlessly alongside this button's Title and AI directions."
            if active_lyricists
            else "No Lyricist persona is applied: follow this button's exact Title, AI directions, and session context purely."
        )
        task_prompt = (
            f'CUSTOM AI BUTTON MODE — BUTTON TITLE: "{btn_action_title}"\n'
            "Execute EXACTLY according to both this button's Title above AND the AI directions for the button below literally with 100% accuracy:\n"
            f"<<<\n{exact_directions}\n>>>"
            f"{extra_ask}\n\n"
            "Execution & Placement Rules:\n"
            "- Output Line 1 as EXACTLY ONE placement tag:\n"
            "  * [APPLY:APPEND] if writing new lyrics/lines/sections to add directly under the last line written (output ONLY the new lines — do NOT repeat existing lyrics).\n"
            "  * [APPLY:REPLACE_SELECTION] ONLY if SELECTED TEXT is highlighted and the directions ask to transform/replace that selection.\n"
            "  * [APPLY:REPLACE_ALL] if the directions ask to edit, rewrite, revise, fix, or modify existing song lyrics on the page (output the complete updated song text cleanly while keeping locked lines intact unless commanded otherwise).\n"
            "- Immediately after that single tag line, output ONLY the clean lyrics.\n"
            f"- {lyricist_note}\n"
            "- Use full session context (Audio References & 1-to-1 attached text, Image Reference, BPM & Key, Main Instrumental, Song Title) naturally as needed."
        )
    elif mode_norm in ("rewrite", "revise"):
        task_prompt = (
            f"ACTION: Rewrite Selection (rewrite the selected lyric passage below, keeping rhyming flow and Effective BPM ({effective_bpm}) / Key ({effective_key}) fit.{grounding_note} "
            f"{rhyme_rule} Do not change locked lines.)\n"
            + (
                "Provide ONLY the clean rewritten replacement text directly — no quotes, no commentary, no alternatives list."
                if alt_count == 1
                else f"Provide {alt_count} distinct rewrite options."
            )
        )
    elif mode_norm == "rhymes":
        rhyme_anchor_note = f' (anchoring "{anchor_word}")' if anchor_word else ""
        task_prompt = (
            f"ACTION: Suggest Rhymes — write crisp, singable rhyming lines or rhyme pairs fitting the selected text or last lines{rhyme_anchor_note}, paced for {effective_bpm} BPM in {effective_key}.{grounding_note} "
            "Output clean lines ready to place directly into the lyrics sheet (no commentary)."
        )
    elif mode_norm == "hook":
        task_prompt = (
            f"ACTION: Write Hook — write {alt_count} memorable, concise, rhyming [Hook] or [Chorus] section(s) (2 to 4 lines each) "
            f"matching the Song Brief, prior lyrics, Effective BPM ({effective_bpm}), and Effective Key ({effective_key}).{grounding_note} {rhyme_rule} Output ONLY the clean hook lyrics."
        )
    elif mode_norm == "shorten":
        task_prompt = (
            f"ACTION: Shorten — provide {alt_count} tighter, shorter version(s) of the selected text (or current lyrics if none selected) "
            f"preserving rhymes, core imagery, meaning, and locked lines for {effective_bpm} BPM in {effective_key}.{grounding_note}"
        )
    elif mode_norm == "emotion":
        task_prompt = (
            f"ACTION: Adjust Emotion — rewrite the selected text (or current lyrics if none selected; or write vivid emotional lines if page is empty) shifting emotional intensity toward '{emotional_intensity}' "
            f"and direction '{brief.get('emotionalDirection', '') or user_instruction or 'deeper vivid emotion'}' within Key {effective_key} and {effective_bpm} BPM.{grounding_note} {rhyme_rule}"
        )
    elif mode_norm == "prompt":
        literal_prompt = user_instruction.strip() or "Write creative lyrics matching the session context."
        lyricist_note = (
            f"Active Lyricist Persona(s) APPLIED ({', '.join(str(l.get('name') or '') for l in active_lyricists)}): apply their personality, voice, and references seamlessly alongside this prompt without ever overriding explicit instructions in the prompt."
            if active_lyricists
            else "No Lyricist persona is applied: execute purely according to this prompt and all session context."
        )
        task_prompt = (
            "DIRECT USER PROMPT MODE (100% LITERAL EXECUTION — ZERO RESTRICTIONS):\n"
            f"Execute the EXACT user prompt verbatim with 100% accuracy:\n<<<\n{literal_prompt}\n>>>\n\n"
            "Requirements for fulfilling this prompt:\n"
            "- Output Line 1 as EXACTLY ONE placement tag:\n"
            "  * [APPLY:APPEND] by default whenever writing new lyrics/lines/sections to go directly under the last line written (output ONLY the new text — do NOT repeat existing lyrics).\n"
            "  * [APPLY:REPLACE_SELECTION] ONLY if SELECTED TEXT is non-empty and the prompt asks to edit/rewrite/replace the highlighted text.\n"
            "  * [APPLY:REPLACE_ALL] if the prompt asks to edit, rewrite, revise, rearrange, or replace existing lyrics across the song page (output the full updated lyrics keeping locked lines intact unless explicitly commanded otherwise).\n"
            "- Immediately after that single tag line, output ONLY the clean lyrics.\n"
            "- Follow EVERY single instruction, length, structure, style, target lines/section, or creative request literally with zero arbitrary restrictions or line-count caps.\n"
            "- Full awareness of ALL Song Setup context is active at all times: Song Title & Brief, Main Instrumental audio/vibe, BPM & Key, ALL Audio References (#1-#8) plus every Audio Reference's exact 1-to-1 locked Attached Reference Lyrics/Text, Image Reference / Album Artwork visual description & crop, Current/Prior Lyrics, Locked Lines, and Selected Text. Use ALL of them together OR any specific one(s) individually exactly as requested by the prompt.\n"
            f"- {lyricist_note}"
        )
    elif mode_norm == "alternatives":
        task_prompt = (
            f"Generate {alt_count} short rhyming alternative lyric options (2 to 4 lines each) for section '{section_name}' matching {effective_bpm} BPM and Key {effective_key}.{grounding_note}"
        )
    else:
        task_prompt = (
            f"Continue the lyrics naturally by writing {alt_count} rhyming option(s) of 2 to 4 next lines.{rhyme_hint} "
            f"{rhyme_rule} Keep story continuity with all prior lyrics, lock cadence to Effective BPM ({effective_bpm}), and match Effective Key ({effective_key}) mood.{grounding_note}"
        )

    if alt_count > 1 and mode_norm not in ("rhymes", "next_line", "prompt", "custom"):
        task_prompt += (
            f"\nSeparate each of the {alt_count} options strictly with a line containing ONLY '---OPTION---'."
        )

    custom_btn_block = (
        f"\n\nCUSTOM AI BUTTON PRESSED:\nButton Label: \"{clean_btn_label}\""
        + (f"\nButton Instructions: {clean_btn_instr}" if clean_btn_instr else "")
        if clean_btn_label
        else ""
    )

    user_command_block = (
        f"USER PROMPT / COMMAND:\n{user_instruction.strip() or 'Keep it natural, grounded, rhyming, and singable.'}"
        if mode_norm == "prompt"
        else f"DEFAULT AI BUTTON ACTION: \"{clean_btn_label or mode_norm}\"\n(Execute ONLY this default AI button action on the lyrics sheet.)"
        if mode_norm in ("continue", "next_line", "rewrite", "revise", "rhymes", "hook", "shorten", "emotion")
        else f"USER PROMPT / COMMAND:\n{user_instruction.strip() or 'Keep it natural, grounded, rhyming, and singable.'}"
    )

    multi_sheet_context_block = ""
    multi_sheet_rules = ""
    if len(vis_sheets) > 1:
        sheet_sections: list[str] = []
        for idx, sh in enumerate(vis_sheets):
            sid = str(sh.get("id") or f"sheet-{idx + 1}").strip()
            snum = int(sh.get("sheetNumber") or (idx + 1))
            if len(vis_sheets) == 2:
                pos_name = "Left" if idx == 0 else "Right"
            else:
                pos_name = "Left" if idx == 0 else ("Middle" if idx == 1 else "Right")
            is_active = sid == resolved_active_sheet_id
            s_locked = [str(x or "").strip() for x in (sh.get("lockedLines") or []) if str(x or "").strip()]
            s_sel = str(sh.get("selectedText") or "").strip()
            s_txt = str(sh.get("lyricsText") or "").strip()[:3500]
            sheet_sections.append(
                "\n".join(
                    [
                        f'- Sheet {snum} (sheetId="{sid}", Slot {idx + 1} / {pos_name}){" [ACTIVE / LAST CLICKED SHEET]" if is_active else ""}:',
                        f"  Locked Lines: {' | '.join(s_locked) if s_locked else '(none)'}",
                        f"  Selected Text: {s_sel or '(none)'}",
                        f"  Lyrics:\n{s_txt or '(empty)'}",
                    ]
                )
            )
        multi_sheet_context_block = (
            f"\n\nDISPLAYED LYRICS SHEETS ({len(vis_sheets)} VISIBLE SIDE-BY-SIDE — MINIMIZED SHEETS ARE EXCLUDED AND MUST NEVER BE MODIFIED):\n"
            + "\n\n".join(sheet_sections)
        )
        if mode_norm in ("prompt", "custom"):
            allowed_ids = ", ".join(str(s.get("id")) for s in vis_sheets)
            multi_sheet_rules = (
                f"\n- MULTI-SHEET TARGETING RULES ({len(vis_sheets)} lyrics sheets are displayed):\n"
                f"  * Allowed visible sheetIds ONLY: [{allowed_ids}]. NEVER reference or modify minimized/hidden sheets.\n"
                f"  * If updating ONLY the ACTIVE sheet (\"{resolved_active_sheet_id}\"), use normal [APPLY:...] + lyrics.\n"
                f"  * If the prompt targets a DIFFERENT specific sheet (e.g. \"Sheet 2\", \"right sheet\") OR multiple/all displayed sheets together, output one block per targeted visible sheet formatted EXACTLY as:\n"
                f"    [SHEET:<sheetId>]\n    [APPLY:APPEND|REPLACE_ALL|REPLACE_SELECTION]\n    <clean lyrics for that sheet>"
            )
        else:
            multi_sheet_rules = f'\n- Target ONLY the ACTIVE / LAST CLICKED sheet ("{resolved_active_sheet_id}") for this button action.'

    if multi_sheet_rules:
        task_prompt += multi_sheet_rules

    user_prompt = (
        f"SONG BRIEF:\n{brief_block}\n\n"
        f"ACTIVE LYRICIST PERSONA(S):\n{lyricist_block}\n\n"
        f"MAIN INSTRUMENTAL CONTEXT:\n{inst_block}\n\n"
        f"AUDIO REFERENCES (1-TO-1 PER-FILE ATTRIBUTION & LOCKED TEXT):\n{refs_block}\n\n"
        f"ALBUM ARTWORK / IMAGE REFERENCE (APPLY VISUAL VIBE AS INSPIRATION):\n{img_block}\n\n"
        f"LOCKED LINES (DO NOT ALTER UNLESS PROMPT EXPLICITLY COMMANDS):\n{chr(10).join(locked) if locked else '(none)'}\n\n"
        f"{context_label}:\n{context_body or '(empty)'}\n\n"
        f"SELECTED TEXT:\n{selected_text.strip() or '(none selected)'}"
        f"{multi_sheet_context_block}"
        f"{custom_btn_block}\n\n"
        f"{user_command_block}\n\n"
        f"TASK:\n{task_prompt}"
    )

    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]


def split_suggestions(raw_text: str, expected_count: int) -> list[str]:
    text = raw_text.strip()
    if not text:
        return []
    if "---OPTION---" in text:
        parts = [p.strip() for p in text.split("---OPTION---") if p.strip()]
        return parts[: max(1, expected_count)]
    # Fallback split if model used Option 1: / Option 2:
    if expected_count > 1 and re.search(r"(?m)^Option\s+\d+\s*:", text):
        parts = re.split(r"(?m)^Option\s+\d+\s*:\s*", text)
        cleaned = [p.strip() for p in parts if p.strip()]
        if cleaned:
            return cleaned[:expected_count]
    return [text]


def _strip_model_reasoning_and_tokens(raw_text: str) -> str:
    """Strip <think>/<thought>/<thinking> blocks and Harmony/ChatML control tokens across model families."""
    text = str(raw_text or "").strip()
    if not text:
        return ""
    final_match = re.search(
        r"<\|channel\|>\s*final\s*<\|message\|>(.*?)(?:<\|return\|>|<\|end\|>|<\|call\|>|$)",
        text,
        flags=re.DOTALL | re.IGNORECASE,
    )
    if final_match and final_match.group(1):
        text = final_match.group(1)
    else:
        text = re.sub(
            r"<\|channel\|>\s*(?:thought|analysis|reasoning)\s*<\|message\|>.*?(?=<\|channel\|>|<\|end\|>|$)",
            "",
            text,
            flags=re.DOTALL | re.IGNORECASE,
        )
        text = re.sub(r"<\|(?:start|end|return|message|im_start|im_end|eot_id)\|>", "", text, flags=re.IGNORECASE)
    text = re.sub(r"<\s*(think|thought|thinking)\b[^>]*>.*?<\s*/\s*\1\s*>", "", text, flags=re.DOTALL | re.IGNORECASE)
    text = re.sub(r"<\s*(think|thought|thinking)\b[^>]*>.*$", "", text, flags=re.DOTALL | re.IGNORECASE)
    return text.strip()


def extract_apply_mode_and_text(
    raw_text: str,
    *,
    has_selection: bool = False,
    lyrics_empty: bool = False,
    action_mode: str = "",
) -> tuple[str, str]:
    text = _strip_model_reasoning_and_tokens(raw_text or "")
    match = re.match(
        r"^\s*(?:[-*#>]+\s*)?(?:\*{1,2}|`+)?\[\s*APPLY\s*:\s*(APPEND|REPLACE_ALL|REPLACE_SELECTION)\s*\](?:\*{1,2}|`+)?\s*(?:\r?\n)*",
        text,
        re.IGNORECASE,
    )
    if match:
        tag = re.sub(r"\s+", "", match.group(1)).lower()
        body = text[match.end() :].strip()
        if tag == "replace_selection" and not has_selection:
            tag = "replace_all" if not lyrics_empty and action_mode in ("rewrite", "revise", "shorten", "emotion") else "append"
        return tag, body or text
    act = (action_mode or "").lower().strip()
    if act in ("rewrite", "revise"):
        if has_selection:
            return "replace_selection", text
        return ("replace_all" if not lyrics_empty else "append"), text
    if act in ("shorten", "emotion"):
        if has_selection:
            return "replace_selection", text
        return ("replace_all" if not lyrics_empty else "append"), text
    if lyrics_empty and act in ("prompt", "custom", "hook"):
        return "replace_all", text
    return "append", text


def parse_multi_sheet_updates(
    raw_text: str,
    *,
    visible_sheets: list[dict[str, Any]] | None = None,
    action_mode: str = "",
) -> list[dict[str, str]]:
    """Extract per-sheet [SHEET:<id>] updates filtered strictly to displayed visible sheets."""
    vis = [s for s in (visible_sheets or []) if isinstance(s, dict) and s.get("id")]
    if len(vis) <= 1:
        return []
    cleaned_raw = _strip_model_reasoning_and_tokens(raw_text or "")
    vis_map = {str(s["id"]).strip(): s for s in vis}
    pattern = re.compile(
        r"(?im)^\s*(?:#{1,6}\s*|[-*>]\s*)?(?:\*{1,2}|`+)?\[\s*SHEET\s*:\s*([A-Za-z0-9_-]+)\s*\](?:\*{1,2}|`+)?\s*$"
    )
    matches = list(pattern.finditer(cleaned_raw))
    if not matches:
        return []
    updates: list[dict[str, str]] = []
    for idx, m in enumerate(matches):
        sid = m.group(1).strip()
        target_sheet = vis_map.get(sid)
        start = m.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(cleaned_raw)
        block_text = (cleaned_raw[start:end] or "").strip()
        if not target_sheet or not block_text:
            continue
        existing = str(target_sheet.get("lyricsText") or "")
        sel_text = str(target_sheet.get("selectedText") or "")
        apply_m, body = extract_apply_mode_and_text(
            block_text,
            has_selection=bool(sel_text.strip()),
            lyrics_empty=not bool(existing.strip()),
            action_mode=action_mode,
        )
        if body.strip():
            updates.append({"sheetId": sid, "applyMode": apply_m, "lyrics": body})
    return updates


class LlamaServerManager:
    """Lifecycle and inference controller for a separate llama-server process."""

    def __init__(self, paths: AppPaths, host: str = LLAMA_HOST, port: int = LLAMA_PORT) -> None:
        self.paths = paths
        self.host = host
        self.port = port
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[bytes] | None = None
        self._loaded_model_path: Path | None = None
        self._log_handle: Any = None
        self._last_error: str | None = None
        self._last_inference_ok: bool = False
        self._last_inference_at: str | None = None
        self._last_inference_ms: int | None = None
        atexit.register(self.stop)

    @property
    def base_url(self) -> str:
        return f"http://{self.host}:{self.port}"

    def _http_get_json(self, path: str, timeout: float = 2.0) -> tuple[int, dict[str, Any] | None]:
        req = urllib.request.Request(f"{self.base_url}{path}", method="GET")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                return resp.status, json.loads(raw) if raw.strip() else {}
        except urllib.error.HTTPError as err:
            return err.code, None
        except Exception:
            return 0, None

    def is_healthy(self) -> bool:
        status, payload = self._http_get_json("/health", timeout=1.5)
        if status == 200:
            if not payload or payload.get("status") in (None, "ok"):
                return True
        return False

    def list_models_info(self) -> dict[str, Any]:
        active = self.paths.active_model_path()
        proc_running = self._proc is not None and self._proc.poll() is None
        loaded_name = self._loaded_model_path.name if (proc_running and self._loaded_model_path) else None
        available = self.paths.list_available_models()
        entries: list[dict[str, Any]] = []
        for p in available:
            size_bytes = p.stat().st_size
            entries.append(
                {
                    "filename": p.name,
                    "bytes": size_bytes,
                    "size_gb": round(size_bytes / (1024 ** 3), 2),
                    "is_active": p.name == active.name,
                    "is_default": p.name == DEFAULT_MODEL_FILENAME,
                    "is_loaded": loaded_name == p.name,
                }
            )
        return {
            "active_filename": active.name,
            "active_present": active.is_file(),
            "loaded_filename": loaded_name,
            "models_dir": str(self.paths.models_dir),
            "models": entries,
        }

    def switch_model(self, filename: str) -> dict[str, Any]:
        target = self.paths.set_active_model(filename)
        with self._lock:
            changed = self._loaded_model_path is None or self._loaded_model_path != target
        if changed:
            self.stop()
            self._last_error = None
            self._last_inference_ok = False
            self._last_inference_ms = None
            self._last_inference_at = None
        return self.list_models_info()

    def status_snapshot(self) -> dict[str, Any]:
        exe = self.paths.find_llama_server()
        model = self.paths.active_model_path()
        available = self.paths.list_available_models()
        healthy = self.is_healthy()
        proc_running = self._proc is not None and self._proc.poll() is None

        if not exe or not model.is_file():
            state = "File missing"
        elif self._last_inference_ok and healthy:
            state = "Real inference passed"
        elif healthy:
            state = "Model loaded"
        else:
            state = "File present"

        return {
            "state": state,
            "llama_exe": str(exe) if exe else None,
            "llama_exe_present": exe is not None,
            "model_path": str(model),
            "active_model_filename": model.name,
            "available_models": [p.name for p in available],
            "model_present": model.is_file(),
            "model_size_bytes": model.stat().st_size if model.is_file() else None,
            "server_url": self.base_url,
            "server_healthy": healthy,
            "owned_process_running": proc_running,
            "owned_pid": self._proc.pid if proc_running and self._proc else None,
            "last_inference_ok": self._last_inference_ok,
            "last_inference_at": self._last_inference_at,
            "last_inference_ms": self._last_inference_ms,
            "last_error": self._last_error,
        }

    def ensure_started(self, wait_seconds: float = 90.0) -> None:
        with self._lock:
            model = self.paths.active_model_path()

            # If we own a running process for a DIFFERENT model (user updated/switched models), restart it cleanly.
            if (
                self._proc is not None
                and self._proc.poll() is None
                and self._loaded_model_path is not None
                and self._loaded_model_path != model
            ):
                proc = self._proc
                self._proc = None
                self._loaded_model_path = None
                try:
                    proc.terminate()
                    proc.wait(timeout=5.0)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass

            if self.is_healthy():
                return

            exe = self.paths.find_llama_server()
            if not exe:
                self._last_error = (
                    f"llama-server binary not found under '{self.paths.llama_dir}'. "
                    "Run SETUP.bat after placing llama-b12628-bin-win-cpu-x64.zip in downloads\\."
                )
                raise LlamaError(self._last_error)

            if not model.is_file():
                self._last_error = (
                    f"Model file not found at '{model}'. "
                    "Copy any .gguf model (default: Qwen3-4B-Q4_K_M.gguf) into models\\ or run SETUP.bat."
                )
                raise LlamaError(self._last_error)

            if self._proc is not None and self._proc.poll() is None:
                deadline = time.monotonic() + wait_seconds
                while time.monotonic() < deadline:
                    if self.is_healthy():
                        return
                    if self._proc.poll() is not None:
                        break
                    time.sleep(0.4)

            self.paths.ensure_managed_dirs()
            env = os.environ.copy()
            env.update(apply_process_cache_env(self.paths))

            cpu_count = os.cpu_count() or 6
            threads = max(2, min(cpu_count, 6))

            log_path = self.paths.logs_dir / "llama_server.log"
            self._log_handle = open(log_path, "ab")

            cmd = [
                str(exe),
                "--model",
                str(model),
                "--host",
                self.host,
                "--port",
                str(self.port),
                "--ctx-size",
                "4096",
                "--n-gpu-layers",
                "0",
                "--threads",
                str(threads),
            ]

            creationflags = 0
            if os.name == "nt":
                creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)

            try:
                self._proc = subprocess.Popen(
                    cmd,
                    cwd=str(exe.parent),
                    env=env,
                    stdout=self._log_handle,
                    stderr=subprocess.STDOUT,
                    creationflags=creationflags,
                )
                self._loaded_model_path = model
            except OSError as exc:
                self._last_error = f"Failed to launch llama-server: {exc}"
                raise LlamaError(self._last_error) from exc

            deadline = time.monotonic() + wait_seconds
            while time.monotonic() < deadline:
                if self._proc.poll() is not None:
                    self._last_error = (
                        f"llama-server exited early with code {self._proc.returncode}. "
                        f"See '{log_path}'."
                    )
                    raise LlamaError(self._last_error)
                if self.is_healthy():
                    self._last_error = None
                    return
                time.sleep(0.5)

            self._last_error = (
                f"Timed out waiting {wait_seconds:.0f}s for llama-server to load '{model.name}'."
            )
            raise LlamaError(self._last_error)

    def chat_completion(
        self,
        messages: list[dict[str, str]],
        *,
        max_tokens: int = 240,
        temperature: float = 0.75,
        timeout: float = 120.0,
        expected_alternatives: int = 1,
        direct_mode: bool = False,
        has_selection: bool = False,
        lyrics_empty: bool = False,
        action_mode: str = "",
        visible_sheets: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        self.ensure_started()

        body = json.dumps(
            {
                "messages": messages,
                "max_tokens": max_tokens,
                "temperature": temperature,
                "stream": False,
            }
        ).encode("utf-8")

        req = urllib.request.Request(
            f"{self.base_url}/v1/chat/completions",
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )

        started = time.monotonic()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", errors="replace")
            self._last_error = f"llama-server HTTP {err.code}: {detail[:300]}"
            raise LlamaError(self._last_error) from err
        except Exception as exc:
            self._last_error = f"llama-server request failed: {exc}"
            raise LlamaError(self._last_error) from exc

        elapsed_ms = int((time.monotonic() - started) * 1000)
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as exc:
            self._last_error = "llama-server returned invalid JSON."
            raise LlamaError(self._last_error) from exc

        choices = parsed.get("choices") or []
        content = ""
        if choices:
            msg = choices[0].get("message") or {}
            raw_content = msg.get("content")
            if isinstance(raw_content, list):
                text_parts: list[str] = []
                for part in raw_content:
                    if isinstance(part, dict) and isinstance(part.get("text"), str):
                        if part.get("type") not in ("thinking", "reasoning"):
                            text_parts.append(part["text"])
                    elif isinstance(part, str):
                        text_parts.append(part)
                raw_content = "".join(text_parts)
            if not raw_content:
                raw_content = choices[0].get("text") or ""
            content = _strip_model_reasoning_and_tokens(str(raw_content or ""))
            if not content and isinstance(msg.get("reasoning_content"), str):
                content = _strip_model_reasoning_and_tokens(msg.get("reasoning_content") or "")

        if not content:
            self._last_error = "llama-server returned an empty response."
            raise LlamaError(self._last_error)

        self._last_error = None
        self._last_inference_ok = True
        self._last_inference_ms = elapsed_ms
        self._last_inference_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

        apply_mode = None
        sheet_updates: list[dict[str, str]] = []
        if direct_mode:
            sheet_updates = parse_multi_sheet_updates(
                content,
                visible_sheets=visible_sheets,
                action_mode=action_mode,
            )
            if sheet_updates:
                apply_mode = sheet_updates[0]["applyMode"]
                content = sheet_updates[0]["lyrics"]
                suggestions = [content]
            else:
                apply_mode, content = extract_apply_mode_and_text(
                    content,
                    has_selection=has_selection,
                    lyrics_empty=lyrics_empty,
                    action_mode=action_mode,
                )
                suggestions = [content]
        else:
            suggestions = split_suggestions(content, expected_alternatives)

        result_payload: dict[str, Any] = {
            "text": content,
            "suggestions": suggestions,
            "elapsed_ms": elapsed_ms,
            "model": parsed.get("model", self.paths.active_model_path().name),
            "usage": parsed.get("usage", {}),
        }
        if apply_mode:
            result_payload["applyMode"] = apply_mode
        if sheet_updates:
            result_payload["sheetUpdates"] = sheet_updates
        return result_payload

    def run_self_test(self) -> dict[str, Any]:
        result = self.chat_completion(
            [
                {"role": "system", "content": "Reply with exactly two short lyric lines about rain on a window."},
                {"role": "user", "content": "Write two short lines now."},
            ],
            max_tokens=48,
            temperature=0.4,
            timeout=90.0,
            expected_alternatives=1,
        )
        return {
            "passed": True,
            "elapsed_ms": result["elapsed_ms"],
            "sample_length_chars": len(result["text"]),
            "model": result["model"],
        }

    def stop(self) -> None:
        with self._lock:
            proc = self._proc
            self._proc = None
            self._loaded_model_path = None
            if proc is not None and proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=5.0)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass
            if self._log_handle is not None:
                try:
                    self._log_handle.close()
                except Exception:
                    pass
                self._log_handle = None
