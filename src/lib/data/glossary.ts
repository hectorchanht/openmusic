// openmusic-academy-tap-to-define — THE music glossary (single source of truth).
//
// One entry per word. Everything that explains a word reads this file: the definition sheet, the
// Academy pages, the lyrics section labels, the editor / Song Beat chips and GET /api/glossary
// (sibling products read that, they never copy it). The words' TEXT lives in the 15 locale
// dictionaries under `glossary.<id>.name|def|listen`, so the i18n parity gate covers it.
//
// RULE (Hector 2026-11-23): no word ships without something to listen to. `example` is a required
// field, and glossary.test.ts proves each one points at a real section of a song listed below.
import type { TranslationKey } from '$lib/i18n';

export const TERM_IDS = [
	'intro', 'verse', 'prechorus', 'chorus', 'bridge', 'interlude',
	'solo', 'outro', 'hook', 'refrain', 'bpm', 'onset'
] as const;
export type TermId = (typeof TERM_IDS)[number];

/** Where a part sits in a song, found in whatever lyrics the listener's own copy carries, so it
 *  holds for any release of the recording: at a sung line, or where the singing stops after one. */
export interface SongPart {
	id: TermId;
	/** `line`: the part starts with this line. `after`: it starts once this line has been sung. */
	at: 'line' | 'after';
	/** Opening words, any one matches. Chinese needs both scripts (a source may ship either). */
	words: readonly string[];
	/** `after` only: seconds without singing that must follow, when a shorter break is another part. */
	minGap?: number;
}

export interface KnownSong {
	artist: string;
	title: string;
	/** Other spellings of the title a source may use. */
	titles?: readonly string[];
	parts: readonly SongPart[];
}

/** Songs whose structure is well known. They are the Academy's listening examples, and they get
 *  section labels in the lyrics pane like any song whose lyrics carry their own markers. */
export const KNOWN_SONGS = {
	boundless: {
		artist: 'Beyond', title: '海闊天空', titles: ['海阔天空'],
		parts: [
			{ id: 'verse', at: 'line', words: ['今天我'] },
			{ id: 'chorus', at: 'line', words: ['原諒我這一生', '原谅我这一生'] },
			{ id: 'interlude', at: 'after', words: ['只你共我'] },
			{ id: 'bridge', at: 'line', words: ['仍然自由自我'] }
		]
	},
	teenSpirit: {
		artist: 'Nirvana', title: 'Smells Like Teen Spirit',
		parts: [
			{ id: 'verse', at: 'line', words: ['load up on guns', 'im worse at what i do best', 'and i forget just why'] },
			{ id: 'prechorus', at: 'line', words: ['hello hello'] },
			{ id: 'chorus', at: 'line', words: ['with the lights out'] },
			// The same shout ends chorus 1 too, but only an 11-18 s riff follows it there.
			{ id: 'solo', at: 'after', words: ['my libido', 'yeah', 'yay', 'yey'], minGap: 25 }
		]
	},
	everyBreath: {
		artist: 'The Police', title: 'Every Breath You Take',
		parts: [
			{ id: 'bridge', at: 'line', words: ['since youve gone'] },
			{ id: 'refrain', at: 'line', words: ['ill be watching you'] }
		]
	},
	hotelCalifornia: {
		artist: 'Eagles', title: 'Hotel California',
		parts: [
			{ id: 'verse', at: 'line', words: ['on a dark desert highway', 'her mind is tiffany', 'mirrors on the ceiling'] },
			{ id: 'chorus', at: 'line', words: ['welcome to the hotel california'] },
			{ id: 'solo', at: 'after', words: ['you can never leave', 'check out any time you like', 'check out anytime you like'] }
		]
	},
	heyJude: {
		artist: 'The Beatles', title: 'Hey Jude',
		parts: [{ id: 'outro', at: 'after', words: ['better better better'] }]
	},
	outOfMyHead: {
		artist: 'Kylie Minogue', title: "Can't Get You Out of My Head",
		parts: [{ id: 'hook', at: 'line', words: ['la la la'] }]
	},
	stayinAlive: { artist: 'Bee Gees', title: "Stayin' Alive", titles: ['Staying Alive'], parts: [] },
	rockYou: { artist: 'Queen', title: 'We Will Rock You', parts: [] }
} as const satisfies Record<string, KnownSong>;
export type KnownSongId = keyof typeof KNOWN_SONGS;

export interface GlossaryTerm {
	id: TermId;
	/** A part of a song (can be a section label) or a word about sound in general. */
	kind: 'part' | 'sound';
	/** How the word is written in lyric markers and running text, lower case, beyond the localized
	 *  names in the dictionaries. */
	aliases: readonly string[];
	/** Written like this only as a lyric marker ("[Solo]"): in running text it is another word
	 *  ("an instrumental song", Spanish "solo" = only). */
	markers?: readonly string[];
	/** An everyday word too ("bridge", Portuguese "outro" = other): in running text it needs an
	 *  unmistakable music word beside it (glossary-text.ts). */
	everyday?: true;
	/** What "Listen to this" plays when the current song has no such part. `start` = from 0:00. */
	example: { song: KnownSongId; from: 'part' | 'start' };
}

export const GLOSSARY: readonly GlossaryTerm[] = [
	{ id: 'intro', kind: 'part', aliases: ['intro', 'introduction', '前奏', 'イントロ', '인트로', '전주'], example: { song: 'boundless', from: 'start' } },
	{ id: 'verse', kind: 'part', aliases: ['verse', 'verses', '主歌', 'aメロ', '벌스', 'estrofa', 'couplet', 'strophe', 'strofa', 'куплет'], example: { song: 'boundless', from: 'part' } },
	{ id: 'prechorus', kind: 'part', aliases: ['pre-chorus', 'prechorus', 'pre chorus', '導歌', '导歌', 'bメロ', '프리코러스', 'pré-refrain', 'pre-estribillo'], example: { song: 'teenSpirit', from: 'part' } },
	{ id: 'chorus', kind: 'part', aliases: ['chorus', 'choruses', '副歌', 'サビ', '후렴', '코러스', 'estribillo', 'refrão', 'ritornello', 'припев', 'nakarat'], example: { song: 'boundless', from: 'part' } },
	{ id: 'bridge', kind: 'part', aliases: ['bridge', '橋段', '桥段', '브릿지', 'puente', 'бридж'], everyday: true, example: { song: 'everyBreath', from: 'part' } },
	{ id: 'interlude', kind: 'part', aliases: ['interlude', '間奏', '间奏', '간주', 'interludio', 'interlúdio'], markers: ['instrumental', 'instrumental break'], example: { song: 'boundless', from: 'part' } },
	{ id: 'solo', kind: 'part', aliases: ['guitar solo', 'piano solo', 'sax solo', 'drum solo', '獨奏', '独奏'], markers: ['solo'], everyday: true, example: { song: 'teenSpirit', from: 'part' } },
	{ id: 'outro', kind: 'part', aliases: ['outro', 'coda', '尾奏', 'アウトロ', '아웃트로'], everyday: true, example: { song: 'heyJude', from: 'part' } },
	{ id: 'hook', kind: 'part', aliases: ['hook', 'hooks', '記憶點', '记忆点', '훅'], everyday: true, example: { song: 'outOfMyHead', from: 'part' } },
	{ id: 'refrain', kind: 'part', aliases: ['refrain', '疊句', '叠句'], example: { song: 'everyBreath', from: 'part' } },
	{ id: 'bpm', kind: 'sound', aliases: ['bpm', 'beats per minute', '拍速'], example: { song: 'stayinAlive', from: 'start' } },
	{ id: 'onset', kind: 'sound', aliases: ['onset', 'onsets', '起音'], everyday: true, example: { song: 'rockYou', from: 'start' } }
];

const BY_ID = new Map(GLOSSARY.map((g) => [g.id, g]));
export function getTerm(id: TermId): GlossaryTerm {
	return BY_ID.get(id) as GlossaryTerm;
}
export function isTermId(v: unknown): v is TermId {
	return typeof v === 'string' && BY_ID.has(v as TermId);
}
export const termKey = (id: TermId, field: 'name' | 'def' | 'listen'): TranslationKey =>
	`glossary.${id}.${field}` as TranslationKey;
export const academyHref = (id: TermId): string => `/academy/${id}`;
