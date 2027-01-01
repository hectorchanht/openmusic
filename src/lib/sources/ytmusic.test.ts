import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ytmusic } from './ytmusic';
import { makeUid, type Track } from './types';
import { __resetGovernor } from '../services/api-base';
import { ytmusicHealth } from '../services/ytmusic-health';
// A REAL captured InnerTube WEB_REMIX songs-filter envelope (query "周杰倫 稻香"), trimmed to the
// shelf + first 4 rows with the parse-irrelevant menu/trackingParams stripped (spike 005 capture).
import fixture from './__fixtures__/ytmusic-search.json';

const ac = new AbortController();

// quick-260915-3ng: resolve() grew a NATIVE branch (device-side googlevideo url) in front of the
// proxy stamp. Both the platform switch and the native resolver are mocked, so every pre-existing
// test below keeps running the WEB branch untouched (isNative defaults false in beforeEach).
const mocks = vi.hoisted(() => ({ isNative: vi.fn(() => false), nativeResolve: vi.fn() }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => mocks.isNative() } }));
vi.mock('../services/ytmusic-native', () => ({
	nativeResolveStreamUrl: (...a: unknown[]) => mocks.nativeResolve(...a)
}));

// Mirror audius.test.ts: stub the GLOBAL fetch (apiFetch → governor → fetch) with a JSON Response.
function mockFetch(body: unknown, contentType = 'application/json') {
	return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
		return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
			status: 200,
			headers: { 'content-type': contentType }
		});
	});
}

beforeEach(() => {
	__resetGovernor(); // no inflight-dedupe / breaker state leaking across tests
	ytmusicHealth.__reset(); // the gate is module-scope — never let a trip leak between tests
	vi.restoreAllMocks();
	mocks.isNative.mockReturnValue(false); // WEB branch unless a test opts into native
	mocks.nativeResolve.mockReset();
});
afterEach(() => {
	vi.restoreAllMocks();
	ytmusicHealth.__reset();
});

describe('ytmusic.search — parse over the captured InnerTube fixture (YT-SEARCH-01)', () => {
	it('parses the fixture shelf into ≥1 Track stub, all with a videoId==songid and colon uid', async () => {
		vi.stubGlobal('fetch', mockFetch(fixture));

		const tracks = await ytmusic.search('周杰倫 稻香', 1, ac.signal);

		expect(tracks.length).toBeGreaterThanOrEqual(1);
		for (const t of tracks) {
			expect(t.source).toBe('ytmusic');
			expect(t.songid).toBeTruthy(); // non-null videoId
			expect(t.uid).toBe('ytmusic:' + t.songid); // COLON form, songid = videoId
			expect(t.title).toBeTruthy();
			expect(t.cover).toBeTruthy(); // resizable thumbnail always present (27-CONTEXT)
			expect(t.cover).toMatch(/^https:\/\//);
			expect(t.audioUrl).toBeNull(); // stub — resolve() stamps the URL later
			expect(t.detailsLoaded).toBe(false);
			expect(t.keyword).toBe('周杰倫 稻香');
		}
		// 1-based displayIndex, in order.
		expect(tracks.map((t) => t.displayIndex)).toEqual(tracks.map((_, i) => i + 1));
	});

	it('is CJK-safe — the top row parses 稻香 / 周杰倫 / 魔杰座 with no mojibake', async () => {
		vi.stubGlobal('fetch', mockFetch(fixture));

		const tracks = await ytmusic.search('周杰倫 稻香', 1, ac.signal);
		const top = tracks[0];
		expect(top.title).toBe('稻香');
		// artist/album are disambiguated by each run's browseEndpoint pageType (ARTIST vs ALBUM).
		expect(top.artist).toBe('周杰倫');
		expect(top.album).toBe('魔杰座');
		expect(top.songid).toBe('l6a5D6yxqEU');
		expect(top.uid).toBe('ytmusic:l6a5D6yxqEU');
		// duration parsed from the m:ss run (3:44 → 224s).
		expect(top.duration).toBe(224);
	});

	it('parses a VIDEO-ONLY row from the merged Videos shelf into a ytmusic Track (quick-260715-jdj)', async () => {
		vi.stubGlobal('fetch', mockFetch(fixture));

		const tracks = await ytmusic.search('周杰倫 稻香', 1, ac.signal);
		// dUlAfTZkjpE lives ONLY in the Videos shelf — the whole reason for the songs+videos merge.
		// Title is a REALISTIC video upload name (the query is a SUBSTRING, not the whole title).
		const videoOnly = tracks.find((t) => t.songid === 'dUlAfTZkjpE');
		expect(videoOnly).toBeTruthy();
		expect(videoOnly?.uid).toBe('ytmusic:dUlAfTZkjpE');
		expect(videoOnly?.title).toBe('摩四老年 《港耆》 [Official Music Video]');
		expect(videoOnly?.artist).toBe('摩四老年');
	});

	it('dedupes a videoId present in BOTH shelves — emitted once, songs variant wins (quick-260715-jdj)', async () => {
		vi.stubGlobal('fetch', mockFetch(fixture));

		const tracks = await ytmusic.search('周杰倫 稻香', 1, ac.signal);
		// l6a5D6yxqEU is in the Songs shelf (top row) AND duplicated in the Videos shelf.
		const dupes = tracks.filter((t) => t.songid === 'l6a5D6yxqEU');
		expect(dupes.length).toBe(1); // emitted ONCE despite appearing in both shelves
		// The SONGS variant (walked first) won the slot — it carries the album the video row lacks.
		expect(dupes[0].album).toBe('魔杰座');
		expect(dupes[0].title).toBe('稻香');
	});

	it('walks the merged { ytmusicMerged: [songsJson, videosJson] } route shape (quick-260715-jdj)', async () => {
		// The route returns a wrapper array of two envelopes; the recursive walk collects every
		// wrapped shelf, and dedupe keeps the songs variant (first) when a videoId repeats.
		const shelfWith = (videoId: string, title: string) => ({
			contents: {
				sectionListRenderer: {
					contents: [
						{
							musicShelfRenderer: {
								contents: [
									{
										musicResponsiveListItemRenderer: {
											thumbnail: {
												musicThumbnailRenderer: {
													thumbnail: { thumbnails: [{ url: 'https://x/1.jpg', width: 60, height: 60 }] }
												}
											},
											playlistItemData: { videoId },
											flexColumns: [
												{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: title }] } } }
											]
										}
									}
								]
							}
						}
					]
				}
			}
		});
		const songsJson = shelfWith('SHAREDvid', 'From Songs');
		const videosJson = {
			contents: {
				sectionListRenderer: {
					contents: [shelfWith('VIDEOvid', 'Video Only').contents.sectionListRenderer.contents[0]]
				}
			}
		};
		// videosJson also repeats SHAREDvid to prove cross-envelope dedupe.
		videosJson.contents.sectionListRenderer.contents.push(
			shelfWith('SHAREDvid', 'From Videos').contents.sectionListRenderer.contents[0]
		);
		vi.stubGlobal('fetch', mockFetch({ ytmusicMerged: [songsJson, videosJson] }));

		const tracks = await ytmusic.search('x', 1, ac.signal);
		expect(tracks.map((t) => t.songid).sort()).toEqual(['SHAREDvid', 'VIDEOvid']);
		// SHAREDvid emitted once, from the SONGS envelope (walked first).
		expect(tracks.find((t) => t.songid === 'SHAREDvid')?.title).toBe('From Songs');
	});

	it('returns parsed rows in SHELF order (songs before videos) — ranking is the search page job, NOT the adapter (quick-260715-l9p revert)', async () => {
		vi.stubGlobal('fetch', mockFetch(fixture));

		// The l9p adapter-level scoreMatch re-rank was DEAD CODE: the search page re-sorts every
		// source's results by scoreMatch, discarding the adapter's returned order. So the adapter
		// now returns parsed + videoId-deduped rows in parseSearchEnvelope emit order (songs shelf
		// first, videos shelf after), regardless of query-fit — the real CJK-substring ranking fix
		// lives in score-match.ts (covered by score-match.test.ts).
		const tracks = await ytmusic.search('港耆', 1, ac.signal);

		expect(tracks.map((t) => t.songid)).toEqual([
			'l6a5D6yxqEU', // songs shelf, emitted first
			'cCIshRlD0UE',
			'hlIZWmuGzDI',
			'DxpndDEAqGk',
			'kongCity001', // loose 港 song — songs shelf
			'qiQingSong1', // loose 耆 song — songs shelf
			'dUlAfTZkjpE' // Videos-shelf row emitted LAST (songs before videos), NO adapter re-rank
		]);
		// displayIndex stays a gap-free 1..n in emit order.
		expect(tracks.map((t) => t.displayIndex)).toEqual(tracks.map((_, i) => i + 1));
	});

	it('hits /api/ytmusic/search with the encoded query', async () => {
		const spy = mockFetch({ contents: {} }); // empty (no shelf) — we only assert the URL here
		vi.stubGlobal('fetch', spy);

		// Empty envelope has no shelf → contract-drift throw; catch so we can still assert the URL.
		await ytmusic.search('周杰倫 hi', 1, ac.signal).catch(() => {});

		expect(spy).toHaveBeenCalled();
		const calledUrl = String(spy.mock.calls[0][0]);
		expect(calledUrl).toBe('/api/ytmusic/search?q=' + encodeURIComponent('周杰倫 hi'));
	});

	it('returns [] for page > 1 with NO upstream call (single shelf, no pagination — audius rule)', async () => {
		const spy = mockFetch(fixture);
		vi.stubGlobal('fetch', spy);

		const tracks = await ytmusic.search('x', 2, ac.signal);
		expect(tracks).toEqual([]);
		expect(spy).not.toHaveBeenCalled();
	});

	it('SKIPS rows with no resolvable videoId (never emits a null-uid Track)', async () => {
		// One good row (overlay videoId) + one row with no videoId anywhere → only the good one emits.
		const goodRow = {
			musicResponsiveListItemRenderer: {
				overlay: {
					musicItemThumbnailOverlayRenderer: {
						content: {
							musicPlayButtonRenderer: {
								playNavigationEndpoint: { watchEndpoint: { videoId: 'GOODvid' } }
							}
						}
					}
				},
				thumbnail: {
					musicThumbnailRenderer: {
						thumbnail: { thumbnails: [{ url: 'https://x/1.jpg', width: 60, height: 60 }] }
					}
				},
				flexColumns: [
					{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'Good' }] } } }
				]
			}
		};
		const noIdRow = {
			musicResponsiveListItemRenderer: {
				flexColumns: [
					{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'Orphan' }] } } }
				]
			}
		};
		const envelope = {
			contents: {
				sectionListRenderer: {
					contents: [{ musicShelfRenderer: { contents: [goodRow, noIdRow] } }]
				}
			}
		};
		vi.stubGlobal('fetch', mockFetch(envelope));

		const tracks = await ytmusic.search('x', 1, ac.signal);
		expect(tracks.length).toBe(1);
		expect(tracks[0].songid).toBe('GOODvid');
		expect(tracks.every((t) => t.songid)).toBe(true);
	});

	it('THROWS a typed contract-drift error on an envelope with no search shelf', async () => {
		vi.stubGlobal('fetch', mockFetch({ contents: { somethingElse: true } }));
		await expect(ytmusic.search('x', 1, ac.signal)).rejects.toThrow(/ytmusic: contract-drift/);
	});

	it('THROWS on a null / non-object body (contract-drift)', async () => {
		vi.stubGlobal('fetch', mockFetch('null'));
		await expect(ytmusic.search('x', 1, ac.signal)).rejects.toThrow(/ytmusic: contract-drift/);
	});
});

// A resolve()-input stub, exactly the shape search() emits (Plan 27-01) — audioUrl/lrc null,
// detailsLoaded false; resolve() stamps the deterministic stream URL + best-effort plain lyrics.
function stubTrack(songid: string, extra: Partial<Track> = {}): Track {
	return {
		uid: makeUid('ytmusic', songid),
		source: 'ytmusic',
		songid,
		title: 'Some Song',
		artist: 'Some Artist',
		album: '',
		cover: null,
		audioUrl: null,
		lrc: null,
		lrcUrl: null,
		detailsLoaded: false,
		quality: null,
		qualityLabel: null,
		keyword: 'x',
		displayIndex: 1,
		...extra
	};
}

describe('ytmusic.resolve — deterministic stream stamp + best-effort plain lyrics (YT-LYRICS-01, 27-04)', () => {
	it('stamps the /api/ytmusic/stream/<songid> audioUrl + itag-140 quality, detailsLoaded true', async () => {
		// Lyrics fetch returns nothing meaningful — the stream stamp must still land.
		vi.stubGlobal('fetch', mockFetch({}));
		const out = await ytmusic.resolve(stubTrack('abc123'), new AbortController().signal);

		expect(out.audioUrl).toBe('/api/ytmusic/stream/abc123');
		expect(out.audioUrl?.endsWith('/api/ytmusic/stream/abc123')).toBe(true);
		expect(out.detailsLoaded).toBe(true);
		expect(out.quality).toBeTruthy();
		expect(out.qualityLabel).toBeTruthy();
		expect(out.lrcUrl).toBeNull(); // YTM has no separate timed-lyric URL — never set lrcUrl
		// The web branch must not even CALL the native resolver (quick-260915-3ng).
		expect(mocks.nativeResolve).not.toHaveBeenCalled();
	});

	it('populates track.lrc from a { text } lyrics payload (plain lyrics, spike 007 tier 1)', async () => {
		const spy = mockFetch({ text: 'line one\nline two', attribution: 'Musixmatch' });
		vi.stubGlobal('fetch', spy);

		const out = await ytmusic.resolve(stubTrack('vid42'), new AbortController().signal);

		expect(out.lrc).toBe('line one\nline two');
		expect(out.audioUrl).toBe('/api/ytmusic/stream/vid42');
		// The plain-lyrics fetch hit /api/ytmusic/lyrics with the encoded videoId.
		const calledUrl = String(spy.mock.calls[0][0]);
		expect(calledUrl).toBe('/api/ytmusic/lyrics?videoId=' + encodeURIComponent('vid42'));
	});

	it('leaves lrc null on an EMPTY-text lyrics payload (routes to the timed crossSourceLyric fallback)', async () => {
		vi.stubGlobal('fetch', mockFetch({ text: '   ', attribution: 'Musixmatch' }));
		const out = await ytmusic.resolve(stubTrack('vid43'), new AbortController().signal);

		expect(out.lrc).toBeNull();
		expect(out.audioUrl).toBe('/api/ytmusic/stream/vid43'); // still resolved
	});

	it('NEVER throws on a rejected lyrics fetch — lrc stays null, audioUrl still stamped', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new Error('lyrics upstream 500');
			})
		);
		const out = await ytmusic.resolve(stubTrack('vid44'), new AbortController().signal);

		expect(out.lrc).toBeNull();
		expect(out.audioUrl).toBe('/api/ytmusic/stream/vid44');
		expect(out.detailsLoaded).toBe(true);
	});

	it('honors an aborted signal without throwing (superseded resolve bails, lrc null, audioUrl set)', async () => {
		const ac2 = new AbortController();
		ac2.abort();
		// apiFetch rejects immediately on an already-aborted signal; the best-effort catch swallows it.
		const out = await ytmusic.resolve(stubTrack('vid45'), ac2.signal);

		expect(out.lrc).toBeNull();
		expect(out.audioUrl).toBe('/api/ytmusic/stream/vid45');
	});
});

// quick-261201-ytfp — the 《港耆》 first-tap flake. A PLAYBACK resolve (deferLyrics) must return the
// playable url WITHOUT waiting on the slow /api/ytmusic/lyrics hop; every other caller (downloads,
// the lyric backfill) still gets inline lyrics. Failing-if-broken: re-adding an await of the lyrics
// fetch on the deferLyrics path hangs the first test (the fetch never settles) and fails the second.
describe('ytmusic.resolve — deferLyrics: playback resolves never wait on the lyrics hop (quick-261201-ytfp)', () => {
	it('returns the stream url at once with NO lyrics fetch even when that fetch would never settle', async () => {
		const never = vi.fn(() => new Promise<Response>(() => {}));
		vi.stubGlobal('fetch', never);
		const out = await ytmusic.resolve(stubTrack('dUlAfTZkjpE'), new AbortController().signal, undefined, {
			deferLyrics: true
		});
		expect(out.audioUrl).toBe('/api/ytmusic/stream/dUlAfTZkjpE');
		expect(out.detailsLoaded).toBe(true);
		expect(out.lrcUnresolved).toBe(true); // the player's backfillLyrics keys on this marker
		expect(never).not.toHaveBeenCalled();
	});

	it('does not mark a track that already carries lyrics (nothing to backfill)', async () => {
		vi.stubGlobal('fetch', vi.fn());
		const out = await ytmusic.resolve(stubTrack('v1', { lrc: 'kept' }), new AbortController().signal, undefined, {
			deferLyrics: true
		});
		expect(out.lrc).toBe('kept');
		expect(out.lrcUnresolved).toBeFalsy();
	});

	it('the backfill re-resolve (marker in, no deferLyrics) still fetches the lyrics inline', async () => {
		const spy = mockFetch({ text: 'words', attribution: 'x' });
		vi.stubGlobal('fetch', spy);
		const out = await ytmusic.resolve(stubTrack('v2', { lrcUnresolved: true }), new AbortController().signal);
		expect(out.lrc).toBe('words');
		expect(spy).toHaveBeenCalledOnce();
	});
});

describe('ytmusic.resolve — native on-device googlevideo url with proxy fallback (quick-260915-3ng)', () => {
	const DIRECT = 'https://rr1---sn-x.googlevideo.com/videoplayback?itag=140';

	it('stamps the DEVICE-resolved googlevideo url on native, keeping the itag-140 quality labels', async () => {
		mocks.isNative.mockReturnValue(true);
		mocks.nativeResolve.mockResolvedValue(DIRECT);
		vi.stubGlobal('fetch', mockFetch({ text: 'na na na' }));

		const signal = new AbortController().signal;
		const out = await ytmusic.resolve(stubTrack('vidN1'), signal);

		expect(out.audioUrl).toBe(DIRECT);
		expect(out.quality).toBe('128k');
		expect(out.qualityLabel).toBe('128k AAC');
		expect(out.detailsLoaded).toBe(true);
		// Lyrics stay best-effort on the native path too.
		expect(out.lrc).toBe('na na na');
		expect(mocks.nativeResolve).toHaveBeenCalledTimes(1);
		expect(mocks.nativeResolve).toHaveBeenCalledWith('vidN1', signal);
	});

	it('falls back to the /api/ytmusic/stream proxy path when the native resolve returns null', async () => {
		mocks.isNative.mockReturnValue(true);
		mocks.nativeResolve.mockResolvedValue(null);
		vi.stubGlobal('fetch', mockFetch({}));

		const out = await ytmusic.resolve(stubTrack('vidN2'), new AbortController().signal);

		expect(out.audioUrl?.endsWith('/api/ytmusic/stream/vidN2')).toBe(true);
		expect(out.detailsLoaded).toBe(true);
	});

	it('falls back to the proxy path when the native resolve REJECTS (defensive — it never should)', async () => {
		mocks.isNative.mockReturnValue(true);
		mocks.nativeResolve.mockRejectedValue(new Error('bridge blew up'));
		vi.stubGlobal('fetch', mockFetch({}));

		const out = await ytmusic.resolve(stubTrack('vidN3'), new AbortController().signal);

		expect(out.audioUrl?.endsWith('/api/ytmusic/stream/vidN3')).toBe(true);
	});
});

describe('ytmusic health gate (ytmusic-health wiring)', () => {
	it('search short-circuits to [] without a fetch once the gate is tripped', async () => {
		const fetchMock = mockFetch(fixture);
		vi.stubGlobal('fetch', fetchMock);
		ytmusicHealth.recordFail();
		ytmusicHealth.recordFail();
		ytmusicHealth.recordFail();
		expect(ytmusicHealth.isGated()).toBe(true);

		const tracks = await ytmusic.search('周杰倫 稻香', 1, ac.signal);

		expect(tracks).toEqual([]);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('a refused upstream (the edge\'s marked 429) throws and counts as a failure, never as "no results"', async () => {
		const refused = () =>
			Promise.resolve(new Response('upstream rate-limited', { status: 429, headers: { 'x-openmusic-throttled': '1' } }));
		vi.stubGlobal('fetch', vi.fn(refused));
		for (let i = 0; i < 3; i++) {
			await expect(ytmusic.search('outage ' + i, 1, ac.signal)).rejects.toThrow(/search unavailable \(HTTP 429\)/);
		}
		expect(ytmusicHealth.isGated()).toBe(true);
	});

	it('shelf-less bodies are drift — throw AND count toward the gate (3 trips it)', async () => {
		vi.stubGlobal('fetch', mockFetch({ contents: {} }));
		for (let i = 0; i < 3; i++) {
			await expect(ytmusic.search('x', 1, ac.signal)).rejects.toThrow(/contract-drift/);
		}
		expect(ytmusicHealth.isGated()).toBe(true);
	});
});
