import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchQqDetail, searchQq } from './qq';
import { __resetJbsouSession } from './jbsou';
import { GET as search } from '../../routes/api/qq/search/+server';
import { GET as detail } from '../../routes/api/qq/detail/+server';

const MID = '0039MnYb0qxYhV';
const HOME = '<script>document.cookie="mk_visit=t; path=/"</script>';
const JBSOU = { data: [{ songid: MID, name: '晴天', artist: '周杰伦', url: 'api.php?get=url' }] };
const BOX = { data: { song: { itemlist: [{ mid: '000Z74wD1h9F10', name: 'Yellow', singer: 'Coldplay' }] } } };
const TRACK = {
	req: {
		code: 0,
		data: {
			track_info: { mid: MID, name: '晴天', interval: 269, album: { mid: '000MkMni19ClKG', name: '叶惠美' }, singer: [{ name: '周杰伦' }, { name: 'B' }] }
		}
	}
};

type Reply = unknown | 'DOWN' | 'HANG';
/** Each upstream answers its body, refuses ('DOWN') or never answers ('HANG'). */
function upstreams(r: { jbsou?: Reply; box?: Reply; track?: Reply; lyric?: Reply }) {
	const calls: string[] = [];
	vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		calls.push(`${init?.method ?? 'GET'} ${url}`);
		if (url.includes('tang.api')) throw new Error('the dead host was asked');
		const reply = url.includes('jbsou')
			? init?.method === 'POST' || r.jbsou === 'DOWN' || r.jbsou === 'HANG' ? r.jbsou : HOME
			: url.includes('smartbox') ? r.box
			: url.includes('musicu') ? r.track
			: r.lyric;
		if (reply === 'HANG') {
			if (init?.signal?.aborted) return Promise.reject(new Error('aborted'));
			return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
		}
		if (reply === 'DOWN' || reply === undefined) return Promise.reject(new Error('down'));
		return Promise.resolve(new Response(typeof reply === 'string' ? reply : JSON.stringify(reply)));
	});
	return calls;
}

const call = (route: (e: never) => Response | Promise<Response>, query: string) => {
	const url = new URL(`https://openmusic.lol/api/qq/x?${query}`);
	return route({ url, request: new Request(url) } as never);
};

beforeEach(() => {
	__resetJbsouSession();
	vi.useFakeTimers();
	vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
		const ac = new AbortController();
		setTimeout(() => ac.abort(new Error('timeout')), ms);
		return ac.signal;
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
const settle = async <T>(p: Promise<T> | T, ms = 10_000) => {
	const q = Promise.resolve(p);
	await vi.advanceTimersByTimeAsync(ms);
	return q;
};

describe('searchQq', () => {
	it('takes the JBSou rows, in the names the client reads', async () => {
		upstreams({ jbsou: JBSOU, box: BOX });
		expect(await settle(searchQq('晴天'))).toEqual([{ song_mid: MID, song_title: '晴天', singer_name: '周杰伦' }]);
	});

	it('JBSou down or empty: the smartbox rows answer', async () => {
		for (const jbsou of ['DOWN', { data: [] }]) {
			upstreams({ jbsou, box: BOX });
			expect((await settle(searchQq('Yellow')))?.[0].song_mid).toBe('000Z74wD1h9F10');
		}
	});

	it('one leg hangs: the search ends at its 4 s deadline with the other leg', async () => {
		upstreams({ jbsou: 'HANG', box: BOX });
		let done = false;
		const p = searchQq('Yellow').then((r) => ((done = true), r));
		await vi.advanceTimersByTimeAsync(4400);
		expect(done).toBe(true);
		expect(await p).toHaveLength(1);
	});

	it('no rows anywhere is [], every upstream failing is null', async () => {
		upstreams({ jbsou: { data: [] }, box: { data: { song: { itemlist: [] } } } });
		expect(await settle(searchQq('zzz'))).toEqual([]);
		upstreams({ jbsou: 'DOWN', box: 'DOWN' });
		expect(await settle(searchQq('zzz'))).toBeNull();
	});

	it('more than 10 rows asks JBSou for page 2 and drops repeats', async () => {
		const calls = upstreams({ jbsou: JBSOU, box: BOX });
		expect(await settle(searchQq('晴天', 20))).toHaveLength(1);
		expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(2);
	});
});

describe('/api/qq/search', () => {
	it('answers rows with 200, and an outage with 503 rather than "no results"', async () => {
		upstreams({ jbsou: JBSOU, box: 'DOWN' });
		const ok = await settle(call(search, 'msg=x&type=json'));
		expect([ok.status, await ok.json()]).toEqual([200, [{ song_mid: MID, song_title: '晴天', singer_name: '周杰伦' }]]);
		upstreams({ jbsou: 'DOWN', box: 'DOWN' });
		const down = await settle(call(search, 'msg=x'));
		expect(down.status).toBe(503);
		expect(down.headers.get('cache-control')).toBe('no-store');
	});
});

describe('/api/qq/detail', () => {
	it('names, cover, length and lyrics in the old field names', async () => {
		upstreams({ track: TRACK, lyric: { lyric: '[00:01.00]故事的小黄花' } });
		expect(await (await settle(call(detail, `mid=${MID}`))).json()).toEqual({
			song_mid: MID,
			song_title: '晴天',
			singer_name: '周杰伦/B',
			album_name: '叶惠美',
			album_pic: 'https://y.gtimg.cn/music/photo_new/T002R500x500M000000MkMni19ClKG.jpg',
			song_play_time: 269,
			song_h5_url: `https://y.qq.com/n/ryqq/songDetail/${MID}`,
			song_lyric: '[00:01.00]故事的小黄花'
		});
	});

	it('dead lyrics never fail the song', async () => {
		upstreams({ track: TRACK, lyric: 'DOWN' });
		const r = await settle(fetchQqDetail(MID));
		expect(r).toMatchObject({ kind: 'ok', detail: { song_lyric: null } });
	});

	it('404 unknown song or bad mid, marked 429 refused, 503 failed', async () => {
		upstreams({ track: { req: { code: 404 } } });
		expect((await settle(call(detail, `mid=${MID}`))).status).toBe(404);
		expect((await settle(call(detail, 'mid=../x'))).status).toBe(404);
		upstreams({ track: { req: { code: 2001 } } });
		const limited = await settle(call(detail, `mid=${MID}`));
		expect([limited.status, limited.headers.get('x-openmusic-throttled')]).toEqual([429, '1']);
		upstreams({ track: 'DOWN' });
		expect((await settle(call(detail, `mid=${MID}`))).status).toBe(503);
	});
});
