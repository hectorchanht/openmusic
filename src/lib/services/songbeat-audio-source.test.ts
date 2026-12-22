// quick-261130-audiogen: the browser half's pure seams — which bytes get analysed, and how.
import { describe, it, expect } from 'vitest';
import { analysisUrls, downmix } from './songbeat-audio-source';
import { parseSongBeatSettings, DEFAULT_SONGBEAT_SETTINGS } from './songbeat';
import { readFileSync } from 'node:fs';

describe('analysisUrls — analyse the bytes the user hears', () => {
	it('prefers the local blob, then the attached URL, then proxy, then audioUrl', () => {
		expect(analysisUrls('blob:https://x/1', { audioUrl: 'https://cdn/a.mp3', proxyUrl: '/api/p?a' })).toEqual([
			'blob:https://x/1',
			'/api/p?a',
			'https://cdn/a.mp3'
		]);
		expect(analysisUrls('https://cdn/a.mp3', { audioUrl: 'https://cdn/a.mp3', proxyUrl: '/api/p?a' })).toEqual([
			'https://cdn/a.mp3',
			'/api/p?a'
		]);
	});
	it('skips HLS playlists, junk and empties', () => {
		expect(analysisUrls('https://x/live.m3u8?sig=1', { audioUrl: null, proxyUrl: undefined })).toEqual([]);
		expect(analysisUrls('', null)).toEqual([]);
		expect(analysisUrls('data:audio/mp3;base64,AAA', { audioUrl: 'https://cdn/b.m4a' })).toEqual(['https://cdn/b.m4a']);
	});
});

describe('downmix', () => {
	it('averages channels; mono passes through', () => {
		const m = new Float32Array([1, 2]);
		expect(downmix([m])).toBe(m);
		expect(Array.from(downmix([new Float32Array([1, 0]), new Float32Array([0, 1])]))).toEqual([0.5, 0.5]);
	});
});

describe('music-only setting', () => {
	it('defaults off, persists, never-throws', () => {
		expect(DEFAULT_SONGBEAT_SETTINGS.musicOnly).toBe(false);
		expect(parseSongBeatSettings(JSON.stringify({ musicOnly: true })).musicOnly).toBe(true);
		expect(parseSongBeatSettings(JSON.stringify({ musicOnly: 'yes' })).musicOnly).toBe(false);
		expect(parseSongBeatSettings('{bad').musicOnly).toBe(false);
	});
});

describe('NpGame wiring (structural pins — the game must stay music-driven)', () => {
	const src = readFileSync(new URL('../components/NpGame.svelte', import.meta.url), 'utf8');
	it('precomputes: no run while analysing', () => {
		expect(src).toMatch(/if \(phase === 'analyzing' \|\| phase === 'idle'\) return;/);
	});
	it('passes the features into the ONE generateChart', () => {
		expect(src).toMatch(/generateChart\(lines, player\.duration, beat\.difficulty, songHash, undefined, feats\)/);
	});
	it('music-only drops the lyric input, never a second generator', () => {
		// quick-261210-sbtime: the lyric input is the lines moved onto the audio clock.
		expect(src).toMatch(/const lines = musicOnly \? \[\] : chartLines;/);
	});
	it('fallback is labelled, never silent', () => {
		expect(src).toContain("t('songbeat.audioUnavailable')");
		expect(src).toContain("t('songbeat.analyzing')");
	});
});
