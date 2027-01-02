// RESOLVER-RULES-GATE — Hector's resolver rules (Dawn-App-Playbook conv-753…756), on the real
// registry, catalog and fallback with only the adapters' network calls faked.
//   conv-753 rank sources by measured speed + quality, not by a fixed list
//   conv-754 titles match fuzzily (script, width, accent, case, space), never another song
//   conv-755 the original singer's recording wins
//   conv-756 a bilingual title is searched by its CJK half alone, except where the full string works
// conv-751 is pinned in player.svelte.test.ts, conv-757 in traffic/conductor.test.ts + downloads.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOURCES } from '$lib/sources/registry';
import type { SourceId, Track } from '$lib/sources/types';
import { makeUid } from '$lib/sources/types';
import { __resetSourceRank, rankSources, recordSource } from '$lib/sources/source-rank';
import { searchAll, resolveNameStub, __clearSearchCache } from './catalog';
import { fallbackOrder, tryFallback } from './fallback';
import { fetchVariants, __clearVariantsCache } from './variants';
import { dedupeBest, sameSongStrings } from './dedupe';
import { isAutoAcceptable } from './song-variant';

const row = (source: SourceId, id: string, artist: string, title: string, over: Partial<Track> = {}): Track => ({
	uid: makeUid(source, id),
	source,
	songid: id,
	title,
	artist,
	album: 'Album',
	cover: 'https://img/c.jpg',
	audioUrl: null,
	lrc: '[00:01.00]x',
	lrcUrl: null,
	detailsLoaded: false,
	quality: null,
	qualityLabel: null,
	duration: 240,
	keyword: '',
	displayIndex: 1,
	...over
});

/** Every adapter answers from `pools`; the queries each one received are returned. */
function fakeSources(pools: Partial<Record<SourceId, (q: string) => Track[]>> = {}) {
	const asked = new Map<SourceId, string[]>();
	for (const id of Object.keys(SOURCES) as SourceId[]) {
		vi.spyOn(SOURCES[id], 'search').mockImplementation(async (q: string) => {
			asked.set(id, [...(asked.get(id) ?? []), q]);
			return pools[id]?.(q) ?? [];
		});
		vi.spyOn(SOURCES[id], 'resolve').mockImplementation(async (t: Track) => ({
			...t,
			audioUrl: `https://cdn/${t.uid}.mp3`,
			detailsLoaded: true
		}));
	}
	return asked;
}

beforeEach(() => {
	__clearSearchCache();
	__clearVariantsCache();
	__resetSourceRank();
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const CN: SourceId[] = ['joox', 'kuwo', 'kugou', 'qq', 'netease', 'migu'];

describe('RESOLVER-RULES-GATE conv-756: bilingual titles search the CJK half alone', () => {
	it('failover: no CN source is ever sent the full bilingual string', async () => {
		const asked = fakeSources();
		await tryFallback(row('ytmusic', 'y1', '陳柏宇', '車匙 - Car-Key'), undefined);
		for (const id of CN) {
			expect(asked.get(id), id).toBeTruthy();
			for (const q of asked.get(id)!) expect(q, id).not.toMatch(/car/i);
		}
	});

	it('a Latin credit is dropped first, then tried with the CJK half; still never the full string', async () => {
		const asked = fakeSources();
		await resolveNameStub('Jason Chan', '車匙 - Car-Key');
		expect(asked.get('joox')).toEqual(['车匙', 'Jason Chan 车匙']);
	});

	it('the cross-source lookup sends CN sources the CJK half and YouTube Music the full string', async () => {
		const asked = fakeSources();
		await fetchVariants(row('ytmusic', 'y2', '陳柏宇', '車匙 - Car-Key'));
		for (const id of CN) expect(asked.get(id), id).toEqual(['陈柏宇 车匙']);
		expect(asked.get('ytmusic')).toEqual(['陈柏宇 车匙 - Car-Key']);
	}, 15_000);

	it('a plain title and a typed search go out as written', async () => {
		const asked = fakeSources();
		await tryFallback(row('ytmusic', 'y3', 'Adele', 'Hello'), undefined);
		expect(new Set(asked.get('joox'))).toEqual(new Set(['Adele Hello']));
		await searchAll('周杰伦 Mojito', 1, { joox: true, kuwo: false });
		expect(asked.get('joox')).toContain('周杰伦 Mojito');
	}, 15_000);
});

describe('RESOLVER-RULES-GATE conv-754: fuzzy title match', () => {
	it.each([
		['case', 'HELLO World', 'hello world'],
		['spaces', '車 匙', '車匙'],
		['punctuation', "Don't Stop", 'dont stop'],
		['script fold', '顏色', '颜色'],
		['full width', 'ＢＡＢＹ　ＳＯＮＧ', 'Baby Song'],
		['accents', 'Déjà Vu', 'Deja Vu'],
		['bilingual half', '車匙 - Car-Key', '車匙']
	])('%s', (_n, a, b) => {
		expect(sameSongStrings('Singer', a, 'singer', b)).toBe(true);
		expect(sameSongStrings('singer', b, 'Singer', a)).toBe(true);
		expect(isAutoAcceptable({ artist: 'Singer', title: a }, { artist: 'singer', title: b })).toBe(true);
	});

	it.each([
		['擱淺', '說了再見'],
		['Hello', 'Hello Again'],
		['が', 'か'],
		['我的 baby', '你的 baby']
	])('%s is not %s', (a, b) => {
		expect(sameSongStrings('Singer', a, 'Singer', b)).toBe(false);
	});
});

describe('RESOLVER-RULES-GATE conv-755: the original singer wins', () => {
	const target = row('ytmusic', 'y4', '周杰倫', '說了再見');

	it('a cover on the first source loses to the original on a later one', async () => {
		fakeSources({
			joox: () => [row('joox', 'cover', '阿傑', '說了再見')],
			migu: () => [row('migu', 'orig', '周杰倫', '說了再見')]
		});
		expect((await tryFallback(target, undefined))?.uid).toBe('migu:orig');
		__clearSearchCache();
		expect((await resolveNameStub(target.artist, target.title))?.uid).toBe('migu:orig');
	});

	it('only covers anywhere: nothing is played in its name', async () => {
		fakeSources(Object.fromEntries(CN.map((id) => [id, () => [row(id, 'c', '阿傑', '說了再見')]])));
		expect(await tryFallback(target, undefined)).toBeNull();
	});
});

describe('RESOLVER-RULES-GATE conv-753: rank by measured speed and quality', () => {
	const probe = (id: SourceId, ms: number, quality: number) => {
		for (let i = 0; i < 6; i++) recordSource(id, { search: ms, resolve: ms, quality });
	};

	it('with nothing measured, the walk starts from the product order', () => {
		expect(fallbackOrder('kuwo').slice(0, 3)).toEqual(['joox', 'kugou', 'qq']);
	});

	it('probe timings reorder the ladder, the tier-1 set and the search tie-break', () => {
		probe('joox', 4000, 1);
		probe('netease', 150, 1);
		const order = fallbackOrder('kuwo');
		expect(order[0]).toBe('netease');
		expect(order.indexOf('joox')).toBeGreaterThan(order.indexOf('migu'));
		const same = (s: SourceId) => row(s, '1', 'A', 'B');
		expect(dedupeBest([same('joox'), same('netease')])[0].source).toBe('netease');
	});

	it('quality counts as much as speed: a fast source that returns no audio sinks', () => {
		probe('joox', 200, 0);
		probe('qq', 900, 1);
		expect(rankSources(['joox', 'qq'])).toEqual(['qq', 'joox']);
	});

	it('equally good probes keep JOOX ahead of QQ (conv-755)', () => {
		probe('joox', 300, 1);
		probe('qq', 300, 1);
		expect(rankSources(['qq', 'netease', 'joox']).slice(0, 2)).toEqual(['joox', 'qq']);
	});

	it('a fast user-upload or ringtone source never passes a full catalog', () => {
		probe('suyin', 50, 1);
		probe('migu', 5000, 0.6);
		expect(rankSources(['suyin', 'migu'])).toEqual(['migu', 'suyin']);
	});

	it('an explicit preferred source still leads', () => {
		probe('netease', 100, 1);
		expect(fallbackOrder('kuwo', 'qq')[0]).toBe('qq');
	});

	it('a cut-off call can only slow a source down; a memo hit is not a measurement', () => {
		const before = rankSources(['joox', 'kuwo']);
		for (let i = 0; i < 6; i++) recordSource('kuwo', { resolve: 100, cut: true });
		for (let i = 0; i < 6; i++) recordSource('kuwo', { resolve: 2 });
		expect(rankSources(['joox', 'kuwo'])).toEqual(before);
		for (let i = 0; i < 6; i++) recordSource('joox', { resolve: 9000, cut: true });
		expect(rankSources(['joox', 'kuwo'])).toEqual(['kuwo', 'joox']);
	});

	it('a bad day is forgotten after 24 h', () => {
		vi.useFakeTimers();
		probe('joox', 9000, 0);
		expect(rankSources(['joox', 'qq'])[0]).toBe('qq');
		vi.advanceTimersByTime(25 * 60 * 60_000);
		expect(rankSources(['joox', 'qq'])[0]).toBe('joox');
	});

	it('real searches and resolves feed the ranking', async () => {
		fakeSources({ joox: () => [row('joox', '1', 'A', 'B')], migu: () => [row('migu', '1', 'A', 'B')] });
		const slow = (ms: number) => new Promise((r) => setTimeout(r, ms));
		vi.mocked(SOURCES.joox.resolve).mockImplementation(async (t) => (await slow(30), { ...t, audioUrl: null }));
		for (let i = 0; i < 4; i++) {
			__clearSearchCache();
			expect((await resolveNameStub('A', 'B'))?.source).toBe('migu');
		}
		expect(fallbackOrder('kuwo').indexOf('joox')).toBeGreaterThan(0);
	}, 15_000);
});
