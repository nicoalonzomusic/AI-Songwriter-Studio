/**
 * Shared cross-engine Paralinguistic Cue engine.
 *
 * Works across Browser (React + Kokoro WASM FP32/Q8), Node (server.ts + Kokoro Node),
 * Chatterbox-Turbo (350M) (custom cloned voices), and future TTS/AI engines without leaking bracketed
 * tag names into spoken text or introducing synthetic static distortion.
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
  | 'phew'
  | 'tone_directive';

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
  category?: 'vocal' | 'emotion' | 'character';
}

export interface CustomParalinguisticCue {
  id: string;
  tag: string;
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
  { value: 'tone_directive', label: 'AI Tone / Character / Vibe' },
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
  { value: 'whisper_breath', label: 'Soft breath / Intimate whisper' },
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'emotion',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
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
    category: 'vocal',
  },
  // Rich Creative Emotional, Relational, Humor & Character Cues
  {
    id: 'intimate',
    tag: '[intimate]',
    label: 'Intimate',
    style: 'tone_directive',
    triggers: ['close to you', 'late night', 'just us', 'intimate'],
    placement: 'before',
    defaultDurationMs: 180,
    aliases: ['close', 'velvet'],
    description: 'Low, warm, close-mic intimate tone',
    category: 'emotion',
  },
  {
    id: 'flirty',
    tag: '[flirty]',
    label: 'Flirty',
    style: 'tone_directive',
    triggers: ['flirt', 'wink', 'charming', 'handsome', 'gorgeous', 'miss me'],
    placement: 'before',
    defaultDurationMs: 180,
    aliases: ['flirting', 'flirtatious'],
    description: 'Charming, playful, magnetic flirting delivery',
    category: 'emotion',
  },
  {
    id: 'tease',
    tag: '[tease]',
    label: 'Tease',
    style: 'tone_directive',
    triggers: ['teasing', 'oh really', 'betcha', 'admit it'],
    placement: 'before',
    defaultDurationMs: 180,
    aliases: ['teasing', 'playful tease'],
    description: 'Cheeky, knowing tease',
    category: 'emotion',
  },
  {
    id: 'breathy',
    tag: '[breathy]',
    label: 'Breathy',
    style: 'whisper_breath',
    triggers: ['breathless', 'shiver', 'closer', 'touch'],
    placement: 'before',
    defaultDurationMs: 220,
    aliases: ['soft breathy', 'airy'],
    description: 'Soft airy breathy delivery',
    category: 'emotion',
  },
  {
    id: 'naughty',
    tag: '[naughty]',
    label: 'Naughty',
    style: 'tone_directive',
    triggers: ['naughty', 'trouble', 'bad idea', 'after dark', 'mischief'],
    placement: 'before',
    defaultDurationMs: 180,
    aliases: ['wicked', 'bold'],
    description: 'Mischievous, provocative, unfiltered edge',
    category: 'emotion',
  },
  {
    id: 'sweet',
    tag: '[sweet]',
    label: 'Sweet / Nice',
    style: 'tone_directive',
    triggers: ['kind of you', 'precious', 'angel', 'sweetheart', 'glad you asked'],
    placement: 'before',
    defaultDurationMs: 160,
    aliases: ['nice', 'kind', 'affectionate'],
    description: 'Warm, caring, tender affection',
    category: 'emotion',
  },
  {
    id: 'gentle',
    tag: '[gentle]',
    label: 'Gentle',
    style: 'tone_directive',
    triggers: ['take your time', 'easy now', 'don’t worry', 'dont worry', 'breathe'],
    placement: 'before',
    defaultDurationMs: 180,
    aliases: ['soothing', 'calm', 'tender'],
    description: 'Soft, patient, reassuring cadence',
    category: 'emotion',
  },
  {
    id: 'happy',
    tag: '[happy]',
    label: 'Happy',
    style: 'tone_directive',
    triggers: ['so happy', 'thrilled', 'bright', 'sunshine', 'loving this'],
    placement: 'before',
    defaultDurationMs: 150,
    aliases: ['joyful', 'upbeat', 'cheerful'],
    description: 'Smiling, radiant, upbeat energy',
    category: 'emotion',
  },
  {
    id: 'optimistic',
    tag: '[optimistic]',
    label: 'Optimistic',
    style: 'tone_directive',
    triggers: ['we got this', 'bright side', 'make it happen', 'promising'],
    placement: 'before',
    defaultDurationMs: 150,
    aliases: ['hopeful', 'encouraging'],
    description: 'Confident, forward-looking enthusiasm',
    category: 'emotion',
  },
  {
    id: 'playful',
    tag: '[playful]',
    label: 'Playful',
    style: 'tone_directive',
    triggers: ['let’s mess around', 'plot twist', 'watch this', 'fun'],
    placement: 'before',
    defaultDurationMs: 160,
    aliases: ['spirited', 'lively'],
    description: 'Animated, bouncy, high-spirited inflection',
    category: 'emotion',
  },
  {
    id: 'silly',
    tag: '[silly]',
    label: 'Silly',
    style: 'tone_directive',
    triggers: ['ridiculous', 'goofy', 'weird', 'bananas', 'absurd'],
    placement: 'before',
    defaultDurationMs: 160,
    aliases: ['goofy', 'zany'],
    description: 'Lighthearted whimsical silliness',
    category: 'emotion',
  },
  {
    id: 'roasting',
    tag: '[roasting]',
    label: 'Roasting',
    style: 'tone_directive',
    triggers: ['roast', 'clown', 'trash talk', 'be real', 'exposed'],
    placement: 'before',
    defaultDurationMs: 160,
    aliases: ['roast', 'savage', 'burn'],
    description: 'Sharp, hilarious, zero-mercy comic roast',
    category: 'emotion',
  },
  {
    id: 'sarcastic',
    tag: '[sarcastic]',
    label: 'Sarcastic',
    style: 'tone_directive',
    triggers: ['sure thing', 'totally believable', 'oh great', 'genius move'],
    placement: 'before',
    defaultDurationMs: 160,
    aliases: ['deadpan', 'dry wit'],
    description: 'Dry, deadpan, razor-sharp sarcasm',
    category: 'emotion',
  },
  {
    id: 'angry',
    tag: '[angry]',
    label: 'Angry',
    style: 'tone_directive',
    triggers: ['furious', 'pissed', 'infuriating', 'unacceptable', 'sick of this'],
    placement: 'before',
    defaultDurationMs: 160,
    aliases: ['furious', 'intense', 'heated'],
    description: 'Fierce, forceful, fired-up intensity',
    category: 'emotion',
  },
  {
    id: 'heroic',
    tag: '[heroic voice]',
    label: 'Heroic Voice',
    style: 'tone_directive',
    triggers: ['suit up', 'save the city', 'destiny', 'justice'],
    placement: 'before',
    defaultDurationMs: 180,
    aliases: ['superhero', 'vigilante', 'batman tone'],
    description: 'Gritty, commanding superhero / vigilante cadence',
    category: 'character',
  },
  {
    id: 'villain_chuckle',
    tag: '[villain grin]',
    label: 'Villain Grin',
    style: 'chuckle',
    triggers: ['master plan', 'fooled them', 'empire', 'revenge'],
    placement: 'before',
    defaultDurationMs: 220,
    aliases: ['evil grin', 'menacing'],
    description: 'Smooth theatrical anti-hero / villain smirk',
    category: 'character',
  },
  {
    id: 'narrator',
    tag: '[narrator tone]',
    label: 'Narrator Tone',
    style: 'tone_directive',
    triggers: ['once upon', 'chapter one', 'in a world', 'story goes'],
    placement: 'before',
    defaultDurationMs: 180,
    aliases: ['storyteller', 'cinematic narrator'],
    description: 'Cinematic dramatic storyteller framing',
    category: 'character',
  },
  {
    id: 'news_anchor',
    tag: '[news anchor]',
    label: 'Reporter / Anchor',
    style: 'tone_directive',
    triggers: ['breaking news', 'live report', 'exclusive', 'headline'],
    placement: 'before',
    defaultDurationMs: 150,
    aliases: ['reporter', 'broadcast'],
    description: 'Crisp live investigative broadcaster cadence',
    category: 'character',
  },
  {
    id: 'fantasy',
    tag: '[fantasy bard]',
    label: 'Fantasy Roleplay',
    style: 'tone_directive',
    triggers: ['tavern', 'quest', 'dragon', 'kingdom', 'spell'],
    placement: 'before',
    defaultDurationMs: 180,
    aliases: ['fantasy', 'mythic'],
    description: 'Rich imaginative fantasy character delivery',
    category: 'character',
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
    if (!key || key.length > 160 || seen.has(key)) continue;
    seen.add(key);
    const styleRaw = String(raw.style || 'tone_directive') as ParalinguisticAcousticStyle;
    const style: ParalinguisticAcousticStyle = validStyles.has(styleRaw) ? styleRaw : 'tone_directive';
    const triggers = Array.isArray(raw.triggers)
      ? raw.triggers
          .map((t) => String(t || '').trim().toLowerCase())
          .filter(Boolean)
          .slice(0, 20)
      : String(raw.triggers || '')
          .split(',')
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean)
          .slice(0, 20);
    const description = String(raw.description || '').trim().slice(0, 500);
    out.push({
      id: String(raw.id || `custom_${key.replace(/[^a-z0-9]+/g, '_')}_${out.length}`).slice(0, 72),
      tag: `[${key}]`,
      style,
      triggers,
      ...(description ? { description } : {}),
    });
  }
  return out;
}

function buildExcludedKeySet(disabledCues: string[] = [], deletedCues: string[] = []): Set<string> {
  const set = new Set<string>();
  for (const raw of [...disabledCues, ...deletedCues]) {
    const k = normalizeCueTagKey(String(raw || ''));
    if (k) set.add(k);
  }
  return set;
}

function buildCueLookup(
  customCues: CustomParalinguisticCue[] = [],
  excludedKeys?: Set<string>
): Map<string, { tag: string; style: ParalinguisticAcousticStyle; isCustom: boolean }> {
  const map = new Map<string, { tag: string; style: ParalinguisticAcousticStyle; isCustom: boolean }>();
  for (const cue of BUILTIN_PARALINGUISTIC_CUES) {
    const key = normalizeCueTagKey(cue.tag);
    if (excludedKeys?.has(key) || excludedKeys?.has(cue.id.toLowerCase())) continue;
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
    if (excludedKeys?.has(key)) continue;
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
  customCues: CustomParalinguisticCue[] = [],
  excludedCues: string[] = []
): { tag: string; key: string; style: ParalinguisticAcousticStyle; isCustom: boolean } | null {
  const key = normalizeCueTagKey(rawBracketContent);
  if (!key || KNOWN_SONG_SECTION_WORDS.test(key) || GENERIC_NON_CUE_BRACKET.test(key)) return null;
  const excludedSet = excludedCues.length ? buildExcludedKeySet(excludedCues) : undefined;
  const lookup = buildCueLookup(customCues, excludedSet);
  const direct = lookup.get(key);
  if (direct) return { tag: direct.tag, key: normalizeCueTagKey(direct.tag), style: direct.style, isCustom: direct.isCustom };

  // Handle combined/descriptive variants like "soft chuckle", "nervous laugh", "deep sigh", "quiet gasp"
  const words = key.split(' ');
  if (words.length <= 4) {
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
 * Remove ALL bracketed paralinguistic tags (including disabled, deleted, built-in, and custom cues)
 * from text so no TTS engine can ever read tag words out loud.
 */
export function stripAllParalinguisticTags(
  text: string,
  customCues: CustomParalinguisticCue[] = []
): string {
  if (!text) return '';
  let out = String(text);
  // Strip asterisk stage directions like *chuckles*, *sighs*, *laughs*, *winks*
  out = out.replace(/\*([a-zA-Z][a-zA-Z\s-]{1,42})\*/g, (match, inner) => {
    return resolveParalinguisticCue(inner, customCues) || /^[a-z\s-]{2,26}s?$/i.test(String(inner).trim())
      ? ' '
      : match;
  });
  out = out.replace(/\[([^\]\r\n]{1,180})\]/g, (match, inner) => {
    if (resolveParalinguisticCue(inner, customCues)) return ' ';
    const trimmed = String(inner).trim();
    if (
      /^[a-z0-9][a-z0-9\s'!.,:;/&()_-]{0,140}$/i.test(trimmed) &&
      !KNOWN_SONG_SECTION_WORDS.test(trimmed) &&
      !GENERIC_NON_CUE_BRACKET.test(trimmed) &&
      !trimmed.includes('http')
    ) {
      return ' ';
    }
    return match;
  });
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
  lastCueTag?: string,
  excludedKeys?: Set<string>
): { tag: string; placement: 'before' | 'after' } | null {
  const lower = clause.toLowerCase().trim();
  if (!lower || lower.length < 3) return null;

  const normalizedCustom = normalizeCustomParalinguisticCues(customCues);
  for (const c of normalizedCustom) {
    if (excludedKeys?.has(normalizeCueTagKey(c.tag))) continue;
    for (const trig of c.triggers) {
      if (!trig) continue;
      if (lower.includes(trig)) {
        return { tag: c.tag, placement: 'before' };
      }
    }
  }

  const candidates: Array<{ tag: string; placement: 'before' | 'after'; score: number }> = [];
  for (const cue of BUILTIN_PARALINGUISTIC_CUES) {
    const key = normalizeCueTagKey(cue.tag);
    if (excludedKeys?.has(key) || excludedKeys?.has(cue.id.toLowerCase())) continue;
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

  if (!candidates.length) {
    if (/^(oh|wait|what|whoa|wow|no way|stop|hold on)\b/i.test(lower) && /!|\?/.test(lower) && !excludedKeys?.has('gasp')) {
      candidates.push({ tag: '[gasp]', placement: 'before', score: 1.1 });
    } else if (/\bha(ha)+\b/i.test(lower) && !excludedKeys?.has('laugh')) {
      candidates.push({ tag: '[laugh]', placement: 'after', score: 1.5 });
    } else if ((/\bheh?\b|\blmao\b|\blol\b/i.test(lower)) && !excludedKeys?.has('chuckle')) {
      candidates.push({ tag: '[chuckle]', placement: 'after', score: 1.3 });
    } else if (/\.\.\./.test(clause) && lower.length > 18 && !excludedKeys?.has('hmm')) {
      candidates.push({ tag: '[hmm]', placement: 'before', score: 0.7 });
    } else if (lower.endsWith('!') && lower.length > 14 && /great|love|yes|awesome|nice|cool|fun|sweet/.test(lower) && !excludedKeys?.has('cheer')) {
      candidates.push({ tag: '[cheer]', placement: 'after', score: 0.75 });
    } else if (lower.includes('?') && lower.length > 16 && !excludedKeys?.has('hmm')) {
      candidates.push({ tag: '[hmm]', placement: 'before', score: 0.55 });
    }
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  return { tag: candidates[0].tag, placement: candidates[0].placement };
}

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

export function parseTextWithParalinguisticCues(
  text: string,
  customCues: CustomParalinguisticCue[] = [],
  excludedCues: string[] = []
): CueSegment[] {
  if (!text) return [];
  const raw = String(text);
  const tokenRe = /(\[[^\]\r\n]{1,180}\]|\*[a-zA-Z][a-zA-Z\s-]{1,42}\*)/g;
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
    const resolved = resolveParalinguisticCue(inner, customCues, excludedCues);
    if (resolved) {
      segments.push({
        kind: 'cue',
        rawTag: resolved.tag,
        key: resolved.key,
        style: resolved.style,
        isCustom: resolved.isCustom,
      });
    } else if (token.startsWith('[')) {
      const cleaned = stripAllParalinguisticTags(token, customCues);
      if (cleaned) segments.push({ kind: 'text', text: cleaned });
    } else {
      const strippedStar = stripAllParalinguisticTags(token, customCues);
      if (strippedStar) segments.push({ kind: 'text', text: strippedStar });
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < raw.length) {
    const tail = stripAllParalinguisticTags(raw.slice(lastIndex), customCues);
    if (tail) segments.push({ kind: 'text', text: tail });
  }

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

export function applyParalinguisticRateToText(
  text: string,
  ratePercent: number,
  customCues: CustomParalinguisticCue[] = [],
  rateState?: ParalinguisticRateState,
  excludedCues: string[] = []
): string {
  const rate = clampParalinguisticRate(ratePercent);
  if (!text) return '';
  if (rate <= 0) {
    return stripAllParalinguisticTags(text, customCues);
  }

  const excludedSet = buildExcludedKeySet(excludedCues);
  const state = rateState || createParalinguisticRateState();
  const parsed = parseTextWithParalinguisticCues(text, customCues, excludedCues);
  const hasExplicitCues = parsed.some((s) => s.kind === 'cue');

  if (hasExplicitCues) {
    const out: string[] = [];
    for (const seg of parsed) {
      if (seg.kind === 'text') {
        out.push(seg.text);
      } else if (!excludedSet.has(seg.key) && shouldEmitCueAtRate(rate, state)) {
        out.push(seg.rawTag);
      }
    }
    return out.join(' ').replace(/\s+([,.;:!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  }

  const cleanText = stripAllParalinguisticTags(text, customCues);
  if (!cleanText) return '';

  const clauses = cleanText
    .split(/(?<=[.!?])\s+/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (!clauses.length) return cleanText;

  let lastCueTag = '';
  const outClauses: string[] = [];

  for (let i = 0; i < clauses.length; i++) {
    const clause = clauses[i];
    const detected = detectContextualCueForClause(clause, customCues, lastCueTag, excludedSet);

    if (!shouldEmitCueAtRate(rate, state)) {
      outClauses.push(clause);
      continue;
    }

    const activeRotation = [
      ...normalizeCustomParalinguisticCues(customCues)
        .filter((c) => !excludedSet.has(normalizeCueTagKey(c.tag)))
        .map((c) => ({ tag: c.tag, placement: 'before' as const })),
      ...NEUTRAL_ROTATION_CUES.filter((c) => !excludedSet.has(normalizeCueTagKey(c.tag))),
    ];
    const chosen =
      detected ||
      (activeRotation.length > 0
        ? activeRotation[(state.emittedCount - 1) % activeRotation.length]
        : null);

    if (!chosen) {
      outClauses.push(clause);
      continue;
    }

    lastCueTag = chosen.tag;
    if (chosen.placement === 'after') {
      outClauses.push(`${clause} ${chosen.tag}`);
    } else {
      outClauses.push(`${chosen.tag} ${clause}`);
    }
  }

  return outClauses.join(' ').replace(/\s{2,}/g, ' ').trim();
}

export function userExplicitlyAskedForCues(userMessage: string): boolean {
  const m = String(userMessage || '').toLowerCase();
  return /\b(paralinguistic|vocal cues?|sound cues?|bracket(ed)? cues?|bracket(ed)? tags?|show (me )?(the )?cues|list (all )?(the )?cues|what cues|which cues|include \[)/i.test(
    m
  );
}

export function userExplicitlyAskedForDraft(userMessage: string): boolean {
  const m = String(userMessage || '').toLowerCase();
  return /\b(draft|rough draft|first draft|write a draft|create a draft|give me a draft|email draft|lyric draft|show draft)\b/i.test(
    m
  );
}

const META_PLANNING_LINE_RE =
  /(stick to active built-in cues|active built-in cues:|active custom user expressive cues|check cue count|cue count:|right on target for\s*\d+%|targeting roughly\s*\d+%|sentences?,\s*\d+\s*cues?\s*=|mention nothing false about local engines|paralinguistic expressive cues are|let['’]?s use\s+\[|use\s+`?\[[a-z]+\]`?\s*,\s*`?\[[a-z]+\]`?|just respond naturally\.?\s*ready!?|wait,?\s*stick to|no false claims about local engines|configured slots?:)/i;

/**
 * Strip leaked LLM planning/self-talk about paralinguistic cues, percentages, engine rules,
 * inline bracketed vocal/tonal cues, asterisk stage directions, and unrequested "Draft:"
 * prefixes so the displayed reply reads naturally like texting a real person (e.g. grok.com).
 * Respects explicit user requests to see cues or write a draft.
 */
export function sanitizeVisibleAssistantReply(
  text: string,
  userMessage = '',
  customCues: ReadonlyArray<{ id?: string; tag?: string; style?: string; triggers?: string[]; description?: string }> = []
): string {
  if (!text) return '';
  const normalizedCustom = normalizeCustomParalinguisticCues(customCues as any);
  const keepCues = userExplicitlyAskedForCues(userMessage);
  const keepDraft = userExplicitlyAskedForDraft(userMessage);
  let out = String(text).replace(/\r\n/g, '\n').trim();

  // Preserve fenced code blocks (including studio-actions if ever passed in) while cleaning prose
  const codeBlocks: string[] = [];
  out = out.replace(/```[\s\S]*?```/g, (block) => {
    const idx = codeBlocks.length;
    codeBlocks.push(block);
    return `\u0000CODEBLOCK_${idx}\u0000`;
  });

  if (!keepCues) {
    // 1. Remove any leaked <think>...</think> or <thinking>...</thinking> blocks
    out = out.replace(/<(think|thinking|reasoning|scratchpad)>[\s\S]*?<\/\1>/gi, '');

    // 2. If a meta-planning preamble precedes Draft:/Final:/Response:/Reply:/Ready!, keep only the real reply after it
    const markerSplit = out.split(/\n?\s*(?:\*{0,2}(?:Draft|Final(?:\s+(?:Reply|Response|Answer))?|Response|Reply|Actual\s+Response)\*{0,2}\s*:|Ready!)\s*/i);
    if (markerSplit.length > 1) {
      const firstPart = markerSplit[0] || '';
      const rest = markerSplit.slice(1).join('\n').trim();
      const firstLooksLikeMeta =
        META_PLANNING_LINE_RE.test(firstPart) ||
        (/\[[^\]\n]{1,60}\]/.test(firstPart) &&
          /\b(wait|let['’]?s|check|target|percent|%|cues?|warm\/friendly|respond naturally|ready|tone|local engines?)\b/i.test(
            firstPart
          ));
      if (firstLooksLikeMeta && rest) {
        out = rest;
      }
    }

    // 3. Remove individual lines that are purely leaked cue/planning self-talk
    const lines = out.split('\n');
    const keptLines = lines.filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      if (META_PLANNING_LINE_RE.test(trimmed)) return false;
      if (/^\[[^\]]*(?:—|--|wait,|stick to|cue|target)[^\]]*\]/i.test(trimmed)) return false;
      if (/^(?:let['’]?s\s+check|note to self|internal check|cue check|tone check|reasoning|planning)\b/i.test(trimmed)) {
        return false;
      }
      if (/^ready!$/i.test(trimmed)) return false;
      return true;
    });
    out = keptLines.join('\n').trim();

    // 4. Strip inline meta-commentary fragments even on the same line as the real reply
    out = out.replace(
      /\[[^\]\r\n]{1,120}(?:wait,|stick to|built-in cues|cue count|%|local engines)[^\]\r\n]*\]/gi,
      ''
    );
    out = out.replace(
      /Let['’]?s use\s+(?:`?\[[^\]\r\n]+\]`?(?:\s*,\s*|\s+and\s+|\s+etc\.?)*)+\.?/gi,
      ''
    );
    out = out.replace(
      /Let['’]?s check cue count:[^.\n]*\.?\s*(?:\([^)]*\)\.?)?/gi,
      ''
    );
    out = out.replace(/Also mention nothing false about local engines[^.\n]*\.?/gi, '');

    // 5. Strip inline bracketed paralinguistic cues and asterisk stage directions (preserving [Verse 1], [Chorus], etc.)
    out = out.replace(/\*([a-zA-Z][a-zA-Z\s-]{1,36})\*/g, (match, inner) => {
      const cleanInner = String(inner).trim();
      if (resolveParalinguisticCue(cleanInner, normalizedCustom)) return ' ';
      if (
        /^(chuckles?|laughs?|giggles?|sighs?|gasps?|smiles?|grins?|winks?|nods?|blushes?|whispers?|yawn[s]?|coughs?|sniffs?|inhales?|exhales?|pauses?|clears?\s+throat|groans?|scoffs?|snickers?|smirks?|shrugs?)$/i.test(
          cleanInner
        )
      ) {
        return ' ';
      }
      return match;
    });

    out = out.replace(/\[([^\]\r\n]{1,120})\]/g, (match, inner) => {
      const trimmed = String(inner).trim();
      if (KNOWN_SONG_SECTION_WORDS.test(trimmed) || GENERIC_NON_CUE_BRACKET.test(trimmed)) {
        return match;
      }
      if (resolveParalinguisticCue(trimmed, normalizedCustom)) return '';
      if (
        /^(warm|friendly|gentle|happy|playful|silly|sweet|soft|softly|calm|excited|sad|angry|annoyed|sarcastic|tease|teasing|flirty|intimate|breathy|naughty|optimistic|cheerful|curious|serious|thoughtful|quiet|whisper|whispered|whispering|loud|dramatic|heroic|narrator|roasting|dry|deadpan|nervous|proud|shy|relieved|surprised|confused|tired|sleepy|warmly|gently|happily|playfully|softly|quietly|loudly|kindly|casually|sincerely|affectionate|confident|smug|cheeky|mysterious|intense|tender|comforting|encouraging|empathetic|enthusiastic|energetic|relaxed|chill|mellow|cool|upbeat|lighthearted|joking|amused|fond|wry|deadpan|flat|neutral|hesitant|sheepish|wistful|nostalgic|bittersweet|hopeful|melancholy|somber|grave|stern|sharp|firm|blunt|cold|icy|fierce|bold|passionate|urgent|eager|anxious|worried|tense|uneasy|apologetic|sympathetic|grateful|thankful|impressed|awe|awed|incredulous|skeptical|dismissive|bored|exasperated|frustrated|impatient|defiant|rebellious|mischievous|coy|sultry|seductive|husky|raspy|velvety|crisp|bright|dark|low|high|slow|fast|steady|smooth)(\s*[/,&+\-–—]\s*[a-z\s]{2,28})*$/i.test(
          trimmed
        )
      ) {
        return '';
      }
      return match;
    });
  }

  // 6. Remove unrequested leading "Draft:" / "Reply:" / "Response:" / "Assistant:" label
  if (!keepDraft) {
    out = out.replace(/^\s*(?:\*{0,2}(?:Draft|Final\s*(?:Reply|Response|Answer)|Response|Reply|Assistant)\*{0,2}\s*:\s*)+/i, '');
  }

  // 7. Tidy whitespace/punctuation while preserving intentional paragraph breaks
  out = out
    .replace(/[ \t]+([,.;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((l) => l.replace(/^[ \t]+/, '').replace(/[ \t]+$/, ''))
    .join('\n')
    .trim();

  // Restore fenced code blocks verbatim
  out = out.replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_m, idxStr) => codeBlocks[Number(idxStr)] ?? '');
  return out;
}

/**
 * Build SILENT background personality/tone guidance for ANY AI model (current or future).
 * Never asks the LLM to output bracketed tags, counts, percentages, or meta-commentary;
 * the TTS engine applies expressive vocal cues silently in the background.
 */
export function buildParalinguisticPromptInstruction(
  ratePercent: number,
  customCues: CustomParalinguisticCue[] = [],
  disabledCues: string[] = [],
  deletedCues: string[] = []
): string {
  const rate = clampParalinguisticRate(ratePercent);
  const excludedSet = buildExcludedKeySet(disabledCues, deletedCues);
  if (rate <= 0) {
    return (
      'INTERNAL DELIVERY SETTING (SILENT — NEVER mention or echo): Keep tone neutral, direct, and natural. ' +
      'Do NOT include any bracketed vocal tags, stage directions, cue names, percentages, or "Draft:" labels.'
    );
  }

  const activeCustom = normalizeCustomParalinguisticCues(customCues).filter(
    (c) => !excludedSet.has(normalizeCueTagKey(c.tag))
  );
  const customToneLine = activeCustom.length
    ? `Subtle personality/attitude inspiration (express ONLY through natural word choice and rhythm, NEVER print tag names): ${activeCustom
        .map((c) => `${c.tag.replace(/^\[|\]$/g, '')}${c.description ? ` (${c.description})` : ''}`)
        .join('; ')}.`
    : '';

  const expressivenessWord =
    rate >= 70 ? 'very warm, lively, and expressive' : rate >= 35 ? 'warm, relaxed, and naturally expressive' : 'subtle and understated';

  return [
    `INTERNAL DELIVERY SETTING (SILENT BACKGROUND GUIDANCE — NEVER mention, quote, plan, count, or explain this):`,
    `- Let your wording, cadence, and personality naturally feel ${expressivenessWord} — like texting or talking with a real human (similar to Grok).`,
    `- Do NOT output bracketed vocal/emotion tags (like [chuckle], [laugh], [sigh], [warm], [happy], [playful], [gentle]), asterisk actions (like *chuckles*), cue counts, percentages, planning notes, "Ready!", or a "Draft:" prefix unless the user explicitly asks for them.`,
    `- The voice engine handles non-verbal vocal expressions automatically in the background.`,
    customToneLine,
  ]
    .filter(Boolean)
    .join('\n');
}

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
  const scale = targetPeak / maxAbs;
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] *= scale;
  }
  const fade = Math.min(Math.floor(pcm.length / 4), 280);
  for (let i = 0; i < fade; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / fade));
    pcm[i] *= w;
    pcm[pcm.length - 1 - i] *= w;
  }
  return pcm;
}

/**
 * Legacy helper retained only for explicit diagnostics/unit tests.
 * Neural TTS speech pipelines MUST NOT splice procedural noise bursts into real voice synthesis!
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
  const rng = makeRng(seed ^ (style.length * 7919));

  if (style === 'pause' || style === 'tone_directive') return new Float32Array(Math.floor(sr * 0.24));
  if (style === 'long_pause') return new Float32Array(Math.floor(sr * 0.65));

  const out = new Float32Array(Math.floor(sr * 0.42));
  if (style === 'laugh' || style === 'chuckle' || style === 'giggle' || style === 'cheer') {
    addVoicedFormantSegment(out, sr, 0.02, 0.14, f0 * 1.15, f0 * 0.96, 600, 1300, 0.65, 0.25, rng);
    addVoicedFormantSegment(out, sr, 0.18, 0.14, f0 * 1.1, f0 * 0.92, 580, 1240, 0.52, 0.25, rng);
  } else if (style === 'sigh' || style === 'exhale' || style === 'inhale' || style === 'whisper_breath' || style === 'phew') {
    addFilteredNoiseBurst(out, sr, 0.02, 0.34, 1100, 1.5, 0.35, rng);
  } else {
    addVoicedFormantSegment(out, sr, 0.02, 0.28, f0 * 0.96, f0 * 1.12, 320, 980, 0.62, 0.15, rng);
  }
  return softLimitAndNormalize(out, 0.28 * vol);
}

/**
 * Seamlessly concatenate multiple mono Float32 PCM chunks with smooth raised-cosine edge fades
 * and natural breath pause padding — ZERO boundary clicks or static artifacts.
 */
export function spliceAudioSegmentsPcm(
  chunks: Float32Array[],
  sampleRate = 24000,
  gapMs = 38
): Float32Array {
  const nonEmpty = chunks.filter((c) => c && c.length > 0);
  if (!nonEmpty.length) return new Float32Array(0);
  const fadeSamples = Math.min(Math.floor((0.005 * sampleRate) || 120), 160);

  const applyEdgeFade = (chunk: Float32Array): Float32Array => {
    const copy = new Float32Array(chunk.length);
    copy.set(chunk);
    const f = Math.min(fadeSamples, Math.floor(copy.length / 4));
    if (f > 1) {
      for (let i = 0; i < f; i++) {
        const w = 0.5 * (1 - Math.cos((Math.PI * i) / f));
        copy[i] *= w;
        copy[copy.length - 1 - i] *= w;
      }
    }
    return copy;
  };

  if (nonEmpty.length === 1) return applyEdgeFade(nonEmpty[0]);
  const gapSamples = Math.max(0, Math.floor((Math.max(0, gapMs) / 1000) * sampleRate));
  const totalLen =
    nonEmpty.reduce((sum, c) => sum + c.length, 0) + gapSamples * (nonEmpty.length - 1);
  const out = new Float32Array(totalLen);
  let offset = 0;
  for (let i = 0; i < nonEmpty.length; i++) {
    const faded = applyEdgeFade(nonEmpty[i]);
    out.set(faded, offset);
    offset += faded.length;
    if (i < nonEmpty.length - 1) offset += gapSamples;
  }
  return out;
}

/**
 * Clean soft-knee limiter for Float32 PCM gain scaling (preserves pure neural speech without tanh fuzz).
 */
export function applyCleanVolumeGainSample(sample: number, gain: number): number {
  const v = sample * gain;
  if (v > 0.94) return 0.94 + 0.06 * Math.tanh((v - 0.94) / 0.12);
  if (v < -0.94) return -0.94 - 0.06 * Math.tanh((-0.94 - v) / 0.12);
  return v;
}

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
