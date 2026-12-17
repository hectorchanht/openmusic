// conv-524 LYRIC-RANK-EVAL (Dawn-App-Playbook §F "Lyric search: original artist, original song,
// rank one"). Three modes over ONE query set (lyric-rank-set.ts) and ONE scorer (lyric-rank.ts):
//
//  - GATE (default; in `pnpm test:gate`, so every deploy + CI push): replays the RECORDED live
//    search pools in lyric-rank-pools/ through the real ranker (rankSearchResults — the search
//    page's and voice's one ranker). Deterministic. A rank-1 miss is red.
//  - LIVE (LYRIC_EVAL_LIVE=1; the nightly workflow): fetches each query's pool from the deployed
//    edge (VITE_API_BASE=https://openmusic.lol) through the real searchAll, ranks it, writes a JSON
//    report to LYRIC_EVAL_OUT, and is red on any rank-1 miss — upstream catalogs drift nightly
//    even when our code does not.
//  - CAPTURE (LYRIC_EVAL_CAPTURE=1): records the live pools into lyric-rank-pools/ (new cases).
//
// FAILING-IF-BROKEN: the seeded cover-first fixture below must stay red-capable — the eval must
// call a cover-first ranking a miss, and the ranker must lift the original over a cover that the
// upstreams put first.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LYRIC_CASES, type LyricCase } from './lyric-rank-set';
import { evaluateCase, summarize, type CaseResult } from './lyric-rank';
import { rankSearchResults, lyricOriginalAsk } from '$lib/services/search-rank';
import { pickEarliest, resolveLyricOriginal } from '$lib/services/lyric-original';
import { originalSearchUrl, toOriginalRows, type MbOriginalRow } from '$lib/proxy/mb-original';
import { mbFetch } from '$lib/proxy/musicbrainz-shared';
import { ensureFoldReady } from '$lib/services/zh-convert';
import type { Track } from '$lib/sources/types';

const HERE = dirname(fileURLToPath(import.meta.url));
const POOLS = join(HERE, 'lyric-rank-pools');
const LIVE = process.env.LYRIC_EVAL_LIVE === '1';
const CAPTURE = process.env.LYRIC_EVAL_CAPTURE === '1';

/** The fields the ranker reads — a recorded pool keeps only these (no urls, no covers). */
type PoolRow = Pick<Track, 'uid' | 'source' | 'songid' | 'title' | 'artist' | 'album' | 'duration'>;

function slim(t: Track): PoolRow {
	const r: PoolRow = { uid: t.uid, source: t.source, songid: t.songid, title: t.title, artist: t.artist, album: t.album };
	if (typeof t.duration === 'number') r.duration = t.duration;
	return r;
}

function asTracks(rows: PoolRow[]): Track[] {
	return rows.map(
		(r) =>
			({
				cover: null,
				audioUrl: null,
				lrc: null,
				lrcUrl: null,
				detailsLoaded: false,
				quality: null,
				qualityLabel: null,
				keyword: '',
				displayIndex: 0,
				...r
			}) as Track
	);
}

/**
 * The search page's settle path, verbatim in shape: ask (split lyric pool only) → the MusicBrainz
 * original pick → THE ranker with that hint. `mb` = the recorded /api/musicbrainz/original rows.
 */
function rankCase(c: LyricCase, pool: PoolRow[], mb: MbOriginalRow[] = []): CaseResult {
	const raw = asTracks(pool);
	const ask = lyricOriginalAsk(raw, c.query);
	const hint = ask ? pickEarliest(ask, mb) : null;
	return evaluateCase(c, rankSearchResults(raw, c.query, undefined, hint).tracks);
}

async function livePool(query: string): Promise<PoolRow[]> {
	vi.stubEnv('VITE_API_BASE', process.env.LYRIC_EVAL_ORIGIN || 'https://openmusic.lol');
	const { searchAll } = await import('$lib/services/catalog');
	const r = await searchAll(query);
	return r.interleaved.map(slim);
}

beforeAll(async () => {
	await ensureFoldReady();
});

describe.runIf(!LIVE && !CAPTURE)('LYRIC-RANK-EVAL: recorded pools, original at rank 1 (conv-524)', () => {
	for (const c of LYRIC_CASES) {
		it(`${c.id}: "${c.query}" → ${c.artists[0]} — ${c.titles[0]} at rank 1`, () => {
			const file = join(POOLS, `${c.id}.json`);
			// A case without a recorded pool is a red, not a skip: the set and the pools ship together.
			expect(existsSync(file), `no recorded pool for ${c.id} — run LYRIC_EVAL_CAPTURE=1`).toBe(true);
			const rec = JSON.parse(readFileSync(file, 'utf8'));
			const res = rankCase(c, rec.pool, rec.mb ?? []);
			expect(res, `rank-1 miss: top1 ${res.top1}, original at ${res.originalRank || 'absent'}`).toMatchObject({ pass: true });
		});
	}
});

describe.runIf(!LIVE && !CAPTURE)('LYRIC-RANK-EVAL: failing-if-broken (seeded cover-first)', () => {
	const c: LyricCase = { id: 'seed', query: '天青色等煙雨而我在等你', artists: ['周杰倫'], titles: ['青花瓷'] };
	const row = (source: string, id: string, artist: string, title: string, duration = 239): PoolRow =>
		({ uid: `${source}:${id}`, source, songid: id, artist, title, album: '', duration }) as PoolRow;

	it('the eval calls a cover-first ranking a miss', () => {
		const res = evaluateCase(c, [
			{ artist: '旺仔小乔', title: '青花瓷' },
			{ artist: '周杰倫', title: '青花瓷' }
		]);
		expect(res.pass).toBe(false);
		expect(res.originalRank).toBe(2);
	});

	it('the eval calls a live take of the original at rank 1 a miss', () => {
		expect(evaluateCase(c, [{ artist: '周杰倫', title: '青花瓷 (Live)' }]).pass).toBe(false);
	});

	it('a lyric video titled with the whole line never outranks the song itself', () => {
		// No unanimous original here (two acts, one source each), so only the lyric-title rule
		// stands between the upload and rank 1 — live 2026-12-17 such uploads were rank 1 for
		// 5 of 12 queries.
		const pool = [
			row('ytmusic', 'v1', 'RYANTAN95', '《青花瓷》天青色等烟雨，而我在等你。', 223),
			row('kugou', 'e1', '播音酷言', '第356集 天青色等烟雨而我在等你', 458),
			row('kuwo', '1', '周杰伦', '青花瓷'),
			row('kugou', '1', '旺仔小乔', '青花瓷')
		];
		const top = rankSearchResults(asTracks(pool), c.query).tracks[0];
		expect(top.title).toBe('青花瓷');
	});

	it('the ranker lifts the original over covers every upstream put first', () => {
		// Every source returns a cover at position 0 (the shape live kuwo/kugou lyric search
		// returns); the original sits lower on more sources — cross-source presence names it.
		const pool = [
			row('kuwo', '1', '旺仔小乔', '青花瓷'),
			row('kugou', '1', '戴羽彤', '青花瓷'),
			row('gdnetease', '1', '旺仔小乔', '青花瓷'),
			row('kuwo', '2', '周杰伦', '青花瓷'),
			row('kugou', '2', '周杰伦', '青花瓷'),
			row('gdnetease', '2', '周杰伦', '青花瓷'),
			row('ytmusic', '1', 'Jay Chou', '青花瓷 (Live)'),
			row('kuwo', '3', '某翻唱', '青花瓷（翻自 周杰伦）')
		];
		const ranked = rankSearchResults(asTracks(pool), c.query).tracks;
		expect(evaluateCase({ ...c, artists: ['周杰倫', '周杰伦'] }, ranked)).toMatchObject({ pass: true });
	});
});

describe.runIf(CAPTURE)('LYRIC-RANK-EVAL capture: record live pools', () => {
	it('records every case', async () => {
		mkdirSync(POOLS, { recursive: true });
		for (const c of LYRIC_CASES) {
			const pool = await livePool(c.query);
			// The MusicBrainz half, recorded through the route's own pure helpers (same query, same
			// reshape) so the replay sees exactly what /api/musicbrainz/original answers.
			const ask = lyricOriginalAsk(asTracks(pool), c.query);
			const mb = ask
				? toOriginalRows(await mbFetch(originalSearchUrl(ask.title, ask.contenders.map((x) => x.artist))))
				: [];
			writeFileSync(
				join(POOLS, `${c.id}.json`),
				JSON.stringify({ query: c.query, capturedAt: new Date().toISOString(), origin: 'https://openmusic.lol', ask, mb, pool }, null, 1) + '\n'
			);
			expect(pool.length).toBeGreaterThan(0);
		}
	}, 300_000);
});

describe.runIf(LIVE)('LYRIC-RANK-EVAL live (nightly): deployed edge pools, original at rank 1', () => {
	it('every case ranks the original first', async () => {
		const results: CaseResult[] = [];
		// One live attempt = the app's own settle path against today's upstreams. Upstreams flake
		// (a source errors, MusicBrainz 503s) — a flake is not a ranking miss, so a missed case is
		// retried twice, 8 s apart, before it counts. Three misses in a row is red.
		const attempt = async (c: LyricCase): Promise<CaseResult> => {
			try {
				const pool = await livePool(c.query);
				if (pool.length === 0) return { id: c.id, query: c.query, originalRank: 0, top1: '(empty pool: every source failed)', pass: false };
				// Live: the deployed edge route answers the split pools, exactly as the app asks it.
				const hint = await resolveLyricOriginal(lyricOriginalAsk(asTracks(pool), c.query), 20_000);
				return evaluateCase(c, rankSearchResults(asTracks(pool), c.query, undefined, hint).tracks);
			} catch (e) {
				return { id: c.id, query: c.query, originalRank: 0, top1: `(fetch failed: ${String(e)})`, pass: false };
			}
		};
		for (const c of LYRIC_CASES) {
			let res = await attempt(c);
			for (let i = 0; i < 2 && !res.pass; i++) {
				await new Promise((r) => setTimeout(r, 8000));
				res = { ...(await attempt(c)), retried: i + 1 } as CaseResult;
			}
			results.push(res);
		}
		const report = { ranAt: new Date().toISOString(), origin: process.env.LYRIC_EVAL_ORIGIN || 'https://openmusic.lol', summary: summarize(results), results };
		const out = process.env.LYRIC_EVAL_OUT;
		if (out) {
			mkdirSync(dirname(out), { recursive: true });
			writeFileSync(out, JSON.stringify(report, null, 1) + '\n');
		}
		console.log(JSON.stringify(report.summary), '\n' + results.map((r) => `${r.pass ? 'PASS' : 'MISS'} ${r.id} rank=${r.originalRank} top1=${r.top1}`).join('\n'));
		expect(results.filter((r) => !r.pass).map((r) => `${r.id}: top1 ${r.top1}, original at ${r.originalRank || 'absent'}`)).toEqual([]);
	}, 600_000);
});
