import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { GET as searchGet, OPTIONS as searchOptions } from './search/+server';
import { GET as lyricsGet, OPTIONS as lyricsOptions } from './lyrics/+server';
import {
	SEARCH_URL,
	NEXT_URL,
	BROWSE_URL,
	PLAYER_URL,
	SONGS_FILTER,
	VIDEOS_FILTER
} from '$lib/proxy/ytmusic';
import { upstreamThrottle } from '$lib/proxy/upstream-throttle';
import { innerTubeSocketPost } from '$lib/proxy/innertube-socket';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// Code under test waits on real setTimeout (retry backoff / settle delays); run those virtually so
// full-run load cannot push a test past the 5 s budget.
useAutoAdvancingTimers();

// The Workers TCP socket does not exist here; by default that road is down.
vi.mock('$lib/proxy/innertube-socket', () => ({ innerTubeSocketPost: vi.fn() }));
const socketPost = vi.mocked(innerTubeSocketPost);
beforeEach(() => {
	socketPost.mockReset().mockRejectedValue(new Error('socket: HTTP 403'));
});

const ORIGIN = 'https://openmusic.lol';
const GOOGLE_API_KEY = /AIza[\w-]{35}/;

// Minimal RequestEvent stub — the routes only read `url` + `request` (like the audius route).
function ev(path: string, params: Record<string, string>, origin: string | null = ORIGIN) {
	const url = new URL(`https://openmusic.lol${path}`);
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	const headers = new Headers();
	if (origin) headers.set('origin', origin);
	return { url, request: new Request(url, { headers }) };
}
function jsonRes(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

afterEach(() => {
	upstreamThrottle.reset(); // isolate-scoped: a refusal must not leak into the next test
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('GET /api/ytmusic/search — edge InnerTube songs+videos merge (quick-260715-jdj)', () => {
	// Two minimal-but-valid InnerTube shelves with marker videoIds so we can prove the merge order
	// (songs first) and that a videos-only row survives into the merged envelope.
	const SONGS_SHELF = {
		contents: {
			sectionListRenderer: {
				contents: [
					{
						musicShelfRenderer: {
							contents: [{ musicResponsiveListItemRenderer: { playlistItemData: { videoId: 'SONGvid' } } }]
						}
					}
				]
			}
		}
	};
	const VIDEOS_SHELF = {
		contents: {
			sectionListRenderer: {
				contents: [
					{
						musicShelfRenderer: {
							contents: [{ musicResponsiveListItemRenderer: { playlistItemData: { videoId: 'VIDvid' } } }]
						}
					}
				]
			}
		}
	};

	// Route the mocked fetch by which filter chip is in the POST body. A numeric value simulates that
	// filter's upstream returning an HTTP error status; an object is a 200 JSON body.
	function routeByFilter(songs: unknown, videos: unknown) {
		return vi.fn(async (_u: unknown, init?: RequestInit) => {
			const pick = String(init?.body).includes(VIDEOS_FILTER) ? videos : songs;
			if (typeof pick === 'number') return new Response('boom', { status: pick });
			return jsonRes(pick);
		});
	}

	it('POSTs BOTH filters edge-side and merges (songs first); a videos-only id survives, CORS allowlisted', async () => {
		const urls: string[] = [];
		const bodies: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (u: unknown, init?: RequestInit) => {
				urls.push(String(u));
				const body = String(init?.body);
				bodies.push(body);
				return jsonRes(body.includes(VIDEOS_FILTER) ? VIDEOS_SHELF : SONGS_SHELF);
			})
		);

		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await searchGet(ev('/api/ytmusic/search', { q: '周杰倫' }) as any);
		expect(res.status).toBe(200);

		const merged = (await res.json()) as { ytmusicMerged: unknown[] };
		// SONGS FIRST, then videos — the merge order the client dedupe relies on.
		expect(merged.ytmusicMerged).toEqual([SONGS_SHELF, VIDEOS_SHELF]);
		// The videos-only row is carried through into the merged envelope.
		expect(JSON.stringify(merged)).toContain('VIDvid');

		// Two fixed-URL POSTs to SEARCH_URL; BOTH filters present, query in the body only.
		expect(urls).toEqual([SEARCH_URL, SEARCH_URL]);
		expect(bodies.some((b) => b.includes(SONGS_FILTER))).toBe(true);
		expect(bodies.some((b) => b.includes(VIDEOS_FILTER))).toBe(true);
		expect(bodies.every((b) => b.includes('周杰倫'))).toBe(true);
		// CORS allowlisted for the requesting origin (never '*').
		expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
	});

	it('one filter failing still returns the OTHER shelf (songs 500 → videos only)', async () => {
		vi.stubGlobal('fetch', routeByFilter(500, VIDEOS_SHELF));
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await searchGet(ev('/api/ytmusic/search', { q: 'x' }) as any);
		expect(res.status).toBe(200);
		const merged = (await res.json()) as { ytmusicMerged: unknown[] };
		expect(merged.ytmusicMerged).toEqual([VIDEOS_SHELF]); // only the successful shelf
	});

	it('one filter failing still returns the OTHER shelf (videos 500 → songs only)', async () => {
		vi.stubGlobal('fetch', routeByFilter(SONGS_SHELF, 500));
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await searchGet(ev('/api/ytmusic/search', { q: 'x' }) as any);
		const merged = (await res.json()) as { ytmusicMerged: unknown[] };
		expect(merged.ytmusicMerged).toEqual([SONGS_SHELF]);
	});

	// --- openmusic-edge-search-empty: YouTube refuses fetch's egress IP (403 "Sorry...", after a stall) ---
	type Mode = 'ok' | 'refuse' | 'stall';
	/** Stub both roads; records which was asked, in order. */
	function roads(mode: { fetch: Mode; socket: Mode }) {
		const asked: string[] = [];
		const shelfFor = (body: string) => (body.includes(VIDEOS_FILTER) ? VIDEOS_SHELF : SONGS_SHELF);
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_u: unknown, init?: RequestInit) => {
				asked.push('fetch');
				if (mode.fetch === 'stall') await new Promise((r) => setTimeout(r, 7000));
				return mode.fetch === 'ok' ? jsonRes(shelfFor(String(init?.body))) : new Response('<title>Sorry...</title>', { status: 403 });
			})
		);
		socketPost.mockImplementation(async (url, body) => {
			asked.push('socket');
			expect(url).toBe(SEARCH_URL);
			if (mode.socket !== 'ok') throw new Error('socket: HTTP 403');
			return shelfFor(JSON.stringify(body));
		});
		return asked;
	}
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const ask = (params: Record<string, string>) => searchGet(ev('/api/ytmusic/search', params) as any);

	it('a healthy fetch answers alone: the socket is never opened', async () => {
		const asked = roads({ fetch: 'ok', socket: 'ok' });
		const res = await ask({ q: 'yellow' });
		expect(res.headers.get('x-ytmusic-search')).toBe('fetch');
		expect(asked).toEqual(['fetch', 'fetch']);
	});

	it.each(['refuse', 'stall'] as const)('fetch %ss → the socket answers with both shelves, in the asked locale', async (mode) => {
		roads({ fetch: mode, socket: 'ok' });
		const res = await ask({ q: 'yellow', hl: 'zh-TW' });
		expect(res.status).toBe(200);
		expect(res.headers.get('x-ytmusic-search')).toBe('socket');
		expect(((await res.json()) as { ytmusicMerged: unknown[] }).ytmusicMerged).toEqual([SONGS_SHELF, VIDEOS_SHELF]);
		expect(JSON.stringify(socketPost.mock.calls[0][1])).toContain('"hl":"zh-TW","gl":"TW"');
	});

	it('after a refusal the next search asks the socket first, and fetch again once the backoff ends', async () => {
		const asked = roads({ fetch: 'refuse', socket: 'ok' });
		await ask({ q: 'yellow' });
		asked.length = 0;
		const trip = vi.spyOn(upstreamThrottle, 'trip');
		await ask({ q: 'yellow two' });
		expect(asked).toEqual(['socket', 'socket']);
		// A search served during the backoff must not extend it, or steady traffic never returns to fetch.
		expect(trip).not.toHaveBeenCalled();
		upstreamThrottle.reset(); // the backoff ran out
		asked.length = 0;
		await ask({ q: 'yellow three' });
		expect(asked[0]).toBe('fetch');
	});

	it.each(['refuse', 'stall'] as const)('both roads down (fetch %ss) → the marked 429 with both reasons, never an empty 200', async (mode) => {
		roads({ fetch: mode, socket: 'refuse' });
		const res = await ask({ q: 'yellow' });
		expect(res.status).toBe(429);
		expect(res.headers.get('x-openmusic-throttled')).toBe('1');
		expect(res.headers.get('cache-control')).toBe('no-store');
		expect(res.headers.get('x-ytmusic-search')).toBe('fetch songs=HTTP 403 videos=HTTP 403 socket songs=HTTP 403 videos=HTTP 403');
	});

	it('only a full answer is cached: never a partial one, never an outage', async () => {
		const put = vi.fn(async (_r: Request, _res: Response) => {});
		vi.stubGlobal('caches', { default: { match: async () => undefined, put } });
		roads({ fetch: 'refuse', socket: 'ok' });
		await ask({ q: 'a' });
		expect(put.mock.calls.map((c) => c[1].headers.get('cache-control'))).toEqual(['public, max-age=600']);
		upstreamThrottle.reset();
		roads({ fetch: 'refuse', socket: 'refuse' });
		await ask({ q: 'b' });
		vi.stubGlobal('fetch', routeByFilter(SONGS_SHELF, 500));
		const partial = await ask({ q: 'c' });
		expect(partial.headers.get('cache-control')).toBe('no-store');
		expect(put).toHaveBeenCalledTimes(1);
	});

	it('empty / whitespace q issues ZERO upstream fetches', async () => {
		const fetchSpy = vi.fn(async () => jsonRes(SONGS_SHELF));
		vi.stubGlobal('fetch', fetchSpy);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await searchGet(ev('/api/ytmusic/search', { q: '   ' }) as any);
		expect(res.status).toBe(200);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('never leaks a Google API key into the client-facing response body', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => jsonRes(SONGS_SHELF))
		);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await searchGet(ev('/api/ytmusic/search', { q: 'x' }) as any);
		const body = await res.text();
		expect(body).not.toMatch(GOOGLE_API_KEY);
		const headerBlob = JSON.stringify([...res.headers.entries()]);
		expect(headerBlob).not.toMatch(GOOGLE_API_KEY);
	});

	it('OPTIONS → 204 with allowlisted corsHeaders', async () => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await searchOptions(ev('/api/ytmusic/search', {}) as any);
		expect(res.status).toBe(204);
		expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
	});
});

describe('GET /api/ytmusic/lyrics — next -> browse two-hop', () => {
	const NEXT_WITH_LYRICS = {
		contents: {
			singleColumnMusicWatchNextResultsRenderer: {
				tabbedRenderer: {
					watchNextTabbedResultsRenderer: {
						tabs: [
							{ tabRenderer: { title: 'Up next' } },
							{
								tabRenderer: {
									title: 'Lyrics',
									endpoint: { browseEndpoint: { browseId: 'MPLYtBROWSE' } }
								}
							}
						]
					}
				}
			}
		}
	};
	const NEXT_NO_LYRICS = {
		contents: {
			singleColumnMusicWatchNextResultsRenderer: {
				tabbedRenderer: {
					watchNextTabbedResultsRenderer: { tabs: [{ tabRenderer: { title: 'Up next' } }] }
				}
			}
		}
	};
	const BROWSE_LYRICS = {
		contents: {
			sectionListRenderer: {
				contents: [
					{
						musicDescriptionShelfRenderer: {
							description: { runs: [{ text: 'la la la' }] },
							footer: { runs: [{ text: 'Source: LyricFind' }] }
						}
					}
				]
			}
		}
	};

	// Route the mocked fetch by the fixed endpoint URL (next vs browse).
	function routeFetch(nextBody: unknown) {
		return vi.fn(async (u: unknown) => {
			const s = String(u);
			if (s === NEXT_URL) return jsonRes(nextBody);
			if (s === BROWSE_URL) return jsonRes(BROWSE_LYRICS);
			throw new Error('unexpected upstream url: ' + s);
		});
	}

	it('a track WITH lyrics returns { text, attribution } via next -> browse', async () => {
		const fetchSpy = routeFetch(NEXT_WITH_LYRICS);
		vi.stubGlobal('fetch', fetchSpy);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await lyricsGet(ev('/api/ytmusic/lyrics', { videoId: 'abc' }) as any);
		const body = (await res.json()) as { text?: string; attribution?: string };
		expect(body.text).toBe('la la la');
		expect(body.attribution).toBe('Source: LyricFind'); // licensor attribution carried
		expect(fetchSpy).toHaveBeenCalledTimes(2); // both hops
		expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
		// key never leaks into the response body
		const raw = JSON.stringify(body);
		expect(raw).not.toMatch(GOOGLE_API_KEY);
	});

	it('a track with NO lyrics tab returns {} and issues no browse fetch', async () => {
		// quick-261024-lyr: the no-tab case now runs the caption/description fallback
		// (player calls) before declaring a miss — against THIS stub the player hop is
		// unrouted and fails, so the answer is still {}. The invariant that matters:
		// the BROWSE hop is never issued without a lyrics tab.
		const fetchSpy = routeFetch(NEXT_NO_LYRICS);
		vi.stubGlobal('fetch', fetchSpy);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await lyricsGet(ev('/api/ytmusic/lyrics', { videoId: 'abc' }) as any);
		expect(await res.json()).toEqual({});
		expect(fetchSpy.mock.calls.some(([u]) => String(u) === BROWSE_URL)).toBe(false);
	});

	it('NO lyrics tab + a human caption track → timed LRC from timedtext (quick-261024-lyr)', async () => {
		const playerJson = {
			playabilityStatus: { status: 'OK' },
			videoDetails: { shortDescription: 'desc' },
			captions: {
				playerCaptionsTracklistRenderer: {
					captionTracks: [
						{ baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=zh-HK', languageCode: 'zh-HK' }
					]
				}
			}
		};
		const json3 = {
			events: [1000, 3000, 5000, 7000, 9000].map((tStartMs, i) => ({
				tStartMs,
				segs: [{ utf8: `歌詞第${i + 1}句` }]
			}))
		};
		vi.stubGlobal(
			'fetch',
			vi.fn(async (u: unknown) => {
				const s = String(u);
				if (s === NEXT_URL) return jsonRes(NEXT_NO_LYRICS);
				if (s === SEARCH_URL) return jsonRes({ responseContext: { visitorData: 'VD' } });
				if (s === PLAYER_URL) return jsonRes(playerJson);
				if (s.startsWith('https://www.youtube.com/api/timedtext')) return jsonRes(json3);
				throw new Error('unexpected upstream url: ' + s);
			})
		);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await lyricsGet(ev('/api/ytmusic/lyrics', { videoId: 'abc' }) as any);
		const body = (await res.json()) as { text?: string; attribution?: string };
		expect(body.attribution).toBe('YouTube captions');
		expect(body.text).toContain('[00:01.00]歌詞第1句');
		expect(body.text).toContain('[00:09.00]歌詞第5句');
	});

	it('NO lyrics tab + no captions → the video description serves (quick-261024-lyr)', async () => {
		const desc = '全首歌詞在下面：第一句 第二句 第三句，這是發行商貼上的完整描述文字，超過四十字元門檻。';
		const playerJson = {
			playabilityStatus: { status: 'OK' },
			videoDetails: { shortDescription: desc },
			captions: { playerCaptionsTracklistRenderer: { captionTracks: [] } }
		};
		vi.stubGlobal(
			'fetch',
			vi.fn(async (u: unknown) => {
				const s = String(u);
				if (s === NEXT_URL) return jsonRes(NEXT_NO_LYRICS);
				if (s === SEARCH_URL) return jsonRes({ responseContext: { visitorData: 'VD' } });
				if (s === PLAYER_URL) return jsonRes(playerJson);
				throw new Error('unexpected upstream url: ' + s);
			})
		);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await lyricsGet(ev('/api/ytmusic/lyrics', { videoId: 'abc' }) as any);
		const body = (await res.json()) as { text?: string; attribution?: string };
		expect(body.text).toBe(desc);
		expect(body.attribution).toBe('YouTube');
	});

	it('empty videoId → {} with no upstream fetch', async () => {
		const fetchSpy = vi.fn(async () => jsonRes({}));
		vi.stubGlobal('fetch', fetchSpy);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await lyricsGet(ev('/api/ytmusic/lyrics', { videoId: '' }) as any);
		expect(await res.json()).toEqual({});
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('an upstream error yields {} (never a 500 to the client)', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('boom', { status: 500 }))
		);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await lyricsGet(ev('/api/ytmusic/lyrics', { videoId: 'abc' }) as any);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({});
	});

	// coverage-270101: which answers are kept for a day. A bot-gated one must not be: every listener
	// of that edge would see "no lyrics" until tomorrow.
	describe('with the edge cache', () => {
		const LONG = 'The full text of the song as the label pasted it under the video.';
		const answers: Record<string, unknown> = {};
		let stored: Map<string, Response>;
		const keys = () => [...stored.keys()].filter((k) => k.includes('/api/ytmusic/lyrics'));
		async function lyrics() {
			const res = await lyricsGet(ev('/api/ytmusic/lyrics', { videoId: 'abc' }) as never);
			return { body: await res.json(), stage: res.headers.get('x-lyr-stage') };
		}
		beforeEach(() => {
			stored = new Map();
			vi.stubGlobal('caches', {
				default: {
					match: async (r: Request) => stored.get(r.url)?.clone(),
					put: async (r: Request, res: Response) => void stored.set(r.url, res)
				}
			});
			Object.assign(answers, {
				[NEXT_URL]: NEXT_NO_LYRICS,
				[SEARCH_URL]: { responseContext: { visitorData: 'VD' } },
				[BROWSE_URL]: {},
				[PLAYER_URL]: { playabilityStatus: { status: 'OK' }, videoDetails: { shortDescription: LONG } }
			});
			vi.stubGlobal('fetch', vi.fn(async (u: unknown) => jsonRes(answers[String(u)] ?? {})));
		});

		it('a bot-gated miss is not stored, so the next play finds the words', async () => {
			const playable = answers[PLAYER_URL];
			answers[PLAYER_URL] = { playabilityStatus: { status: 'LOGIN_REQUIRED' } };
			expect(await lyrics()).toEqual({ body: {}, stage: 'gated' });
			expect(keys()).toEqual([]);
			answers[PLAYER_URL] = playable;
			expect((await lyrics()).body).toEqual({ text: LONG, attribution: 'YouTube' });
		});

		it('a lyrics tab with no text falls back to the description, stored for the next listener', async () => {
			answers[NEXT_URL] = NEXT_WITH_LYRICS;
			expect(await lyrics()).toEqual({ body: { text: LONG, attribution: 'YouTube' }, stage: 'ok-desc' });
			expect(keys()).toHaveLength(1);
			vi.mocked(fetch).mockClear();
			expect((await lyrics()).body).toEqual({ text: LONG, attribution: 'YouTube' });
			expect(fetch).not.toHaveBeenCalled();
		});

		it('an upstream failure is not stored', async () => {
			vi.stubGlobal('fetch', vi.fn(async () => jsonRes({}, 500)));
			expect((await lyrics()).body).toEqual({});
			expect(keys()).toEqual([]);
		});
	});

	it('OPTIONS → 204 with allowlisted corsHeaders', async () => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await lyricsOptions(ev('/api/ytmusic/lyrics', {}) as any);
		expect(res.status).toBe(204);
		expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
	});
});
