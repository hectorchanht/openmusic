import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as search } from '../../routes/api/joox/search/+server';
import { GET as detail } from '../../routes/api/joox/detail/+server';
import { GET as catchAll } from '../../routes/api/[source]/[...path]/+server';
import { THROTTLE_HEADER, upstreamThrottle } from './upstream-throttle';

const GD_ROWS = [
	{ id: 'idA==', name: '晴天 (Live)', artist: ['周杰倫'], album: 'Live' },
	{ id: 'id+B==', name: '晴天', artist: ['周杰倫', 'B'], album: '葉惠美' }
];
const APICX_ROWS = { code: 200, data: { songs: [{ songmid: 'm1', '歌曲ID': 's1', '歌曲名称': '晴天' }] } };
const calls: string[] = [];

/** Each upstream answers a body, a status number, or never answers ('HANG'). */
function upstreams(r: { apicx: unknown; gd?: (types: string, q: URLSearchParams) => unknown }) {
	vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
		const url = new URL(input);
		const apicx = url.host === 'apicx.asia';
		calls.push(apicx ? 'apicx' : `gd ${url.searchParams.get('types')}`);
		const reply = apicx ? r.apicx : r.gd?.(url.searchParams.get('types')!, url.searchParams);
		if (reply === 'HANG') {
			if (init?.signal?.aborted) return Promise.reject(new Error('aborted'));
			return new Promise((_, no) => init?.signal?.addEventListener('abort', () => no(new Error('aborted'))));
		}
		if (reply === undefined) return Promise.reject(new Error('down'));
		return Promise.resolve(typeof reply === 'number' ? new Response('no', { status: reply }) : new Response(JSON.stringify(reply)));
	});
}
const gdUp = (types: string, q: URLSearchParams) =>
	types === 'search' ? GD_ROWS
	: types === 'url' ? { url: `http://hk.stream.music.joox.com/${q.get('id')}.mp3`, br: 320 }
	: { lyric: '[00:01.00]故事' };

async function call(route: (e: never) => Response | Promise<Response>, path: string, params = {}) {
	const url = new URL(`https://openmusic.lol/api/joox/${path}`);
	const answer = Promise.resolve(route({ url, request: new Request(url), platform: { env: { JOOX_TOKEN: 'SECRET' } }, params } as never));
	await vi.advanceTimersByTimeAsync(20_000);
	const res = await answer;
	return { status: res.status, headers: res.headers, text: await res.text() };
}

beforeEach(() => {
	calls.length = 0;
	upstreamThrottle.reset();
	vi.useFakeTimers();
	vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
		const ac = new AbortController();
		setTimeout(() => ac.abort(new Error('timeout')), ms);
		return ac.signal;
	});
});
afterEach(() => {
	upstreamThrottle.reset();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('/api/joox with a dead apicx', () => {
	it('search answers from GD in apicx field names, and apicx is not waited for twice', async () => {
		upstreams({ apicx: 'HANG', gd: gdUp });
		const r = await call(search, 'search?msg=晴天');
		expect(r.status).toBe(200);
		expect(JSON.parse(r.text)).toMatchObject({ code: 200, data: { songs: [{ songmid: 'idA==' }, { songmid: 'id+B==', '歌曲ID': 'id+B==', '歌曲名称': '晴天', '歌手': '周杰倫/B', '专辑': '葉惠美' }] } });
		await call(search, 'search?msg=稻香');
		expect(calls).toEqual(['apicx', 'gd search', 'gd search']);
	});

	it('detail gives the song at that position, playable over https, with lyrics', async () => {
		upstreams({ apicx: 'HANG', gd: gdUp });
		const r = await call(detail, 'detail?msg=晴天&n=2');
		expect(JSON.parse(r.text).data).toMatchObject({ songmid: 'id+B==', '歌词内容': '[00:01.00]故事', '播放链接': { 'MP3 320': 'https://hk.stream.music.joox.com/id+B==.mp3' } });
		expect((await call(detail, 'detail?msg=晴天&n=9')).status).toBe(404);
	});

	it('both dead = 503, throttled = a marked 429: never a 500, never an empty list', async () => {
		upstreams({ apicx: 'HANG' });
		expect((await call(search, 'search?msg=晴天')).status).toBe(503);
		upstreams({ apicx: 'HANG', gd: () => 429 });
		const r = await call(search, 'search?msg=晴天');
		expect([r.status, r.headers.get(THROTTLE_HEADER)]).toEqual([429, '1']);
	});
});

describe('/api/joox with a live apicx', () => {
	it('passes its body on, asks nobody else and keeps the token on the edge', async () => {
		upstreams({ apicx: APICX_ROWS, gd: gdUp });
		const r = await call(search, 'search?msg=晴天');
		expect(JSON.parse(r.text)).toEqual(APICX_ROWS);
		expect(r.text).not.toContain('SECRET');
		expect(calls).toEqual(['apicx']);
	});
});

it('the catch-all answers 503, not a crash, when an upstream never answers', async () => {
	upstreams({ apicx: 'HANG', gd: () => 'HANG' });
	expect((await call(catchAll, 'x?id=1', { source: 'gdnetease', path: 'search' })).status).toBe(503);
});
