// conv-524 LYRIC-RANK-EVAL — the MusicBrainz first-release tie-break (pure half + route helpers).
import { beforeAll, describe, expect, it } from 'vitest';
import { pickEarliest } from './lyric-original';
import { originalSearchUrl, toOriginalRows } from '$lib/proxy/mb-original';
import { ensureFoldReady } from '$lib/services/zh-convert';
import { normField } from '$lib/services/dedupe';

beforeAll(async () => {
	await ensureFoldReady();
});

const ask = (title: string, ...artists: string[]) => ({
	title,
	contenders: artists.map((artist) => ({ key: normField(artist), artist }))
});

describe('LYRIC-RANK-EVAL: pickEarliest (MusicBrainz first release)', () => {
	it('the contender with the strictly earliest recording of the title wins (繁/簡 folded)', () => {
		const rows = [
			{ a: '張杰', t: '我是一只小小鸟', d: '2013-03-01' },
			{ a: '趙傳', t: '我是一隻小小鳥', d: '1990-08' },
			{ a: '趙傳', t: '我是一只小小鸟', d: '1994' }
		];
		expect(pickEarliest(ask('我是一只小小鸟', '张杰', '赵传'), rows)).toBe('赵传');
	});
	it('a same-year tie answers null — no guess', () => {
		const rows = [
			{ a: 'A', t: 'Song', d: '1999-01' },
			{ a: 'B', t: 'Song', d: '1999-12' }
		];
		expect(pickEarliest(ask('Song', 'A', 'B'), rows)).toBeNull();
	});
	it('another title (當 vs 當天) never counts', () => {
		const rows = [
			{ a: '杜麗莎', t: '當天', d: '1983' },
			{ a: '動力火車', t: '當', d: '2004-04' }
		];
		expect(pickEarliest(ask('当', '杜丽莎', '动力火车'), rows)).toBe('动力火车');
	});
	it('a duet credit counts for each act in it', () => {
		const rows = [{ a: '李宗盛 & 任賢齊', t: '我是一隻小小鳥', d: '1999-06-25' }];
		expect(pickEarliest(ask('我是一只小小鸟', '任贤齐', '张杰'), rows)).toBe('任贤齐');
	});
	it('no data answers null', () => {
		expect(pickEarliest(ask('木纹', '洪卓立', '邓千荧'), [])).toBeNull();
	});
});

describe('LYRIC-RANK-EVAL: /api/musicbrainz/original helpers', () => {
	it('scopes the search to the title AND the contenders', () => {
		const u = decodeURIComponent(originalSearchUrl('我是一只小小鸟', ['张杰', '赵传']));
		expect(u).toContain('recording:"我是一只小小鸟" AND (artist:"张杰" OR artist:"赵传")');
	});
	it('keeps only confident, dated rows', () => {
		const rows = toOriginalRows({
			recordings: [
				{ title: 'X', score: 99, 'first-release-date': '1990-08', 'artist-credit': [{ name: '趙傳' }] },
				{ title: 'X', score: 50, 'first-release-date': '1980', 'artist-credit': [{ name: 'Low' }] },
				{ title: 'X', score: 99, 'artist-credit': [{ name: 'Undated' }] },
				{ title: 'X', score: 99, 'first-release-date': '1999', 'artist-credit': [{ name: 'A', joinphrase: ' & ' }, { name: 'B' }] }
			]
		});
		expect(rows).toEqual([
			{ a: '趙傳', t: 'X', d: '1990-08' },
			{ a: 'A & B', t: 'X', d: '1999' }
		]);
	});
	it('null (a failed MB call) is no rows', () => {
		expect(toOriginalRows(null)).toEqual([]);
	});
});
