import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { GET } from './+server';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

// /api/kugou/url (quick-261020-kugo) — coverage burn 2026-12-14. The route resolves a Kugou
// hash to a playable URL via leg 1 (getSongInfo) then leg 2 (privilege → tracker). A `url: null`
// answer is what hands the song to cross-source fallback, so every refusal path must degrade to
// exactly that shape and never throw. Upstream is stubbed; no live network.

useAutoAdvancingTimers();

const HASH = 'A'.repeat(32);
const GOOD_LO = 'b'.repeat(32);
const GOOD_HI = 'c'.repeat(32);

beforeEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function call(params: Record<string, string>) {
	const url = new URL('https://openmusic.lol/api/kugou/url');
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	const request = new Request(url, { headers: { origin: 'https://openmusic.lol' } });
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return GET({ url, request } as any) as Promise<Response>;
}

const json = (body: unknown) =>
	new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

type Route = (u: string, init?: RequestInit) => Response | Promise<Response>;
function stubFetch(route: Route) {
	const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(String(input), init));
	vi.stubGlobal('fetch', fn);
	return fn;
}

describe('GET /api/kugou/url — edge validation', () => {
	it('rejects a malformed hash with { url: null } and never calls upstream', async () => {
		const f = stubFetch(() => json({}));
		const res = await call({ hash: 'not-a-hash' });
		expect(await res.json()).toEqual({ url: null });
		expect(f).not.toHaveBeenCalled();
	});

	it('rejects a non-numeric album_id without calling upstream', async () => {
		const f = stubFetch(() => json({}));
		const res = await call({ hash: HASH, album_id: '12&x=1' });
		expect(await res.json()).toEqual({ url: null });
		expect(f).not.toHaveBeenCalled();
	});
});

describe('GET /api/kugou/url — leg 1 (getSongInfo)', () => {
	it('returns the normalized leg-1 result and skips leg 2', async () => {
		const f = stubFetch((u) => {
			if (u.startsWith('https://m.kugou.com/app/i/getSongInfo.php')) {
				return json({
					url: 'https://fs.kugou.com/a.mp3',
					backup_url: ['', 'https://fs2.kugou.com/a.mp3'],
					bitRate: 128,
					extName: 'mp3',
					album_img: 'https://img.kugou.com/{size}/x.jpg',
					fileSize: 123,
					timeLength: 200
				});
			}
			throw new Error('leg 2 must not be reached: ' + u);
		});
		const res = await call({ hash: HASH, album_id: '42' });
		expect(res.headers.get('access-control-allow-origin')).toBe('https://openmusic.lol');
		expect(await res.json()).toEqual({
			url: 'https://fs.kugou.com/a.mp3',
			backupUrl: 'https://fs2.kugou.com/a.mp3',
			bitRate: 128,
			extName: 'mp3',
			cover: 'https://img.kugou.com/240/x.jpg',
			fileSize: 123,
			timeLength: 200
		});
		expect(f).toHaveBeenCalledTimes(1);
		const leg1Url = String(f.mock.calls[0][0]);
		expect(leg1Url).toContain(`hash=${HASH}`);
		expect(leg1Url).toContain('album_id=42');
	});
});

describe('GET /api/kugou/url — leg 2 (privilege → tracker)', () => {
	function leg2Stub(trackerFor: (goodHash: string) => Response | Promise<Response>, leg1: unknown = { url: '', pay_type: 3 }) {
		return stubFetch((u) => {
			if (u.startsWith('https://m.kugou.com/')) return json(leg1);
			if (u.startsWith('http://media.store.kugou.com/')) {
				return json({
					data: [
						{
							relate_goods: [
								{ hash: GOOD_LO, info: { bitrate: 128 } },
								{ hash: 'garbage', info: { bitrate: 999 } },
								{ hash: GOOD_HI.toUpperCase(), info: { bitrate: 320 } }
							]
						}
					]
				});
			}
			if (u.startsWith('http://trackercdn.kugou.com/')) {
				const h = new URL(u).searchParams.get('hash') ?? '';
				return trackerFor(h);
			}
			throw new Error('unexpected ' + u);
		});
	}

	it('falls through on a paid leg-1 answer and tries goods best-bitrate first with the md5 key', async () => {
		const f = leg2Stub((h) =>
			h === GOOD_HI ? json({ errcode: 0, url: ['https://tr.kugou.com/hi.flac'], bitRate: 320, extName: 'flac' }) : json({ errcode: 20028 })
		);
		const res = await call({ hash: HASH });
		const body = (await res.json()) as { url: string; bitRate?: number };
		expect(body.url).toBe('https://tr.kugou.com/hi.flac');
		expect(body.bitRate).toBe(320);
		const tracker = f.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('trackercdn'));
		// Highest bitrate tried first; the malformed-hash good never reaches upstream.
		expect(tracker).toHaveLength(1);
		const tu = new URL(tracker[0]);
		expect(tu.searchParams.get('hash')).toBe(GOOD_HI);
		expect(tu.searchParams.get('key')).toBe(createHash('md5').update(GOOD_HI + 'kgcloudv2').digest('hex'));
	});

	it('a refusing / throwing good does not poison the next one', async () => {
		leg2Stub((h) => {
			if (h === GOOD_HI) throw new Error('timeout');
			return json({ url: 'https://tr.kugou.com/lo.mp3', bitRate: 128 });
		});
		const body = (await (await call({ hash: HASH })).json()) as { url: string; bitRate?: number };
		expect(body.url).toBe('https://tr.kugou.com/lo.mp3');
	});

	it('leg 1 rate-limit (errcode 1002) falls through to leg 2', async () => {
		leg2Stub(() => json({ url: 'https://tr.kugou.com/x.mp3' }), { errcode: 1002, url: 'https://ignored.example/x.mp3' });
		const body = (await (await call({ hash: HASH })).json()) as { url: string; bitRate?: number };
		expect(body.url).toBe('https://tr.kugou.com/x.mp3');
	});

	it('every good refusing → { url: null } (cross-source fallback takes over)', async () => {
		leg2Stub(() => json({ errcode: 20028 }));
		expect(await (await call({ hash: HASH })).json()).toEqual({ url: null });
	});

	it('both legs throwing at the transport level → { url: null }, never a 5xx', async () => {
		stubFetch(() => {
			throw new TypeError('network down');
		});
		const res = await call({ hash: HASH });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ url: null });
	});
});
