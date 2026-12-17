// MusicBrainz "who recorded this song FIRST?" edge proxy — conv-524 (Dawn-App-Playbook §F
// "Lyric search: original artist, original song, rank one").
//
// The search ranker elects a lyric search's original artist from the result pool alone when the
// pool is unanimous (score-context electLyricOriginal). When it is SPLIT — a cover the CN
// catalogs rank first vs the original on fewer sources (live 2026-12-17: 我是一隻小小鳥 → 張杰's
// TV-show cover on kuwo #1, 趙傳's 1990 original on 2 sources) — the pool cannot know which came
// first. MusicBrainz can: every recording carries its `first-release-date`. This route answers
// with the dated recordings of ONE title by the ranker's contenders (≤ 6 artists), and the client
// (services/lyric-original) picks the earliest. MB's search analyzer folds 繁/簡 itself
// (`赵传` finds `趙傳`), so the raw strings go straight through.
//
// Never throws; a failure answers { recordings: [] } uncached (a 503-exhausted retry must not be
// pinned). An answered search is cached 24h — first-release dates are effectively immutable.
import type { RequestHandler } from './$types';
import { jsonResponse, corsPreflight } from '$lib/proxy/http';
import { edgeCache } from '$lib/proxy/edge-cache';
import { mbFetch } from '$lib/proxy/musicbrainz-shared';
import {
	cleanTerm,
	originalSearchUrl,
	toOriginalRows,
	EMPTY_ORIGINAL as EMPTY,
	MAX_ARTISTS,
	type MbOriginalBody,
	type MbRecording
} from '$lib/proxy/mb-original';

const TTL = 86400;

export const OPTIONS: RequestHandler = ({ request }) => corsPreflight(request);

export const GET: RequestHandler = async ({ url, request }) => {
	const origin = request.headers.get('origin');
	const title = cleanTerm(url.searchParams.get('title') ?? '');
	const artists = (url.searchParams.get('artists') ?? '')
		.split('|')
		.map(cleanTerm)
		.filter(Boolean)
		.slice(0, MAX_ARTISTS);
	if (!title || artists.length === 0) return jsonResponse(EMPTY, origin);

	const cache = edgeCache();
	const cacheReq = new Request(url.toString());
	if (cache) {
		const hit = await cache.match(cacheReq);
		if (hit) return jsonResponse((await hit.json()) as MbOriginalBody, origin, { ttl: TTL });
	}
	const data = await mbFetch<{ recordings?: MbRecording[] }>(originalSearchUrl(title, artists));
	if (!data) return jsonResponse(EMPTY, origin);
	const body: MbOriginalBody = { recordings: toOriginalRows(data) };
	if (cache) {
		await cache.put(
			cacheReq,
			new Response(JSON.stringify(body), {
				status: 200,
				headers: { 'content-type': 'application/json', 'Cache-Control': `public, max-age=${TTL}` }
			})
		);
	}
	return jsonResponse(body, origin, { ttl: TTL });
};
