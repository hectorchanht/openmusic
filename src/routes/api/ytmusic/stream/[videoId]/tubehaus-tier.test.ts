// openmusic-tubehaus-resolver (2026-12-06) — failing-if-broken tests on the TubeHaus ↔ stream-route
// seam. Brief items: (a) TubeHaus audio/mp4 → highest-bitrate AAC chosen and served; (b) TubeHaus
// timeout / 500 / LOGIN_REQUIRED → VISIONOS serves, the user never sees a stop; (c) a video-only
// TubeHaus answer counts as a failure and falls a tier; (d) health down → the whole tier is
// bypassed (no TubeHaus call at all) and comes back once the window ends.
// (e) "a downloaded copy always wins" lives client-side: see player.svelte.test.ts
// 'TUBEHAUS CHAIN (e)'.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { GET as streamGet } from './+server';
import { PLAYER_URL, SEARCH_URL } from '$lib/proxy/ytmusic';
import { _resetTubehausHealth, probeTubehausHealth } from '$lib/proxy/tubehaus';
import fixture from './__fixtures__/player-response.json';

const TH = 'https://tubehaus.test';
const ENV = { TUBEHAUS_BASE_URL: TH, TUBEHAUS_AUTH: 'sekret' };
const TH_BODY = new Uint8Array([9, 9, 9, 9, 9, 9]);
const VIS_BODY = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

const AUDIO_FORMATS = [
	{ itag: '249', type: 'audio/webm; codecs="opus"', bitrate: '49496', url: '/companion/videoplayback?itag=249' },
	{ itag: '251', type: 'audio/webm; codecs="opus"', bitrate: '199999', url: '/companion/videoplayback?itag=251' },
	{ itag: '139', type: 'audio/mp4; codecs="mp4a.40.5"', bitrate: '50152', url: '/companion/videoplayback?itag=139' },
	{ itag: '140', type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: '130677', url: '/companion/videoplayback?itag=140' },
	{ itag: '137', type: 'video/mp4; codecs="avc1.640028"', bitrate: '4000000', url: '/companion/videoplayback?itag=137' }
];
const VIDEO_ONLY = AUDIO_FORMATS.filter((f) => f.type.startsWith('video/'));

type ThMode =
	| { kind: 'ok'; formats?: unknown[] }
	| { kind: 'status'; status: number; body?: unknown }
	| { kind: 'timeout' };

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Route fetch by URL: TubeHaus API / health / companion bytes, InnerTube search + player, googlevideo. */
function stubWorld(th: ThMode, opts: { healthOk?: boolean } = {}) {
	const calls: { url: string; init?: RequestInit }[] = [];
	const spy = vi.fn(async (u: unknown, init?: RequestInit) => {
		const url = String(u);
		calls.push({ url, init });
		if (url.startsWith(TH + '/api/p/health')) return json({ ok: opts.healthOk ?? true }, opts.healthOk === false ? 503 : 200);
		if (url.startsWith(TH + '/api/v1/videos/')) {
			if (th.kind === 'timeout') {
				const err = new Error('The operation was aborted due to timeout');
				err.name = 'TimeoutError';
				throw err;
			}
			if (th.kind === 'status') return json(th.body ?? { error: 'boom' }, th.status);
			return json({ title: 't', adaptiveFormats: th.formats ?? AUDIO_FORMATS });
		}
		if (url.startsWith(TH + '/companion/')) {
			return new Response(TH_BODY, {
				status: 206,
				headers: {
					'content-type': 'application/octet-stream',
					'accept-ranges': 'bytes',
					'content-range': `bytes 0-${TH_BODY.byteLength - 1}/${TH_BODY.byteLength}`,
					'content-length': String(TH_BODY.byteLength)
				}
			});
		}
		if (url === SEARCH_URL) return json({ responseContext: { visitorData: 'VD' } });
		if (url === PLAYER_URL) return json(fixture.ok);
		if (url.includes('googlevideo.com')) {
			return new Response(VIS_BODY, {
				status: 206,
				headers: {
					'accept-ranges': 'bytes',
					'content-range': `bytes 0-${VIS_BODY.byteLength - 1}/${VIS_BODY.byteLength}`,
					'content-length': String(VIS_BODY.byteLength)
				}
			});
		}
		throw new Error('unexpected fetch ' + url);
	});
	vi.stubGlobal('fetch', spy);
	return {
		calls,
		thCalls: () => calls.filter((c) => c.url.startsWith(TH)),
		thVideoCalls: () => calls.filter((c) => c.url.startsWith(TH + '/api/v1/videos/')),
		playerCalls: () => calls.filter((c) => c.url === PLAYER_URL).length
	};
}

function stubCache() {
	const store = new Map<string, Response>();
	vi.stubGlobal('caches', {
		default: {
			match: async (r: Request) => store.get(r.url)?.clone(),
			put: async (r: Request, res: Response) => void store.set(r.url, res.clone()),
			delete: async (r: Request) => store.delete(r.url)
		}
	});
	return store;
}

function event(videoId: string, env: Record<string, string> | undefined = ENV) {
	const url = new URL(`https://openmusic.lol/api/ytmusic/stream/${videoId}`);
	const waited: Promise<unknown>[] = [];
	return {
		waited,
		ev: {
			params: { videoId },
			url,
			request: new Request(url, { headers: { origin: 'https://openmusic.lol' } }),
			platform: { env, ctx: { waitUntil: (p: Promise<unknown>) => void waited.push(p) } }
		}
	};
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const get = (e: ReturnType<typeof event>) => streamGet(e.ev as any);

beforeEach(() => {
	_resetTubehausHealth();
	vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('TubeHaus tier — (a) audio/mp4 answer serves the AAC pick', () => {
	it('chooses itag 140 (never the higher-bitrate Opus, never video) and streams TubeHaus bytes', async () => {
		const w = stubWorld({ kind: 'ok' });
		stubCache();
		const res = await get(event('vidA'));
		expect(res.status).toBe(200);
		expect(res.headers.get('x-ytmusic-tier')).toBe('tubehaus');
		expect(res.headers.get('content-type')).toBe('audio/mp4');
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(TH_BODY);
		const media = w.thCalls().find((c) => c.url.includes('/companion/'))!;
		expect(media.url).toBe(`${TH}/companion/videoplayback?itag=140`);
		// `?local=true` resolve, the edge secret rides as a header, VISIONOS never called
		expect(w.thVideoCalls()[0].url).toBe(`${TH}/api/v1/videos/vidA?local=true`);
		expect(new Headers(media.init?.headers).get('authorization')).toBe('Bearer sekret');
		expect(new Headers(media.init?.headers).get('range')).toBe('bytes=0-');
		expect(w.playerCalls()).toBe(0);
	});

	it('without itag 140 picks the highest-bitrate audio/mp4', async () => {
		const formats = AUDIO_FORMATS.filter((f) => f.itag !== '140');
		const w = stubWorld({ kind: 'ok', formats });
		stubCache();
		const res = await get(event('vidA2'));
		expect(res.headers.get('x-ytmusic-tier')).toBe('tubehaus');
		expect(w.thCalls().find((c) => c.url.includes('/companion/'))!.url).toContain('itag=139');
	});

	it('never follows a media URL off the TubeHaus origin (no open relay) — falls to VISIONOS', async () => {
		const formats = [{ itag: '140', type: 'audio/mp4', bitrate: '1', url: 'https://evil.example/x' }];
		const w = stubWorld({ kind: 'ok', formats });
		stubCache();
		const res = await get(event('vidA3'));
		expect(res.headers.get('x-ytmusic-tier')).toBe('visionos');
		expect(res.headers.get('x-ytmusic-tubehaus')).toBe('bad-url');
		expect(w.calls.some((c) => c.url.includes('evil.example'))).toBe(false);
	});
});

describe('TubeHaus tier — (b) failures fall to VISIONOS, the user never sees a stop', () => {
	for (const [label, mode, reason] of [
		['timeout', { kind: 'timeout' }, 'timeout'],
		['500', { kind: 'status', status: 500 }, 'http-500'],
		['LOGIN_REQUIRED', { kind: 'status', status: 403, body: { error: 'LOGIN_REQUIRED: Sign in to confirm you are not a bot' } }, 'http-403'],
		['LOGIN_REQUIRED as 200 error body', { kind: 'status', status: 200, body: { error: 'LOGIN_REQUIRED' } }, 'not-playable']
	] as const) {
		it(`${label} → VISIONOS serves 200 audio/mp4 bytes`, async () => {
			const w = stubWorld(mode as ThMode);
			stubCache();
			const res = await get(event('vidB-' + label.length));
			expect(res.status).toBe(200);
			expect(res.headers.get('content-type')).toBe('audio/mp4');
			expect(res.headers.get('x-ytmusic-tier')).toBe('visionos');
			expect(res.headers.get('x-ytmusic-tubehaus')).toBe(reason);
			expect(new Uint8Array(await res.arrayBuffer())).toEqual(VIS_BODY);
			expect(w.playerCalls()).toBeGreaterThan(0);
		});
	}

	it('unconfigured (no TUBEHAUS_BASE_URL — today\'s production) is the VISIONOS route, unchanged', async () => {
		const w = stubWorld({ kind: 'ok' });
		stubCache();
		const res = await get(event('vidB2', {}));
		expect(res.headers.get('x-ytmusic-tier')).toBe('visionos');
		expect(res.headers.get('x-ytmusic-tubehaus')).toBe('unconfigured');
		expect(w.thCalls()).toHaveLength(0);
	});
});

describe('TubeHaus tier — (c) a video-only answer is a failure', () => {
	it('video formats only → no-aac, VISIONOS serves, no TubeHaus media fetched', async () => {
		const w = stubWorld({ kind: 'ok', formats: VIDEO_ONLY });
		stubCache();
		const res = await get(event('vidC'));
		expect(res.status).toBe(200);
		expect(res.headers.get('x-ytmusic-tier')).toBe('visionos');
		expect(res.headers.get('x-ytmusic-tubehaus')).toBe('no-aac');
		expect(w.thCalls().some((c) => c.url.includes('/companion/'))).toBe(false);
	});
});

describe('TubeHaus tier — (d) health down bypasses the whole tier, then recovers', () => {
	it('a failed health probe → next plays skip TubeHaus entirely; after the window it is used again', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			stubCache();
			const down = stubWorld({ kind: 'ok' }, { healthOk: false });
			expect(await probeTubehausHealth(ENV, (globalThis as unknown as { caches: { default: never } }).caches.default)).toBe(false);
			const res = await get(event('vidD'));
			expect(res.headers.get('x-ytmusic-tier')).toBe('visionos');
			expect(res.headers.get('x-ytmusic-tubehaus')).toBe('health-down');
			expect(down.thVideoCalls()).toHaveLength(0); // bypassed: not even tried

			// the down window (60 s) ends → TubeHaus is tried again and serves
			vi.setSystemTime(Date.now() + 61_000);
			const up = stubWorld({ kind: 'ok' }, { healthOk: true });
			const e = event('vidD2');
			const res2 = await get(e);
			expect(res2.headers.get('x-ytmusic-tier')).toBe('tubehaus');
			expect(up.thVideoCalls()).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('a 500 on a real resolve trips the breaker: the next play does not call TubeHaus', async () => {
		stubCache();
		stubWorld({ kind: 'status', status: 500 });
		await get(event('vidD3'));
		const w = stubWorld({ kind: 'ok' });
		const res = await get(event('vidD4'));
		expect(res.headers.get('x-ytmusic-tubehaus')).toBe('health-down');
		expect(w.thVideoCalls()).toHaveLength(0);
	});

	it('the down mark is shared across isolates of a PoP through the edge cache', async () => {
		const store = stubCache();
		stubWorld({ kind: 'timeout' });
		await get(event('vidD5'));
		expect([...store.keys()].some((k) => k.includes('__tubehaus__/down'))).toBe(true);
		_resetTubehausHealth(); // a fresh isolate: no in-memory state, only the PoP cache
		const w = stubWorld({ kind: 'ok' });
		const res = await get(event('vidD6'));
		expect(res.headers.get('x-ytmusic-tubehaus')).toBe('health-down');
		expect(w.thVideoCalls()).toHaveLength(0);
	});
});

describe('TubeHaus tier — the edge audio cache still answers before any resolver', () => {
	it('a TubeHaus full-file play fills the audio cache; the next play is a cache hit with no TubeHaus call', async () => {
		stubCache();
		stubWorld({ kind: 'ok' });
		const first = event('vidE');
		const r1 = await get(first);
		await r1.arrayBuffer();
		await Promise.all(first.waited);
		const w = stubWorld({ kind: 'ok' });
		const r2 = await get(event('vidE'));
		expect(r2.headers.get('x-ytmusic-tier')).toBe('cache');
		expect(new Uint8Array(await r2.arrayBuffer())).toEqual(TH_BODY);
		expect(w.thVideoCalls()).toHaveLength(0);
	});
});
