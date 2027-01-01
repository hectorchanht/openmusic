// AI voice button — the PURE intent layer (quick-261122-voice).
//
// Design target (todo ai-voice-button.md, Hector 2026-11-18): a 90-year-old who loves
// Cantonese opera, cannot type and cannot use any Chinese input method, speaks ONE simple
// sentence (Cantonese / Mandarin / English), or types it. The AI works out the intent and the app
// DOES it at once; the toast afterwards carries the way back (Hector 2026-11-23: no "I will play X"
// card, no OK). Only an unsure match asks, by listing real choices (voice-confidence.ts).
//
// This module is dependency-free and node-testable, and is imported by BOTH sides:
//  - the edge route /api/voice/intent uses `normalizeIntent` to sanitise the LLM's JSON and
//    `parseIntentLocal` as its never-throw fallback (no binding / budget cap / bad JSON) and
//    as a zero-cost fast path for unambiguous transport commands ("暫停", "next");
//  - the client store uses `parseIntentLocal` when the route itself is unreachable, plus the
//    language helpers below for Web Speech / Whisper / speechSynthesis.
//
// Intents: play a song/artist, a genre/era (Cantonese opera, 80s goldies), favourites/history,
// playback controls, like / download / add to playlist for the song that is on, and pure Q&A.
// What the sheet shows as examples must parse here (voice-examples.ts + its test).

/** The SPOKEN language the user picked (not the UI language). */
export type VoiceLang = 'yue' | 'cmn' | 'en';
export type VoiceLangSetting = 'auto' | VoiceLang;
export const VOICE_LANGS: readonly VoiceLang[] = ['yue', 'cmn', 'en'] as const;

export const VOICE_INTENT_KINDS = [
	'play_song',
	'play_artist',
	'play_genre',
	'play_liked',
	'play_history',
	'pause',
	'resume',
	'next',
	'previous',
	'shuffle_on',
	'shuffle_off',
	'repeat_one',
	'repeat_off',
	'volume_up',
	'volume_down',
	'like',
	'download',
	'add_to_playlist',
	'answer',
	'unknown'
] as const;
export type VoiceIntentKind = (typeof VOICE_INTENT_KINDS)[number];

export interface VoiceIntent {
	kind: VoiceIntentKind;
	/** Search keyword for play_song / play_artist / play_genre ('' otherwise). */
	query: string;
	/** Short spoken-style reply for `answer` ('' otherwise). */
	answer: string;
}

/** Player controls — executed on the player directly, no search. */
export const CONTROL_KINDS = [
	'pause', 'resume', 'next', 'previous', 'shuffle_on', 'shuffle_off', 'repeat_one', 'repeat_off', 'volume_up', 'volume_down'
] as const satisfies readonly VoiceIntentKind[];
export type ControlAction = (typeof CONTROL_KINDS)[number];
/** What can be done to the song that is on. */
export const SONG_ACTION_KINDS = ['like', 'download', 'add_to_playlist'] as const satisfies readonly VoiceIntentKind[];
/** Commands the rules settle alone: no AI call, no search. */
const COMMAND_KINDS: readonly VoiceIntentKind[] = [...CONTROL_KINDS, ...SONG_ACTION_KINDS];
/** Kinds that need a non-empty search query to mean anything. */
const QUERY_KINDS: readonly VoiceIntentKind[] = ['play_song', 'play_artist', 'play_genre'];

export const MAX_UTTERANCE = 300;
const MAX_QUERY = 100;
const MAX_ANSWER = 500;

const UNKNOWN: VoiceIntent = { kind: 'unknown', query: '', answer: '' };

/**
 * Sanitise an untrusted intent object (the LLM's JSON, or a client-received body). Unknown
 * kinds, non-string fields and query-kinds with an empty query all collapse to `unknown`, so a
 * downstream switch never sees an invalid shape. Never throws.
 */
export function normalizeIntent(raw: unknown): VoiceIntent {
	if (!raw || typeof raw !== 'object') return { ...UNKNOWN };
	const r = raw as Record<string, unknown>;
	const kind = typeof r.kind === 'string' && (VOICE_INTENT_KINDS as readonly string[]).includes(r.kind)
		? (r.kind as VoiceIntentKind)
		: 'unknown';
	const query = typeof r.query === 'string' ? r.query.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY) : '';
	const answer = typeof r.answer === 'string' ? r.answer.trim().slice(0, MAX_ANSWER) : '';
	if (QUERY_KINDS.includes(kind) && !query) return { ...UNKNOWN };
	if (kind === 'answer' && !answer) return { ...UNKNOWN };
	return {
		kind,
		query: QUERY_KINDS.includes(kind) ? query : '',
		answer: kind === 'answer' ? answer : ''
	};
}

// --- Rule-based parser ---------------------------------------------------------------------
// Covers the common one-sentence commands in all three spoken languages. It is the fallback
// whenever the AI is unavailable, so it must ALWAYS produce something playable for a plain
// "播帝女花" / "帝女花" / "play Teresa Teng".

const PAUSE_RE = /^(?:請|请)?(?:幫我|帮我)?(?:暫停|暂停|停(?:一停|一下|低|止|咗佢|下)?|唔好播(?:住)?|不要播了?|收聲|pause|stop)(?:\s*(?:it|the music|music))?(?:啦|吖|呀|喇|吧|了|先)?[.!。！]*$/i;
const RESUME_RE = /^(?:請|请)?(?:幫我|帮我)?(?:繼續|继续|再播|接住播|接着播|恢復播放|恢复播放|resume|continue|unpause|keep playing)(?:播|播放|playing)?(?:啦|吖|呀|喇|吧|了)?[.!。！]*$/i;
// A whole-sentence command: nothing but politeness may stand around it. These run without a
// confirmation, so "Next To You" must stay a song title and not skip the track.
const command = (body: string) =>
	new RegExp(
		`^(?:請|请|please\\s+)?(?:幫我|帮我|同我|can you\\s+|could you\\s+)?(?:${body})\\s*(?:啦|吖|呀|喇|吧|了|先|please|thanks|thank you|唔該|唔该|謝謝|谢谢)?$`,
		'i'
	);
const THIS_ZH = '(?:(?:而家|依家|現在|现在)?(?:呢|依|這|这)(?:首|隻|只)(?:歌曲|歌)?)';
const THIS_EN = '(?:this(?: song| track| one)?|it|the (?:song|track))';
const NEXT_RE = command('(?:播|聽|听|轉|换|換)?(?:下一首|下一隻|下一只|下首|下一曲)(?:歌)?|轉歌|换歌|換歌|换一首|換一首|跳過|跳过|(?:play |go to )?(?:the )?next(?: song| track| one)?|skip(?: this| it)?(?: song| track| one)?');
const PREV_RE = command('(?:播|聽|听|返|返去|回到)?(?:上一首|上一隻|上一只|上首|上一曲)(?:歌)?|(?:play |go to )?(?:the )?previous(?: song| track| one)?|(?:play |go to )the last (?:song|track)|go back');
const OFF_ZH = '(?:關閉|關咗|關|关闭|关掉|关|取消|停止|唔好|唔使|不要)';
const SHUFFLE_ZH = '(?:隨機播放|隨機播|隨機|随机播放|随机播|随机)';
const REPEAT_ZH = '(?:重播|重複播放|重複播|重複|重复播放|重复|單曲循環|单曲循环|循環播放|循環播|循環|循环播放|循环)';
const SHUFFLE_OFF_RE = command(`${OFF_ZH}${SHUFFLE_ZH}|(?:turn off|disable|stop|no) shuffl(?:e|ing)|turn shuffle off|shuffle off`);
const SHUFFLE_ON_RE = command(`(?:開啟|開|打開|开启|打开|开)?${SHUFFLE_ZH}|(?:turn on |enable |start )?shuffle(?: on| mode| play)?|turn shuffle on`);
const REPEAT_OFF_RE = command(`${OFF_ZH}${REPEAT_ZH}|(?:turn off|disable|stop|no) (?:repeat|loop)(?:ing)?|(?:turn )?repeat off`);
const REPEAT_ONE_RE = command(`(?:開啟|開|打開|开启|打开|开)?${REPEAT_ZH}${THIS_ZH}?|(?:turn on )?(?:repeat|loop)(?: ${THIS_EN}| on| song)?|(?:put|play) ${THIS_EN} (?:on repeat|again)`);
const VOLUME_UP_RE = command('大聲(?:啲|點|一點|少少)?|大声(?:点|一点)?|(?:較|調|调)(?:大|高)(?:啲|點|点)?(?:聲音|声音|音量|聲|声)|音量(?:調|调)?大(?:啲|點|点|一點|一点)?|(?:turn )?(?:the )?volume up|turn (?:it|the music|the sound) up|turn up(?: the (?:volume|music|sound))?|(?:make it )?louder');
const VOLUME_DOWN_RE = command('(?:細聲|小聲)(?:啲|點|一點|少少)?|小声(?:点|一点)?|(?:較|調|调)(?:細|小|低)(?:啲|點|点)?(?:聲音|声音|音量|聲|声)|音量(?:調|调)?(?:細|小)(?:啲|點|点|一點|一点)?|(?:turn )?(?:the )?volume down|turn (?:it|the music|the sound) down|turn down(?: the (?:volume|music|sound))?|(?:make it )?(?:quieter|softer)');
const LIKED_LIST_ZH = '(?:我)?(?:鍾意|鐘意|中意|喜歡|喜欢|最愛|最爱|收藏)(?:嘅|的)?(?:歌曲|歌)?(?:度|裡|里)?';
const LIKE_RE = command(`(?:我)?(?:好)?(?:鍾意|鐘意|中意|喜歡|喜欢|收藏)${THIS_ZH}|(?:將|将|把)?${THIS_ZH}?(?:加入|加去|加到|加|收藏到)(?:去|到|入)?${LIKED_LIST_ZH}|(?:i )?(?:like|heart|favou?rite) ${THIS_EN}|(?:i )?love this(?: song| track)?|(?:add|save) ${THIS_EN} to (?:my )?(?:liked songs|likes|favou?rites)`);
const DOWNLOAD_RE = command(`(?:下載|下载)${THIS_ZH}?|(?:將|将|把)?${THIS_ZH}(?:下載|下载)(?:落嚟|下來|下来)?|download(?: ${THIS_EN})?`);
const PLAYLIST_RE = command(`(?:將|将|把)?${THIS_ZH}?(?:加入|加去|加到|加|放入|放到|收藏到)${THIS_ZH}?(?:去|到|入)?(?:我嘅|我的|一個|一个|個|个)?(?:歌單|歌单|播放清單|播放清单|播放列表|playlist)(?:度|裡|里)?|(?:add|put|save)(?: ${THIS_EN})? (?:to|in|into|on) (?:a |my |the )?playlist`);
/** Whole-sentence commands, in the order they are tried ("off" before "on", "like this" before the liked list). */
const COMMANDS: readonly [RegExp, VoiceIntentKind][] = [
	[NEXT_RE, 'next'],
	[PREV_RE, 'previous'],
	[SHUFFLE_OFF_RE, 'shuffle_off'],
	[SHUFFLE_ON_RE, 'shuffle_on'],
	[REPEAT_OFF_RE, 'repeat_off'],
	[REPEAT_ONE_RE, 'repeat_one'],
	[VOLUME_UP_RE, 'volume_up'],
	[VOLUME_DOWN_RE, 'volume_down'],
	[LIKE_RE, 'like'],
	[DOWNLOAD_RE, 'download'],
	[PLAYLIST_RE, 'add_to_playlist']
];
const LIKED_RE = /(?:(?:我|我哋|我们)?(?:鍾意|鐘意|中意|喜歡|喜欢|收藏|最愛|最爱|心水)(?:嘅|的|咗嘅|了的)?(?:歌|歌曲)|favou?rites?|liked songs|songs i like|my likes)/i;
const HISTORY_RE = /(?:(?:之前|上次|最近|頭先|啱先|刚才|剛才)(?:聽|听)(?:過|过|緊|紧)?(?:嘅|的)?|聽過嘅|听过的|history|recently played|played before|what i (?:was )?listen)/i;
const OPERA_RE = /(?:粵劇|粤剧|大戲|大戏|粵曲|粤曲|戲曲|戏曲|cantonese opera)/i;
const GOLDIES_RE = /(?:(?:80|八十|八零)年代|懷舊|怀旧|金曲|老歌|經典歌|经典歌|oldies|goldies|golden oldies|80s)/i;
/** "play some relaxing songs": a mood, never a singer called "some relaxing". */
const RELAX_RE = /(?:輕鬆|轻松|放鬆|放松|\brelaxing\b|\bsomething chill\b|\bchill(?:ed|ing)?(?: out)? (?:songs?|music|tunes|vibes)\b)/i;
/** The listener asked for several songs by someone. */
const SEVERAL_RE = /(?:嗰|那|這|这)?(?:幾|几)(?:首|隻|只)(?:歌)?|首本名曲|名曲|金曲|a few songs?|some songs|several songs|(?:the )?(?:best|top|popular) songs|greatest hits|the best of/gi;
/** What may be left of "幾首粵語金曲" once the "several" words are gone: a style, not a singer. */
const STYLE_ONLY_RE = /^(?:\s|粵語|粤语|廣東|广东|國語|国语|中文|英文|日文|韓文|韩文|經典|经典|懷舊|怀旧|流行|(?:80|八十|八零)年代|old|classic|80s)*$/i;
const QUESTION_RE = /(?:\?|？|什麼|什么|甚麼|點解|点解|點樣|点样|幾點|几点|邊個|边个|係咪|是不是|為什麼|为什么|乜嘢|咩嘢|\bwhat\b|\bwho\b|\bwhy\b|\bhow\b|\bwhen\b|\bwhere\b)/i;
const PLAY_PREFIX_RE = /^(?:請|请|please\s+)?(?:幫我|帮我|同我|俾我|給我|给我|我想|我要|想|可唔可以|可不可以|can you|could you)?\s*(?:播放|播|放|聽|听|唱|play|put on|listen to)(?:下|一下|吓|一首|首|返|番)?\s*/i;
const TRAILING_RE = /\s*(?:啦|吖|呀|喇|吧|了|先|please|for me|thanks|thank you|唔該|唔该|謝謝|谢谢)[\s.!。！]*$/i;
const BY_ARTIST_RE = /(?:嘅歌|的歌|啲歌|嘅嘢|的作品|songs?(?: by)?)$/i;

/** Strip leading/trailing punctuation and filler. */
function clean(text: string): string {
	return text.replace(/[\s,，。.!！、]+$/g, '').replace(/^[\s,，。.!！、]+/g, '').trim();
}

export function parseIntentLocal(input: string): VoiceIntent {
	const text = clean(String(input ?? '').slice(0, MAX_UTTERANCE));
	if (!text) return { ...UNKNOWN };
	if (PAUSE_RE.test(text)) return { kind: 'pause', query: '', answer: '' };
	if (RESUME_RE.test(text)) return { kind: 'resume', query: '', answer: '' };
	const command = COMMANDS.find(([re]) => re.test(text));
	if (command) return { kind: command[1], query: '', answer: '' };
	if (LIKED_RE.test(text)) return { kind: 'play_liked', query: '', answer: '' };
	if (HISTORY_RE.test(text)) return { kind: 'play_history', query: '', answer: '' };
	if (OPERA_RE.test(text)) return { kind: 'play_genre', query: '粤剧', answer: '' };
	const singer = severalBy(text);
	if (singer) return { kind: 'play_artist', query: singer.slice(0, MAX_QUERY), answer: '' };
	if (GOLDIES_RE.test(text)) return { kind: 'play_genre', query: '80年代 粤语 金曲', answer: '' };
	if (RELAX_RE.test(text) && PLAY_PREFIX_RE.test(text)) return { kind: 'play_genre', query: '轻松 音乐', answer: '' };

	const hadPlayVerb = PLAY_PREFIX_RE.test(text);
	let rest = text.replace(PLAY_PREFIX_RE, '');
	rest = clean(rest.replace(TRAILING_RE, ''));
	// A question without a play verb is Q&A — the rules cannot answer, so `unknown`.
	if (!hadPlayVerb && QUESTION_RE.test(text)) return { ...UNKNOWN };
	if (!rest) return { ...UNKNOWN };
	const by = /^(?:some |the )?(?:songs (?:by|from|of)|song by) (.+)$/i.exec(rest);
	if (by) return { kind: 'play_artist', query: clean(by[1]).slice(0, MAX_QUERY), answer: '' };
	if (BY_ARTIST_RE.test(rest)) {
		const artist = clean(rest.replace(BY_ARTIST_RE, ''));
		if (artist) return { kind: 'play_artist', query: artist.slice(0, MAX_QUERY), answer: '' };
	}
	// A bare phrase ("帝女花", "Teresa Teng") is a play request — the elderly user often just
	// says the name. Song vs artist is indistinguishable here; play_song searches it and
	// the top hit wins either way.
	// "張學友嘅吻別" = singer + title; 的 stays, it is inside too many titles.
	return { kind: 'play_song', query: rest.replace(/嘅/g, ' ').slice(0, MAX_QUERY), answer: '' };
}

/** The singer in "播幾首張學友" / "張學友嗰幾首名曲" / "greatest hits of Queen", or '' when none is named. */
function severalBy(text: string): string {
	if (!new RegExp(SEVERAL_RE.source, 'i').test(text)) return '';
	const rest = clean(text.replace(PLAY_PREFIX_RE, '').replace(TRAILING_RE, '').replace(SEVERAL_RE, ' '))
		.replace(/^(?:by|of|from)\s+|\s+(?:by|of|from)$/gi, '')
		.replace(/^(?:嘅|的)|(?:嘅|的)$/g, '');
	const singer = clean(clean(rest).replace(BY_ARTIST_RE, '')).replace(/^(?:啲|一些|些|some\b)\s*|(?:嘅|的)$/gi, '');
	return STYLE_ONLY_RE.test(singer) ? '' : singer;
}

/** True when the sentence asks for several songs by one singer: show them, let the listener pick or play all. */
export function wantsSeveral(text: string): boolean {
	return severalBy(clean(text)) !== '';
}

/** True when the rule parser's verdict is unambiguous enough to skip the AI call entirely. */
export function isConfidentLocal(_text: string, intent: VoiceIntent): boolean {
	return COMMAND_KINDS.includes(intent.kind);
}

/** Only the start of a request: the listener is still thinking. */
const OPENING_RE = /^(?:請|请|唔該|唔该|幫我|帮我|同我|俾我|給我|给我|我想|我想要|我要|想|可唔可以|可不可以|可以|please|can you|could you|can i|i want(?: to)?|i'd like(?: to)?|i want to (?:hear|listen)|let me(?: hear)?)+$/i;
/** Words nobody ends on. Characters that also end names or titles (方大同, 忘了我) are not here. */
const DANGLING_RE = /(?:嘅|的|啲|一首|\b(?:by|the|an?|some|play|put on|listen to|of|and|my|to|from))$/i;

/**
 * Does the sentence already say enough to act on? Meaning, not length: "下一首" and a two-character
 * title are complete, "播", "play the" and "我想聽張學友嘅" are not, however long they get.
 */
export function isCompleteCommand(input: string): boolean {
	const text = clean(input);
	const intent = parseIntentLocal(text);
	if (COMMAND_KINDS.includes(intent.kind)) return true;
	if (DANGLING_RE.test(text) || OPENING_RE.test(text)) return false;
	if (intent.kind === 'unknown') return QUESTION_RE.test(text) && text.length >= 4;
	return !QUERY_KINDS.includes(intent.kind) || intent.query.replace(/[^\p{L}\p{N}]/gu, '').length >= 2;
}

const hanCount = (s: string) => (s.match(/\p{Script=Han}/gu) ?? []).length;

/**
 * "播張學友 播張學友" → "播張學友": the listener said the whole sentence twice, so they are done.
 * A title that doubles itself ("New York New York", "Bye Bye") is left alone: the half must be a
 * command, carry a play verb, or be long enough that nobody titles a song with it twice.
 */
export function saidTwice(input: string): string | null {
	const text = clean(input);
	const flat = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
	for (let i = 1; i < text.length; i++) {
		const half = clean(text.slice(0, i));
		if (!half || flat(half) !== flat(text.slice(i))) continue;
		const worth = COMMAND_KINDS.includes(parseIntentLocal(half).kind) || PLAY_PREFIX_RE.test(half) || hanCount(half) >= 3 || half.split(/\s+/).length >= 3;
		return worth && isCompleteCommand(half) ? half : null;
	}
	return null;
}

// --- Language helpers ----------------------------------------------------------------------

/**
 * Resolve `auto` to a concrete spoken language. Cantonese wins for HK/MO device locales (the
 * design target), Mandarin for zh-CN/TW/SG, Traditional-Chinese UI without a TW hint →
 * Cantonese (this app's home audience), anything else → English.
 */
export function resolveVoiceLang(
	setting: VoiceLangSetting,
	appLang: string,
	navLangs: readonly string[] = []
): VoiceLang {
	if (setting !== 'auto') return setting;
	const langs = navLangs.map((l) => l.toLowerCase());
	if (langs.some((l) => l.startsWith('yue') || l === 'zh-hk' || l === 'zh-mo' || l.startsWith('zh-hant-hk'))) return 'yue';
	if (appLang === 'zh-Hant') {
		return langs.some((l) => l === 'zh-tw' || l.startsWith('zh-hant-tw')) ? 'cmn' : 'yue';
	}
	if (appLang === 'zh-Hans' || langs.some((l) => l.startsWith('zh'))) return 'cmn';
	return 'en';
}

/** BCP-47 tag for Web Speech recognition. */
export function speechRecognitionLang(lang: VoiceLang, appLang: string): string {
	if (lang === 'yue') return 'yue-Hant-HK';
	if (lang === 'cmn') return appLang === 'zh-Hant' ? 'zh-TW' : 'zh-CN';
	return 'en-US';
}

/** Whisper `language` code (ISO-639 — Whisper large-v3 knows Cantonese as `yue`). */
export function whisperLanguage(lang: VoiceLang): string {
	return lang === 'yue' ? 'yue' : lang === 'cmn' ? 'zh' : 'en';
}

/** speechSynthesis voice tag for reading the card (the card text is in the UI language). */
export function ttsLang(lang: VoiceLang, appLang: string): string {
	if (appLang === 'zh-Hant') return lang === 'cmn' ? 'zh-TW' : 'zh-HK';
	// Mandarin read-aloud uses a Taiwan voice (conv-481, Dawn-App-Playbook §E): zh-TW, never zh-CN.
	if (appLang === 'zh-Hans') return 'zh-TW';
	return appLang;
}

/** Human name of the spoken language for the LLM prompt. */
function langName(lang: VoiceLang): string {
	return lang === 'yue' ? 'Cantonese (reply in Traditional Chinese, Hong Kong Cantonese style)'
		: lang === 'cmn' ? 'Mandarin (reply in Chinese)'
		: 'English (reply in English)';
}

/** The LLM's JSON schema (Workers AI JSON mode, OpenAI-compatible `json_schema`). */
export const INTENT_JSON_SCHEMA = {
	type: 'object',
	properties: {
		kind: { type: 'string', enum: [...VOICE_INTENT_KINDS] },
		query: { type: 'string' },
		answer: { type: 'string' }
	},
	required: ['kind', 'query', 'answer']
} as const;

/** System prompt for the intent model. Kept here so tests can pin the contract. */
export function intentSystemPrompt(lang: VoiceLang): string {
	return [
		'You are the voice assistant of a music player app used by elderly people in Hong Kong.',
		'The user said ONE short sentence (speech-to-text output, may contain recognition errors or homophones — guess the most likely meaning).',
		'Classify it into exactly one kind and return JSON {"kind","query","answer"}:',
		'- play_song: wants a specific song (query = song title, plus the singer if said).',
		'- play_artist: wants songs by a singer/band (query = the singer name).',
		'- play_genre: wants a genre, style or era, e.g. Cantonese opera, 80s Cantonese hits, Teresa Teng-era classics (query = a short search keyword in Simplified Chinese that works on Chinese music platforms, e.g. "粤剧", "80年代 粤语 金曲", "邓丽君 经典").',
		'- play_liked: wants their favourite / liked / saved songs.',
		'- play_history: wants what they listened to before / recently.',
		'- pause, resume, next, previous: playback controls.',
		'- shuffle_on, shuffle_off, repeat_one (repeat this song), repeat_off, volume_up, volume_down: player settings.',
		'- like, download, add_to_playlist: what to do with the song that is playing now ("save this one", "下載呢首").',
		'- answer: a question or chat that is not a music command (answer = a short, warm reply of at most 2 sentences).',
		'- unknown: cannot tell.',
		'For songs and singers, write the query with the ORIGINAL Chinese name when the song/singer is Chinese (e.g. 帝女花, 任剑辉, 张学友), fixing obvious speech-recognition homophone mistakes.',
		'query is "" unless kind is play_song/play_artist/play_genre. answer is "" unless kind is answer.',
		`The user speaks ${langName(lang)}.`
	].join('\n');
}
