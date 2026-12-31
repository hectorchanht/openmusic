import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchNetease } from './netease';
import { __resetJbsouSession } from './jbsou';
import { GET } from '../../routes/api/netease/search/+server';

const SONG = { id: 3986017, name: 'Viva La Vida', dt: 242373, ar: [{ name: 'Coldplay' }], al: { name: 'Viva', picUrl: 'http://p1.music.126.net/a==/1.jpg' } };
const ROW = { id: '3986017', name: 'Viva La Vida', artist: 'Coldplay', album: 'Viva', pic: 'https://p1.music.126.net/a==/1.jpg?param=300y300', duration: 242.373 };
const JBSOU = { data: [{ songid: 3986017, name: 'Viva La Vida', artist: 'Coldplay', url: 'api.php?get=url' }] };

function upstreams(official: unknown, jbsou?: unknown) {
	const calls: string[] = [];
	vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		calls.push(url);
		if (url.includes('qijieya')) throw new Error('the empty search host was asked');
		const reply = url.includes('music.163.com') ? official : jbsou;
		if (reply === undefined) throw new Error('down');
		if (url.includes('jbsou') && init?.method !== 'POST') return new Response('<script>document.cookie="mk_visit=t"</script>');
		return new Response(JSON.stringify(reply));
	});
	return calls;
}

const call = (query: string) => {
	const url = new URL(`https://openmusic.lol/api/netease/search?${query}`);
	return GET({ url, request: new Request(url) } as unknown as Parameters<typeof GET>[0]);
};

beforeEach(() => __resetJbsouSession());
afterEach(() => vi.unstubAllGlobals());

describe('/api/netease/search', () => {
	it('maps the official rows, with an https cover and the length in seconds', async () => {
		const calls = upstreams({ code: 200, result: { songs: [SONG] } });
		const res = await call('id=Coldplay&limit=20');
		expect([res.status, await res.json()]).toEqual([200, [ROW]]);
		expect(new URL(calls[0]).searchParams.get('limit')).toBe('20');
		expect(calls).toHaveLength(1);
	});

	it('a refusal, an encrypted body or an outage falls to JBSou', async () => {
		for (const official of [{ code: -460 }, { code: 200, result: '35b1748964' }, undefined]) {
			upstreams(official, JBSOU);
			expect(await searchNetease('Coldplay')).toEqual([{ id: '3986017', name: 'Viva La Vida', artist: 'Coldplay', album: '', pic: null }]);
		}
	});

	it('an honest "no songs" is [] with no second search; every upstream failing is 503', async () => {
		const calls = upstreams({ code: 200, result: { songCount: 0 } });
		expect(await searchNetease('zzz')).toEqual([]);
		expect(calls).toHaveLength(1);
		upstreams(undefined, undefined);
		expect((await call('id=zzz')).status).toBe(503);
	});

	it('a cover on any other host is dropped', async () => {
		upstreams({ code: 200, result: { songs: [{ ...SONG, al: { name: 'Viva', picUrl: 'http://evil.com/1.jpg' } }] } });
		expect((await searchNetease('x'))?.[0].pic).toBeNull();
	});
});
