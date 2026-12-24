"""
Shared Paralinguistic Cue engine for the Windows desktop backend (Python).

Mirrors `src/paralinguisticCues.ts`:
- Rich catalog of expressive non-verbal vocal cues + creative emotional/character cues.
- Strict bracket tag stripping so Kokoro-82M / non-native engines NEVER read cue names aloud
  and NEVER splice synthetic noise distortion bursts into real speech!
- Exact 0%–100% deterministic rate control (0% = completely OFF).
- Unrestricted custom user paralinguistic cues + session disabled / deleted cue filtering.
- Smooth cosine-faded WAV/PCM chunk splicing & soft-knee peak limiting.
"""

from __future__ import annotations

import io
import math
import random
import re
import struct
import wave
from typing import Any, Dict, List, Optional, Set, Tuple


DEFAULT_PARALINGUISTIC_RATE = 45

CHATTERBOX_NATIVE_PARALINGUISTIC_KEYS = {
    "laugh",
    "chuckle",
    "sigh",
    "gasp",
    "cough",
    "clear throat",
    "groan",
    "sniff",
    "shush",
    "smack",
}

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
    "tone_directive",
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
    # Creative emotional, relational, humor & character cues
    {"id": "intimate", "tag": "[intimate]", "style": "tone_directive", "placement": "before", "triggers": ["close to you", "just us", "intimate"], "aliases": ["velvet"]},
    {"id": "flirty", "tag": "[flirty]", "style": "tone_directive", "placement": "before", "triggers": ["flirt", "wink", "charming", "gorgeous"], "aliases": ["flirting"]},
    {"id": "tease", "tag": "[tease]", "style": "tone_directive", "placement": "before", "triggers": ["teasing", "admit it"], "aliases": ["teasing"]},
    {"id": "breathy", "tag": "[breathy]", "style": "whisper_breath", "placement": "before", "triggers": ["breathless", "closer"], "aliases": ["airy"]},
    {"id": "naughty", "tag": "[naughty]", "style": "tone_directive", "placement": "before", "triggers": ["naughty", "after dark", "mischief"], "aliases": ["wicked", "bold"]},
    {"id": "sweet", "tag": "[sweet]", "style": "tone_directive", "placement": "before", "triggers": ["sweetheart", "affectionate"], "aliases": ["nice", "kind"]},
    {"id": "gentle", "tag": "[gentle]", "style": "tone_directive", "placement": "before", "triggers": ["take your time", "breathe"], "aliases": ["soothing", "tender"]},
    {"id": "happy", "tag": "[happy]", "style": "tone_directive", "placement": "before", "triggers": ["so happy", "thrilled", "loving this"], "aliases": ["joyful", "cheerful"]},
    {"id": "optimistic", "tag": "[optimistic]", "style": "tone_directive", "placement": "before", "triggers": ["we got this", "bright side"], "aliases": ["hopeful"]},
    {"id": "playful", "tag": "[playful]", "style": "tone_directive", "placement": "before", "triggers": ["watch this"], "aliases": ["spirited"]},
    {"id": "silly", "tag": "[silly]", "style": "tone_directive", "placement": "before", "triggers": ["goofy", "bananas"], "aliases": ["zany"]},
    {"id": "roasting", "tag": "[roasting]", "style": "tone_directive", "placement": "before", "triggers": ["roast", "exposed"], "aliases": ["roast", "savage"]},
    {"id": "sarcastic", "tag": "[sarcastic]", "style": "tone_directive", "placement": "before", "triggers": ["genius move"], "aliases": ["deadpan", "dry wit"]},
    {"id": "angry", "tag": "[angry]", "style": "tone_directive", "placement": "before", "triggers": ["furious", "unacceptable"], "aliases": ["furious", "heated"]},
    {"id": "heroic", "tag": "[heroic voice]", "style": "tone_directive", "placement": "before", "triggers": ["suit up", "destiny"], "aliases": ["superhero", "batman tone"]},
    {"id": "villain_chuckle", "tag": "[villain grin]", "style": "chuckle", "placement": "before", "triggers": ["master plan"], "aliases": ["menacing"]},
    {"id": "narrator", "tag": "[narrator tone]", "style": "tone_directive", "placement": "before", "triggers": ["once upon", "in a world"], "aliases": ["storyteller"]},
    {"id": "news_anchor", "tag": "[news anchor]", "style": "tone_directive", "placement": "before", "triggers": ["breaking news"], "aliases": ["reporter"]},
    {"id": "fantasy", "tag": "[fantasy bard]", "style": "tone_directive", "placement": "before", "triggers": ["dragon", "kingdom"], "aliases": ["fantasy"]},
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
    seen: Set[str] = set()
    out: List[Dict[str, Any]] = []
    for item in raw_cues:
        if not isinstance(item, dict):
            continue
        key = normalize_cue_tag_key(item.get("tag", ""))
        if not key or len(key) > 160 or key in seen:
            continue
        seen.add(key)
        style = str(item.get("style") or "tone_directive")
        if style not in VALID_ACOUSTIC_STYLES:
            style = "tone_directive"
        raw_triggers = item.get("triggers")
        if isinstance(raw_triggers, list):
            triggers = [str(t).strip().lower() for t in raw_triggers if str(t).strip()][:20]
        else:
            triggers = [t.strip().lower() for t in str(raw_triggers or "").split(",") if t.strip()][:20]
        desc = str(item.get("description") or "").strip()[:500]
        entry: Dict[str, Any] = {
            "id": str(item.get("id") or f"custom_{re.sub(r'[^a-z0-9]+', '_', key)}_{len(out)}")[:72],
            "tag": f"[{key}]",
            "style": style,
            "triggers": triggers,
        }
        if desc:
            entry["description"] = desc
        out.append(entry)
    return out


def _build_excluded_set(
    disabled_cues: Optional[List[str]] = None,
    deleted_cues: Optional[List[str]] = None,
) -> Set[str]:
    s: Set[str] = set()
    for raw in list(disabled_cues or []) + list(deleted_cues or []):
        k = normalize_cue_tag_key(str(raw or ""))
        if k:
            s.add(k)
    return s


def _build_lookup(
    custom_cues: Optional[List[Dict[str, Any]]] = None,
    excluded_keys: Optional[Set[str]] = None,
) -> Dict[str, Tuple[str, str, bool]]:
    table: Dict[str, Tuple[str, str, bool]] = {}
    excl = excluded_keys or set()
    for c in BUILTIN_PARALINGUISTIC_CUES:
        key = normalize_cue_tag_key(c["tag"])
        if key in excl or c["id"].lower() in excl:
            continue
        table[key] = (c["tag"], c["style"], False)
        table[c["id"].replace("_", " ")] = (c["tag"], c["style"], False)
        for alias in c.get("aliases") or []:
            table[normalize_cue_tag_key(alias)] = (c["tag"], c["style"], False)
    for cc in normalize_custom_paralinguistic_cues(custom_cues or []):
        key = normalize_cue_tag_key(cc["tag"])
        if key in excl:
            continue
        table[key] = (cc["tag"], cc["style"], True)
    return table


def resolve_paralinguistic_cue(
    inner: str,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
    excluded_cues: Optional[List[str]] = None,
) -> Optional[Dict[str, Any]]:
    key = normalize_cue_tag_key(inner)
    if not key or _SONG_SECTION_RE.match(key):
        return None
    excl = _build_excluded_set(excluded_cues) if excluded_cues else None
    table = _build_lookup(custom_cues, excl)
    hit = table.get(key)
    if hit:
        return {"tag": hit[0], "key": normalize_cue_tag_key(hit[0]), "style": hit[1], "is_custom": hit[2]}
    words = key.split(" ")
    if len(words) <= 4:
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
        inner = m.group(1).strip()
        if resolve_paralinguistic_cue(inner, custom_cues) or re.match(r"^[a-z\s-]{2,26}s?$", inner, re.IGNORECASE):
            return " "
        return m.group(0)

    def _replace_bracket(m: re.Match) -> str:
        inner = m.group(1).strip()
        if resolve_paralinguistic_cue(inner, custom_cues):
            return " "
        if (
            re.match(r"^[a-z0-9][a-z0-9\s'!.,:;/&()_-]{0,140}$", inner, re.IGNORECASE)
            and not _SONG_SECTION_RE.match(inner)
            and "http" not in inner.lower()
        ):
            return " "
        return m.group(0)

    out = re.sub(r"\*([a-zA-Z][a-zA-Z\s-]{1,42})\*", _replace_star, out)
    out = re.sub(r"\[([^\]\r\n]{1,180})\]", _replace_bracket, out)
    out = re.sub(r"\s+([,.;:!?])", r"\1", out)
    out = re.sub(r"([,.;:!?])\s*([,.;:!?])/g" if False else r"([,.;:!?])\s*([,.;:!?])", r"\1", out)
    out = re.sub(r"\s{2,}", " ", out)
    out = re.sub(r"^\s*[,;:\-–—]+\s*", "", out)
    return out.strip()


def sanitize_text_for_chatterbox_turbo(
    text: str,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
    disabled_cues: Optional[List[str]] = None,
    deleted_cues: Optional[List[str]] = None,
) -> str:
    """Keep only valid non-excluded Chatterbox-Turbo (350M) native tags; strip all other tags cleanly."""
    if not text:
        return ""
    excl = _build_excluded_set(disabled_cues, deleted_cues)

    def _repl_bracket(m: re.Match) -> str:
        inner = m.group(1).strip()
        if _SONG_SECTION_RE.match(inner):
            return m.group(0)
        resolved = resolve_paralinguistic_cue(inner, custom_cues, list(excl))
        if resolved and resolved["key"] in CHATTERBOX_NATIVE_PARALINGUISTIC_KEYS and resolved["key"] not in excl:
            return f"[{resolved['key']}]"
        if re.match(r"^[a-z0-9][a-z0-9\s'!.,:;/&()_-]{0,140}$", inner, re.IGNORECASE) and "http" not in inner.lower():
            return " "
        return m.group(0)

    out = re.sub(r"\*([a-zA-Z][a-zA-Z\s-]{1,42})\*", " ", str(text))
    out = re.sub(r"\[([^\]\r\n]{1,180})\]", _repl_bracket, out)
    out = re.sub(r"\s+([,.;:!?])", r"\1", out)
    out = re.sub(r"\s{2,}", " ", out).strip()
    return out


def parse_text_with_paralinguistic_cues(
    text: str,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
    excluded_cues: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    if not text:
        return []
    raw = str(text)
    token_re = re.compile(r"(\[[^\]\r\n]{1,180}\]|\*[a-zA-Z][a-zA-Z\s-]{1,42}\*)")
    segments: List[Dict[str, Any]] = []
    last = 0
    for m in token_re.finditer(raw):
        if m.start() > last:
            piece = strip_all_paralinguistic_tags(raw[last : m.start()], custom_cues)
            if piece:
                segments.append({"kind": "text", "text": piece})
        tok = m.group(0)
        resolved = resolve_paralinguistic_cue(tok[1:-1], custom_cues, excluded_cues)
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
            cleaned_star = strip_all_paralinguistic_tags(tok, custom_cues)
            if cleaned_star:
                segments.append({"kind": "text", "text": cleaned_star})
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
    excluded_keys: Optional[Set[str]] = None,
) -> Optional[Tuple[str, str]]:
    lower = clause.lower().strip()
    if len(lower) < 3:
        return None
    excl = excluded_keys or set()
    for cc in normalize_custom_paralinguistic_cues(custom_cues or []):
        if normalize_cue_tag_key(cc["tag"]) in excl:
            continue
        for trig in cc["triggers"]:
            if trig and trig in lower:
                return (cc["tag"], "before")
    candidates: List[Tuple[float, str, str]] = []
    for cue in BUILTIN_PARALINGUISTIC_CUES:
        if normalize_cue_tag_key(cue["tag"]) in excl or cue["id"].lower() in excl:
            continue
        for trig in cue["triggers"]:
            if re.search(rf"(^|[^a-z0-9]){re.escape(trig)}([^a-z0-9]|$)", lower):
                score = 2.0 if len(trig) >= 6 else 1.0
                if last_tag == cue["tag"]:
                    score -= 1.2
                candidates.append((score, cue["tag"], cue["placement"]))
                break
    if not candidates:
        if re.match(r"^(oh|wait|what|whoa|wow|no way|hold on)\b", lower) and ("!" in lower or "?" in lower) and "gasp" not in excl:
            candidates.append((1.1, "[gasp]", "before"))
        elif re.search(r"\bha(ha)+\b", lower) and "laugh" not in excl:
            candidates.append((1.5, "[laugh]", "after"))
        elif "..." in clause and len(lower) > 18 and "hmm" not in excl:
            candidates.append((0.7, "[hmm]", "before"))
        elif lower.endswith("?") and len(lower) > 16 and "hmm" not in excl:
            candidates.append((0.55, "[hmm]", "before"))
    if not candidates:
        return None
    candidates.sort(key=lambda x: x[0], reverse=True)
    return (candidates[0][1], candidates[0][2])


def apply_paralinguistic_rate_to_text(
    text: str,
    rate_percent: int,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
    excluded_cues: Optional[List[str]] = None,
) -> str:
    rate = clamp_paralinguistic_rate(rate_percent)
    if not text:
        return ""
    if rate <= 0:
        return strip_all_paralinguistic_tags(text, custom_cues)

    excl = _build_excluded_set(excluded_cues)
    parsed = parse_text_with_paralinguistic_cues(text, custom_cues, excluded_cues)
    has_explicit = any(s["kind"] == "cue" for s in parsed)
    if has_explicit:
        out: List[str] = []
        slot = 0
        for seg in parsed:
            if seg["kind"] == "text":
                out.append(seg["text"])
            else:
                if seg["key"] not in excl and should_emit_cue_for_slot(rate, slot):
                    out.append(seg["rawTag"])
                slot += 1
        return re.sub(r"\s{2,}", " ", re.sub(r"\s+([,.;:!?])", r"\1", " ".join(out))).strip()

    clean = strip_all_paralinguistic_tags(text, custom_cues)
    clauses = [c.strip() for c in re.split(r"(?<=[.!?])\s+", clean) if c.strip()]
    if not clauses:
        return clean

    pool = [
        (cc["tag"], "before")
        for cc in normalize_custom_paralinguistic_cues(custom_cues or [])
        if normalize_cue_tag_key(cc["tag"]) not in excl
    ] + [
        item
        for item in [
            ("[inhale]", "before"),
            ("[hmm]", "before"),
            ("[chuckle]", "after"),
            ("[exhale]", "after"),
            ("[sigh]", "before"),
            ("[mhm]", "before"),
            ("[pause]", "after"),
            ("[clear throat]", "before"),
        ]
        if normalize_cue_tag_key(item[0]) not in excl
    ]
    out_clauses: List[str] = []
    emitted = 0
    last_tag = ""
    for i, clause in enumerate(clauses):
        if not should_emit_cue_for_slot(rate, i):
            out_clauses.append(clause)
            continue
        detected = _detect_contextual_cue(clause, custom_cues, last_tag, excl)
        if detected:
            tag, place = detected
        elif pool:
            tag, place = pool[emitted % len(pool)]
        else:
            out_clauses.append(clause)
            continue
        emitted += 1
        last_tag = tag
        if place == "after":
            out_clauses.append(f"{clause} {tag}")
        else:
            out_clauses.append(f"{tag} {clause}")
    return re.sub(r"\s{2,}", " ", " ".join(out_clauses)).strip()


def user_explicitly_asked_for_cues(user_message: str) -> bool:
    return bool(
        re.search(
            r"\b(paralinguistic|vocal cues?|sound cues?|bracket(?:ed)? cues?|bracket(?:ed)? tags?|show (?:me )?(?:the )?cues|list (?:all )?(?:the )?cues|what cues|which cues|include \[)",
            str(user_message or ""),
            re.IGNORECASE,
        )
    )


def user_explicitly_asked_for_draft(user_message: str) -> bool:
    return bool(
        re.search(
            r"\b(draft|rough draft|first draft|write a draft|create a draft|give me a draft|email draft|lyric draft|show draft)\b",
            str(user_message or ""),
            re.IGNORECASE,
        )
    )


_META_PLANNING_LINE_RE = re.compile(
    r"(stick to active built-in cues|active built-in cues:|active custom user expressive cues|"
    r"check cue count|cue count:|right on target for\s*\d+%|targeting roughly\s*\d+%|"
    r"sentences?,\s*\d+\s*cues?\s*=|mention nothing false about local engines|"
    r"paralinguistic expressive cues are|let['’]?s use\s+\[|"
    r"just respond naturally\.?\s*ready!?|wait,?\s*stick to|no false claims about local engines)",
    re.IGNORECASE,
)


def sanitize_visible_assistant_reply(
    text: str,
    user_message: str = "",
    custom_cues: Optional[List[Dict[str, Any]]] = None,
) -> str:
    """Strip leaked cue planning, meta-commentary, inline bracketed cues, and unrequested Draft: prefixes."""
    if not text:
        return ""
    keep_cues = user_explicitly_asked_for_cues(user_message)
    keep_draft = user_explicitly_asked_for_draft(user_message)
    out = str(text).replace("\r\n", "\n").strip()

    code_blocks: List[str] = []

    def _stash_code(m: re.Match) -> str:
        idx = len(code_blocks)
        code_blocks.append(m.group(0))
        return f"\x00CODEBLOCK_{idx}\x00"

    out = re.sub(r"```[\s\S]*?```", _stash_code, out)

    if not keep_cues:
        out = re.sub(r"<(think|thinking|reasoning|scratchpad)>[\s\S]*?</\1>", "", out, flags=re.IGNORECASE)
        parts = re.split(
            r"\n?\s*(?:\*{0,2}(?:Draft|Final(?:\s+(?:Reply|Response|Answer))?|Response|Reply|Actual\s+Response)\*{0,2}\s*:|Ready!)\s*",
            out,
            flags=re.IGNORECASE,
        )
        if len(parts) > 1:
            first_part = parts[0] or ""
            rest = "\n".join(parts[1:]).strip()
            first_is_meta = bool(_META_PLANNING_LINE_RE.search(first_part)) or (
                bool(re.search(r"\[[^\]\n]{1,60}\]", first_part))
                and bool(re.search(r"\b(wait|let['’]?s|check|target|percent|%|cues?|warm/friendly|respond naturally|ready|tone|local engines?)\b", first_part, re.IGNORECASE))
            )
            if first_is_meta and rest:
                out = rest

        kept: List[str] = []
        for line in out.split("\n"):
            trimmed = line.strip()
            if not trimmed:
                kept.append(line)
                continue
            if _META_PLANNING_LINE_RE.search(trimmed):
                continue
            if re.match(r"^\[[^\]]*(?:—|--|wait,|stick to|cue|target)[^\]]*\]", trimmed, re.IGNORECASE):
                continue
            if re.match(r"^(?:let['’]?s\s+check|note to self|internal check|cue check|tone check|reasoning|planning)\b", trimmed, re.IGNORECASE):
                continue
            if re.match(r"^ready!$", trimmed, re.IGNORECASE):
                continue
            kept.append(line)
        out = "\n".join(kept).strip()

        out = re.sub(
            r"\[[^\]\r\n]{1,120}(?:wait,|stick to|built-in cues|cue count|%|local engines)[^\]\r\n]*\]",
            "",
            out,
            flags=re.IGNORECASE,
        )
        out = re.sub(
            r"Let['’]?s use\s+(?:`?\[[^\]\r\n]+\]`?(?:\s*,\s*|\s+and\s+|\s+etc\.?)*)+\.?",
            "",
            out,
            flags=re.IGNORECASE,
        )
        out = re.sub(
            r"Let['’]?s check cue count:[^.\n]*\.?\s*(?:\([^)]*\)\.?)?",
            "",
            out,
            flags=re.IGNORECASE,
        )
        out = re.sub(r"Also mention nothing false about local engines[^.\n]*\.?", "", out, flags=re.IGNORECASE)

        def _repl_star(m: re.Match) -> str:
            inner = m.group(1).strip()
            if resolve_paralinguistic_cue(inner, custom_cues):
                return " "
            if re.match(
                r"^(chuckles?|laughs?|giggles?|sighs?|gasps?|smiles?|grins?|winks?|nods?|blushes?|whispers?|yawns?|coughs?|sniffs?|inhales?|exhales?|pauses?|clears?\s+throat|groans?|scoffs?|snickers?|smirks?|shrugs?)$",
                inner,
                re.IGNORECASE,
            ):
                return " "
            return m.group(0)

        def _repl_bracket(m: re.Match) -> str:
            inner = m.group(1).strip()
            if _SONG_SECTION_RE.match(inner):
                return m.group(0)
            if resolve_paralinguistic_cue(inner, custom_cues):
                return ""
            if re.match(
                r"^(warm|friendly|gentle|happy|playful|silly|sweet|soft|softly|calm|excited|sad|angry|sarcastic|tease|teasing|flirty|intimate|breathy|naughty|optimistic|cheerful|curious|serious|thoughtful|quiet|whisper|whispered|whispering|loud|dramatic|heroic|narrator|roasting|dry|deadpan|nervous|proud|shy|relieved|surprised|confused|tired|sleepy|warmly|gently|happily|playfully|quietly|loudly|kindly|casually|sincerely)(\s*[/,&+\-–—]\s*[a-z\s]{2,28})*$",
                inner,
                re.IGNORECASE,
            ):
                return ""
            return m.group(0)

        out = re.sub(r"\*([a-zA-Z][a-zA-Z\s-]{1,36})\*", _repl_star, out)
        out = re.sub(r"\[([^\]\r\n]{1,120})\]", _repl_bracket, out)

    if not keep_draft:
        out = re.sub(
            r"^\s*(?:\*{0,2}(?:Draft|Final\s*(?:Reply|Response|Answer)|Response|Reply|Assistant)\*{0,2}\s*:\s*)+",
            "",
            out,
            flags=re.IGNORECASE,
        )

    out = re.sub(r"[ \t]+([,.;:!?])", r"\1", out)
    out = re.sub(r"[ \t]{2,}", " ", out)
    out = re.sub(r"\n{3,}", "\n\n", out)
    out = "\n".join(line.strip() for line in out.split("\n")).strip()
    out = re.sub(r"\x00CODEBLOCK_(\d+)\x00", lambda m: code_blocks[int(m.group(1))], out)
    return out


def build_paralinguistic_prompt_instruction(
    rate_percent: int,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
    disabled_cues: Optional[List[str]] = None,
    deleted_cues: Optional[List[str]] = None,
) -> str:
    rate = clamp_paralinguistic_rate(rate_percent)
    excl = _build_excluded_set(disabled_cues, deleted_cues)
    if rate <= 0:
        return (
            "INTERNAL DELIVERY SETTING (SILENT — NEVER mention or echo): Keep tone neutral, direct, and natural. "
            "Do NOT include any bracketed vocal tags, stage directions, cue names, percentages, or 'Draft:' labels."
        )
    custom = [
        cc
        for cc in normalize_custom_paralinguistic_cues(custom_cues or [])
        if normalize_cue_tag_key(cc["tag"]) not in excl
    ]
    custom_line = ""
    if custom:
        items = []
        for cc in custom:
            desc_part = f" ({cc['description']})" if cc.get("description") else ""
            items.append(f"{cc['tag'].strip('[]')}{desc_part}")
        custom_line = (
            "\nSubtle personality/attitude inspiration (express ONLY through natural word choice and rhythm, NEVER print tag names): "
            + "; ".join(items)
            + "."
        )
    expr_word = (
        "very warm, lively, and expressive"
        if rate >= 70
        else ("warm, relaxed, and naturally expressive" if rate >= 35 else "subtle and understated")
    )
    return (
        "INTERNAL DELIVERY SETTING (SILENT BACKGROUND GUIDANCE — NEVER mention, quote, plan, count, or explain this):\n"
        f"- Let your wording, cadence, and personality naturally feel {expr_word} — like texting or talking with a real human.\n"
        "- Do NOT output bracketed vocal/emotion tags (like [chuckle], [laugh], [sigh], [warm], [happy], [playful], [gentle]), asterisk actions, cue counts, percentages, planning notes, 'Ready!', or a 'Draft:' prefix unless the user explicitly asks for them.\n"
        "- The voice engine handles non-verbal vocal expressions automatically in the background."
        f"{custom_line}"
    )


def infer_base_pitch_hz(voice_id: str = "") -> float:
    vid = str(voice_id or "").lower()
    if re.match(r"^(am_|bm_|em_|hm_|im_|jm_|pm_|zm_)", vid) or re.search(r"\b(male|man|adam|michael|george|lewis|fenrir|puck|onyx|eric|liam|echo)\b", vid):
        return 128.0
    if re.match(r"^(af_|bf_|ef_|hf_|if_|jf_|pf_|zf_)", vid) or re.search(r"\b(female|woman|heart|bella|nicole|sarah|sky|emma|isabella|nova|alloy|aria|kore)\b", vid):
        return 212.0
    return 178.0


def synthesize_paralinguistic_cue_pcm(
    style_or_tag: str,
    sample_rate: int = 24000,
    voice_id: str = "",
    volume: float = 1.0,
    custom_cues: Optional[List[Dict[str, Any]]] = None,
    seed: int = 1337,
) -> List[float]:
    """Retained for standalone unit tests only; spoken neural TTS paths must never splice synthetic noise bursts."""
    sr = max(8000, int(sample_rate or 24000))
    resolved = resolve_paralinguistic_cue(style_or_tag, custom_cues)
    style = resolved["style"] if resolved else (style_or_tag if style_or_tag in VALID_ACOUSTIC_STYLES else "chuckle")
    if style in ("pause", "tone_directive"):
        return [0.0] * int(sr * 0.24)
    if style == "long_pause":
        return [0.0] * int(sr * 0.65)
    return [0.0] * int(sr * 0.25)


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
    non_empty = [list(c) for c in chunks if c]
    if not non_empty:
        return []
    fade = min(max(1, int(0.005 * sample_rate)), 160)

    def _apply_edge_fade(arr: List[float]) -> List[float]:
        out_arr = list(arr)
        f = min(fade, len(out_arr) // 4)
        if f > 1:
            for i in range(f):
                w = 0.5 * (1.0 - math.cos(math.pi * i / f))
                out_arr[i] *= w
                out_arr[len(out_arr) - 1 - i] *= w
        return out_arr

    if len(non_empty) == 1:
        return _apply_edge_fade(non_empty[0])
    gap = [0.0] * max(0, int((max(0, gap_ms) / 1000.0) * sampleRate)) if (sampleRate := sample_rate) else []
    out: List[float] = []
    for i, c in enumerate(non_empty):
        out.extend(_apply_edge_fade(c))
        if i < len(non_empty) - 1 and gap:
            out.extend(gap)
    return out
