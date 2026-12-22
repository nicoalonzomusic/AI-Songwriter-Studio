/**
 * Shared cross-engine Paralinguistic Cue engine.
 *
 * Works across Browser (React + Kokoro WASM FP32/Q8), Node (server.ts + Kokoro Node),
 * and future TTS/AI engines without leaking bracketed tag names into spoken text.
 *
 * Guarantees:
 * - Zero literal reading of `[laugh]`, `[chuckle]`, `[sigh]`, `[clear throat]`, `[gasp]`, `[cough]`, etc.
 * - Natural contextual cue emission & selection without manual tag clicking.
 * - Exact 0%–100% rate matching via deterministic phase accumulator (0% = completely OFF).
 * - User-defined custom paralinguistic cues factored into both LLM prompts and TTS synthesis.
 * - Realistic procedural PCM vocalization rendering + smooth WAV/PCM splicing for non-native engines.
 */

export type ParalinguisticAcousticStyle =
  | 'laugh'
  | 'chuckle'
  | 'giggle'
  | 'snicker'
  | 'sigh'
  | 'exhale'
  | 'inhale'
  | 'gasp'
  | 'hmm'
  | 'affirm'
  | 'clear_throat'
  | 'cough'
  | 'sniff'
  | 'snort'
  | 'yawn'
  | 'groan'
  | 'scoff'
  | 'whisper_breath'
  | 'pause'
  | 'long_pause'
  | 'shush'
  | 'smack'
  | 'tsks'
  | 'hum'
  | 'pant'
  | 'sob'
  | 'whoa'
  | 'cheer'
  | 'phew';

export interface ParalinguisticCueDefinition {
  id: string;
  tag: string; // e.g. "[laugh]"
  label: string;
  style: ParalinguisticAcousticStyle;
  triggers: string[];
  placement: 'before' | 'after' | 'inline';
  defaultDurationMs: number;
  aliases?: string[];
  description: string;
}

export interface CustomParalinguisticCue {
  id: string;
  tag: string; // normalized lowercase without brackets internally or with brackets for display
  style: ParalinguisticAcousticStyle;
  triggers: string[];
  description?: string;
}

export type CueSegment =
  | { kind: 'text'; text: string }
  | { kind: 'cue'; rawTag: string; key: string; style: ParalinguisticAcousticStyle; isCustom: boolean };

export interface ParalinguisticRateState {
  accumulator: number;
  eligibleCount: number;
  emittedCount: number;
}

export const PARALINGUISTIC_ACOUSTIC_STYLE_OPTIONS: Array<{
  value: ParalinguisticAcousticStyle;
  label: string;
}> = [
  { value: 'laugh', label: 'Laugh' },
  { value: 'chuckle', label: 'Chuckle' },
  { value: 'giggle', label: 'Giggle' },
  { value: 'snicker', label: 'Snicker' },
  { value: 'sigh', label: 'Sigh' },
  { value: 'exhale', label: 'Exhale' },
  { value: 'inhale', label: 'Inhale' },
  { value: 'gasp', label: 'Gasp' },
  { value: 'hmm', label: 'Hmm (thoughtful)' },
  { value: 'affirm', label: 'Uh-huh / Mhm' },
  { value: 'clear_throat', label: 'Clear throat' },
  { value: 'cough', label: 'Cough' },
  { value: 'sniff', label: 'Sniff' },
  { value: 'snort', label: 'Snort' },
  { value: 'yawn', label: 'Yawn' },
  { value: 'groan', label: 'Groan' },
  { value: 'scoff', label: 'Scoff' },
  { value: 'shush', label: 'Shush' },
  { value: 'smack', label: 'Lip smack' },
  { value: 'tsks', label: 'Tsk' },
  { value: 'hum', label: 'Hum' },
  { value: 'pant', label: 'Pant / short breath' },
  { value: 'sob', label: 'Soft sob' },
  { value: 'whoa', label: 'Whoa (warm surprise)' },
  { value: 'cheer', label: 'Cheer' },
  { value: 'phew', label: 'Phew (relief)' },
  { value: 'whisper_breath', label: 'Soft breath' },
  { value: 'pause', label: 'Natural pause' },
  { value: 'long_pause', label: 'Long pause' },
];

export const BUILTIN_PARALINGUISTIC_CUES: ParalinguisticCueDefinition[] = [
  {
    id: 'laugh',
    tag: '[laugh]',
    label: 'Laugh',
    style: 'laugh',
    triggers: ['haha', 'hahaha', 'hilarious', 'laugh out loud', 'lol', 'cracked up', 'so funny', 'too funny'],
    placement: 'after',
    defaultDurationMs: 620,
    aliases: ['laughs', 'laughter', 'laughing'],
    description: 'Warm, lively laugh on genuinely funny lines',
  },
  {
    id: 'chuckle',
    tag: '[chuckle]',
    label: 'Chuckle',
    style: 'chuckle',
    triggers: ['funny', 'joke', 'kidding', 'heh', 'amusing', 'ironic', 'silly', 'witty', 'pun', 'cute', 'cheeky', 'heh heh'],
    placement: 'after',
    defaultDurationMs: 420,
    aliases: ['chuckles', 'chuckling', 'soft laugh'],
    description: 'Soft natural chuckle for playful or lighthearted moments',
  },
  {
    id: 'giggle',
    tag: '[giggle]',
    label: 'Giggle',
    style: 'giggle',
    triggers: ['hehe', 'giggle', 'adorable', 'goofy', 'playful', 'tickle'],
    placement: 'after',
    defaultDurationMs: 460,
    aliases: ['giggles', 'giggling'],
    description: 'Light bright giggle on cute or cheeky thoughts',
  },
  {
    id: 'snicker',
    tag: '[snicker]',
    label: 'Snicker',
    style: 'snicker',
    triggers: ['snicker', 'sly', 'mischievous', 'sneaky', 'smirk'],
    placement: 'after',
    defaultDurationMs: 360,
    aliases: ['snickers', 'snickering'],
    description: 'Brief restrained snicker',
  },
  {
    id: 'sigh',
    tag: '[sigh]',
    label: 'Sigh',
    style: 'sigh',
    triggers: ['unfortunately', 'problem', 'tough', 'hard part', 'difficult', 'tricky', 'frustrating', 'tired', 'wish', 'honestly', 'sigh', 'complicated', 'headache', 'struggle', 'sadly'],
    placement: 'before',
    defaultDurationMs: 560,
    aliases: ['sighs', 'sighing', 'soft sigh'],
    description: 'Thoughtful or wistful sigh when something feels heavy or problematic',
  },
  {
    id: 'heavy_sigh',
    tag: '[heavy sigh]',
    label: 'Heavy Sigh',
    style: 'sigh',
    triggers: ['exhausting', 'overwhelming', 'hopeless', 'again?', 'same issue', 'nightmare', 'awful', 'miserable', 'burned out'],
    placement: 'before',
    defaultDurationMs: 760,
    aliases: ['deep sigh'],
    description: 'Longer deeper sigh on heavy or exasperated realizations',
  },
  {
    id: 'exhale',
    tag: '[exhale]',
    label: 'Exhale',
    style: 'exhale',
    triggers: ['finally', 'okay then', 'alright then', 'at last', 'take a breath', 'let it go', 'calm down'],
    placement: 'before',
    defaultDurationMs: 440,
    aliases: ['exhales', 'breathes out', 'breath out'],
    description: 'Relaxed breath out',
  },
  {
    id: 'inhale',
    tag: '[inhale]',
    label: 'Inhale',
    style: 'inhale',
    triggers: ['listen closely', 'here is the thing', 'before we start', 'big news', 'ready?'],
    placement: 'before',
    defaultDurationMs: 280,
    aliases: ['inhales', 'sharp inhale', 'deep breath', 'breathes in', 'breath'],
    description: 'Quick natural intake of breath before an important line',
  },
  {
    id: 'gasp',
    tag: '[gasp]',
    label: 'Gasp',
    style: 'gasp',
    triggers: ['oh my', 'oh my god', 'wow', 'whoa', 'no way', 'wait what', 'hold on', 'shocking', 'surprising', 'unexpected', 'troubling', 'alarming', 'unbelievable', 'serious?', 'seriously', 'omg', 'oh no', 'yikes', 'danger', 'urgent'],
    placement: 'before',
    defaultDurationMs: 360,
    aliases: ['gasps', 'gasping'],
    description: 'Surprise, shock, or sudden concern gasp',
  },
  {
    id: 'sharp_gasp',
    tag: '[sharp gasp]',
    label: 'Sharp Gasp',
    style: 'gasp',
    triggers: ['watch out', 'terrible', 'disaster', 'broken', 'crashed', 'corrupted', 'emergency', 'plot twist', 'suddenly'],
    placement: 'before',
    defaultDurationMs: 290,
    aliases: ['quick gasp'],
    description: 'Quick startled gasp',
  },
  {
    id: 'hmm',
    tag: '[hmm]',
    label: 'Hmm',
    style: 'hmm',
    triggers: ['let me think', 'good question', 'interesting', 'wonder', 'maybe', 'perhaps', 'not sure', 'considering', 'depends', 'let’s see', 'lets see', 'think about'],
    placement: 'before',
    defaultDurationMs: 420,
    aliases: ['hm', 'hmmm', 'thinking', 'murmur'],
    description: 'Thoughtful closed-mouth hum while considering an idea',
  },
  {
    id: 'uh_huh',
    tag: '[uh-huh]',
    label: 'Uh-huh',
    style: 'affirm',
    triggers: ['got it', 'makes sense', 'totally', 'right on', 'yep', 'yeah'],
    placement: 'before',
    defaultDurationMs: 310,
    aliases: ['uh huh'],
    description: 'Natural conversational agreement sound',
  },
  {
    id: 'mhm',
    tag: '[mhm]',
    label: 'Mhm',
    style: 'affirm',
    triggers: ['understood', 'i hear you', 'i see', 'fair point', 'true'],
    placement: 'before',
    defaultDurationMs: 320,
    aliases: ['mm-hmm', 'mmhmm'],
    description: 'Warm acknowledging mhm',
  },
  {
    id: 'clear_throat',
    tag: '[clear throat]',
    label: 'Clear Throat',
    style: 'clear_throat',
    triggers: ['ahem', 'to be clear', 'officially', 'announcement', 'excuse me', 'for the record', 'listen up', 'seriously though'],
    placement: 'before',
    defaultDurationMs: 390,
    aliases: ['clears throat', 'throat clear', 'ahem'],
    description: 'Subtle natural throat clear before refocusing',
  },
  {
    id: 'cough',
    tag: '[cough]',
    label: 'Cough',
    style: 'cough',
    triggers: ['cough', 'dusty', 'smoke', 'tickle in my throat', 'excuse my voice'],
    placement: 'before',
    defaultDurationMs: 360,
    aliases: ['coughs', 'coughing', 'soft cough'],
    description: 'Brief realistic cough transient',
  },
  {
    id: 'sniff',
    tag: '[sniff]',
    label: 'Sniff',
    style: 'sniff',
    triggers: ['heartbreaking', 'tears', 'cry', 'emotional', 'miss you', 'bittersweet', 'sniff'],
    placement: 'before',
    defaultDurationMs: 250,
    aliases: ['sniffs', 'sniffle'],
    description: 'Light emotional sniff',
  },
  {
    id: 'snort',
    tag: '[snort]',
    label: 'Snort',
    style: 'snort',
    triggers: ['absurd', 'ridiculous', 'as if', 'snort'],
    placement: 'after',
    defaultDurationMs: 260,
    aliases: ['snorts'],
    description: 'Brief amused or skeptical snort',
  },
  {
    id: 'yawn',
    tag: '[yawn]',
    label: 'Yawn',
    style: 'yawn',
    triggers: ['sleepy', 'late night', 'bedtime', 'exhausted', 'boring', 'so tired', 'yawn'],
    placement: 'after',
    defaultDurationMs: 780,
    aliases: ['yawns', 'yawning'],
    description: 'Soft drowsy yawn',
  },
  {
    id: 'groan',
    tag: '[groan]',
    label: 'Groan',
    style: 'groan',
    triggers: ['dad joke', 'cringe', 'painful', 'ugh', 'not again', 'groan', 'terrible pun'],
    placement: 'before',
    defaultDurationMs: 520,
    aliases: ['groans', 'groaning', 'ugh'],
    description: 'Expressive low groan',
  },
  {
    id: 'scoff',
    tag: '[scoff]',
    label: 'Scoff',
    style: 'scoff',
    triggers: ['yeah right', 'nonsense', 'doubt it', 'bold claim', 'whatever', 'scoff'],
    placement: 'before',
    defaultDurationMs: 300,
    aliases: ['scoffs'],
    description: 'Short incredulous scoff',
  },
  {
    id: 'whisper',
    tag: '[whisper]',
    label: 'Whisper',
    style: 'whisper_breath',
    triggers: ['secret', 'between us', 'quietly', 'softly', 'don’t tell', 'dont tell'],
    placement: 'before',
    defaultDurationMs: 290,
    aliases: ['whispers', 'whispering', 'soft breath'],
    description: 'Hushed intimate breath cue',
  },
  {
    id: 'pause',
    tag: '[pause]',
    label: 'Pause',
    style: 'pause',
    triggers: ['beat', 'hold on'],
    placement: 'after',
    defaultDurationMs: 380,
    aliases: ['short pause', 'beat'],
    description: 'Clean conversational beat',
  },
  {
    id: 'long_pause',
    tag: '[long pause]',
    label: 'Long Pause',
    style: 'long_pause',
    triggers: [],
    placement: 'after',
    defaultDurationMs: 820,
    aliases: ['silence'],
    description: 'Dramatic reflective pause',
  },
  {
    id: 'shush',
    tag: '[shush]',
    label: 'Shush',
    style: 'shush',
    triggers: ['shh', 'quiet', 'hush', 'keep it down'],
    placement: 'before',
    defaultDurationMs: 390,
    aliases: ['shh', 'shhh'],
    description: 'Gentle hushing sound',
  },
  {
    id: 'smack',
    tag: '[smack]',
    label: 'Lip Smack',
    style: 'smack',
    triggers: ['tastes', 'delicious', 'chef’s kiss', 'crisp', 'spot on'],
    placement: 'before',
    defaultDurationMs: 130,
    aliases: ['lip smack'],
    description: 'Subtle natural lip smack',
  },
  {
    id: 'tsks',
    tag: '[tsks]',
    label: 'Tsk',
    style: 'tsks',
    triggers: ['shame', 'tisk', 'tsk', 'should have known', 'careless', 'oops'],
    placement: 'before',
    defaultDurationMs: 230,
    aliases: ['tsk', 'tut'],
    description: 'Quick sympathetic or playful tsk',
  },
  {
    id: 'hum',
    tag: '[hum]',
    label: 'Hum',
    style: 'hum',
    triggers: ['melody', 'tune', 'catchy', 'groove', 'vibe', 'harmony', 'hum'],
    placement: 'after',
    defaultDurationMs: 560,
    aliases: ['hums', 'humming'],
    description: 'Warm melodic closed-mouth hum',
  },
  {
    id: 'pant',
    tag: '[pant]',
    label: 'Pant',
    style: 'pant',
    triggers: ['out of breath', 'running', 'rushed', 'sprint', 'heart racing'],
    placement: 'after',
    defaultDurationMs: 420,
    aliases: ['pants', 'panting'],
    description: 'Brief breathy pant',
  },
  {
    id: 'sob',
    tag: '[sob]',
    label: 'Sob',
    style: 'sob',
    triggers: ['devastating', 'heartbroken', 'sobbing', 'grief', 'mourning'],
    placement: 'before',
    defaultDurationMs: 520,
    aliases: ['sobs', 'weeping'],
    description: 'Soft emotional sob breath',
  },
  {
    id: 'whoa',
    tag: '[whoa]',
    label: 'Whoa',
    style: 'whoa',
    triggers: ['incredible', 'amazing', 'mind blown', 'insane', 'unreal', 'breathtaking'],
    placement: 'before',
    defaultDurationMs: 390,
    aliases: ['woah'],
    description: 'Warm impressed whoa inflection',
  },
  {
    id: 'cheer',
    tag: '[cheer]',
    label: 'Cheer',
    style: 'cheer',
    triggers: ['congrats', 'congratulations', 'nailed it', 'awesome', 'bravo', 'woohoo', 'we did it', 'yay', 'victory'],
    placement: 'after',
    defaultDurationMs: 480,
    aliases: ['cheers', 'woohoo', 'yay'],
    description: 'Bright upbeat celebratory sound',
  },
  {
    id: 'phew',
    tag: '[phew]',
    label: 'Phew',
    style: 'phew',
    triggers: ['phew', 'close call', 'relief', 'saved', 'thank goodness', 'glad that worked', 'fixed it', 'worked!'],
    placement: 'before',
    defaultDurationMs: 450,
    aliases: ['relieved sigh'],
    description: 'Soft relieved breath out',
  },
];

export const DEFAULT_PARALINGUISTIC_RATE = 45;

export const SUPPORTED_PARALINGUISTIC_TAG_STRINGS: string[] = BUILTIN_PARALINGUISTIC_CUES.map(
  (c) => c.tag
);

export function clampParalinguisticRate(value: unknown, fallback = DEFAULT_PARALINGUISTIC_RATE): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function normalizeCueTagKey(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^\[+|\]+$/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function formatCueTag(raw: string): string {
  const key = normalizeCueTagKey(raw);
  return key ? `[${key}]` : '';
}

export function normalizeCustomParalinguisticCues(input: unknown): CustomParalinguisticCue[] {
  if (!Array.isArray(input)) return [];
  const validStyles = new Set<ParalinguisticAcousticStyle>(
    PARALINGUISTIC_ACOUSTIC_STYLE_OPTIONS.map((o) => o.value)
  );
  const seen = new Set<string>();
  const out: CustomParalinguisticCue[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const key = normalizeCueTagKey(String(raw.tag || ''));
    if (!key || key.length > 36 || seen.has(key)) continue;
    seen.add(key);
    const styleRaw = String(raw.style || 'chuckle') as ParalinguisticAcousticStyle;
    const style: ParalinguisticAcousticStyle = validStyles.has(styleRaw) ? styleRaw : 'chuckle';
    const triggers = Array.isArray(raw.triggers)
      ? raw.triggers
          .map((t) => String(t || '').trim().toLowerCase())
          .filter(Boolean)
          .slice(0, 12)
      : String(raw.triggers || '')
          .split(',')
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean)
          .slice(0, 12);
    const description = String(raw.description || '').trim().slice(0, 140);
    out.push({
      id: String(raw.id || `custom_${key.replace(/[^a-z0-9]+/g, '_')}`).slice(0, 48),
      tag: `[${key}]`,
      style,
      triggers,
      ...(description ? { description } : {}),
    });
    if (out.length >= 40) break;
  }
  return out;
}

function buildCueLookup(customCues: CustomParalinguisticCue[] = []): Map<
  string,
  { tag: string; style: ParalinguisticAcousticStyle; isCustom: boolean }
> {
  const map = new Map<string, { tag: string; style: ParalinguisticAcousticStyle; isCustom: boolean }>();
  for (const cue of BUILTIN_PARALINGUISTIC_CUES) {
    const key = normalizeCueTagKey(cue.tag);
    map.set(key, { tag: cue.tag, style: cue.style, isCustom: false });
    map.set(cue.id.replace(/_/g, ' '), { tag: cue.tag, style: cue.style, isCustom: false });
    if (cue.aliases) {
      for (const alias of cue.aliases) {
        map.set(normalizeCueTagKey(alias), { tag: cue.tag, style: cue.style, isCustom: false });
      }
    }
  }
  for (const custom of normalizeCustomParalinguisticCues(customCues)) {
    const key = normalizeCueTagKey(custom.tag);
    map.set(key, { tag: custom.tag, style: custom.style, isCustom: true });
  }
  return map;
}

const KNOWN_SONG_SECTION_WORDS =
  /^(verse|chorus|pre-chorus|prechorus|post-chorus|bridge|hook|intro|outro|refrain|interlude|solo|drop|breakdown|tag|ad-lib|adlib|end|fade out|spoken|rap|sung|beat switch)(\s+\d+|\s*[-–:]\s*.*)?$/i;

const GENERIC_NON_CUE_BRACKET =
  /^(audio transcript|note|source|citation|ref|link|timestamp|file|image|todo|tbd|redacted|example|sic|\d+(\s*:\s*\d+)?)$/i;

/**
 * Resolve any bracketed token to a paralinguistic cue if recognized (built-in, alias, or custom).
 */
export function resolveParalinguisticCue(
  rawBracketContent: string,
  customCues: CustomParalinguisticCue[] = []
): { tag: string; key: string; style: ParalinguisticAcousticStyle; isCustom: boolean } | null {
  const key = normalizeCueTagKey(rawBracketContent);
  if (!key || KNOWN_SONG_SECTION_WORDS.test(key) || GENERIC_NON_CUE_BRACKET.test(key)) return null;
  const lookup = buildCueLookup(customCues);
  const direct = lookup.get(key);
  if (direct) return { tag: direct.tag, key: normalizeCueTagKey(direct.tag), style: direct.style, isCustom: direct.isCustom };

  // Handle combined/descriptive variants like "soft chuckle", "nervous laugh", "deep sigh", "quiet gasp"
  const words = key.split(' ');
  if (words.length <= 3) {
    for (const word of words) {
      const hit = lookup.get(word);
      if (hit) return { tag: hit.tag, key: normalizeCueTagKey(hit.tag), style: hit.style, isCustom: hit.isCustom };
    }
    const lastTwo = words.slice(-2).join(' ');
    const hit2 = lookup.get(lastTwo);
    if (hit2) return { tag: hit2.tag, key: normalizeCueTagKey(hit2.tag), style: hit2.style, isCustom: hit2.isCustom };
  }
  return null;
}

/**
 * Remove ALL bracketed paralinguistic tags from text so no TTS engine can ever read tag words out loud.
 * Leaves normal prose clean and spacing natural.
 */
export function stripAllParalinguisticTags(
  text: string,
  customCues: CustomParalinguisticCue[] = []
): string {
  if (!text) return '';
  let out = String(text);
  // Also strip asterisk stage directions like *chuckles*, *sighs*, *laughs*
  out = out.replace(/\*([a-zA-Z][a-zA-Z\s-]{1,24})\*/g, (match, inner) => {
    return resolveParalinguisticCue(inner, customCues) ? ' ' : match;
  });
  out = out.replace(/\[([^\]\r\n]{1,42})\]/g, (match, inner) => {
    if (resolveParalinguisticCue(inner, customCues)) return ' ';
    const trimmed = String(inner).trim();
    // Strip unknown short lowercase cue-like tokens too (e.g. [chuckles softly], [gasp!], [light laugh])
    if (/^[a-z][a-z\s'!.,-]{1,28}$/i.test(trimmed) && !KNOWN_SONG_SECTION_WORDS.test(trimmed) && !trimmed.includes('http')) {
      return ' ';
    }
    return match;
  });
  // Normalize whitespace and orphan punctuation left behind by stripped tags
  out = out
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,.;:!?])\s*([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/^\s*[,;:\-–—]+\s*/, '')
    .trim();
  return out;
}

export function createParalinguisticRateState(): ParalinguisticRateState {
  return { accumulator: 0, eligibleCount: 0, emittedCount: 0 };
}

/**
 * Exact phase-accumulator (Bresenham) rate matcher:
 * - rate = 0   -> NEVER emits (strictly 0%)
 * - rate = 100 -> ALWAYS emits (strictly 100%)
 * - rate = 50  -> emits every other eligible slot (exact 50% over N slots)
 * - rate = 25  -> emits 1 in 4 eligible slots (exact 25%)
 */
export function shouldEmitCueAtRate(
  ratePercent: number,
  state: ParalinguisticRateState
): boolean {
  const rate = clampParalinguisticRate(ratePercent);
  state.eligibleCount += 1;
  if (rate <= 0) return false;
  if (rate >= 100) {
    state.emittedCount += 1;
    return true;
  }
  state.accumulator += rate;
  if (state.accumulator >= 100) {
    state.accumulator -= 100;
    state.emittedCount += 1;
    return true;
  }
  return false;
}

/**
 * Stateless slot check matching exact percentage rate (e.g. for batch evaluation/tests).
 */
export function shouldEmitCueForSlot(ratePercent: number, slotIndex: number): boolean {
  const rate = clampParalinguisticRate(ratePercent);
  if (rate <= 0) return false;
  if (rate >= 100) return true;
  const prev = Math.floor((slotIndex * rate) / 100);
  const curr = Math.floor(((slotIndex + 1) * rate) / 100);
  return curr > prev;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectContextualCueForClause(
  clause: string,
  customCues: CustomParalinguisticCue[] = [],
  lastCueTag?: string
): { tag: string; placement: 'before' | 'after' } | null {
  const lower = clause.toLowerCase().trim();
  if (!lower || lower.length < 3) return null;

  // 1. Custom cues checked first so user customizations naturally take priority when triggered
  const normalizedCustom = normalizeCustomParalinguisticCues(customCues);
  for (const c of normalizedCustom) {
    for (const trig of c.triggers) {
      if (!trig) continue;
      if (lower.includes(trig)) {
        return { tag: c.tag, placement: 'before' };
      }
    }
  }

  // 2. Built-in trigger matching across the full catalog
  const candidates: Array<{ tag: string; placement: 'before' | 'after'; score: number }> = [];
  for (const cue of BUILTIN_PARALINGUISTIC_CUES) {
    if (!cue.triggers.length) continue;
    for (const trig of cue.triggers) {
      const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(trig)}([^a-z0-9]|$)`, 'i');
      if (re.test(lower)) {
        const baseScore = trig.length >= 6 ? 2 : 1;
        const repeatPenalty = lastCueTag === cue.tag ? -1.2 : 0;
        candidates.push({
          tag: cue.tag,
          placement: cue.placement === 'after' ? 'after' : 'before',
          score: baseScore + repeatPenalty,
        });
        break;
      }
    }
  }

  // Punctuation / emotional shape heuristics for surprise or laughter when no exact keyword matched
  if (!candidates.length) {
    if (/^(oh|wait|what|whoa|wow|no way|stop|hold on)\b/i.test(lower) && /!|\?/.test(lower)) {
      candidates.push({ tag: '[gasp]', placement: 'before', score: 1.1 });
    } else if (/\bha(ha)+\b/i.test(lower)) {
      candidates.push({ tag: '[laugh]', placement: 'after', score: 1.5 });
    } else if (/\bheh?\b|\blmao\b|\blol\b/i.test(lower)) {
      candidates.push({ tag: '[chuckle]', placement: 'after', score: 1.3 });
    } else if (/\.\.\./.test(clause) && lower.length > 18) {
      candidates.push({ tag: '[hmm]', placement: 'before', score: 0.7 });
    } else if (lower.endsWith('!') && lower.length > 14 && /great|love|yes|awesome|nice|cool|fun|sweet/.test(lower)) {
      candidates.push({ tag: '[cheer]', placement: 'after', score: 0.75 });
    } else if (lower.includes('?') && lower.length > 16) {
      candidates.push({ tag: '[hmm]', placement: 'before', score: 0.55 });
    }
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  return { tag: candidates[0].tag, placement: candidates[0].placement };
}

/**
 * Fallback natural cue pool used at higher rates when a clause has no explicit trigger keyword.
 */
const NEUTRAL_ROTATION_CUES: Array<{ tag: string; placement: 'before' | 'after' }> = [
  { tag: '[inhale]', placement: 'before' },
  { tag: '[hmm]', placement: 'before' },
  { tag: '[chuckle]', placement: 'after' },
  { tag: '[exhale]', placement: 'after' },
  { tag: '[sigh]', placement: 'before' },
  { tag: '[mhm]', placement: 'before' },
  { tag: '[pause]', placement: 'after' },
  { tag: '[clear throat]', placement: 'before' },
];

/**
 * Parse text into alternating speech text and cue segments.
 * Never returns literal `[laugh]`, `[chuckle]`, etc. inside `kind: 'text'` segments.
 */
export function parseTextWithParalinguisticCues(
  text: string,
  customCues: CustomParalinguisticCue[] = []
): CueSegment[] {
  if (!text) return [];
  const raw = String(text);
  const tokenRe = /(\[[^\]\r\n]{1,42}\]|\*[a-zA-Z][a-zA-Z\s-]{1,24}\*)/g;
  const segments: CueSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      const piece = stripAllParalinguisticTags(raw.slice(lastIndex, match.index), customCues);
      if (piece) segments.push({ kind: 'text', text: piece });
    }
    const token = match[0];
    const inner = token.slice(1, -1);
    const resolved = resolveParalinguisticCue(inner, customCues);
    if (resolved) {
      segments.push({
        kind: 'cue',
        rawTag: resolved.tag,
        key: resolved.key,
        style: resolved.style,
        isCustom: resolved.isCustom,
      });
    } else if (token.startsWith('[')) {
      // Unknown song section or metadata bracket: keep only real song headers, strip cue-like unknown tags
      const cleaned = stripAllParalinguisticTags(token, customCues);
      if (cleaned) segments.push({ kind: 'text', text: cleaned });
    } else {
      segments.push({ kind: 'text', text: token.replace(/\*/g, '').trim() });
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < raw.length) {
    const tail = stripAllParalinguisticTags(raw.slice(lastIndex), customCues);
    if (tail) segments.push({ kind: 'text', text: tail });
  }

  // Merge adjacent text segments and drop consecutive duplicate cue tags
  const merged: CueSegment[] = [];
  for (const seg of segments) {
    if (seg.kind === 'text') {
      const prev = merged[merged.length - 1];
      if (prev && prev.kind === 'text') {
        prev.text = `${prev.text} ${seg.text}`.replace(/\s{2,}/g, ' ').trim();
      } else {
        merged.push({ kind: 'text', text: seg.text });
      }
    } else {
      const prev = merged[merged.length - 1];
      if (prev && prev.kind === 'cue' && prev.key === seg.key) continue;
      merged.push(seg);
    }
  }
  return merged;
}

/**
 * Prepare text for speech synthesis with exact 0%–100% paralinguistic rate gating:
 * - At 0%: strictly strips ALL cues (0 emitted, 0 spoken, 0 synthesized).
 * - Preserves LLM-emitted cues up to the configured rate.
 * - Naturally fills eligible conversational moments when the LLM omitted cues,
 *   including user-defined custom cues!
 */
export function applyParalinguisticRateToText(
  text: string,
  ratePercent: number,
  customCues: CustomParalinguisticCue[] = [],
  rateState?: ParalinguisticRateState
): string {
  const rate = clampParalinguisticRate(ratePercent);
  if (!text) return '';
  if (rate <= 0) {
    return stripAllParalinguisticTags(text, customCues);
  }

  const state = rateState || createParalinguisticRateState();
  const parsed = parseTextWithParalinguisticCues(text, customCues);
  const hasExplicitCues = parsed.some((s) => s.kind === 'cue');

  if (hasExplicitCues) {
    // Gate explicit cues accurately against the configured rate
    const out: string[] = [];
    for (const seg of parsed) {
      if (seg.kind === 'text') {
        out.push(seg.text);
      } else if (shouldEmitCueAtRate(rate, state)) {
        out.push(seg.rawTag);
      }
    }
    return out.join(' ').replace(/\s+([,.;:!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  }

  // No explicit tags emitted by the LLM yet — apply contextual cues naturally matching `rate`
  const cleanText = stripAllParalinguisticTags(text, customCues);
  if (!cleanText) return '';

  // Split into sentence/clause units while preserving punctuation
  const clauses = cleanText
    .split(/(?<=[.!?])\s+/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (!clauses.length) return cleanText;

  let lastCueTag = '';
  const outClauses: string[] = [];

  for (let i = 0; i < clauses.length; i++) {
    const clause = clauses[i];
    const detected = detectContextualCueForClause(clause, customCues, lastCueTag);

    if (!shouldEmitCueAtRate(rate, state)) {
      outClauses.push(clause);
      continue;
    }

    const chosen =
      detected ||
      (() => {
        const pool = [
          ...normalizeCustomParalinguisticCues(customCues).map((c) => ({
            tag: c.tag,
            placement: 'before' as const,
          })),
          ...NEUTRAL_ROTATION_CUES,
        ];
        const idx = (state.emittedCount - 1) % pool.length;
        return pool[idx];
      })();

    lastCueTag = chosen.tag;
    if (chosen.placement === 'after') {
      outClauses.push(`${clause} ${chosen.tag}`);
    } else {
      outClauses.push(`${chosen.tag} ${clause}`);
    }
  }

  return outClauses.join(' ').replace(/\s{2,}/g, ' ').trim();
}

/**
 * Build system prompt guidance for ANY AI model (current or future) so it naturally weaves
 * built-in and custom paralinguistic cues matching the exact 0%–100% rate.
 */
export function buildParalinguisticPromptInstruction(
  ratePercent: number,
  customCues: CustomParalinguisticCue[] = []
): string {
  const rate = clampParalinguisticRate(ratePercent);
  if (rate <= 0) {
    return 'Paralinguistic expressive cues are OFF (0%). Do NOT include bracketed vocal cues like [laugh], [chuckle], [sigh], [gasp], [hmm], [clear throat], or [cough] anywhere in your reply.';
  }

  const builtInTags = BUILTIN_PARALINGUISTIC_CUES.map((c) => c.tag).join(', ');
  const custom = normalizeCustomParalinguisticCues(customCues);
  const customBlock = custom.length
    ? `\nCustom user paralinguistic cues (use naturally when they fit): ${custom
        .map((c) => {
          const trig = c.triggers.length ? ` (triggers: ${c.triggers.join(', ')})` : '';
          const desc = c.description ? ` — ${c.description}` : '';
          return `${c.tag}${trig}${desc}`;
        })
        .join('; ')}.`
    : '';

  return [
    `Natural vocal expressiveness is enabled at ${rate}% frequency.`,
    `Do NOT explain or mention tags. Instead, naturally weave short inline bracketed vocal cues right where a real human would perform them, targeting roughly ${rate}% of sentences/conversational moments (0% = none, 50% = about half, 100% = nearly every line).`,
    `Examples: use [laugh] or [chuckle] when something is funny or playful; [sigh] or [heavy sigh] when thinking through something tough or problematic; [gasp] or [sharp gasp] when something is surprising, shocking, or troubling (e.g., "[gasp] Oh my, that's unexpected" or "[gasp] Wow"); [hmm] when pondering; [clear throat] when refocusing; [phew] on relief; [cheer] on excitement; [hum] on melodies.`,
    `Available built-in cues: ${builtInTags}.`,
    customBlock.trim(),
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Infer a natural base pitch (Hz) from any voice identifier so synthesized cues blend seamlessly
 * with female, male, or custom voices.
 */
export function inferBasePitchHzForVoice(voiceId?: string): number {
  const id = String(voiceId || '').toLowerCase();
  if (/^(am_|bm_|em_|hm_|im_|jm_|pm_|zm_)/.test(id) || /\b(male|man|adam|michael|george|lewis|fenrir|puck|onyx|eric|liam|echo)\b/.test(id)) {
    return 128;
  }
  if (/^(af_|bf_|ef_|hf_|if_|jf_|pf_|zf_)/.test(id) || /\b(female|woman|heart|bella|nicole|sarah|sky|emma|isabella|nova|alloy|aria|kore)\b/.test(id)) {
    return 212;
  }
  return 178;
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0 || 0x9e3779b9;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function biquadBandpass(
  input: Float32Array,
  sampleRate: number,
  centerHz: number,
  q: number
): Float32Array {
  const out = new Float32Array(input.length);
  const clampedFreq = Math.max(40, Math.min(sampleRate * 0.45, centerHz));
  const w0 = (2 * Math.PI * clampedFreq) / sampleRate;
  const alpha = Math.sin(w0) / (2 * Math.max(0.25, q));
  const b0 = alpha;
  const b1 = 0;
  const b2 = -alpha;
  const a0 = 1 + alpha;
  const a1 = -2 * Math.cos(w0);
  const a2 = 1 - alpha;
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x0 = input[i];
    const y0 = (b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

function glottalPulse(phase: number): number {
  // Warm Rosenberg-like asymmetric glottal wave for organic vocal character
  const p = phase - Math.floor(phase);
  if (p < 0.4) return 0.5 * (1 - Math.cos((Math.PI * p) / 0.4));
  if (p < 0.68) return Math.cos((Math.PI * (p - 0.4)) / 0.56);
  return 0;
}

function addVoicedFormantSegment(
  out: Float32Array,
  sampleRate: number,
  startSec: number,
  durSec: number,
  f0Start: number,
  f0End: number,
  f1: number,
  f2: number,
  gain: number,
  breathiness: number,
  rng: () => number,
  attackFrac = 0.14,
  releaseFrac = 0.35
): void {
  const startIdx = Math.max(0, Math.floor(startSec * sampleRate));
  const len = Math.max(1, Math.floor(durSec * sampleRate));
  if (startIdx >= out.length) return;
  const actualLen = Math.min(len, out.length - startIdx);
  const exc = new Float32Array(actualLen);
  let phase = 0;
  for (let i = 0; i < actualLen; i++) {
    const t = i / actualLen;
    const vibrato = 1 + 0.012 * Math.sin(2 * Math.PI * 5.2 * (i / sampleRate));
    const f0 = (f0Start + (f0End - f0Start) * t) * vibrato;
    phase += f0 / sampleRate;
    const g = glottalPulse(phase) - 0.35;
    const n = (rng() * 2 - 1) * breathiness;
    exc[i] = g * (1 - breathiness * 0.45) + n;
  }
  const b1 = biquadBandpass(exc, sampleRate, f1, 4.5);
  const b2 = biquadBandpass(exc, sampleRate, f2, 6.0);
  const attackLen = Math.max(1, Math.floor(actualLen * attackFrac));
  const releaseLen = Math.max(1, Math.floor(actualLen * releaseFrac));
  for (let i = 0; i < actualLen; i++) {
    let env = 1;
    if (i < attackLen) env = 0.5 * (1 - Math.cos((Math.PI * i) / attackLen));
    else if (i > actualLen - releaseLen) {
      const r = (actualLen - i) / releaseLen;
      env = 0.5 * (1 - Math.cos(Math.PI * Math.max(0, r)));
    }
    out[startIdx + i] += (b1[i] * 0.72 + b2[i] * 0.38) * env * gain;
  }
}

function addFilteredNoiseBurst(
  out: Float32Array,
  sampleRate: number,
  startSec: number,
  durSec: number,
  centerHz: number,
  q: number,
  gain: number,
  rng: () => number,
  attackFrac = 0.12,
  releaseFrac = 0.55
): void {
  const startIdx = Math.max(0, Math.floor(startSec * sampleRate));
  const len = Math.max(1, Math.floor(durSec * sampleRate));
  if (startIdx >= out.length) return;
  const actualLen = Math.min(len, out.length - startIdx);
  const raw = new Float32Array(actualLen);
  for (let i = 0; i < actualLen; i++) raw[i] = rng() * 2 - 1;
  const filtered = biquadBandpass(raw, sampleRate, centerHz, q);
  const attackLen = Math.max(1, Math.floor(actualLen * attackFrac));
  const releaseLen = Math.max(1, Math.floor(actualLen * releaseFrac));
  for (let i = 0; i < actualLen; i++) {
    let env = 1;
    if (i < attackLen) env = Math.sin((0.5 * Math.PI * i) / attackLen);
    else if (i > actualLen - releaseLen) {
      const r = Math.max(0, (actualLen - i) / releaseLen);
      env = r * r;
    }
    out[startIdx + i] += filtered[i] * env * gain;
  }
}

function softLimitAndNormalize(pcm: Float32Array, targetPeak: number): Float32Array {
  let maxAbs = 0;
  for (let i = 0; i < pcm.length; i++) {
    const a = Math.abs(pcm[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs < 1e-5) return pcm;
  const drive = 1.35;
  const norm = Math.tanh(drive);
  for (let i = 0; i < pcm.length; i++) {
    const x = pcm[i] / maxAbs;
    pcm[i] = (Math.tanh(x * drive) / norm) * targetPeak;
  }
  // Gentle 12ms fade in/out to avoid any splice click
  const fade = Math.min(Math.floor(pcm.length / 4), 280);
  for (let i = 0; i < fade; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / fade));
    pcm[i] *= w;
    pcm[pcm.length - 1 - i] *= w;
  }
  return pcm;
}

/**
 * Synthesize realistic non-verbal vocalization PCM (Float32 mono) for any paralinguistic cue.
 * Never speaks the word name — performs the actual laugh, chuckle, sigh, gasp, throat clear, cough, etc.
 */
export function synthesizeParalinguisticCuePcm(
  styleOrTag: ParalinguisticAcousticStyle | string,
  sampleRate = 24000,
  voiceId?: string,
  volume = 1.0,
  customCues: CustomParalinguisticCue[] = [],
  seed = 1337
): Float32Array {
  const sr = Math.max(8000, Math.round(sampleRate || 24000));
  const resolved = resolveParalinguisticCue(styleOrTag, customCues);
  const style: ParalinguisticAcousticStyle =
    resolved?.style ||
    (PARALINGUISTIC_ACOUSTIC_STYLE_OPTIONS.some((o) => o.value === styleOrTag)
      ? (styleOrTag as ParalinguisticAcousticStyle)
      : 'chuckle');

  const f0 = inferBasePitchHzForVoice(voiceId);
  const vol = Math.max(0.15, Math.min(1.0, Number(volume) || 1.0));
  const rng = makeRng(seed ^ style.length * 7919);

  if (style === 'pause') return new Float32Array(Math.floor(sr * 0.36));
  if (style === 'long_pause') return new Float32Array(Math.floor(sr * 0.78));

  let durSec = 0.42;
  switch (style) {
    case 'laugh': durSec = 0.64; break;
    case 'chuckle': durSec = 0.44; break;
    case 'giggle': durSec = 0.48; break;
    case 'snicker': durSec = 0.36; break;
    case 'sigh': durSec = 0.58; break;
    case 'exhale': durSec = 0.44; break;
    case 'inhale': durSec = 0.28; break;
    case 'gasp': durSec = 0.36; break;
    case 'hmm': durSec = 0.44; break;
    case 'affirm': durSec = 0.34; break;
    case 'clear_throat': durSec = 0.39; break;
    case 'cough': durSec = 0.36; break;
    case 'sniff': durSec = 0.25; break;
    case 'snort': durSec = 0.25; break;
    case 'yawn': durSec = 0.76; break;
    case 'groan': durSec = 0.54; break;
    case 'scoff': durSec = 0.29; break;
    case 'whisper_breath': durSec = 0.3; break;
    case 'shush': durSec = 0.38; break;
    case 'smack': durSec = 0.12; break;
    case 'tsks': durSec = 0.22; break;
    case 'hum': durSec = 0.56; break;
    case 'pant': durSec = 0.44; break;
    case 'sob': durSec = 0.52; break;
    case 'whoa': durSec = 0.4; break;
    case 'cheer': durSec = 0.5; break;
    case 'phew': durSec = 0.44; break;
  }

  const out = new Float32Array(Math.floor(sr * durSec));

  switch (style) {
    case 'laugh': {
      // Multi-burst warm rhythmic "ha-ha-ha-ha" with breathy attack
      const bursts = [
        { t: 0.02, d: 0.12, p1: f0 * 1.38, p2: f0 * 1.12, g: 0.95 },
        { t: 0.16, d: 0.11, p1: f0 * 1.32, p2: f0 * 1.06, g: 0.85 },
        { t: 0.29, d: 0.11, p1: f0 * 1.24, p2: f0 * 0.98, g: 0.74 },
        { t: 0.42, d: 0.14, p1: f0 * 1.16, p2: f0 * 0.9, g: 0.52 },
      ];
      for (const b of bursts) {
        addFilteredNoiseBurst(out, sr, b.t, 0.045, 1350, 1.8, 0.42 * b.g, rng, 0.12, 0.7);
        addVoicedFormantSegment(out, sr, b.t + 0.015, b.d, b.p1, b.p2, 680, 1280, 0.85 * b.g, 0.35, rng, 0.15, 0.48);
      }
      break;
    }
    case 'chuckle': {
      // Gentle lower-volume 3-pulse chuckle
      const bursts = [
        { t: 0.02, d: 0.1, p1: f0 * 1.16, p2: f0 * 0.96, g: 0.65 },
        { t: 0.14, d: 0.1, p1: f0 * 1.12, p2: f0 * 0.92, g: 0.58 },
        { t: 0.26, d: 0.11, p1: f0 * 1.05, p2: f0 * 0.88, g: 0.42 },
      ];
      for (const b of bursts) {
        addFilteredNoiseBurst(out, sr, b.t, 0.05, 1050, 2.0, 0.38 * b.g, rng, 0.15, 0.65);
        addVoicedFormantSegment(out, sr, b.t + 0.01, b.d, b.p1, b.p2, 460, 1180, 0.56 * b.g, 0.42, rng, 0.2, 0.5);
      }
      break;
    }
    case 'giggle': {
      const bursts = [0.02, 0.115, 0.21, 0.31];
      bursts.forEach((t, i) => {
        const g = 0.78 - i * 0.13;
        addFilteredNoiseBurst(out, sr, t, 0.035, 1900, 2.2, 0.32 * g, rng, 0.1, 0.6);
        addVoicedFormantSegment(out, sr, t + 0.008, 0.085, f0 * 1.56 - i * 6, f0 * 1.38 - i * 5, 420, 2150, 0.68 * g, 0.3, rng, 0.16, 0.45);
      });
      break;
    }
    case 'snicker': {
      addFilteredNoiseBurst(out, sr, 0.02, 0.09, 2200, 2.6, 0.48, rng, 0.1, 0.6);
      addFilteredNoiseBurst(out, sr, 0.12, 0.08, 1950, 2.5, 0.42, rng, 0.1, 0.6);
      addVoicedFormantSegment(out, sr, 0.04, 0.14, f0 * 1.18, f0 * 1.0, 360, 1500, 0.36, 0.55, rng);
      break;
    }
    case 'sigh': {
      // Soft descending breathy exhale with subtle glottal undertone
      addFilteredNoiseBurst(out, sr, 0.01, 0.52, 920, 1.35, 0.58, rng, 0.14, 0.62);
      addFilteredNoiseBurst(out, sr, 0.04, 0.44, 1750, 2.0, 0.28, rng, 0.12, 0.68);
      addVoicedFormantSegment(out, sr, 0.02, 0.44, f0 * 1.14, f0 * 0.72, 540, 1340, 0.48, 0.62, rng, 0.15, 0.58);
      break;
    }
    case 'exhale': {
      addFilteredNoiseBurst(out, sr, 0.01, 0.4, 1100, 1.5, 0.55, rng, 0.16, 0.66);
      addFilteredNoiseBurst(out, sr, 0.03, 0.34, 2100, 2.4, 0.24, rng, 0.15, 0.7);
      break;
    }
    case 'inhale': {
      // Rising airy intake breath
      addFilteredNoiseBurst(out, sr, 0.01, 0.24, 1850, 1.6, 0.52, rng, 0.55, 0.18);
      addFilteredNoiseBurst(out, sr, 0.04, 0.19, 2900, 2.1, 0.22, rng, 0.5, 0.2);
      break;
    }
    case 'gasp': {
      // Quick startled rising inhale + soft glottal catch
      addFilteredNoiseBurst(out, sr, 0.01, 0.22, 1650, 1.45, 0.68, rng, 0.22, 0.28);
      addFilteredNoiseBurst(out, sr, 0.02, 0.19, 2700, 2.2, 0.38, rng, 0.18, 0.3);
      addVoicedFormantSegment(out, sr, 0.025, 0.19, f0 * 1.15, f0 * 1.62, 620, 1480, 0.56, 0.58, rng, 0.18, 0.35);
      break;
    }
    case 'hmm': {
      // Warm thoughtful closed-mouth nasal hum with slight upward inflection
      addVoicedFormantSegment(out, sr, 0.02, 0.39, f0 * 0.96, f0 * 1.18, 290, 960, 0.78, 0.12, rng, 0.18, 0.38);
      break;
    }
    case 'affirm': {
      // Natural two-beat "uh-huh" / "mhm"
      addVoicedFormantSegment(out, sr, 0.02, 0.12, f0 * 0.94, f0 * 0.98, 420, 1120, 0.58, 0.18, rng, 0.2, 0.35);
      addVoicedFormantSegment(out, sr, 0.15, 0.16, f0 * 1.0, f0 * 1.24, 310, 980, 0.72, 0.16, rng, 0.18, 0.4);
      break;
    }
    case 'clear_throat': {
      // Authentic double soft percussive throat clear ("a-hem")
      addFilteredNoiseBurst(out, sr, 0.015, 0.085, 860, 1.9, 0.72, rng, 0.08, 0.55);
      addVoicedFormantSegment(out, sr, 0.015, 0.09, f0 * 0.82, f0 * 0.78, 490, 1280, 0.62, 0.55, rng, 0.08, 0.48);
      addFilteredNoiseBurst(out, sr, 0.155, 0.145, 980, 1.75, 0.66, rng, 0.08, 0.6);
      addVoicedFormantSegment(out, sr, 0.155, 0.135, f0 * 0.9, f0 * 0.8, 520, 1340, 0.54, 0.58, rng, 0.08, 0.52);
      break;
    }
    case 'cough': {
      // Crisp glottal plosive + filtered airy expulsion
      addFilteredNoiseBurst(out, sr, 0.015, 0.09, 780, 1.35, 0.92, rng, 0.04, 0.68);
      addVoicedFormantSegment(out, sr, 0.015, 0.075, f0 * 0.95, f0 * 0.72, 540, 1320, 0.65, 0.65, rng, 0.06, 0.65);
      addFilteredNoiseBurst(out, sr, 0.145, 0.11, 920, 1.5, 0.68, rng, 0.05, 0.72);
      break;
    }
    case 'sniff': {
      addFilteredNoiseBurst(out, sr, 0.02, 0.16, 2600, 1.9, 0.58, rng, 0.35, 0.3);
      addFilteredNoiseBurst(out, sr, 0.03, 0.14, 4100, 2.8, 0.25, rng, 0.35, 0.3);
      break;
    }
    case 'snort': {
      addFilteredNoiseBurst(out, sr, 0.015, 0.14, 1550, 1.8, 0.72, rng, 0.08, 0.55);
      addVoicedFormantSegment(out, sr, 0.02, 0.12, f0 * 0.88, f0 * 0.74, 340, 920, 0.45, 0.65, rng);
      break;
    }
    case 'yawn': {
      addFilteredNoiseBurst(out, sr, 0.02, 0.68, 760, 1.7, 0.34, rng, 0.28, 0.45);
      addVoicedFormantSegment(out, sr, 0.04, 0.66, f0 * 1.18, f0 * 0.66, 620, 1180, 0.68, 0.45, rng, 0.28, 0.48);
      break;
    }
    case 'groan': {
      addVoicedFormantSegment(out, sr, 0.02, 0.48, f0 * 0.88, f0 * 0.68, 490, 1120, 0.82, 0.28, rng, 0.16, 0.46);
      break;
    }
    case 'scoff': {
      addFilteredNoiseBurst(out, sr, 0.015, 0.15, 1950, 1.9, 0.65, rng, 0.06, 0.68);
      addVoicedFormantSegment(out, sr, 0.02, 0.11, f0 * 1.05, f0 * 0.75, 520, 1380, 0.36, 0.65, rng, 0.06, 0.65);
      break;
    }
    case 'whisper_breath': {
      addFilteredNoiseBurst(out, sr, 0.02, 0.25, 1650, 1.7, 0.42, rng, 0.22, 0.55);
      break;
    }
    case 'shush': {
      addFilteredNoiseBurst(out, sr, 0.015, 0.33, 2900, 2.2, 0.58, rng, 0.12, 0.55);
      addFilteredNoiseBurst(out, sr, 0.02, 0.31, 4600, 3.0, 0.28, rng, 0.14, 0.58);
      break;
    }
    case 'smack': {
      addFilteredNoiseBurst(out, sr, 0.025, 0.045, 2400, 3.2, 0.65, rng, 0.05, 0.82);
      break;
    }
    case 'tsks': {
      addFilteredNoiseBurst(out, sr, 0.015, 0.04, 3400, 3.2, 0.62, rng, 0.04, 0.82);
      addFilteredNoiseBurst(out, sr, 0.105, 0.04, 3250, 3.2, 0.56, rng, 0.04, 0.82);
      break;
    }
    case 'hum': {
      addVoicedFormantSegment(out, sr, 0.02, 0.25, f0 * 1.0, f0 * 1.12, 280, 940, 0.7, 0.08, rng, 0.18, 0.32);
      addVoicedFormantSegment(out, sr, 0.26, 0.27, f0 * 1.12, f0 * 1.0, 280, 960, 0.66, 0.1, rng, 0.15, 0.42);
      break;
    }
    case 'pant': {
      addFilteredNoiseBurst(out, sr, 0.015, 0.14, 1500, 1.5, 0.55, rng, 0.18, 0.55);
      addFilteredNoiseBurst(out, sr, 0.21, 0.17, 1450, 1.5, 0.5, rng, 0.18, 0.55);
      break;
    }
    case 'sob': {
      addFilteredNoiseBurst(out, sr, 0.02, 0.12, 2100, 2.0, 0.45, rng, 0.28, 0.35);
      addVoicedFormantSegment(out, sr, 0.14, 0.28, f0 * 1.18, f0 * 0.85, 580, 1420, 0.62, 0.42, rng, 0.15, 0.52);
      break;
    }
    case 'whoa': {
      addVoicedFormantSegment(out, sr, 0.02, 0.35, f0 * 0.98, f0 * 1.46, 510, 980, 0.76, 0.2, rng, 0.16, 0.38);
      break;
    }
    case 'cheer': {
      addVoicedFormantSegment(out, sr, 0.02, 0.18, f0 * 1.12, f0 * 1.44, 650, 1480, 0.74, 0.22, rng, 0.12, 0.35);
      addVoicedFormantSegment(out, sr, 0.19, 0.24, f0 * 1.38, f0 * 1.62, 690, 1620, 0.72, 0.24, rng, 0.12, 0.48);
      break;
    }
    case 'phew': {
      addFilteredNoiseBurst(out, sr, 0.015, 0.38, 1250, 1.7, 0.62, rng, 0.08, 0.68);
      addVoicedFormantSegment(out, sr, 0.03, 0.28, f0 * 1.24, f0 * 0.82, 410, 1020, 0.36, 0.68, rng, 0.12, 0.6);
      break;
    }
  }

  return softLimitAndNormalize(out, 0.36 * vol);
}

/**
 * Seamlessly concatenate multiple mono Float32 PCM chunks with optional subtle breath gap padding.
 */
export function spliceAudioSegmentsPcm(
  chunks: Float32Array[],
  sampleRate = 24000,
  gapMs = 38
): Float32Array {
  const nonEmpty = chunks.filter((c) => c && c.length > 0);
  if (!nonEmpty.length) return new Float32Array(0);
  if (nonEmpty.length === 1) return nonEmpty[0];
  const gapSamples = Math.max(0, Math.floor((Math.max(0, gapMs) / 1000) * sampleRate));
  const totalLen =
    nonEmpty.reduce((sum, c) => sum + c.length, 0) + gapSamples * (nonEmpty.length - 1);
  const out = new Float32Array(totalLen);
  let offset = 0;
  for (let i = 0; i < nonEmpty.length; i++) {
    const chunk = nonEmpty[i];
    out.set(chunk, offset);
    offset += chunk.length;
    if (i < nonEmpty.length - 1) offset += gapSamples;
  }
  return out;
}

/**
 * Encode mono Float32 PCM to standard 16-bit PCM WAV bytes.
 */
export function encodeMonoFloat32ToWavBytes(pcm: Float32Array, sampleRate = 24000): Uint8Array {
  const sr = Math.max(8000, Math.round(sampleRate || 24000));
  const numSamples = pcm.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let pos = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    pos += 2;
  }
  return new Uint8Array(buffer);
}

/**
 * Decode a 16-bit/24-bit/32-bit PCM WAV byte buffer into mono Float32 samples + sampleRate.
 */
export function decodeWavBytesToMonoFloat32(
  bytes: Uint8Array
): { pcm: Float32Array; sampleRate: number } | null {
  if (!bytes || bytes.byteLength < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readTag = (off: number) =>
    String.fromCharCode(
      view.getUint8(off),
      view.getUint8(off + 1),
      view.getUint8(off + 2),
      view.getUint8(off + 3)
    );
  if (readTag(0) !== 'RIFF' || readTag(8) !== 'WAVE') return null;

  let offset = 12;
  let audioFormat = 1;
  let channels = 1;
  let sampleRate = 24000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readTag(offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const payload = offset + 8;
    if (chunkId === 'fmt ' && chunkSize >= 16) {
      audioFormat = view.getUint16(payload, true);
      channels = Math.max(1, view.getUint16(payload + 2, true));
      sampleRate = view.getUint32(payload + 4, true);
      bitsPerSample = view.getUint16(payload + 14, true);
    } else if (chunkId === 'data') {
      dataOffset = payload;
      dataSize = Math.min(chunkSize, bytes.byteLength - payload);
      break;
    }
    offset = payload + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataSize <= 0) return null;
  const bytesPerSample = Math.max(1, bitsPerSample / 8);
  const frameCount = Math.floor(dataSize / (channels * bytesPerSample));
  if (frameCount <= 0) return null;
  const pcm = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    let acc = 0;
    for (let ch = 0; ch < channels; ch++) {
      const p = dataOffset + (i * channels + ch) * bytesPerSample;
      let val = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        val = view.getFloat32(p, true);
      } else if (bitsPerSample === 16) {
        val = view.getInt16(p, true) / 32768;
      } else if (bitsPerSample === 8) {
        val = (view.getUint8(p) - 128) / 128;
      }
      acc += val;
    }
    pcm[i] = Math.max(-1, Math.min(1, acc / channels));
  }
  return { pcm, sampleRate };
}
