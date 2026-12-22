"""
Shared Paralinguistic Cue engine for the Windows desktop backend (Python).

Mirrors `src/paralinguisticCues.ts`:
- Built-in catalog of 32+ expressive non-verbal vocal cues.
- Strict bracket tag stripping so non-native engines (Kokoro-82M FP32/Q8, fallback TTS)
  NEVER read cue names like "laugh", "chuckle", "sigh", "gasp", "cough", "clear throat" out loud.
- Exact 0%–100% deterministic rate control (0% = completely OFF).
- Custom user paralinguistic cue normalization, prompt instructions, and contextual triggers.
- Realistic procedural PCM vocalization synthesis and seamless WAV splicing for non-native engines.
"""

from __future__ import annotations

import io
import math
import random
import re
import struct
import wave
from typing import Any, Dict, List, Optional, Tuple


DEFAULT_PARALINGUISTIC_RATE = 45

VALID_ACOUSTIC_STYLES = {
    "laugh",
    "chuckle",
    "giggle",
    "snicker",
    "sigh",
    "exhale",
    "inhale",
    "gasp",
    "hmm",
    "affirm",
    "clear_throat",
    "cough",
    "sniff",
    "snort",
    "yawn",
    "groan",
    "scoff",
    "whisper_breath",
    "pause",
    "long_pause",
    "shush",
    "smack",
    "tsks",
    "hum",
    "pant",
    "sob",
    "whoa",
    "cheer",
    "phew",
}

BUILTIN_PARALINGUISTIC_CUES: List[Dict[str, Any]] = [
    {"id": "laugh", "tag": "[laugh]", "style": "laugh", "placement": "after", "triggers": ["haha", "hahaha", "hilarious", "lol", "so funny", "too funny"], "aliases": ["laughs", "laughter", "laughing"]},
    {"id": "chuckle", "tag": "[chuckle]", "style": "chuckle", "placement": "after", "triggers": ["funny", "joke", "kidding", "heh", "amusing", "ironic", "silly", "witty", "pun", "cute"], "aliases": ["chuckles", "chuckling", "soft laugh"]},
    {"id": "giggle", "tag": "[giggle]", "style": "giggle", "placement": "after", "triggers": ["hehe", "giggle", "adorable", "goofy", "playful"], "aliases": ["giggles", "giggling"]},
    {"id": "snicker", "tag": "[snicker]", "style": "snicker", "placement": "after", "triggers": ["snicker", "sly", "mischievous", "smirk"], "aliases": ["snickers", "snickering"]},
    {"id": "sigh", "tag": "[sigh]", "style": "sigh", "placement": "before", "triggers": ["unfortunately", "problem", "tough", "difficult", "tricky", "frustrating", "tired", "honestly", "complicated", "struggle", "sadly"], "aliases": ["sighs", "sighing", "soft sigh"]},
    {"id": "heavy_sigh", "tag": "[heavy sigh]", "style": "sigh", "placement": "before", "triggers": ["exhausting", "overwhelming", "hopeless", "same issue", "nightmare", "awful", "miserable"], "aliases": ["deep sigh"]},
    {"id": "exhale", "tag": "[exhale]", "style": "exhale", "placement": "before", "triggers": ["finally", "okay then", "alright then", "at last", "take a breath"], "aliases": ["exhales", "breath out"]},
    {"id": "inhale", "tag": "[inhale]", "style": "inhale", "placement": "before", "triggers": ["listen closely", "here is the thing", "before we start", "big news"], "aliases": ["inhales", "sharp inhale", "deep breath"]},
    {"id": "gasp", "tag": "[gasp]", "style": "gasp", "placement": "before", "triggers": ["oh my", "wow", "whoa", "no way", "wait what", "hold on", "shocking", "surprising", "unexpected", "troubling", "alarming", "unbelievable", "omg", "oh no", "yikes", "urgent"], "aliases": ["gasps", "gasping"]},
    {"id": "sharp_gasp", "tag": "[sharp gasp]", "style": "gasp", "placement": "before", "triggers": ["watch out", "terrible", "disaster", "broken", "crashed", "emergency", "plot twist"], "aliases": ["quick gasp"]},
    {"id": "hmm", "tag": "[hmm]", "style": "hmm", "placement": "before", "triggers": ["let me think", "good question", "interesting", "wonder", "maybe", "perhaps", "not sure", "considering", "depends"], "aliases": ["hm", "hmmm", "thinking"]},
    {"id": "uh_huh", "tag": "[uh-huh]", "style": "affirm", "placement": "before", "triggers": ["got it", "makes sense", "totally", "right on"], "aliases": ["uh huh"]},
    {"id": "mhm", "tag": "[mhm]", "style": "affirm", "placement": "before", "triggers": ["understood", "i hear you", "i see", "fair point"], "aliases": ["mm-hmm", "mmhmm"]},
    {"id": "clear_throat", "tag": "[clear throat]", "style": "clear_throat", "placement": "before", "triggers": ["ahem", "to be clear", "officially", "announcement", "excuse me", "for the record"], "aliases": ["clears throat", "throat clear", "ahem"]},
    {"id": "cough", "tag": "[cough]", "style": "cough", "placement": "before", "triggers": ["cough", "dusty", "smoke", "tickle in my throat"], "aliases": ["coughs", "coughing", "soft cough"]},
    {"id": "sniff", "tag": "[sniff]", "style": "sniff", "placement": "before", "triggers": ["heartbreaking", "tears", "emotional", "bittersweet", "sniff"], "aliases": ["sniffs", "sniffle"]},
    {"id": "snort", "tag": "[snort]", "style": "snort", "placement": "after", "triggers": ["absurd", "ridiculous", "as if", "snort"], "aliases": ["snorts"]},
    {"id": "yawn", "tag": "[yawn]", "style": "yawn", "placement": "after", "triggers": ["sleepy", "late night", "bedtime", "exhausted", "so tired", "yawn"], "aliases": ["yawns", "yawning"]},
    {"id": "groan", "tag": "[groan]", "style": "groan", "placement": "before", "triggers": ["dad joke", "cringe", "painful", "ugh", "not again", "groan"], "aliases": ["groans", "groaning", "ugh"]},
    {"id": "scoff", "tag": "[scoff]", "style": "scoff", "placement": "before", "triggers": ["yeah right", "nonsense", "doubt it", "bold claim", "scoff"], "aliases": ["scoffs"]},
    {"id": "whisper", "tag": "[whisper]", "style": "whisper_breath", "placement": "before", "triggers": ["secret", "between us", "quietly", "softly"], "aliases": ["whispers", "whispering"]},
    {"id": "pause", "tag": "[pause]", "style": "pause", "placement": "after", "triggers": [], "aliases": ["short pause", "beat"]},
    {"id": "long_pause", "tag": "[long pause]", "style": "long_pause", "placement": "after", "triggers": [], "aliases": ["silence"]},
    {"id": "shush", "tag": "[shush]", "style": "shush", "placement": "before", "triggers": ["shh", "quiet", "hush"], "aliases": ["shh", "shhh"]},
    {"id": "smack", "tag": "[smack]", "style": "smack", "placement": "before", "triggers": ["delicious", "spot on"], "aliases": ["lip smack"]},
    {"id": "tsks", "tag": "[tsks]", "style": "tsks", "placement": "before", "triggers": ["shame", "tsk", "oops"], "aliases": ["tsk", "tut"]},
    {"id": "hum", "tag": "[hum]", "style": "hum", "placement": "after", "triggers": ["melody", "tune", "catchy", "groove", "harmony", "hum"], "aliases": ["hums", "humming"]},
    {"id": "pant", "tag": "[pant]", "style": "pant", "placement": "after", "triggers": ["out of breath", "rushed", "sprint"], "aliases": ["pants", "panting"]},
    {"id": "sob", "tag": "[sob]", "style": "sob", "placement": "before", "triggers": ["devastating", "heartbroken", "sobbing", "grief"], "aliases": ["sobs", "weeping"]},
    {"id": "whoa", "tag": "[whoa]", "style": "whoa", "placement": "before", "triggers": ["incredible", "amazing", "mind blown", "insane", "breathtaking"], "aliases": ["woah"]},
    {"id": "cheer", "tag": "[cheer]", "style": "cheer", "placement": "after", "triggers": ["congrats", "congratulations", "nailed it", "awesome", "bravo", "woohoo", "yay"], "aliases": ["cheers", "woohoo", "yay"]},
    {"id": "phew", "tag": "[phew]", "style": "phew", "placement": "before", "triggers": ["phew", "close call", "relief", "thank goodness", "fixed it"], "aliases": ["relieved sigh"]},
]

SUPPORTED_PARALINGUISTIC_TAG_STRINGS = [c["tag"] for c in BUILTIN_PARALINGUISTIC_CUES]

_SONG_SECTION_RE = re.compile(
    r"^(verse|chorus|pre-chorus|prechorus|post-chorus|bridge|hook|intro|outro|refrain|interlude|solo|drop|breakdown|tag|ad-lib|adlib|end|fade out|spoken|rap|sung|beat switch)(\s+\d+|\s*[-–:]\s*.*)?$",
    re.IGNORECASE,
)


def clamp_paralinguistic_rate(value: Any, fallback: int = DEFAULT_PARALINGUISTIC_RATE) -> int:
    try:
        n = float(value)
        if not math.isfinite(n):
            return fallback
        return max(0, min(100, round(n)))
    except Exception:
        return fallback


def normalize_cue_tag_key(raw: str) -> str:
    return re.sub(r"\s+", " ", str(raw or "").strip().strip("[]")).lower()


def normalize_custom_paralinguistic_cues(raw_cues: Any) -> List[Dict[str, Any]]:
    if not isinstance(raw_cues, list):
        return []
    seen = set()
    out: List[Dict[str, Any]] = []
    for item in raw_cues:
        if not isinstance(item, dict):
            continue
        key = normalize_cue_tag_key(item.get("tag", ""))
        if not key or len(key) > 36 or key in seen:
            continue
        seen.add(key)
        style = str(item.get("style") or "chuckle")
        if style not in VALID_ACOUSTIC_STYLES:
            style = "chuckle"
        raw_triggers = item.get("triggers")
        if isinstance(raw_triggers, list):
            triggers = [str(t).strip().lower() for t in raw_triggers if str(t).strip()][:12]
        else:
            triggers = [t.strip().lower() for t in str(raw_triggers or "").split(",") if t.strip()][:12]
        desc = str(item.get("description") or "").strip()[:140]
        entry: Dict[str, Any] = {
            "id": str(item.get("id") or f"custom_{re.sub(r'[^a-z0-9]+', '_', key)}")[:48],
            "tag": f"[{key}]",
            "style": style,
            "triggers": triggers,
        }
        if desc:
            entry["description"] = desc
        out.append(entry)
        if len(out) >= 40:
            break
    return out


def _build_lookup(custom_cues: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Tuple[str, str, bool]]:
    table: Dict[str, Tuple[str, str, bool]] = {}
    for c in BUILTIN_PARALINGUISTIC_CUES:
        key = normalize_cue_tag_key(c["tag"])
        table[key] = (c["tag"], c["style"], False)
        table[c["id"].replace("_", " ")] = (c["tag"], c["style"], False)
        for alias in c.get("aliases") or []:
            table[normalize_cue_tag_key(alias)] = (c["tag"], c["style"], False)
    for cc in normalize_custom_paralinguistic_cues(custom_cues or []):
        key = normalize_cue_tag_key(cc["tag"])
        table[key] = (cc["tag"], cc["style"], True)
    return table


def resolve_paralinguistic_cue(
    inner: str,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
) -> Optional[Dict[str, Any]]:
    key = normalize_cue_tag_key(inner)
    if not key or _SONG_SECTION_RE.match(key):
        return None
    table = _build_lookup(custom_cues)
    hit = table.get(key)
    if hit:
        return {"tag": hit[0], "key": normalize_cue_tag_key(hit[0]), "style": hit[1], "is_custom": hit[2]}
    words = key.split(" ")
    if len(words) <= 3:
        for w in words:
            h = table.get(w)
            if h:
                return {"tag": h[0], "key": normalize_cue_tag_key(h[0]), "style": h[1], "is_custom": h[2]}
        h2 = table.get(" ".join(words[-2:]))
        if h2:
            return {"tag": h2[0], "key": normalize_cue_tag_key(h2[0]), "style": h2[1], "is_custom": h2[2]}
    return None


def strip_all_paralinguistic_tags(
    text: str,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
) -> str:
    if not text:
        return ""
    out = str(text)

    def _replace_star(m: re.Match) -> str:
        return " " if resolve_paralinguistic_cue(m.group(1), custom_cues) else m.group(0)

    def _replace_bracket(m: re.Match) -> str:
        inner = m.group(1).strip()
        if resolve_paralinguistic_cue(inner, custom_cues):
            return " "
        if (
            re.match(r"^[a-z][a-z\s'!.,-]{1,28}$", inner, re.IGNORECASE)
            and not _SONG_SECTION_RE.match(inner)
            and "http" not in inner.lower()
        ):
            return " "
        return m.group(0)

    out = re.sub(r"\*([a-zA-Z][a-zA-Z\s-]{1,24})\*", _replace_star, out)
    out = re.sub(r"\[([^\]\r\n]{1,42})\]", _replace_bracket, out)
    out = re.sub(r"\s+([,.;:!?])", r"\1", out)
    out = re.sub(r"([,.;:!?])\s*([,.;:!?])", r"\1", out)
    out = re.sub(r"\s{2,}", " ", out)
    out = re.sub(r"^\s*[,;:\-–—]+\s*", "", out)
    return out.strip()


def parse_text_with_paralinguistic_cues(
    text: str,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    if not text:
        return []
    raw = str(text)
    token_re = re.compile(r"(\[[^\]\r\n]{1,42}\]|\*[a-zA-Z][a-zA-Z\s-]{1,24}\*)")
    segments: List[Dict[str, Any]] = []
    last = 0
    for m in token_re.finditer(raw):
        if m.start() > last:
            piece = strip_all_paralinguistic_tags(raw[last : m.start()], custom_cues)
            if piece:
                segments.append({"kind": "text", "text": piece})
        tok = m.group(0)
        resolved = resolve_paralinguistic_cue(tok[1:-1], custom_cues)
        if resolved:
            segments.append(
                {
                    "kind": "cue",
                    "rawTag": resolved["tag"],
                    "key": resolved["key"],
                    "style": resolved["style"],
                    "is_custom": resolved["is_custom"],
                }
            )
        elif tok.startswith("["):
            cleaned = strip_all_paralinguistic_tags(tok, custom_cues)
            if cleaned:
                segments.append({"kind": "text", "text": cleaned})
        else:
            segments.append({"kind": "text", "text": tok.replace("*", "").strip()})
        last = m.end()
    if last < len(raw):
        tail = strip_all_paralinguistic_tags(raw[last:], custom_cues)
        if tail:
            segments.append({"kind": "text", "text": tail})

    merged: List[Dict[str, Any]] = []
    for seg in segments:
        if seg["kind"] == "text":
            if merged and merged[-1]["kind"] == "text":
                merged[-1]["text"] = re.sub(r"\s{2,}", " ", f"{merged[-1]['text']} {seg['text']}").strip()
            else:
                merged.append(seg)
        else:
            if merged and merged[-1]["kind"] == "cue" and merged[-1]["key"] == seg["key"]:
                continue
            merged.append(seg)
    return merged


def should_emit_cue_for_slot(rate_percent: int, slot_index: int) -> bool:
    rate = clamp_paralinguistic_rate(rate_percent)
    if rate <= 0:
        return False
    if rate >= 100:
        return True
    prev = (slot_index * rate) // 100
    curr = ((slot_index + 1) * rate) // 100
    return curr > prev


def _detect_contextual_cue(
    clause: str,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
    last_tag: str = "",
) -> Optional[Tuple[str, str]]:
    lower = clause.lower().strip()
    if len(lower) < 3:
        return None
    for cc in normalize_custom_paralinguistic_cues(custom_cues or []):
        for trig in cc["triggers"]:
            if trig and trig in lower:
                return (cc["tag"], "before")
    candidates: List[Tuple[float, str, str]] = []
    for cue in BUILTIN_PARALINGUISTIC_CUES:
        for trig in cue["triggers"]:
            if re.search(rf"(^|[^a-z0-9]){re.escape(trig)}([^a-z0-9]|$)", lower):
                score = 2.0 if len(trig) >= 6 else 1.0
                if last_tag == cue["tag"]:
                    score -= 1.2
                candidates.append((score, cue["tag"], cue["placement"]))
                break
    if not candidates:
        if re.match(r"^(oh|wait|what|whoa|wow|no way|hold on)\b", lower) and ("!" in lower or "?" in lower):
            candidates.append((1.1, "[gasp]", "before"))
        elif re.search(r"\bha(ha)+\b", lower):
            candidates.append((1.5, "[laugh]", "after"))
        elif "..." in clause and len(lower) > 18:
            candidates.append((0.7, "[hmm]", "before"))
        elif lower.endswith("?") and len(lower) > 16:
            candidates.append((0.55, "[hmm]", "before"))
    if not candidates:
        return None
    candidates.sort(key=lambda x: x[0], reverse=True)
    return (candidates[0][1], candidates[0][2])


def apply_paralinguistic_rate_to_text(
    text: str,
    rate_percent: int,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
) -> str:
    rate = clamp_paralinguistic_rate(rate_percent)
    if not text:
        return ""
    if rate <= 0:
        return strip_all_paralinguistic_tags(text, custom_cues)

    parsed = parse_text_with_paralinguistic_cues(text, custom_cues)
    has_explicit = any(s["kind"] == "cue" for s in parsed)
    if has_explicit:
        out: List[str] = []
        slot = 0
        for seg in parsed:
            if seg["kind"] == "text":
                out.append(seg["text"])
            else:
                if should_emit_cue_for_slot(rate, slot):
                    out.append(seg["rawTag"])
                slot += 1
        return re.sub(r"\s{2,}", " ", re.sub(r"\s+([,.;:!?])", r"\1", " ".join(out))).strip()

    clean = strip_all_paralinguistic_tags(text, custom_cues)
    clauses = [c.strip() for c in re.split(r"(?<=[.!?])\s+", clean) if c.strip()]
    if not clauses:
        return clean

    pool = [(cc["tag"], "before") for cc in normalize_custom_paralinguistic_cues(custom_cues or [])] + [
        ("[inhale]", "before"),
        ("[hmm]", "before"),
        ("[chuckle]", "after"),
        ("[exhale]", "after"),
        ("[sigh]", "before"),
        ("[mhm]", "before"),
        ("[pause]", "after"),
        ("[clear throat]", "before"),
    ]
    out_clauses: List[str] = []
    emitted = 0
    last_tag = ""
    for i, clause in enumerate(clauses):
        if not should_emit_cue_for_slot(rate, i):
            out_clauses.append(clause)
            continue
        detected = _detect_contextual_cue(clause, custom_cues, last_tag)
        tag, place = detected if detected else pool[emitted % len(pool)]
        emitted += 1
        last_tag = tag
        if place == "after":
            out_clauses.append(f"{clause} {tag}")
        else:
            out_clauses.append(f"{tag} {clause}")
    return re.sub(r"\s{2,}", " ", " ".join(out_clauses)).strip()


def build_paralinguistic_prompt_instruction(
    rate_percent: int,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
) -> str:
    rate = clamp_paralinguistic_rate(rate_percent)
    if rate <= 0:
        return (
            "Paralinguistic expressive cues are OFF (0%). Do NOT include bracketed vocal cues "
            "like [laugh], [chuckle], [sigh], [gasp], [hmm], [clear throat], or [cough] anywhere in your reply."
        )
    tags = ", ".join(SUPPORTED_PARALINGUISTIC_TAG_STRINGS)
    custom = normalize_custom_paralinguistic_cues(custom_cues or [])
    custom_line = ""
    if custom:
        items = []
        for cc in custom:
            trig = f" (triggers: {', '.join(cc['triggers'])})" if cc["triggers"] else ""
            desc = f" — {cc['description']}" if cc.get("description") else ""
            items.append(f"{cc['tag']}{trig}{desc}")
        custom_line = f"\nCustom user paralinguistic cues (use naturally when fitting): {'; '.join(items)}."
    return (
        f"Natural vocal expressiveness is enabled at {rate}% frequency.\n"
        f"Weave short inline bracketed vocal cues naturally where a real human would perform them, "
        f"targeting roughly {rate}% of sentences (0% = none, 50% = about half, 100% = nearly every line). "
        f"Examples: [laugh]/[chuckle] when funny, [sigh] when thinking or problematic, [gasp] when surprising or troubling, "
        f"[hmm] when pondering, [clear throat] when refocusing, [phew] on relief, [cheer] on excitement.\n"
        f"Available built-in cues: {tags}."
        f"{custom_line}"
    )


def infer_base_pitch_hz(voice_id: str = "") -> float:
    vid = str(voice_id or "").lower()
    if re.match(r"^(am_|bm_|em_|hm_|im_|jm_|pm_|zm_)", vid) or re.search(r"\b(male|man|adam|michael|george|lewis|fenrir|puck|onyx|eric|liam|echo)\b", vid):
        return 128.0
    if re.match(r"^(af_|bf_|ef_|hf_|if_|jf_|pf_|zf_)", vid) or re.search(r"\b(female|woman|heart|bella|nicole|sarah|sky|emma|isabella|nova|alloy|aria|kore)\b", vid):
        return 212.0
    return 178.0


def _biquad_bandpass(samples: List[float], sr: int, center_hz: float, q: float) -> List[float]:
    fc = max(40.0, min(sr * 0.45, center_hz))
    w0 = 2.0 * math.pi * fc / sr
    alpha = math.sin(w0) / (2.0 * max(0.25, q))
    b0 = alpha
    b2 = -alpha
    a0 = 1.0 + alpha
    a1 = -2.0 * math.cos(w0)
    a2 = 1.0 - alpha
    x1 = x2 = y1 = y2 = 0.0
    out: List[float] = []
    for x0 in samples:
        y0 = (b0 * x0 + b2 * x2 - a1 * y1 - a2 * y2) / a0
        out.append(y0)
        x2, x1 = x1, x0
        y2, y1 = y1, y0
    return out


def _glottal_pulse(phase: float) -> float:
    p = phase - math.floor(phase)
    if p < 0.4:
        return 0.5 * (1.0 - math.cos(math.pi * p / 0.4))
    if p < 0.68:
        return math.cos(math.pi * (p - 0.4) / 0.56)
    return 0.0


def synthesize_paralinguistic_cue_pcm(
    style_or_tag: str,
    sample_rate: int = 24000,
    voice_id: str = "",
    volume: float = 1.0,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
    seed: int = 1337,
) -> List[float]:
    sr = max(8000, int(sample_rate or 24000))
    resolved = resolve_paralinguistic_cue(style_or_tag, custom_cues)
    if resolved:
        style = resolved["style"]
    elif style_or_tag in VALID_ACOUSTIC_STYLES:
        style = style_or_tag
    else:
        style = "chuckle"

    if style == "pause":
        return [0.0] * int(sr * 0.36)
    if style == "long_pause":
        return [0.0] * int(sr * 0.78)

    f0 = infer_base_pitch_hz(voice_id)
    vol = max(0.15, min(1.0, float(volume or 1.0)))
    rng = random.Random(seed ^ (len(style) * 7919))

    durations = {
        "laugh": 0.64,
        "chuckle": 0.44,
        "giggle": 0.48,
        "snicker": 0.36,
        "sigh": 0.58,
        "exhale": 0.44,
        "inhale": 0.28,
        "gasp": 0.36,
        "hmm": 0.44,
        "affirm": 0.34,
        "clear_throat": 0.39,
        "cough": 0.36,
        "sniff": 0.25,
        "snort": 0.25,
        "yawn": 0.76,
        "groan": 0.54,
        "scoff": 0.29,
        "whisper_breath": 0.30,
        "shush": 0.38,
        "smack": 0.12,
        "tsks": 0.22,
        "hum": 0.56,
        "pant": 0.44,
        "sob": 0.52,
        "whoa": 0.40,
        "cheer": 0.50,
        "phew": 0.44,
    }
    out = [0.0] * int(sr * durations.get(style, 0.42))

    def add_voiced(start: float, dur: float, p1: float, p2: float, f1: float, f2: float, gain: float, breath: float, att: float = 0.15, rel: float = 0.4):
        s_idx = max(0, int(start * sr))
        length = min(max(1, int(dur * sr)), len(out) - s_idx)
        if length <= 0:
            return
        exc: List[float] = []
        ph = 0.0
        for i in range(length):
            t = i / length
            vib = 1.0 + 0.012 * math.sin(2.0 * math.pi * 5.2 * (i / sr))
            ph += ((p1 + (p2 - p1) * t) * vib) / sr
            g = _glottal_pulse(ph) - 0.35
            n = (rng.random() * 2.0 - 1.0) * breath
            exc.append(g * (1.0 - breath * 0.45) + n)
        b1 = _biquad_bandpass(exc, sr, f1, 4.5)
        b2 = _biquad_bandpass(exc, sr, f2, 6.0)
        att_l = max(1, int(length * att))
        rel_l = max(1, int(length * rel))
        for i in range(length):
            env = 1.0
            if i < att_l:
                env = 0.5 * (1.0 - math.cos(math.pi * i / att_l))
            elif i > length - rel_l:
                r = max(0.0, (length - i) / rel_l)
                env = 0.5 * (1.0 - math.cos(math.pi * r))
            out[s_idx + i] += (b1[i] * 0.72 + b2[i] * 0.38) * env * gain

    def add_noise(start: float, dur: float, hz: float, q: float, gain: float, att: float = 0.12, rel: float = 0.55):
        s_idx = max(0, int(start * sr))
        length = min(max(1, int(dur * sr)), len(out) - s_idx)
        if length <= 0:
            return
        raw = [rng.random() * 2.0 - 1.0 for _ in range(length)]
        filt = _biquad_bandpass(raw, sr, hz, q)
        att_l = max(1, int(length * att))
        rel_l = max(1, int(length * rel))
        for i in range(length):
            env = 1.0
            if i < att_l:
                env = math.sin(0.5 * math.pi * i / att_l)
            elif i > length - rel_l:
                r = max(0.0, (length - i) / rel_l)
                env = r * r
            out[s_idx + i] += filt[i] * env * gain

    if style == "laugh":
        for t, d, p1, p2, g in [
            (0.02, 0.12, f0 * 1.38, f0 * 1.12, 0.95),
            (0.16, 0.11, f0 * 1.32, f0 * 1.06, 0.85),
            (0.29, 0.11, f0 * 1.24, f0 * 0.98, 0.74),
            (0.42, 0.14, f0 * 1.16, f0 * 0.90, 0.52),
        ]:
            add_noise(t, 0.045, 1350, 1.8, 0.42 * g, 0.12, 0.7)
            add_voiced(t + 0.015, d, p1, p2, 680, 1280, 0.85 * g, 0.35, 0.15, 0.48)
    elif style == "chuckle":
        for t, d, p1, p2, g in [
            (0.02, 0.10, f0 * 1.16, f0 * 0.96, 0.65),
            (0.14, 0.10, f0 * 1.12, f0 * 0.92, 0.58),
            (0.26, 0.11, f0 * 1.05, f0 * 0.88, 0.42),
        ]:
            add_noise(t, 0.05, 1050, 2.0, 0.38 * g, 0.15, 0.65)
            add_voiced(t + 0.01, d, p1, p2, 460, 1180, 0.56 * g, 0.42, 0.2, 0.5)
    elif style == "giggle":
        for i, t in enumerate([0.02, 0.115, 0.21, 0.31]):
            g = 0.78 - i * 0.13
            add_noise(t, 0.035, 1900, 2.2, 0.32 * g, 0.1, 0.6)
            add_voiced(t + 0.008, 0.085, f0 * 1.56 - i * 6, f0 * 1.38 - i * 5, 420, 2150, 0.68 * g, 0.3, 0.16, 0.45)
    elif style == "snicker":
        add_noise(0.02, 0.09, 2200, 2.6, 0.48, 0.1, 0.6)
        add_noise(0.12, 0.08, 1950, 2.5, 0.42, 0.1, 0.6)
        add_voiced(0.04, 0.14, f0 * 1.18, f0, 360, 1500, 0.36, 0.55)
    elif style == "sigh":
        add_noise(0.01, 0.52, 920, 1.35, 0.58, 0.14, 0.62)
        add_noise(0.04, 0.44, 1750, 2.0, 0.28, 0.12, 0.68)
        add_voiced(0.02, 0.44, f0 * 1.14, f0 * 0.72, 540, 1340, 0.48, 0.62, 0.15, 0.58)
    elif style == "exhale":
        add_noise(0.01, 0.40, 1100, 1.5, 0.55, 0.16, 0.66)
        add_noise(0.03, 0.34, 2100, 2.4, 0.24, 0.15, 0.70)
    elif style == "inhale":
        add_noise(0.01, 0.24, 1850, 1.6, 0.52, 0.55, 0.18)
        add_noise(0.04, 0.19, 2900, 2.1, 0.22, 0.50, 0.20)
    elif style == "gasp":
        add_noise(0.01, 0.22, 1650, 1.45, 0.68, 0.22, 0.28)
        add_noise(0.02, 0.19, 2700, 2.2, 0.38, 0.18, 0.30)
        add_voiced(0.025, 0.19, f0 * 1.15, f0 * 1.62, 620, 1480, 0.56, 0.58, 0.18, 0.35)
    elif style == "hmm":
        add_voiced(0.02, 0.39, f0 * 0.96, f0 * 1.18, 290, 960, 0.78, 0.12, 0.18, 0.38)
    elif style == "affirm":
        add_voiced(0.02, 0.12, f0 * 0.94, f0 * 0.98, 420, 1120, 0.58, 0.18, 0.2, 0.35)
        add_voiced(0.15, 0.16, f0 * 1.0, f0 * 1.24, 310, 980, 0.72, 0.16, 0.18, 0.4)
    elif style == "clear_throat":
        add_noise(0.015, 0.085, 860, 1.9, 0.72, 0.08, 0.55)
        add_voiced(0.015, 0.09, f0 * 0.82, f0 * 0.78, 490, 1280, 0.62, 0.55, 0.08, 0.48)
        add_noise(0.155, 0.145, 980, 1.75, 0.66, 0.08, 0.60)
        add_voiced(0.155, 0.135, f0 * 0.90, f0 * 0.80, 520, 1340, 0.54, 0.58, 0.08, 0.52)
    elif style == "cough":
        add_noise(0.015, 0.09, 780, 1.35, 0.92, 0.04, 0.68)
        add_voiced(0.015, 0.075, f0 * 0.95, f0 * 0.72, 540, 1320, 0.65, 0.65, 0.06, 0.65)
        add_noise(0.145, 0.11, 920, 1.5, 0.68, 0.05, 0.72)
    elif style == "sniff":
        add_noise(0.02, 0.16, 2600, 1.9, 0.58, 0.35, 0.30)
        add_noise(0.03, 0.14, 4100, 2.8, 0.25, 0.35, 0.30)
    elif style == "snort":
        add_noise(0.015, 0.14, 1550, 1.8, 0.72, 0.08, 0.55)
        add_voiced(0.02, 0.12, f0 * 0.88, f0 * 0.74, 340, 920, 0.45, 0.65)
    elif style == "yawn":
        add_noise(0.02, 0.68, 760, 1.7, 0.34, 0.28, 0.45)
        add_voiced(0.04, 0.66, f0 * 1.18, f0 * 0.66, 620, 1180, 0.68, 0.45, 0.28, 0.48)
    elif style == "groan":
        add_voiced(0.02, 0.48, f0 * 0.88, f0 * 0.68, 490, 1120, 0.82, 0.28, 0.16, 0.46)
    elif style == "scoff":
        add_noise(0.015, 0.15, 1950, 1.9, 0.65, 0.06, 0.68)
        add_voiced(0.02, 0.11, f0 * 1.05, f0 * 0.75, 520, 1380, 0.36, 0.65, 0.06, 0.65)
    elif style == "shush":
        add_noise(0.015, 0.33, 2900, 2.2, 0.58, 0.12, 0.55)
        add_noise(0.02, 0.31, 4600, 3.0, 0.28, 0.14, 0.58)
    elif style == "smack":
        add_noise(0.025, 0.045, 2400, 3.2, 0.65, 0.05, 0.82)
    elif style == "tsks":
        add_noise(0.015, 0.04, 3400, 3.2, 0.62, 0.04, 0.82)
        add_noise(0.105, 0.04, 3250, 3.2, 0.56, 0.04, 0.82)
    elif style == "hum":
        add_voiced(0.02, 0.25, f0, f0 * 1.12, 280, 940, 0.70, 0.08, 0.18, 0.32)
        add_voiced(0.26, 0.27, f0 * 1.12, f0, 280, 960, 0.66, 0.10, 0.15, 0.42)
    elif style == "pant":
        add_noise(0.015, 0.14, 1500, 1.5, 0.55, 0.18, 0.55)
        add_noise(0.21, 0.17, 1450, 1.5, 0.50, 0.18, 0.55)
    elif style == "sob":
        add_noise(0.02, 0.12, 2100, 2.0, 0.45, 0.28, 0.35)
        add_voiced(0.14, 0.28, f0 * 1.18, f0 * 0.85, 580, 1420, 0.62, 0.42, 0.15, 0.52)
    elif style == "whoa":
        add_voiced(0.02, 0.35, f0 * 0.98, f0 * 1.46, 510, 980, 0.76, 0.20, 0.16, 0.38)
    elif style == "cheer":
        add_voiced(0.02, 0.18, f0 * 1.12, f0 * 1.44, 650, 1480, 0.74, 0.22, 0.12, 0.35)
        add_voiced(0.19, 0.24, f0 * 1.38, f0 * 1.62, 690, 1620, 0.72, 0.24, 0.12, 0.48)
    elif style == "phew":
        add_noise(0.015, 0.38, 1250, 1.7, 0.62, 0.08, 0.68)
        add_voiced(0.03, 0.28, f0 * 1.24, f0 * 0.82, 410, 1020, 0.36, 0.68, 0.12, 0.60)
    else:
        add_noise(0.02, 0.25, 1650, 1.7, 0.42, 0.22, 0.55)

    peak = max((abs(x) for x in out), default=0.0)
    target = 0.36 * vol
    if peak > 1e-5:
        drive = 1.35
        norm = math.tanh(drive)
        out = [(math.tanh((x / peak) * drive) / norm) * target for x in out]
    fade = min(len(out) // 4, 280)
    for i in range(fade):
        w = 0.5 * (1.0 - math.cos(math.pi * i / fade))
        out[i] *= w
        out[len(out) - 1 - i] *= w
    return out


def decode_wav_bytes_to_mono_floats(wav_bytes: bytes) -> Optional[Tuple[List[float], int]]:
    if not wav_bytes or len(wav_bytes) < 44:
        return None
    try:
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            ch = wf.getnchannels()
            sw = wf.getsampwidth()
            sr = wf.getframerate()
            frames = wf.readframes(wf.getnframes())
    except Exception:
        return None
    if sw != 2 or ch < 1:
        return None
    count = len(frames) // 2
    ints = struct.unpack(f"<{count}h", frames[: count * 2])
    if ch == 1:
        return ([s / 32768.0 for s in ints], sr)
    mono: List[float] = []
    for i in range(0, len(ints), ch):
        mono.append(sum(ints[i : i + ch]) / (ch * 32768.0))
    return (mono, sr)


def encode_mono_floats_to_wav_bytes(samples: List[float], sample_rate: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(max(8000, int(sample_rate or 24000)))
        clamped = [int(max(-1.0, min(1.0, s)) * 32767) for s in samples]
        wf.writeframes(struct.pack(f"<{len(clamped)}h", *clamped))
    return buf.getvalue()


def splice_pcm_chunks(chunks: List[List[float]], sample_rate: int = 24000, gap_ms: int = 38) -> List[float]:
    non_empty = [c for c in chunks if c]
    if not non_empty:
        return []
    if len(non_empty) == 1:
        return non_empty[0]
    gap = [0.0] * max(0, int((max(0, gap_ms) / 1000.0) * sample_rate))
    out: List[float] = []
    for i, c in enumerate(non_empty):
        out.extend(c)
        if i < len(non_empty) - 1 and gap:
            out.extend(gap)
    return out
