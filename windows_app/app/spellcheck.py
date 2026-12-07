"""Offline + local-LLM AI contextual spellchecker for Windows SongwriterAI Studio."""

from __future__ import annotations

import json
import re
from typing import Any

COMMON_TYPOS: dict[str, str] = {
    "mispelled": "misspelled",
    "mispell": "misspell",
    "mispeling": "misspelling",
    "mispeled": "misspelled",
    "mispelt": "misspelled",
    "misspel": "misspell",
    "teh": "the",
    "hte": "the",
    "adn": "and",
    "taht": "that",
    "wiht": "with",
    "yuo": "you",
    "youre": "you're",
    "theyre": "they're",
    "theres": "there's",
    "thats": "that's",
    "whats": "what's",
    "whos": "who's",
    "heres": "here's",
    "didnt": "didn't",
    "doesnt": "doesn't",
    "dont": "don't",
    "cant": "can't",
    "wont": "won't",
    "isnt": "isn't",
    "arent": "aren't",
    "wasnt": "wasn't",
    "werent": "weren't",
    "havent": "haven't",
    "hasnt": "hasn't",
    "wouldnt": "wouldn't",
    "couldnt": "couldn't",
    "shouldnt": "shouldn't",
    "alot": "a lot",
    "recieve": "receive",
    "recieved": "received",
    "recieving": "receiving",
    "beleive": "believe",
    "beleived": "believed",
    "acheive": "achieve",
    "seperate": "separate",
    "definately": "definitely",
    "definitly": "definitely",
    "occured": "occurred",
    "untill": "until",
    "tommorow": "tomorrow",
    "tomorow": "tomorrow",
    "tommorrow": "tomorrow",
    "rythm": "rhythm",
    "rythym": "rhythm",
    "rhythem": "rhythm",
    "beautifull": "beautiful",
    "beutiful": "beautiful",
    "becuase": "because",
    "beacuse": "because",
    "wierd": "weird",
    "thier": "their",
    "freind": "friend",
    "accomodate": "accommodate",
    "adress": "address",
    "begining": "beginning",
    "calender": "calendar",
    "comming": "coming",
    "completly": "completely",
    "diffrent": "different",
    "disapear": "disappear",
    "disapoint": "disappoint",
    "embarass": "embarrass",
    "enviroment": "environment",
    "existance": "existence",
    "experiance": "experience",
    "finaly": "finally",
    "forver": "forever",
    "goverment": "government",
    "grammer": "grammar",
    "guarentee": "guarantee",
    "guiter": "guitar",
    "giutar": "guitar",
    "immediatly": "immediately",
    "independant": "independent",
    "instramental": "instrumental",
    "intresting": "interesting",
    "knowlege": "knowledge",
    "lonley": "lonely",
    "lyrcis": "lyrics",
    "lyrcs": "lyrics",
    "lyricst": "lyricist",
    "melodie": "melody",
    "mistery": "mystery",
    "neccessary": "necessary",
    "occassion": "occasion",
    "orignal": "original",
    "perfomance": "performance",
    "persue": "pursue",
    "probaly": "probably",
    "realy": "really",
    "recomend": "recommend",
    "remeber": "remember",
    "rember": "remember",
    "rhime": "rhyme",
    "ryhme": "rhyme",
    "ryming": "rhyming",
    "sentance": "sentence",
    "shaddow": "shadow",
    "silhoutte": "silhouette",
    "similer": "similar",
    "sincerly": "sincerely",
    "songwritter": "songwriter",
    "speach": "speech",
    "strenght": "strength",
    "succesful": "successful",
    "suprise": "surprise",
    "syallable": "syllable",
    "tody": "today",
    "togehter": "together",
    "tounge": "tongue",
    "tonite": "tonight",
    "truely": "truly",
    "unfortunatly": "unfortunately",
    "wether": "whether",
    "whitch": "which",
    "wisper": "whisper",
    "writting": "writing",
    "yuor": "your",
    "youve": "you've",
    "theyve": "they've",
    "weve": "we've",
    "ive": "I've",
    "im": "I'm",
    "helo": "hello",
    "wrold": "world",
    "niight": "night",
    "nigth": "night",
    "streelights": "streetlights",
    "chrous": "chorus",
    "vres": "verse",
    "brige": "bridge",
    "somthing": "something",
    "everythin": "everything",
    "nothign": "nothing",
    "midnigth": "midnight",
    "shaddows": "shadows",
    "ecoes": "echoes",
    "heven": "heaven",
    "memmory": "memory",
}


def damerau_levenshtein(a: str, b: str) -> int:
    m, n = len(a), len(b)
    if m == 0:
        return n
    if n == 0:
        return m
    if abs(m - n) > 3:
        return abs(m - n)
    d = [[0] * (n + 1) for _ in range(m + 1)]
    for i in range(m + 1):
        d[i][0] = i
    for j in range(n + 1):
        d[0][j] = j
    for i in range(1, m + 1):
        for j in range(1, n + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            val = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                val = min(val, d[i - 2][j - 2] + 1)
            d[i][j] = val
    return d[m][n]


def match_case(original: str, target: str) -> str:
    if not original or not target:
        return target
    if len(original) >= 2 and original.isupper():
        return target.upper()
    if original[0].isupper() and target[0].islower():
        return target[0].upper() + target[1:]
    return target


def build_spellcheck_messages(
    *,
    text: str = "",
    cursor_word: str = "",
    context_before: str = "",
    context_after: str = "",
    words_to_check: list[str] | None = None,
    mode: str = "check",
) -> list[dict[str, str]]:
    """Build model-agnostic prompt messages for real-time contextual spellcheck & word suggestions."""
    clean_words = [str(w).strip() for w in (words_to_check or []) if str(w).strip()][:24]
    sys_msg = (
        "You are an ultra-accurate contextual spell-check and writing-correction engine inside AI Songwriter Studio "
        "(supporting songwriting lyrics, music production notes, DAW terms, and general text). "
        "Respond ONLY with valid JSON (no markdown fences, no commentary) using this schema:\n"
        '{"validWords": ["..."], "misspelled": [{"word": "...", "autoCorrect": "... or null", "suggestions": ["bestExactMatch", "..."]}], "cursorSuggestions": ["bestContextMatch", "..."]}\n'
        "Rules:\n"
        "- If cursorWord is misspelled or partially typed, put the EXACT intended correctly spelled word matching the surrounding context at index 0 of cursorSuggestions and suggestions.\n"
        "- If cursorWord is valid, return up to 5 contextual replacement/completion suggestions in cursorSuggestions.\n"
        "- Set autoCorrect to a string ONLY when a slight misspelling has an obvious single intended correction; otherwise set null.\n"
        "- Do NOT mark bracketed song tags ([Verse], [Chorus]), music chords (F#m, Cmaj7), acronyms (BPM, DAW, EQ, VST3), or intentional common songwriting contractions as misspelled."
    )
    user_payload = {
        "mode": mode,
        "cursorWord": cursor_word,
        "contextBefore": context_before[-300:],
        "contextAfter": context_after[:300],
        "wordsToCheck": clean_words,
        "fullTextSnippet": text[:1600],
    }
    return [
        {"role": "system", "content": sys_msg},
        {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
    ]


def parse_spellcheck_json(raw_text: str) -> dict[str, Any] | None:
    text = str(raw_text or "").strip()
    if not text:
        return None
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE).strip()
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except Exception:
        pass
    m = re.search(r"\{[\s\S]*\}", text)
    if m:
        try:
            parsed = json.loads(m.group(0))
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            pass
    return None


def fast_fallback_spellcheck(
    *,
    cursor_word: str = "",
    words_to_check: list[str] | None = None,
    candidate_vocab: list[str] | None = None,
) -> dict[str, Any]:
    """Deterministic sub-2ms spellcheck fallback when local GGUF inference is offline/busy."""
    misspelled: list[dict[str, Any]] = []
    valid_words: list[str] = []
    vocab = sorted({w.lower() for w in ([*COMMON_TYPOS.values(), *(candidate_vocab or [])]) if w})

    def _suggest(word: str) -> tuple[str | None, list[str]]:
        low = word.replace("’", "'").lower()
        if low in COMMON_TYPOS:
            corr = match_case(word, COMMON_TYPOS[low])
            others = [match_case(word, v) for v in vocab if v != corr.lower() and damerau_levenshtein(low, v) <= 2][:4]
            return corr, [corr, *others][:6]
        scored: list[tuple[float, str]] = []
        for v in vocab:
            if v == low:
                continue
            if len(low) >= 2 and v.startswith(low):
                scored.append((0.4 + 0.1 * (len(v) - len(low)), v))
            elif abs(len(v) - len(low)) <= 2:
                d = damerau_levenshtein(low, v)
                if d <= 2:
                    scored.append((float(d) + (0.0 if v[0] == low[0] else 0.3), v))
        scored.sort(key=lambda pair: (pair[0], pair[1]))
        sugs = [match_case(word, w) for _, w in scored[:6]]
        auto = sugs[0] if (scored and scored[0][0] <= 1.05 and len(low) >= 4) else None
        return auto, sugs

    for w in (words_to_check or [])[:24]:
        clean = str(w or "").strip()
        if not clean:
            continue
        low = clean.replace("’", "'").lower()
        if low in COMMON_TYPOS:
            auto, sugs = _suggest(clean)
            misspelled.append({"word": clean, "autoCorrect": auto, "suggestions": sugs})
        else:
            valid_words.append(clean)

    cursor_suggestions: list[str] = []
    cursor_auto: str | None = None
    if cursor_word:
        cursor_auto, cursor_suggestions = _suggest(cursor_word)

    return {
        "validWords": valid_words,
        "misspelled": misspelled,
        "cursorSuggestions": cursor_suggestions,
        "cursorAutoCorrect": cursor_auto,
        "source": "offline-lexicon",
    }
