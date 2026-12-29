// Two promises of the YouTube audio relay that broken code could drop unseen (break proof
// 2026-12-29): a download cut short is never cached as the whole song, and an upstream 502 or 504 is
// answered as 503, because Cloudflare replaces a 502/504 body and drops our CORS headers with it.
import { afterEach, expect, it, vi } from 'vitest';
import { GET } from './+server';
import { PLAYER_URL } from '$lib/proxy/ytmusic';
import fixture from './__fixtures__/player-response.json';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

useAutoAdvancingTimers();
afterEach(() => vi.unstubAllGlobals());

async function play(media: () => Response) {
	const stored = new Map<string, Response>();
	vi.stubGlobal('caches', {
		default: {
			match: async (r: Request) => stored.get(r.url)?.clone(),
			put: async (r: Request, res: Response) => void stored.set(r.url, res),
			delete: async (r: Request) => stored.delete(r.url)
		}
	});
	vi.stubGlobal('fetch', async (u: unknown) => {
		if (String(u).includes('googlevideo.com')) return media();
		return new Response(JSON.stringify(String(u) === PLAYER_URL ? fixture.ok : { responseContext: { visitorData: 'v' } }));
	});
	const url = new URL('https://openmusic.lol/api/ytmusic/stream/vid1');
	const waited: Promise<unknown>[] = [];
	const res = await GET({
		params: { videoId: 'vid1' },
		url,
		request: new Request(url, { headers: { origin: 'https://openmusic.lol' } }),
		platform: { ctx: { waitUntil: (p: Promise<unknown>) => void waited.push(p) } }
	} as never);
	await res.arrayBuffer();
	await Promise.all(waited);
	return { res, audioCached: [...stored.keys()].some((k) => k.includes('/audio/')) };
}
const body = (claimed: number) => () =>
	new Response(new Uint8Array(8), { status: 200, headers: { 'content-length': String(claimed) } });

it('caches a whole song, and never one that was cut short', async () => {
	expect((await play(body(8))).audioCached).toBe(true);
	expect((await play(body(4000))).audioCached).toBe(false);
});

it.each([[502, 503], [504, 503], [410, 410]])('an upstream %i is answered as %i, with CORS headers', async (upstream, answered) => {
	const { res } = await play(() => new Response('x', { status: upstream }));
	expect(res.status).toBe(answered);
	expect(res.headers.get('access-control-allow-origin')).toBe('https://openmusic.lol');
});
