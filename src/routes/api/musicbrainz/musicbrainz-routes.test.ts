import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET as artistGET } from './artist/+server';
import { GET as albumsGET } from './albums/+server';
import { GET as tracksGET } from './tracks/+server';
import { GET as originalGET } from './original/+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// The MusicBrainz proxies that give CJK artists one identity and original-script titles —
// coverage burn 2026-12-21b. MusicBrainz throttles with a real 503 at ~1 req/s, so the
// retry-then-never-cache rule is what keeps a busy moment from blanking an artist for a day.

useAutoAdvancingTimers();
beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

const MBID = '86119d30-d930-4e65-a97a-e31e22388166';
const rgid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function call(get: unknown, path: string, params: Record<string, string>) {
	const url = new URL(`https://openmusic.lol/api/musicbrainz/${path}`);
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	return (get as (e: unknown) => Promise<Response>)({ url, request: new Request(url) });
}
function stubCache() {
	const store = new Map<string, Response>();
	const cache = {
		match: vi.fn(async (r: Request) => store.get(r.url)?.clone()),
		put: vi.fn(async (r: Request, res: Response) => void store.set(r.url, res))
	};
	vi.stubGlobal('caches', { default: cache });
	return cache;
}
function stubFetch(answer: (url: string, n: number) => Response) {
	let n = 0;
	const fn = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => answer(String(input), n++));
	vi.stubGlobal('fetch', fn);
	return fn;
}
const busy = () => Response.json({ error: 'The MusicBrainz web server is currently busy' }, { status: 503 });

describe('GET /api/musicbrainz/artist', () => {
	const eason = {
		id: MBID,
		name: '陳奕迅',
		country: 'HK',
		score: 100,
		aliases: [
			{ name: '陈奕迅 (alt)', locale: 'zh_Hans_CN' },
			{ name: '陈奕迅', locale: 'zh_Hans', primary: true },
			{ name: 'Eason Chan', locale: 'en', primary: true },
			{ name: 'E. Chan', locale: 'en' },
			{ name: 'no locale', locale: null }
		]
	};

	it('maps locale aliases with primary winning, sends the required User-Agent, and caches', async () => {
		stubCache();
		const f = stubFetch(() => Response.json({ artists: [eason] }));
		const want = {
			mbid: MBID,
			name: '陳奕迅',
			country: 'HK',
			names: { 'zh-Hans': '陈奕迅', en: 'Eason Chan' }
		};
		expect(await (await call(artistGET, 'artist', { name: '陳奕迅' })).json()).toEqual(want);
		expect(await (await call(artistGET, 'artist', { name: '陳奕迅' })).json()).toEqual(want);
		expect(f).toHaveBeenCalledTimes(1);
		expect((f.mock.calls[0][1]?.headers as Record<string, string>)['User-Agent']).toContain('openmusic');
	});

	it('a 503 is retried and recovers', async () => {
		const f = stubFetch((_u, n) => (n < 2 ? busy() : Response.json({ artists: [eason] })));
		const body = (await (await call(artistGET, 'artist', { name: 'x' })).json()) as { mbid: string };
		expect(body.mbid).toBe(MBID);
		expect(f).toHaveBeenCalledTimes(3);
	});

	it.each([
		['a low-confidence match', () => Response.json({ artists: [{ ...eason, score: 89 }] })],
		['a malformed id', () => Response.json({ artists: [{ ...eason, id: 'nope' }] })],
		['an exhausted 503', busy]
	])('%s → no identity, never cached', async (_name, answer) => {
		const cache = stubCache();
		stubFetch(answer);
		const res = await call(artistGET, 'artist', { name: 'x' });
		expect(await res.json()).toEqual({ mbid: null, name: null, country: null, names: {} });
		expect(res.headers.get('cache-control')).toBeNull();
		expect(cache.put).not.toHaveBeenCalled();
	});
});

describe('GET /api/musicbrainz/albums', () => {
	type Body = { albums: { id: string; title: string; releaseDate: string | null; type: string | null }[] };
	const page = (from: number, count: number) =>
		Response.json({
			'release-groups': Array.from({ length: count }, (_, i) => ({ id: rgid(from + i), title: `A${from + i}` }))
		});

	it('a malformed mbid never reaches upstream', async () => {
		const f = stubFetch(busy);
		expect(await (await call(albumsGET, 'albums', { mbid: `${MBID}/../x` })).json()).toEqual({ albums: [] });
		expect(f).not.toHaveBeenCalled();
	});

	it('widens partial dates and maps secondary types ahead of the primary', async () => {
		const rows: [string, string | undefined, string | null, string[]][] = [
			['full', '2022-07-15', 'Album', []],
			['month', '2022-07', 'EP', []],
			['year', '2019', 'Album', ['Compilation']],
			['live', '', 'Album', ['Live']],
			['odd', undefined, 'Broadcast', []]
		];
		stubFetch(() =>
			Response.json({
				'release-groups': rows.map(([title, date, primary, secondary], i) => ({
					id: rgid(i),
					title,
					'first-release-date': date,
					'primary-type': primary,
					'secondary-types': secondary
				}))
			})
		);
		const { albums } = (await (await call(albumsGET, 'albums', { mbid: MBID })).json()) as Body;
		expect(albums.map((a) => [a.title, a.releaseDate, a.type])).toEqual([
			['full', '2022-07-15', 'album'],
			['month', '2022-07-01', 'ep'],
			['year', '2019-01-01', 'compilation'],
			['live', null, 'album'],
			['odd', null, null]
		]);
	});

	it('reads a second page when the first is full', async () => {
		const f = stubFetch((u) => (u.includes('offset=100') ? page(100, 2) : page(0, 100)));
		const { albums } = (await (await call(albumsGET, 'albums', { mbid: MBID })).json()) as Body;
		expect(albums).toHaveLength(102);
		expect(f).toHaveBeenCalledTimes(2);
	});

	it('keeps page one when page two fails', async () => {
		stubFetch((u) => (u.includes('offset=100') ? busy() : page(0, 100)));
		const { albums } = (await (await call(albumsGET, 'albums', { mbid: MBID })).json()) as Body;
		expect(albums).toHaveLength(100);
	});

	// PRODUCT BUG (reported, not fixed): the page-two failure above is then cached as if complete,
	// so a 503 on page two hides an artist's remaining albums for 24 h. Drop `.fails` when fixed.
	it.fails('a truncated discography must not be cached', async () => {
		const cache = stubCache();
		stubFetch((u) => (u.includes('offset=100') ? busy() : page(0, 100)));
		await call(albumsGET, 'albums', { mbid: MBID });
		expect(cache.put).not.toHaveBeenCalled();
	});

	it('a first-page failure → empty, never cached', async () => {
		const cache = stubCache();
		stubFetch(busy);
		expect(await (await call(albumsGET, 'albums', { mbid: MBID })).json()).toEqual({ albums: [] });
		expect(cache.put).not.toHaveBeenCalled();
	});
});

describe('GET /api/musicbrainz/tracks', () => {
	it('flattens discs in order, joins credits, and asks for artist-credits', async () => {
		const f = stubFetch(() =>
			Response.json({
				releases: [
					{
						'artist-credit': [{ name: '周杰倫' }, { name: '蔡依林' }],
						media: [
							{ tracks: [{ position: 1, title: 'Mojito' }, { position: 2 }] },
							{ tracks: [{ position: 1, recording: { title: '說好不哭' } }] }
						]
					}
				]
			})
		);
		expect(await (await call(tracksGET, 'tracks', { rgid: MBID })).json()).toEqual({
			tracks: [
				{ artist: '周杰倫, 蔡依林', title: 'Mojito', position: 1 },
				{ artist: '周杰倫, 蔡依林', title: '說好不哭', position: 1 }
			]
		});
		expect(String(f.mock.calls[0][0])).toContain('inc=recordings+artist-credits');
	});

	it('falls back to the caller-supplied artist, and drops rows when there is none', async () => {
		const cache = stubCache();
		stubFetch(() => Response.json({ releases: [{ media: [{ tracks: [{ title: 'T' }] }] }] }));
		expect(await (await call(tracksGET, 'tracks', { rgid: MBID })).json()).toEqual({ tracks: [] });
		expect(cache.put).not.toHaveBeenCalled();
		expect(await (await call(tracksGET, 'tracks', { rgid: MBID, artist: '周杰倫' })).json()).toEqual({
			tracks: [{ artist: '周杰倫', title: 'T', position: null }]
		});
	});
});

describe('GET /api/musicbrainz/original', () => {
	it('needs a title and at least one artist before it calls upstream', async () => {
		const f = stubFetch(busy);
		for (const p of [{ title: '', artists: 'a' }, { title: 't', artists: ' | ' }]) {
			expect(await (await call(originalGET, 'original', p)).json()).toEqual({ recordings: [] });
		}
		expect(f).not.toHaveBeenCalled();
	});

	it('an exhausted 503 is never cached; an answered search is, even when empty', async () => {
		const cache = stubCache();
		const p = { title: '我是一隻小小鳥', artists: '趙傳|張杰' };
		stubFetch(busy);
		expect(await (await call(originalGET, 'original', p)).json()).toEqual({ recordings: [] });
		expect(cache.put).not.toHaveBeenCalled();
		stubFetch(() => Response.json({ recordings: [] }));
		await call(originalGET, 'original', p);
		expect(cache.put).toHaveBeenCalledTimes(1);
	});
});
