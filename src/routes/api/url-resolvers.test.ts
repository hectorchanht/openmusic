// Audio-URL resolver routes: migu, kugou, 5sing, bilibili/resolve. Each hides a multi-leg upstream
// chain; when one leg dies the next must take over, and "nothing playable" must be a clean
// { url: null } so the client's cross-source fallback runs. Only `fetch` is faked.
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as miguGET } from './migu/url/+server';
import { GET as kugouGET } from './kugou/url/+server';
import { GET as fivesingGET } from './fivesing/url/+server';
import { GET as biliGET } from './bilibili/resolve/+server';

const ORIGIN = 'https://openmusic.lol';
let calls: { url: string; init: RequestInit }[];
let upstream: (url: string) => Response;

async function get(GET: unknown, path: string) {
	const url = new URL(path, ORIGIN);
	const request = new Request(url, { headers: { origin: ORIGIN } });
	const res = await (GET as (e: never) => Promise<Response>)({ url, request } as never);
	expect(res.status).toBe(200);
	expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
	return res.json() as Promise<Record<string, unknown>>;
}

beforeEach(() => {
	calls = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: unknown, init: RequestInit = {}) => {
			calls.push({ url: String(url), init });
			return upstream(String(url));
		})
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const down = (): Response => {
	throw new TypeError('down');
};

describe('/api/migu/url', () => {
	const q = (tone: string) => `/api/migu/url?contentId=600000001&copyrightId=60000001&tone=${tone}`;
	const REGION = { code: '000000', data: { cannotCode: '440001', url: 'https://x.test/no.mp3' } };
	const legs = (a: () => Response, b: () => Response, c: () => Response) => {
		upstream = (u) => (u.includes('/v2.1/') ? a() : u.includes('/strategy/pc/') ? b() : c());
	};

	it('refuses bad ids and tones without an upstream request', async () => {
		legs(down, down, down);
		for (const p of ['', '?contentId=1&copyrightId=60000001', '?contentId=600000001&copyrightId=x']) {
			expect(await get(miguGET, `/api/migu/url${p}`)).toEqual({ url: null });
		}
		expect(await get(miguGET, q('MAX'))).toEqual({ url: null });
		expect(calls).toHaveLength(0);
	});

	it('leg 1 answers → its URL at the asked tone, later legs untouched', async () => {
		legs(() => Response.json({ code: '000000', data: { url: 'https://m.test/a.flac' } }), down, down);
		expect(await get(miguGET, q('sq'))).toEqual({ url: 'https://m.test/a.flac', tone: 'SQ' });
		expect(calls).toHaveLength(1);
		expect(new Headers(calls[0].init.headers).get('channel')).toBe('0146832');
	});

	it('leg 1 region-blocked → leg 2; HQ rewrites the bitrate path, SQ reports the PQ it got', async () => {
		const pc = () =>
			Response.json({ code: '000000', data: { url: 'https://m.test/MP3_128_16_Stero/a.mp3' } });
		legs(() => Response.json(REGION), pc, down);
		expect(await get(miguGET, q('HQ'))).toEqual({
			url: 'https://m.test/MP3_320_16_Stero/a.mp3',
			tone: 'HQ'
		});
		expect(await get(miguGET, q('SQ'))).toEqual({
			url: 'https://m.test/MP3_128_16_Stero/a.mp3',
			tone: 'PQ'
		});
	});

	it('legs 1 and 2 fail → leg 3 returns the redirect target without following it', async () => {
		legs(
			down,
			() => Response.json(REGION),
			() => new Response(null, { status: 302, headers: { location: 'https://m.test/c.mp3' } })
		);
		expect(await get(miguGET, q('PQ'))).toEqual({ url: 'https://m.test/c.mp3', tone: 'PQ' });
		expect(calls.at(-1)?.init.redirect).toBe('manual');
	});

	it('every leg refuses → url null', async () => {
		legs(
			() => Response.json(REGION),
			() => Response.json(REGION),
			() => Response.json({ code: '299996' })
		);
		expect(await get(miguGET, q('PQ'))).toEqual({ url: null });
	});
});

describe('/api/kugou/url', () => {
	const H = 'a'.repeat(32);
	const LOW = 'b'.repeat(32);
	const HIGH = 'C'.repeat(32);
	const goods = {
		data: [
			{
				relate_goods: [
					{ hash: LOW, info: { bitrate: 128 } },
					{ hash: 'junk', info: { bitrate: 9999 } },
					{ hash: HIGH, info: { bitrate: 320 } }
				]
			}
		]
	};
	const wire = (info: () => Response, tracker: (hash: string) => Response) => {
		upstream = (u) =>
			u.includes('getSongInfo')
				? info()
				: u.includes('get_res_privilege')
					? Response.json(goods)
					: tracker(new URL(u).searchParams.get('hash') ?? '');
	};

	it('refuses a bad hash or album id without an upstream request', async () => {
		wire(down, down);
		expect(await get(kugouGET, '/api/kugou/url?hash=xyz')).toEqual({ url: null });
		expect(await get(kugouGET, `/api/kugou/url?hash=${H}&album_id=1%262`)).toEqual({ url: null });
		expect(calls).toHaveLength(0);
	});

	it('leg 1: free song → normalized result', async () => {
		wire(
			() =>
				Response.json({
					url: 'https://k.test/a.mp3',
					backup_url: ['', 'https://k.test/b.mp3'],
					bitRate: 128,
					album_img: 'https://k.test/{size}/c.jpg'
				}),
			down
		);
		expect(await get(kugouGET, `/api/kugou/url?hash=${H}&album_id=12`)).toMatchObject({
			url: 'https://k.test/a.mp3',
			backupUrl: 'https://k.test/b.mp3',
			bitRate: 128,
			cover: 'https://k.test/240/c.jpg'
		});
		expect(calls).toHaveLength(1);
	});

	it.each([
		['paid (empty url)', { url: '' }],
		['rate-limited (1002)', { url: 'https://k.test/a.mp3', errcode: 1002 }]
	])('%s → tracker ladder: best bitrate first, a refused good falls to the next', async (_n, info) => {
		wire(
			() => Response.json(info),
			(hash) =>
				hash === LOW
					? Response.json({ url: ['https://k.test/low.mp3'], bitRate: 128 })
					: Response.json({ errcode: 20028 })
		);
		expect(await get(kugouGET, `/api/kugou/url?hash=${H}`)).toMatchObject({
			url: 'https://k.test/low.mp3'
		});
		const tracker = calls.map((c) => new URL(c.url)).filter((u) => u.host.startsWith('trackercdn'));
		expect(tracker.map((u) => u.searchParams.get('hash'))).toEqual([HIGH.toLowerCase(), LOW]);
		expect(tracker[0].searchParams.get('key')).toBe(
			createHash('md5').update(`${HIGH.toLowerCase()}kgcloudv2`).digest('hex')
		);
	});

	it('nothing playable → url null', async () => {
		wire(down, () => Response.json({ errcode: 20028 }));
		expect(await get(kugouGET, `/api/kugou/url?hash=${H}`)).toEqual({ url: null });
	});
});

describe('/api/fivesing/url', () => {
	it('forwards only known song types; passes the body through; degrades to an empty shape', async () => {
		upstream = () => Response.json({ code: 0, data: { squrl: 'https://f.test/a.mp3' } });
		expect(await get(fivesingGET, '/api/fivesing/url?songid=1&songtype=zz')).toEqual({ code: 0, data: {} });
		expect(calls).toHaveLength(0);
		expect(await get(fivesingGET, '/api/fivesing/url?songid=1%262&songtype=yc')).toEqual({
			code: 0,
			data: { squrl: 'https://f.test/a.mp3' }
		});
		expect(calls[0].url).toContain('songid=1%262&songtype=yc');
		upstream = () => new Response('<html>');
		expect(await get(fivesingGET, '/api/fivesing/url?songid=1&songtype=fc')).toEqual({ code: 0, data: {} });
	});
});

describe('/api/bilibili/resolve', () => {
	const path = '/api/bilibili/resolve?bvid=BV1xx411c7mD';

	it('bad bvid → url null, no upstream; a video without audio → url null', async () => {
		upstream = (u) =>
			u.includes('pagelist')
				? Response.json({ code: 0, data: [{ cid: 7 }] })
				: Response.json({ code: 0, data: {} });
		expect(await get(biliGET, '/api/bilibili/resolve?bvid=x')).toEqual({ url: null });
		expect(calls).toHaveLength(0);
		expect(await get(biliGET, path)).toEqual({ url: null });
	});

	it('returns the highest-bandwidth audio and serves the repeat from the edge cache', async () => {
		const edge = new Map<string, Response>();
		vi.stubGlobal('caches', {
			default: {
				match: async (r: Request) => edge.get(r.url)?.clone(),
				put: async (r: Request, res: Response) => void edge.set(r.url, res)
			}
		});
		upstream = (u) =>
			u.includes('pagelist')
				? Response.json({ code: 0, data: [{ cid: 7 }] })
				: Response.json({
						code: 0,
						data: {
							dash: {
								audio: [
									{ baseUrl: 'https://a.bilivideo.com/hi', bandwidth: 192 },
									{ baseUrl: 'https://a.bilivideo.com/lo', bandwidth: 64 }
								]
							}
						}
					});
		const want = { cid: 7, url: 'https://a.bilivideo.com/hi', bandwidth: 192 };
		expect(await get(biliGET, path)).toEqual(want);
		const n = calls.length;
		expect(await get(biliGET, path)).toEqual(want);
		expect(calls).toHaveLength(n);
	});

	it('a failed resolve is not cached', async () => {
		const put = vi.fn();
		vi.stubGlobal('caches', { default: { match: async () => undefined, put } });
		upstream = down;
		expect(await get(biliGET, path)).toEqual({ url: null });
		expect(put).not.toHaveBeenCalled();
	});
});
