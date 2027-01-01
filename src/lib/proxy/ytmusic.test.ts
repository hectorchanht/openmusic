import { describe, it, expect, vi, afterEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	SONGS_FILTER,
	SEARCH_URL,
	NEXT_URL,
	BROWSE_URL,
	PLAYER_URL,
	WEB_REMIX_CONTEXT,
	innerTubePost,
	innerTubeLocale,
	searchInnerTube,
	getVisitorData,
	findLyricsTab,
	extractLyrics,
	hasUsableMetadata,
	metadataPlayerBody,
	METADATA_PLAYER_CLIENTS
} from './ytmusic';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// Code under test waits on real setTimeout (retry backoff / settle delays); run those virtually so
// full-run load cannot push a test past the 5 s budget.
useAutoAdvancingTimers();

// A JSON Response with a chosen status (Response body is single-use — build fresh per call).
function jsonRes(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('ytmusic edge constants (verified, spikes 005/006/007 — one rotation point)', () => {
	it('exposes the verified songs filter + endpoint URLs', () => {
		expect(SONGS_FILTER).toBe('EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D');
		// InnerTube answers without an API key, so no URL carries one.
		for (const u of [SEARCH_URL, NEXT_URL, BROWSE_URL, PLAYER_URL]) {
			expect(new URL(u).searchParams.has('key')).toBe(false);
		}
		expect(SEARCH_URL).toContain('music.youtube.com/youtubei/v1/search');
		expect(NEXT_URL).toContain('music.youtube.com/youtubei/v1/next');
		expect(BROWSE_URL).toContain('music.youtube.com/youtubei/v1/browse');
		// player endpoint (27-03) lives on www.youtube.com
		expect(PLAYER_URL).toContain('www.youtube.com/youtubei/v1/player');
		expect(WEB_REMIX_CONTEXT.client.clientName).toBe('WEB_REMIX');
	});

	// GitHub secret scanning alert #1: a Google API key literal in this public repo raises a
	// publicly-leaked alert, even when the key is YouTube Music's own public web key.
	it('no Google API key literal anywhere in src/ or scripts/', () => {
		const files = ['src', 'scripts'].flatMap((dir) =>
			readdirSync(dir, { recursive: true, withFileTypes: true })
				.filter((e) => e.isFile() && /\.(ts|js|mjs|svelte|json|html|css|md)$/.test(e.name))
				.map((e) => join(e.parentPath, e.name))
		);
		expect(files.length).toBeGreaterThan(100);
		expect(files.filter((f) => /AIza[\w-]{35}/.test(readFileSync(f, 'utf8')))).toEqual([]);
	});
});

describe('innerTubePost', () => {
	it('POSTs JSON with InnerTube headers, honors a custom UA header, and returns parsed JSON', async () => {
		let capturedUrl = '';
		let capturedInit: RequestInit | undefined;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (u: unknown, init?: RequestInit) => {
				capturedUrl = String(u);
				capturedInit = init;
				return jsonRes({ ok: 1 });
			})
		);

		const out = await innerTubePost(
			SEARCH_URL,
			{ context: WEB_REMIX_CONTEXT, query: 'x' },
			{ headers: { 'user-agent': 'CustomUA/1.0' } }
		);

		expect(out).toEqual({ ok: 1 });
		expect(capturedUrl).toBe(SEARCH_URL);
		expect(capturedInit?.method).toBe('POST');
		const h = capturedInit?.headers as Record<string, string>;
		expect(h['content-type']).toContain('application/json');
		expect(h['user-agent']).toBe('CustomUA/1.0'); // custom UA honored (27-03 ANDROID_VR path)
		expect(String(capturedInit?.body)).toContain('"query":"x"');
	});

	it('THROWS on a non-OK upstream (caller decides the sentinel) — no leaked key in the message', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('nope', { status: 500 }))
		);
		await expect(
			innerTubePost(SEARCH_URL, { context: WEB_REMIX_CONTEXT, query: 'x' })
		).rejects.toThrow();
		// the error message must not carry the query-string (it can carry caller params)
		try {
			await innerTubePost(SEARCH_URL, { context: WEB_REMIX_CONTEXT, query: 'x' });
		} catch (e) {
			expect(String((e as Error).message)).not.toContain('prettyPrint');
		}
	});
});

describe('getVisitorData (anonymous visitor token — NOT a user credential)', () => {
	it('grabs responseContext.visitorData, caches it (no 2nd fetch), and re-fetches on refresh', async () => {
		const fetchSpy = vi
			.fn()
			.mockResolvedValueOnce(jsonRes({ responseContext: { visitorData: 'VD_ONE' } }))
			.mockResolvedValueOnce(jsonRes({ responseContext: { visitorData: 'VD_TWO' } }));
		vi.stubGlobal('fetch', fetchSpy);

		// refresh:true forces a clean grab regardless of any leftover module-scope cache.
		const first = await getVisitorData(true);
		expect(first).toBe('VD_ONE');
		expect(fetchSpy).toHaveBeenCalledTimes(1);

		// cached: a second (non-refresh) call issues NO fetch.
		const second = await getVisitorData();
		expect(second).toBe('VD_ONE');
		expect(fetchSpy).toHaveBeenCalledTimes(1);

		// refresh:true re-fetches (27-03 LOGIN_REQUIRED path).
		const third = await getVisitorData(true);
		expect(third).toBe('VD_TWO');
		expect(fetchSpy).toHaveBeenCalledTimes(2);
	});

	it('returns null (never throws) when the grab yields no visitorData', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => jsonRes({ responseContext: {} }))
		);
		// refresh:true bypasses any token cached by a prior test.
		const vd = await getVisitorData(true);
		expect(vd).toBeNull();
	});

	it('returns null (never throws) when the grab request fails upstream', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('boom', { status: 500 }))
		);
		const vd = await getVisitorData(true);
		expect(vd).toBeNull();
	});
});

describe('findLyricsTab (ported from spike 007)', () => {
	const withLyrics = {
		contents: {
			singleColumnMusicWatchNextResultsRenderer: {
				tabbedRenderer: {
					watchNextTabbedResultsRenderer: {
						tabs: [
							{ tabRenderer: { title: 'Up next' } },
							{
								tabRenderer: {
									title: 'Lyrics',
									endpoint: { browseEndpoint: { browseId: 'MPLYt_LYRICS123' } }
								}
							}
						]
					}
				}
			}
		}
	};

	it('returns the lyrics-tab browseId', () => {
		expect(findLyricsTab(withLyrics)).toEqual({ browseId: 'MPLYt_LYRICS123', disabled: false });
	});

	it('returns {browseId:null,disabled:true} when there is no lyrics tab', () => {
		const noLyrics = {
			contents: {
				singleColumnMusicWatchNextResultsRenderer: {
					tabbedRenderer: {
						watchNextTabbedResultsRenderer: { tabs: [{ tabRenderer: { title: 'Up next' } }] }
					}
				}
			}
		};
		expect(findLyricsTab(noLyrics)).toEqual({ browseId: null, disabled: true });
	});

	it('treats a present-but-unselectable lyrics tab (no browseId) as disabled', () => {
		const disabledTab = {
			contents: {
				singleColumnMusicWatchNextResultsRenderer: {
					tabbedRenderer: {
						watchNextTabbedResultsRenderer: { tabs: [{ tabRenderer: { title: 'Lyrics' } }] }
					}
				}
			}
		};
		expect(findLyricsTab(disabledTab)).toEqual({ browseId: null, disabled: true });
	});
});

describe('extractLyrics (ported from spike 007 — plain path)', () => {
	const browseWithLyrics = {
		contents: {
			sectionListRenderer: {
				contents: [
					{
						musicDescriptionShelfRenderer: {
							description: { runs: [{ text: 'line one\n' }, { text: 'line two' }] },
							footer: { runs: [{ text: 'Source: Musixmatch' }] }
						}
					}
				]
			}
		}
	};

	it('joins the description runs into text and carries the footer attribution', () => {
		const r = extractLyrics(browseWithLyrics);
		expect(r.text).toBe('line one\nline two');
		expect(r.attribution).toBe('Source: Musixmatch');
	});

	it('returns {text:null,attribution:null} when the shelf is missing', () => {
		expect(extractLyrics({ contents: {} })).toEqual({ text: null, attribution: null });
	});
});

describe('innerTubeLocale + searchInnerTube locale (quick-260925-wa7)', () => {
	it('allowlists zh-TW → TW and defaults everything else to en/US (exact match, no trim/case-fold)', () => {
		expect(innerTubeLocale('zh-TW')).toEqual({ hl: 'zh-TW', gl: 'TW' });
		for (const v of ['en', null, undefined, '']) {
			expect(innerTubeLocale(v)).toEqual({ hl: 'en', gl: 'US' });
		}
		for (const v of ['fr', 'zh-TW;evil', 'ZH-TW', ' zh-TW', 'constructor', '__proto__']) {
			expect(innerTubeLocale(v)).toEqual({ hl: 'en', gl: 'US' });
		}
	});

	it('posts the locale in context.client when given', async () => {
		const fetchSpy = vi.fn(async () => jsonRes({ ok: 1 }));
		vi.stubGlobal('fetch', fetchSpy);
		await searchInnerTube('q', SONGS_FILTER, undefined, { hl: 'zh-TW', gl: 'TW' });
		const body = JSON.parse(String(((fetchSpy.mock.calls[0] as unknown[])[1] as RequestInit).body));
		expect(body.context.client).toEqual({
			clientName: 'WEB_REMIX',
			clientVersion: WEB_REMIX_CONTEXT.client.clientVersion,
			hl: 'zh-TW',
			gl: 'TW'
		});
		expect(body.query).toBe('q');
		expect(body.params).toBe(SONGS_FILTER);
	});

	it('posts WEB_REMIX_CONTEXT unchanged when no locale is given', async () => {
		const fetchSpy = vi.fn(async () => jsonRes({ ok: 1 }));
		vi.stubGlobal('fetch', fetchSpy);
		await searchInnerTube('q', SONGS_FILTER);
		const body = JSON.parse(String(((fetchSpy.mock.calls[0] as unknown[])[1] as RequestInit).body));
		expect(body.context).toEqual(WEB_REMIX_CONTEXT);
		expect(body.context.client.hl).toBe('en');
		expect(body.context.client.gl).toBe('US');
	});
});

describe('metadata player fallback (quick-261029-meta1)', () => {
	it('builds one body per alternate client, videoId in the body only', () => {
		expect(METADATA_PLAYER_CLIENTS).toEqual(['WEB_REMIX', 'WEB', 'ANDROID']);
		for (const c of METADATA_PLAYER_CLIENTS) {
			const b = metadataPlayerBody('layNDqkZQnQ', c) as unknown as { videoId: string; context: { client: { clientName: string } } };
			expect(b.videoId).toBe('layNDqkZQnQ');
			expect(b.context.client.clientName).toBe(c);
		}
	});

	it('hasUsableMetadata: playable OR description OR captions count; a bare gate does not', () => {
		expect(hasUsableMetadata({ playabilityStatus: { status: 'OK' } })).toBe(true);
		expect(
			hasUsableMetadata({
				playabilityStatus: { status: 'LOGIN_REQUIRED' },
				videoDetails: { shortDescription: 'real description' }
			})
		).toBe(true);
		expect(
			hasUsableMetadata({
				playabilityStatus: { status: 'LOGIN_REQUIRED' },
				captions: {
					playerCaptionsTracklistRenderer: {
						captionTracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext?v=x', languageCode: 'yue' }]
					}
				}
			})
		).toBe(true);
		expect(hasUsableMetadata({ playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'bot' } })).toBe(false);
		expect(hasUsableMetadata(null)).toBe(false);
	});
});
