// CJK-MATCH-GATE (conv-668, Dawn-App-Playbook): matching ALWAYS normalises to Simplified, so the
// script a user types or reads in never changes what is found or in which order. The same song
// asked for in Traditional and in Simplified must give the identical match set in the identical
// order, on every seam a song query passes: the upstream fan-out, the search ranker, the ARTISTS
// row, the on-device library, the "no exact match" note and the automatic resolver.
//
// Real functions throughout; only the network edge (each source adapter) is stubbed. Rows mix both
// scripts on purpose: that is what the upstreams send, and a script-blind compare hides behind
// single-script rows.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { __clearSearchCache, resolveNameStub, searchAll } from './catalog';
import { deriveArtistTiles } from './artist-tiles';
import { searchLocalLibrary } from './local-search';
import { rankSearchResults } from './search-rank';
import { fuzzyArtistMatchesQuery, scoreMatch, VARIANT_KEYWORDS } from './score-match';
import { hasExactMatch } from './search-view';
import { ensureFoldReady, foldScript } from './zh-convert';
import { alignMeanings, pickGeniusHit } from './genius';
import { pickArtistTracks } from './voice-plan';
import { checkLyricText } from '$lib/proxy/community-lyrics';
import { pickBestArtistId } from '$lib/proxy/deezer-pick';
import { SOURCES } from '$lib/sources/registry';
import { makeUid, type SourceId, type Track } from '$lib/sources/types';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

useAutoAdvancingTimers();

const { readResolveCache } = vi.hoisted(() => ({ readResolveCache: vi.fn(async () => null) }));
vi.mock('$lib/services/resolve-cache-client', () => ({
	readResolveCache,
	registerServedResolve: vi.fn(),
	reportDeadUrl: vi.fn()
}));
vi.mock('$lib/stores/actionLog.svelte', () => ({ logAction: vi.fn() }));

const STUBBED: SourceId[] = ['netease', 'qq', 'kuwo', 'joox'];
const ONLY_STUBBED = Object.fromEntries(
	(Object.keys(SOURCES) as SourceId[]).map((id) => [id, STUBBED.includes(id)])
) as Partial<Record<SourceId, boolean>>;

let n = 0;
function mk(source: SourceId, artist: string, title: string, extra: Partial<Track> = {}): Track {
	const songid = `${source}${++n}`;
	return {
		uid: makeUid(source, songid), source, songid, title, artist, album: '', cover: null,
		audioUrl: null, lrc: null, lrcUrl: null, detailsLoaded: false, quality: null,
		qualityLabel: null, keyword: '', displayIndex: 1, duration: 230, ...extra
	};
}

/** What the four catalogs send back: Simplified on qq/netease/kuwo, Traditional on joox. */
const POOL: Track[] = [
	mk('netease', '群星', '周杰伦'),
	mk('netease', '周杰伦', '晴天'),
	mk('netease', '周杰伦', '晴天 (现场版)'),
	mk('qq', '周杰伦', '搁浅'),
	mk('qq', '群星', '说了再见 伴奏'),
	mk('kuwo', '周杰伦', '说了再见'),
	mk('kuwo', '姜涛', '蒙着嘴说爱你'),
	mk('joox', '周杰倫', '說了再見 (現場版)'),
	mk('joox', '周杰倫', '擱淺'),
	mk('joox', '姜濤', '鏡中鐘'),
	mk('joox', '周杰倫樂隊', '周杰倫')
];

/** The same request in the two scripts: [Traditional, Simplified]. */
const PAIRS: [string, string][] = [
	['周杰倫', '周杰伦'],
	['姜濤', '姜涛'],
	['周杰倫 擱淺', '周杰伦 搁浅'],
	['說了再見', '说了再见'],
	['說了再見 現場', '说了再见 现场'],
	['說了再見 周杰倫 現場版', '说了再见 周杰伦 现场版']
];

const ids = (rows: readonly { uid: string }[]) => rows.map((r) => r.uid);

beforeAll(async () => {
	expect(await ensureFoldReady()).toBe(true);
});
afterEach(() => {
	vi.restoreAllMocks();
	__clearSearchCache();
});

describe('CJK-MATCH-GATE — a Traditional and a Simplified query are one query', () => {
	it('the pairs really differ in script (the fixture bites)', () => {
		for (const [zht, zhs] of PAIRS) {
			expect(zht).not.toBe(zhs);
			expect(foldScript(zht)).toBe(zhs);
		}
	});

	for (const [zht, zhs] of PAIRS) {
		it(`search ranking: ${zht} = ${zhs}`, () => {
			const a = rankSearchResults(POOL, zht);
			const b = rankSearchResults(POOL, zhs);
			expect(ids(a.tracks)).toEqual(ids(b.tracks));
		});

		it(`ARTISTS row: ${zht} = ${zhs}`, () => {
			const a = rankSearchResults(POOL, zht);
			const b = rankSearchResults(POOL, zhs);
			expect(deriveArtistTiles(a.tracks, zht, a.fame).map((t) => t.name)).toEqual(
				deriveArtistTiles(b.tracks, zhs, b.fame).map((t) => t.name)
			);
		});

		it(`on-device library: ${zht} = ${zhs}`, () => {
			const hits = searchLocalLibrary(POOL, POOL.slice(5, 9), zhs);
			expect(ids(searchLocalLibrary(POOL, POOL.slice(5, 9), zht))).toEqual(ids(hits));
		});

		it(`"no exact match" note: ${zht} = ${zhs}`, () => {
			for (const row of POOL) expect(hasExactMatch([row], zht)).toBe(hasExactMatch([row], zhs));
		});
	}

	it('the on-device library finds a song saved in the other script', () => {
		const saved = [mk('qq', '周杰伦', '搁浅')];
		expect(searchLocalLibrary(saved, [], '周杰倫 擱淺')).toHaveLength(1);
	});

	it('an artist query leads with that artist whichever script the row or the query is in', () => {
		const top = (q: string) => foldScript(rankSearchResults(POOL, q).tracks[0].artist);
		expect(top('周杰倫')).toBe('周杰伦');
		expect(top('周杰伦')).toBe('周杰伦');
	});

	it('voice, Deezer, Genius and shared lyrics compare names script-blind too', () => {
		expect(ids(pickArtistTracks(POOL, '周杰倫'))).toEqual(ids(pickArtistTracks(POOL, '周杰伦')));
		const deezer = [{ id: 1, name: 'Tribute', nb_fan: 9000 }, { id: 2, name: '周杰倫', nb_fan: 5 }];
		expect(pickBestArtistId(deezer, '周杰伦')).toBe('2');
		expect(pickBestArtistId(deezer, '周杰倫')).toBe('2');
		const hit = { response: { hits: [{ type: 'song', result: { id: 7, title: '擱淺', url: 'https://genius.com/x', primary_artist: { name: '周杰倫' } } }] } };
		expect(pickGeniusHit(hit, '周杰伦', '搁浅')?.id).toBe(7);
		const note = [{ id: 3, fragment: '我只能永遠讀著對白', url: null, annotations: [] }];
		expect(alignMeanings(['我只能永远读着对白'], note).byLine.get(0)).toEqual([3]);
		const lrc = '[ar:周杰伦]\n' + Array.from({ length: 12 }, (_, i) => `[00:${10 + i * 4}.00]第${i}句歌词在这里`).join('\n');
		const asTraditional = checkLyricText(lrc, { artist: '周杰倫', title: '擱淺', durationSec: 60 });
		expect(asTraditional).toEqual(checkLyricText(lrc, { artist: '周杰伦', title: '搁浅', durationSec: 60 }));
		expect(asTraditional.ok).toBe(true);
	});

	it('every variant marker is recognised in Simplified, so a folded title cannot slip past', () => {
		for (const kw of VARIANT_KEYWORDS) expect(VARIANT_KEYWORDS).toContain(foldScript(kw));
	});

	it('a version typed in one script asks for the rows labelled in the other, both ways', () => {
		const row = (title: string) => ({ artist: '周杰伦', title, source: 'qq' as const, duration: 215 });
		for (const [asked, labelled] of [['告白氣球 現場版', '告白气球 现场版'], ['告白气球 现场版', '告白氣球 現場版']]) {
			const score = (q: string, c: string) => scoreMatch({ artist: '周杰伦', title: q }, row(c));
			expect(score(asked, labelled)).toBe(score(asked, asked));
			expect(score(asked, labelled)).toBe(score(labelled, labelled));
		}
	});

	it('an artist row matches a query typed in the other script, both ways', () => {
		expect(fuzzyArtistMatchesQuery('周杰倫', ['周杰伦'])).toBe(true);
		expect(fuzzyArtistMatchesQuery('周杰伦', ['周杰倫'])).toBe(true);
		expect(fuzzyArtistMatchesQuery('周杰倫', ['周华健'])).toBe(false);
	});

	it('the upstream fan-out sends every source the Simplified query and returns the same rows', async () => {
		for (const [zht, zhs] of PAIRS) {
			const sent: string[] = [];
			for (const id of STUBBED) {
				vi.spyOn(SOURCES[id], 'search').mockImplementation(async (kw: string) => {
					sent.push(`${id}:${kw}`);
					return POOL.filter((t) => t.source === id);
				});
			}
			__clearSearchCache();
			const a = await searchAll(zht, 1, ONLY_STUBBED);
			const askedInTraditional = sent.splice(0);
			__clearSearchCache();
			const b = await searchAll(zhs, 1, ONLY_STUBBED);
			expect(askedInTraditional).toEqual(STUBBED.map((id) => `${id}:${zhs}`).sort(bySent(sent)));
			expect(sent).toEqual(askedInTraditional);
			expect(ids(a.interleaved)).toEqual(ids(b.interleaved));
		}
	});

	it('the automatic resolver asks the same sources the same thing and picks the same row', async () => {
		const asks: Record<string, string[]> = {};
		const run = async (artist: string, title: string) => {
			const log: string[] = (asks[artist + title] = []);
			for (const id of Object.keys(SOURCES) as SourceId[]) {
				vi.spyOn(SOURCES[id], 'search').mockImplementation(async (kw: string) => {
					log.push(`${id}:${kw}`);
					return POOL.filter((t) => t.source === id).map((t) => ({ ...t }));
				});
				vi.spyOn(SOURCES[id], 'resolve').mockImplementation(async (t: Track) => ({
					...t, audioUrl: `https://x/${t.uid}.mp3`, detailsLoaded: true
				}));
			}
			__clearSearchCache();
			return resolveNameStub(artist, title);
		};
		const a = await run('周杰倫', '擱淺');
		const b = await run('周杰伦', '搁浅');
		expect(a?.uid).toBeTruthy();
		expect(a?.uid).toBe(b?.uid);
		expect(asks['周杰倫擱淺']).toEqual(asks['周杰伦搁浅']);
	});
});

/** Order STUBBED the way the registry launched them, so the assertion is about the text sent. */
function bySent(sent: string[]) {
	return (x: string, y: string) => sent.indexOf(x) - sent.indexOf(y);
}
