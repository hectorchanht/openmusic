// quick-261210-fame (board todo openmusic-search-ranking-fame-first-2026-11-23, Hector 2026-11-23
// screenshot): "god plan" put a namesake cover act ("God's Plan — God's Plan") first and Drake's
// original third; the ARTISTS row had no Drake. Fixtures mirror the LIVE per-source payloads
// captured 2026-12-10 (each source's own order kept — that order is the fame signal).
import { describe, it, expect, beforeAll } from 'vitest';
import { warmScript } from '$lib/services/zh-convert';
import { rankSearchResults } from '$lib/services/search-rank';
import { buildFameIndex } from '$lib/services/fame';
import { deriveArtistTiles } from '$lib/services/artist-tiles';
import { makeUid, type SourceId, type Track } from '$lib/sources/types';

let n = 0;
function row(source: SourceId, title: string, artist: string): Track {
	const id = `r${n++}`;
	return {
		uid: makeUid(source, id), source, songid: id, title, artist, album: '', cover: null,
		audioUrl: null, lrc: null, lrcUrl: null, detailsLoaded: false, quality: null,
		qualityLabel: null, keyword: 'x', displayIndex: 0
	};
}

/** Round-robin interleave like searchAll: per-source order is preserved. */
function interleave(lists: Track[][]): Track[] {
	const out: Track[] = [];
	for (let i = 0; i < Math.max(...lists.map((l) => l.length)); i++) for (const l of lists) if (l[i]) out.push(l[i]);
	return out;
}

beforeAll(async () => {
	await warmScript('zh-Hans');
});

// Live 2026-12-10 "god plan" shape (+ the screenshot's "God's Plan — God's Plan" namesake act).
function godsPlanPool(): Track[] {
	return interleave([
		[row('kugou', 'One More Tomorrow', "God's Plan"), row('kugou', "God's Plan (Explicit)", 'Drake'), row('kugou', "God's Plan", '$Gold'), row('kugou', "God's Plan", 'DJ任性')],
		[row('bandcamp', "God's Plan", 'Sinbad'), row('bandcamp', "God's Plan", 'ASIN'), row('bandcamp', "God's Plan", 'Icyboi P.')],
		[row('ytmusic', "God's Plan", "God's Plan"), row('ytmusic', "God's Plan", 'Drake'), row('ytmusic', "God's Plan (feat. NX L1MIT)", 'J.List')],
		[row('kuwo', "God's Plan (Explicit)", 'Drake'), row('kuwo', "God's Plan", 'Art-C the Avant-God')],
		[row('migu', "God's Plan", '蒲慧慧'), row('migu', 'Ni får Aldrig ner', "God's Plan")],
		[row('qq', "God's Plan (Explicit)", 'Drake'), row('qq', "God's Plan (Single Version)", '$Gold')]
	]);
}

describe('FAME-GATE fame tie-break (quick-261210-fame)', () => {
	it('GATE: "god plan" → Drake\'s God\'s Plan is top-1 (was: namesake act first, Drake #3)', () => {
		const { tracks } = rankSearchResults(godsPlanPool(), 'god plan');
		expect(tracks[0].artist).toBe('Drake');
		expect(tracks[0].title).toMatch(/God's Plan/);
	});

	it('"God\'s Plan" (exact spelling) → Drake top-1 too', () => {
		expect(rankSearchResults(godsPlanPool(), "God's Plan").tracks[0].artist).toBe('Drake');
	});

	it('artist == query namesake (low fame) sinks below the famous original', () => {
		const { tracks } = rankSearchResults(godsPlanPool(), 'god plan');
		const drake = tracks.findIndex((t) => t.artist === 'Drake');
		const namesakes = tracks.map((t, i) => [t, i] as const).filter(([t]) => t.artist === "God's Plan");
		expect(namesakes.length).toBeGreaterThan(0);
		for (const [, i] of namesakes) expect(i).toBeGreaterThan(drake);
	});

	it('ARTISTS row: Drake leads; the namesake "God\'s Plan" tile does not', () => {
		const pool = godsPlanPool();
		const { tracks, fame } = rankSearchResults(pool, 'god plan');
		const tiles = deriveArtistTiles(tracks, 'god plan', fame);
		expect(tiles[0].name).toBe('Drake');
		expect(tiles.findIndex((t) => t.name === "God's Plan")).toBeGreaterThan(0);
	});

	it('GATE (screenshot-QA spec): query "drake" — equal match score, the multi-source Drake hit beats a one-source bootleg listed first', () => {
		// Both rows: artist Drake (same artist credit + intent), titles long enough that title
		// proximity is 0 for both — an EXACT score tie. Pre-fix, interleave order (bandcamp's
		// bootleg first) decided; fame (3 sources at native #0) must.
		const pool = interleave([
			[row('bandcamp', 'Passionfruit', 'Drake')],
			[row('qq', 'Hotline Bling', 'Drake')],
			[row('kuwo', 'Hotline Bling', 'Drake')],
			[row('ytmusic', 'Hotline Bling', 'Drake')]
		]);
		const { tracks } = rankSearchResults(pool, 'drake');
		expect(tracks[0].artist).toBe('Drake');
		expect(tracks[0].title).toBe('Hotline Bling');
	});

	it('"shape of you" → Ed Sheeran original beats karaoke/cover acts', () => {
		const pool = interleave([
			[row('bandcamp', 'Shape of You', 'Kids Party Band'), row('bandcamp', 'Shape of You', 'Ed Sheeran')],
			[row('ytmusic', 'Shape of You', 'Shape of You'), row('ytmusic', 'Shape of You', 'Ed Sheeran')],
			[row('qq', 'Shape of You', 'Ed Sheeran'), row('qq', 'Shape of You', 'J.Fla')],
			[row('kuwo', 'Shape of You', 'Ed Sheeran')],
			[row('migu', 'Shape of You', 'Karaoke Hits')]
		]);
		expect(rankSearchResults(pool, 'shape of you').tracks[0].artist).toBe('Ed Sheeran');
	});

	it('"bohemian rhapsody" → Queen original #1', () => {
		const pool = interleave([
			[row('bandcamp', 'Bohemian Rhapsody', 'The Tribute Orchestra')],
			[row('migu', 'Bohemian Rhapsody', 'Panic Covers'), row('migu', 'Bohemian Rhapsody', 'Queen')],
			[row('qq', 'Bohemian Rhapsody', 'Queen')],
			[row('kuwo', 'Bohemian Rhapsody', 'Queen')],
			[row('ytmusic', 'Bohemian Rhapsody', 'Queen')]
		]);
		expect(rankSearchResults(pool, 'bohemian rhapsody').tracks[0].artist).toBe('Queen');
	});

	it('no regression: "blue bigbang" → BLUE / BIGBANG #1 (quick-261116-srchrank)', () => {
		const pool = interleave([
			[row('ytmusic', 'Hotspur Stadium, London', 'Dana'), row('ytmusic', 'Blue Groove', 'Bangbang123')],
			[row('qq', '하루하루 Haru Haru', 'BIGBANG'), row('qq', 'LAST DANCE', 'BIGBANG'), row('qq', 'BANG BANG BANG', 'BIGBANG'), row('qq', 'BIGBANG - BLUE M/V', 'BIGBANG')],
			[row('joox', 'BLUE', 'BIGBANG')]
		]);
		expect(rankSearchResults(pool, 'blue bigbang').tracks[0].title).toBe('BLUE');
		expect(rankSearchResults(pool, 'bigbang blue').tracks[0].title).toBe('BLUE');
	});

	it('real artist-name query keeps artist intent: "drake" songs outrank a title-collision', () => {
		const pool = interleave([
			[row('bandcamp', 'Drake', 'Some Indie')],
			[row('qq', 'Hotline Bling', 'Drake')],
			[row('kuwo', 'Passionfruit', 'Drake')]
		]);
		expect(rankSearchResults(pool, 'drake').tracks[0].artist).toBe('Drake');
	});
});

describe('buildFameIndex (quick-261210-fame)', () => {
	it('song fame: more sources and higher native positions score higher; zero network', () => {
		const fame = buildFameIndex(godsPlanPool());
		const drake = fame.song('Drake', "God's Plan");
		expect(drake).toBeGreaterThan(fame.song('Sinbad', "God's Plan"));
		expect(fame.songSources('Drake', "God's Plan (Explicit)")).toBe(4);
		expect(fame.artist('Drake')).toBeGreaterThan(fame.artist("God's Plan"));
	});

	it('empty pool is neutral', () => {
		const fame = buildFameIndex([]);
		expect(fame.song('a', 'b')).toBe(0);
		expect(fame.artist('a')).toBe(0);
	});
});

// Spec #4 seam pin (structural, the house no-jsdom technique): the search page, its ARTISTS row
// and voice's top-1 all rank through rankSearchResults — a second ranker would let voice play a
// different song than the list shows.
import { readFileSync } from 'node:fs';
describe('FAME-GATE ONE ranking path (quick-261210-fame spec #4)', () => {
	const page = readFileSync('src/routes/(app)/search/+page.svelte', 'utf-8');
	const voice = readFileSync('src/lib/stores/voice.svelte.ts', 'utf-8');
	it('search page ranks via rankSearchResults and derives tiles with its fame', () => {
		expect(page).toContain('rankSearchResults(raw, query');
		expect(page).toContain('deriveArtistTiles(rows, query, lastFame)');
		expect(page).not.toMatch(/computeSetContext\(|scoreMatch\(/);
	});
	it('voice search returns rankSearchResults order (top-1 = what plays)', () => {
		// conv-524: + the split-lyric-pool MusicBrainz hint, the same one the page applies.
		expect(voice).toMatch(/return rankSearchResults\(latest, query, settings\.preferredSource, hint\)\.tracks/);
		expect(voice).toMatch(/const hint = await resolveLyricOriginal\(lyricOriginalAsk\(latest, query, settings\.preferredSource\)\)/);
		expect(voice).not.toMatch(/return dedupeBest\(/);
	});
	it('LYRIC-RANK-EVAL: the page resolves the lyric original BEFORE its terminal ranking (conv-524)', () => {
		expect(page).toContain('rankSearchResults(raw, query, settings.preferredSource, lyricHint)');
		const ask = page.indexOf('lyricHint = await resolveLyricOriginal(lyricOriginalAsk(interleaved, kw');
		const settle = page.indexOf('results = rankList(interleaved, kw);');
		expect(ask).toBeGreaterThan(-1);
		expect(settle).toBeGreaterThan(ask);
	});
});
