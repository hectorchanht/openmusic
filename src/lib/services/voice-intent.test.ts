import { describe, it, expect } from 'vitest';
import {
	normalizeIntent,
	parseIntentLocal,
	isConfidentLocal,
	wantsSeveral,
	resolveVoiceLang,
	speechRecognitionLang,
	whisperLanguage,
	ttsLang,
	intentSystemPrompt
} from './voice-intent';

describe('parseIntentLocal — quick-261122-voice rule fallback', () => {
	it.each([
		['暫停', 'pause'],
		['停一停', 'pause'],
		['pause', 'pause'],
		['Stop the music', 'pause'],
		['繼續播', 'resume'],
		['继续', 'resume'],
		['resume', 'resume'],
		['下一首', 'next'],
		['換歌啦', 'next'],
		['next song', 'next'],
		['上一首', 'previous'],
		['previous track', 'previous']
	])('%s → %s', (text, kind) => {
		expect(parseIntentLocal(text).kind).toBe(kind);
	});

	it.each([
		['隨機播放', 'shuffle_on'], ['shuffle off', 'shuffle_off'], ['取消隨機播放', 'shuffle_off'],
		['repeat this song', 'repeat_one'], ['唔好重播', 'repeat_off'], ['turn it up', 'volume_up'], ['細聲啲', 'volume_down'],
		['我鍾意呢首歌', 'like'], ['add this to my favourites', 'like'], ['將呢首加去我鍾意嘅歌', 'like'],
		['下載這首', 'download'], ['add this song to a playlist', 'add_to_playlist'], ['将这首歌加入歌单', 'add_to_playlist']
	])('%s → %s, without asking the AI', (text, kind) => {
		const intent = parseIntentLocal(text);
		expect(intent.kind).toBe(kind);
		expect(isConfidentLocal(text, intent)).toBe(true);
	});

	it.each(['Next To You', 'play Next To Me', 'Shake It Off', 'download hello', 'Loud', 'Pause Button Blues', 'Repeat After Me'])(
		'a title is not a command: %s',
		(text) => expect(isConfidentLocal(text, parseIntentLocal(text))).toBe(false)
	);

	it('several songs by one singer name the singer; a style stays a genre', () => {
		for (const text of ['播幾首張學友', '播張學友嗰幾首名曲', '張學友金曲', '播放几首張學友的歌']) {
			expect(parseIntentLocal(text)).toMatchObject({ kind: 'play_artist', query: '張學友' });
			expect(wantsSeveral(text)).toBe(true);
		}
		expect(parseIntentLocal('play greatest hits of Queen')).toMatchObject({ kind: 'play_artist', query: 'Queen' });
		expect(parseIntentLocal('播粵語金曲').kind).toBe('play_genre');
		expect(wantsSeveral('播張學友嘅歌')).toBe(false);
	});

	it.each(['Love It', 'Love the One', 'Last Song', 'The Last One'])('a title is not a command: %s', (text) =>
		expect(isConfidentLocal(text, parseIntentLocal(text))).toBe(false)
	);

	it.each([
		['Best of My Love', 'play_song', 'Best of My Love'],
		['Song of Joy', 'play_song', 'Song of Joy'],
		['play Chill Bill', 'play_song', 'Chill Bill'],
		['play some chill music', 'play_genre', '轻松 音乐'],
		['播啲金曲', 'play_genre', '80年代 粤语 金曲'],
		['80年代粵語金曲', 'play_genre', '80年代 粤语 金曲'],
		['播啲張學友金曲', 'play_artist', '張學友']
	])('names are neither cut nor invented: %s', (text, kind, query) =>
		expect(parseIntentLocal(text)).toMatchObject({ kind, query })
	);

	it('singer 嘅 title searches both words', () => {
		expect(parseIntentLocal('播張學友嘅吻別')).toMatchObject({ kind: 'play_song', query: '張學友 吻別' });
	});

	it('liked / history', () => {
		expect(parseIntentLocal('播我鍾意嘅歌').kind).toBe('play_liked');
		expect(parseIntentLocal('play my favourites').kind).toBe('play_liked');
		expect(parseIntentLocal('播返之前聽過嘅').kind).toBe('play_history');
		expect(parseIntentLocal('recently played').kind).toBe('play_history');
	});

	it('genres map to a CN-platform keyword', () => {
		expect(parseIntentLocal('我想聽粵劇')).toEqual({ kind: 'play_genre', query: '粤剧', answer: '' });
		expect(parseIntentLocal('播大戲啦').query).toBe('粤剧');
		expect(parseIntentLocal('play some 80s goldies').query).toBe('80年代 粤语 金曲');
	});

	it('play X strips the verb and particles', () => {
		expect(parseIntentLocal('播帝女花啦')).toEqual({ kind: 'play_song', query: '帝女花', answer: '' });
		expect(parseIntentLocal('幫我播一首月亮代表我的心')).toMatchObject({ kind: 'play_song', query: '月亮代表我的心' });
		expect(parseIntentLocal('Play Teresa Teng please')).toMatchObject({ kind: 'play_song', query: 'Teresa Teng' });
	});

	it('a bare name is a play request (the elderly user just says the title)', () => {
		expect(parseIntentLocal('帝女花')).toMatchObject({ kind: 'play_song', query: '帝女花' });
	});

	it('"X 嘅歌" is an artist request', () => {
		expect(parseIntentLocal('播張學友嘅歌')).toMatchObject({ kind: 'play_artist', query: '張學友' });
	});

	it('a question without a play verb is unknown (rules cannot answer)', () => {
		expect(parseIntentLocal('今日天氣點樣？').kind).toBe('unknown');
		expect(parseIntentLocal('who sang this?').kind).toBe('unknown');
	});

	it('empty → unknown', () => {
		expect(parseIntentLocal('').kind).toBe('unknown');
		expect(parseIntentLocal('  。 ').kind).toBe('unknown');
	});
});

describe('isConfidentLocal', () => {
	it('only short transport commands skip the AI', () => {
		expect(isConfidentLocal('暫停', parseIntentLocal('暫停'))).toBe(true);
		expect(isConfidentLocal('播帝女花', parseIntentLocal('播帝女花'))).toBe(false);
	});
});

describe('normalizeIntent — untrusted LLM JSON', () => {
	it('passes a valid intent', () => {
		expect(normalizeIntent({ kind: 'play_song', query: ' 帝女花 ', answer: 'x' })).toEqual({
			kind: 'play_song',
			query: '帝女花',
			answer: ''
		});
	});
	it('rejects unknown kinds / garbage', () => {
		expect(normalizeIntent({ kind: 'rm -rf', query: 'a' }).kind).toBe('unknown');
		expect(normalizeIntent(null).kind).toBe('unknown');
		expect(normalizeIntent('play').kind).toBe('unknown');
	});
	it('a query kind with an empty query is unknown', () => {
		expect(normalizeIntent({ kind: 'play_artist', query: '' }).kind).toBe('unknown');
	});
	it('answer needs text, and is capped', () => {
		expect(normalizeIntent({ kind: 'answer', answer: '' }).kind).toBe('unknown');
		expect(normalizeIntent({ kind: 'answer', answer: 'x'.repeat(900) }).answer.length).toBe(500);
	});
	it('controls drop stray query/answer', () => {
		expect(normalizeIntent({ kind: 'pause', query: 'zzz', answer: 'zzz' })).toEqual({ kind: 'pause', query: '', answer: '' });
	});
});

describe('language helpers', () => {
	it('auto → Cantonese for HK devices and zh-Hant UI, Mandarin for TW/CN, else English', () => {
		expect(resolveVoiceLang('auto', 'en', ['zh-HK'])).toBe('yue');
		expect(resolveVoiceLang('auto', 'zh-Hant', [])).toBe('yue');
		expect(resolveVoiceLang('auto', 'zh-Hant', ['zh-TW'])).toBe('cmn');
		expect(resolveVoiceLang('auto', 'zh-Hans', [])).toBe('cmn');
		expect(resolveVoiceLang('auto', 'en', ['en-US'])).toBe('en');
		expect(resolveVoiceLang('en', 'zh-Hant', ['zh-HK'])).toBe('en');
	});
	it('maps to recogniser / whisper / tts codes', () => {
		expect(speechRecognitionLang('yue', 'zh-Hant')).toBe('yue-Hant-HK');
		expect(speechRecognitionLang('cmn', 'zh-Hans')).toBe('zh-CN');
		expect(whisperLanguage('yue')).toBe('yue');
		expect(whisperLanguage('cmn')).toBe('zh');
		expect(ttsLang('yue', 'zh-Hant')).toBe('zh-HK');
		expect(ttsLang('en', 'en')).toBe('en');
		// conv-481: Mandarin read-aloud is a Taiwan voice for both scripts.
		expect(ttsLang('cmn', 'zh-Hans')).toBe('zh-TW');
		expect(ttsLang('en', 'zh-Hans')).toBe('zh-TW');
		expect(ttsLang('cmn', 'zh-Hant')).toBe('zh-TW');
	});
	it('prompt names the spoken language and every kind', () => {
		const p = intentSystemPrompt('yue');
		expect(p).toContain('Cantonese');
		for (const k of ['play_song', 'play_genre', 'play_liked', 'answer']) expect(p).toContain(k);
	});
});
