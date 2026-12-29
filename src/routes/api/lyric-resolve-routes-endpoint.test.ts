// Lyric and resolve routes no test executed (coverage-261228b, T8): kugou and migu lyrics, kuwo
// detail, and the jbsou and bandcamp resolvers. Their status codes drive the client's health gates,
// so "no match" and "upstream down" must stay apart.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const proxy = vi.hoisted(() => ({ fetchKuwoDetail: vi.fn(), resolveViaJbsou: vi.fn(), resolveBandcampStream: vi.fn() }));
vi.mock('$lib/proxy/kuwo', async (original) => ({ ...(await original<object>()), fetchKuwoDetail: proxy.fetchKuwoDetail }));
vi.mock('$lib/proxy/jbsou', async (original) => ({ ...(await original<object>()), resolveViaJbsou: proxy.resolveViaJbsou }));
vi.mock('$lib/proxy/bandcamp', async (original) => ({
	...(await original<object>()),
	resolveBandcampStream: proxy.resolveBandcampStream
}));

import { GET as kugouLyric } from './kugou/lyric/+server';
import { GET as miguLyric } from './migu/lyric/+server';
import { GET as kuwoDetail } from './kuwo/detail/+server';
import { GET as jbsouResolve } from './jbsou/resolve/+server';
import { GET as bandcampResolve } from './bandcamp/resolve/+server';

const ORIGIN = 'https://openmusic.lol';
async function get(handler: unknown, path: string): Promise<Response> {
	const url = new URL(`${ORIGIN}/api/${path}`);
	return (handler as (event: never) => Promise<Response>)({
		url,
		request: new Request(url, { headers: { origin: ORIGIN } })
	} as never);
}

let calls: string[];
let stored: Map<string, Response>;
/** Answer upstream calls by URL; anything unmatched is a network error. */
function upstream(answer: (url: string) => Response | undefined) {
	vi.stubGlobal('fetch', async (input: string) => {
		calls.push(String(input));
		const res = answer(String(input));
		if (!res) throw new TypeError(`unexpected upstream ${input}`);
		return res;
	});
}

beforeEach(() => {
	vi.resetAllMocks();
	calls = [];
	stored = new Map();
	vi.stubGlobal('caches', {
		default: {
			match: async (r: Request) => stored.get(r.url)?.clone(),
			put: async (r: Request, res: Response) => void stored.set(r.url, res)
		}
	});
	// Retry back-off without the wait.
	vi.stubGlobal('setTimeout', (fn: () => void) => (queueMicrotask(fn), 0));
});
afterEach(() => vi.unstubAllGlobals());

describe('kugou/lyric', () => {
	const HASH = 'a'.repeat(32);
	const PATH = `kugou/lyric?keyword=${encodeURIComponent('陳奕迅 - 富士山下')}&hash=${HASH}&duration=259000`;
	const LRC = '[00:01.00]攔路雨偏似雪花';
	const candidate = () => Response.json({ candidates: [{ id: '9', accesskey: 'K&1' }] });

	it('decodes the base64 lyric as UTF-8 and serves the next request from the edge', async () => {
		upstream((u) =>
			u.includes('krcs.kugou.com') ? candidate() : Response.json({ content: Buffer.from(LRC, 'utf8').toString('base64') })
		);
		const first = await get(kugouLyric, PATH);
		expect(await first.json()).toEqual({ lrc: LRC });
		expect(first.headers.get('cache-control')).toBe('public, max-age=86400');
		expect(new URL(calls[0]).searchParams.get('keyword')).toBe('陳奕迅 - 富士山下');
		expect(new URL(calls[1]).searchParams.get('accesskey')).toBe('K&1');
		expect(await (await get(kugouLyric, PATH)).json()).toEqual({ lrc: LRC });
		expect(calls).toHaveLength(2);
	});

	it.each<[string, (u: string) => Response | undefined]>([
		['no candidate', () => Response.json({ candidates: [] })],
		['a candidate without its key', () => Response.json({ candidates: [{ id: '9' }] })],
		['an empty download', (u) => (u.includes('krcs') ? candidate() : Response.json({}))],
		['an HTML answer', () => new Response('<html>')],
		['a dead host', () => undefined]
	])('%s → null lyric, and the miss is not cached', async (_name, answer) => {
		upstream(answer);
		const res = await get(kugouLyric, PATH);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ lrc: null });
		expect(res.headers.get('cache-control')).toBeNull();
		expect(stored.size).toBe(0);
	});

	it.each(['keyword=&hash=' + HASH, 'keyword=a&hash=short', `keyword=a&hash=${'g'.repeat(32)}`])('%s asks nobody', async (query) => {
		upstream(() => undefined);
		expect(await (await get(kugouLyric, `kugou/lyric?${query}`)).json()).toEqual({ lrc: null });
		expect(calls).toEqual([]);
	});
});

describe('migu/lyric', () => {
	const PATH = 'migu/lyric?contentId=600000000001&copyrightId=60000001';
	const FILE = 'https://d.musicapp.migu.cn/data/a.lrc';
	const listen = (data: object) => Response.json({ code: '000000', data });

	it('follows the lyric file and serves the next request from the edge', async () => {
		upstream((u) => (u === FILE ? new Response('[00:01.00]歌') : listen({ lrcUrl: FILE })));
		expect(await (await get(miguLyric, PATH)).json()).toEqual({ lrc: '[00:01.00]歌' });
		expect(await (await get(miguLyric, PATH)).json()).toEqual({ lrc: '[00:01.00]歌' });
		expect(calls).toHaveLength(2);
	});

	// The file is fetched server-side, so the host check is a security boundary.
	it.each([
		'https://evil.example/a.lrc',
		'http://d.musicapp.migu.cn/a.lrc',
		'https://d.musicapp.migu.cn.evil.example/a.lrc',
		'https://d.musicapp.migu.cn@evil.example/a.lrc',
		'http://169.254.169.254/'
	])('never fetches %s', async (lrcUrl) => {
		upstream((u) => (u.includes('app.c.nf.migu.cn') ? listen({ lrcUrl }) : new Response('[00:01.00]x')));
		expect(await (await get(miguLyric, PATH)).json()).toEqual({ lrc: null });
		expect(calls).toHaveLength(1);
	});

	it.each<[string, () => Response]>([
		['a 404', () => new Response('[gone]', { status: 404 })],
		['text without a time tag', () => new Response('not found')]
	])('%s for the file → null, not cached', async (_name, file) => {
		upstream((u) => (u === FILE ? file() : listen({ lyricUrl: FILE })));
		expect(await (await get(miguLyric, PATH)).json()).toEqual({ lrc: null });
		expect(calls).toHaveLength(2);
		expect(stored.size).toBe(0);
	});

	it('a malformed id asks nobody', async () => {
		upstream(() => undefined);
		expect(await (await get(miguLyric, 'migu/lyric?contentId=1%26x&copyrightId=60000001')).json()).toEqual({ lrc: null });
		expect(calls).toEqual([]);
	});
});

describe('kuwo/detail', () => {
	it.each([200, 502])('passes status %i through and forbids caching (the url is signed)', async (status) => {
		proxy.fetchKuwoDetail.mockResolvedValue({ status, body: { code: status } });
		const res = await get(kuwoDetail, 'kuwo/detail?id=493469900&level=exhigh');
		expect(proxy.fetchKuwoDetail).toHaveBeenCalledWith('493469900', 'exhigh');
		expect(res.status).toBe(status);
		expect(await res.json()).toEqual({ code: status });
		expect(res.headers.get('cache-control')).toBe('no-store');
	});

	it.each(['', 'abc', '1/../2', '1'.repeat(13)])('id %j is a 400 before any upstream call', async (id) => {
		expect((await get(kuwoDetail, `kuwo/detail?id=${encodeURIComponent(id)}`)).status).toBe(400);
		expect(proxy.fetchKuwoDetail).not.toHaveBeenCalled();
	});
});

describe('jbsou/resolve', () => {
	const PATH = 'jbsou/resolve?type=qq&title=a&artist=b';

	it.each([
		['a match', { kind: 'ok', url: 'https://cdn/a.mp3' }, 200, { url: 'https://cdn/a.mp3' }],
		['no match (the pipe is alive)', { kind: 'nomatch' }, 200, { url: null }],
		['a dead pipe', { kind: 'fail' }, 503, { error: 'jbsou upstream failed' }]
	])('%s', async (_name, outcome, status, body) => {
		proxy.resolveViaJbsou.mockResolvedValue(outcome);
		const res = await get(jbsouResolve, PATH);
		expect(proxy.resolveViaJbsou).toHaveBeenCalledWith('qq', { id: undefined, title: 'a', artist: 'b' });
		expect(res.status).toBe(status);
		expect(await res.json()).toEqual(body);
		expect(res.headers.get('cache-control')).toBe('no-store');
	});

	it.each(['type=kuwo&title=a', 'type=qq&title=%20'])('%s → 400', async (query) => {
		expect((await get(jbsouResolve, `jbsou/resolve?${query}`)).status).toBe(400);
		expect(proxy.resolveViaJbsou).not.toHaveBeenCalled();
	});
});

describe('bandcamp/resolve', () => {
	it('returns the url and duration, uncached', async () => {
		proxy.resolveBandcampStream.mockResolvedValue({ url: 'https://t4.bcbits.com/a', duration: 12, extra: 1 });
		const res = await get(bandcampResolve, 'bandcamp/resolve?id=12-34');
		expect(await res.json()).toEqual({ url: 'https://t4.bcbits.com/a', duration: 12 });
		expect(res.headers.get('cache-control')).toBe('no-store');
	});

	// 502 and 504 bodies are replaced by Cloudflare's own page, so the route may not use them.
	it.each([
		['unstreamable', () => proxy.resolveBandcampStream.mockResolvedValue(null)],
		['upstream down', () => proxy.resolveBandcampStream.mockRejectedValue(new Error('timeout'))]
	])('%s → 503', async (_name, arrange) => {
		arrange();
		expect((await get(bandcampResolve, 'bandcamp/resolve?id=12-34')).status).toBe(503);
	});

	it('a bad id → 400 without an upstream call', async () => {
		expect((await get(bandcampResolve, 'bandcamp/resolve?id=12')).status).toBe(400);
		expect(proxy.resolveBandcampStream).not.toHaveBeenCalled();
	});
});
