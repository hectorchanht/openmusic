import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// The runner lives in scripts/ (plain .mjs, like upstream-health.mjs); its pure pieces are exported
// so the verdict logic is pinned here, not only exercised against the live network.
import {
	SOURCE_PROBES,
	probeSource,
	classify,
	needsPreflight,
	acaoAllows,
	action,
	toMarkdown,
	ORIGIN
} from '../../../scripts/cors-probe.mjs';
import { SOURCES } from '$lib/sources/registry';

// quick-261201-corsprobe (Hector 2026-10-20 "試晒 CORS 睇下仲有邊個搬得走"). The report is only
// worth reading if (a) it covers every source and (b) its "today" column is true. Both are seams a
// later change can silently break, so both fail here.
//
// Every describe is named DEPLOY-GATE because `pnpm test:gate` selects tests by name:
// deploy-gate-wiring.test.ts imports this file, which is how it runs before each deploy.

describe('DEPLOY-GATE CORS-PROBE: cors-probe covers the registry', () => {
	it('has exactly one probe row per registered source', () => {
		const probed = SOURCE_PROBES.map((p) => p.id).sort();
		expect(probed).toEqual(Object.keys(SOURCES).sort());
	});

	it("each row's `today` matches how the client adapter really makes the search call", () => {
		for (const p of SOURCE_PROBES) {
			const src = readFileSync(
				fileURLToPath(new URL(`../sources/${p.id}.ts`, import.meta.url)),
				'utf8'
			);
			const viaProxy = src.includes(`/api/${p.id}/search`);
			// A source moved to browser-direct (or back) without updating the probe table fails here.
			expect(viaProxy ? 'proxy' : 'direct', `${p.id}: adapter search route`).toBe(p.today);
		}
	});

	it('every proxied row names its own-origin route, every direct row an absolute upstream', () => {
		for (const p of SOURCE_PROBES) {
			expect(p.direct('x').url).toMatch(/^https?:\/\//);
			if (p.proxy) expect(p.proxy('x')).toMatch(new RegExp(`^/api/${p.id}/`));
			if (p.today === 'proxy') expect(p.proxy, `${p.id} is proxied today`).not.toBeNull();
		}
	});
});

// The source-text check above also matches a route named in a COMMENT (qq, joox, gdnetease, archive,
// ccmixter and bandcamp all have one), so it stayed green when qq search was pointed at its upstream.
// This one runs the real search() and reads the URL it requests, so prose cannot satisfy it.
describe('DEPLOY-GATE CORS-PROBE: each adapter really searches over the route its probe row names', () => {
	afterEach(() => vi.unstubAllGlobals());

	it.each(SOURCE_PROBES.map((p) => [p.id, p] as const))('%s', async (id, p) => {
		const urls: string[] = [];
		vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
			urls.push(input instanceof Request ? input.url : String(input));
			return new Response('{}', { headers: { 'content-type': 'application/json' } });
		});
		// '{}' is not a valid body for most adapters: they throw contract-drift AFTER the request.
		await SOURCES[id as keyof typeof SOURCES]
			.search('cors-route', 1, new AbortController().signal)
			.catch(() => {});

		expect(urls.length, `${id}: search() sent no request`).toBeGreaterThan(0);
		const own = 'https://own.invalid';
		const route = (u: string) => {
			const { origin, pathname } = new URL(u, own);
			return origin + pathname;
		};
		const want = p.today === 'proxy' ? p.proxy!('x') : p.direct('x').url;
		// Every request, not just the first: a direct call beside the proxied one is a move too.
		for (const u of urls) expect(route(u), `${id}: today is '${p.today}'`).toBe(route(want));
	});
});

describe('DEPLOY-GATE CORS-PROBE: classify — the browser rules, not wishful ones', () => {
	const base = { blocker: null, ok: true, acao: '*', preflight: null } as const;

	it('direct-ok only with a 2xx body AND an ACAO that admits the origin', () => {
		expect(classify(base)).toBe('direct-ok');
		expect(classify({ ...base, acao: ORIGIN })).toBe('direct-ok');
	});

	it('no ACAO, or a different origin, is no-cors even when the upstream answers 200', () => {
		expect(classify({ ...base, acao: null })).toBe('no-cors');
		expect(classify({ ...base, acao: 'https://example.com' })).toBe('no-cors');
	});

	it('a failed preflight is no-cors even if the GET itself carries ACAO', () => {
		expect(classify({ ...base, preflight: { ok: false, acao: null } })).toBe('no-cors');
		expect(classify({ ...base, preflight: { ok: true, acao: null } })).toBe('no-cors');
		expect(classify({ ...base, preflight: { ok: true, acao: '*' } })).toBe('direct-ok');
	});

	it('a declared blocker (secret / forged headers / signing / http-only) wins over ACAO *', () => {
		for (const blocker of ['secret', 'headers', 'signed', 'http-only'] as const) {
			expect(classify({ ...base, blocker })).toBe('blocked');
		}
	});

	it('the joox token row can never be reported as movable', () => {
		const joox = SOURCE_PROBES.find((p) => p.id === 'joox');
		expect(joox?.blocker).toBe('secret');
	});

	it('an upstream that does not answer is upstream-down, never direct-ok', () => {
		expect(classify({ ...base, ok: false })).toBe('upstream-down');
	});
});

describe('DEPLOY-GATE CORS-PROBE: needsPreflight — Fetch-spec simple requests', () => {
	it('plain GET needs none', () => expect(needsPreflight({ url: 'x' })).toBe(false));
	it('JSON POST needs one', () =>
		expect(needsPreflight({ method: 'POST', headers: { 'content-type': 'application/json' } })).toBe(true));
	it('form POST needs none', () =>
		expect(needsPreflight({ method: 'POST', headers: { 'Content-Type': 'text/plain' } })).toBe(false));
	it('a custom header needs one', () =>
		expect(needsPreflight({ headers: { 'x-youtube-client-name': '67' } })).toBe(true));
});

describe('DEPLOY-GATE CORS-PROBE: report', () => {
	it('acaoAllows is exact, not a substring match', () => {
		expect(acaoAllows('https://openmusic.lol.evil.com')).toBe(false);
		expect(acaoAllows(' * ')).toBe(true);
	});

	it('only a proxied direct-ok row is reported as movable', () => {
		expect(action({ verdict: 'direct-ok', today: 'proxy' })).toMatch(/CAN MOVE/);
		expect(action({ verdict: 'direct-ok', today: 'direct' })).toBe('already direct');
		expect(action({ verdict: 'no-cors', today: 'proxy' })).toBe('stay on proxy');
	});

	it('renders one table line per row', () => {
		const md = toMarkdown([
			{ id: 'jamendo', today: 'proxy', blocker: null, verdict: 'direct-ok', acao: '*', preflight: null, directMs: 300, proxyMs: 400 }
		]);
		expect(md.split('\n')).toHaveLength(3);
		expect(md).toContain('100 ms (25%)');
	});
});

// The verdict is only as true as the request behind it. These run the real probe on a fake network.
describe('DEPLOY-GATE CORS-PROBE: probeSource asks what a browser would ask', () => {
	type Call = { url: string; method: string; headers: Headers };
	function network(answer: (c: Call) => { status?: number; acao?: string }) {
		const calls: Call[] = [];
		const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const call = { url: String(input), method: init?.method ?? 'GET', headers: new Headers(init?.headers) };
			calls.push(call);
			const { status = 200, acao } = answer(call);
			return new Response(call.method === 'OPTIONS' ? null : 'body', {
				status,
				headers: acao ? { 'access-control-allow-origin': acao } : {}
			});
		}) as typeof fetch;
		return { calls, fetchImpl };
	}
	const row = (id: string) => SOURCE_PROBES.find((p) => p.id === id)!;
	const isProxy = (c: Call) => c.url.startsWith(`${ORIGIN}/api/`);

	it('every upstream call carries our Origin, and a simple GET sends no preflight', async () => {
		const { calls, fetchImpl } = network(() => ({ acao: '*' }));
		const r = await probeSource(row('jamendo'), { samples: 3, fetchImpl });
		const direct = calls.filter((c) => !isProxy(c));
		expect(direct).toHaveLength(3);
		for (const c of direct) expect(c.headers.get('origin')).toBe(ORIGIN);
		expect(calls.some((c) => c.method === 'OPTIONS')).toBe(false);
		expect(r.verdict).toBe('direct-ok');
	});

	it('the ACAO is read off the upstream, never off our own proxy', async () => {
		const { fetchImpl } = network((c) => (isProxy(c) ? { acao: '*' } : {}));
		expect((await probeSource(row('kuwo'), { samples: 1, fetchImpl })).verdict).toBe('no-cors');
	});

	it('a JSON POST is preflighted first, and a refused preflight decides the verdict', async () => {
		const { calls, fetchImpl } = network((c) => (c.method === 'OPTIONS' ? { status: 404 } : { acao: '*' }));
		const r = await probeSource(row('bandcamp'), { samples: 1, fetchImpl });
		expect(calls[0].method).toBe('OPTIONS');
		expect(calls[0].headers.get('origin')).toBe(ORIGIN);
		expect(calls[0].headers.get('access-control-request-method')).toBe('POST');
		expect(calls[0].headers.get('access-control-request-headers')).toBe('content-type');
		expect(r.verdict).toBe('no-cors');
	});

	it('each sample is a new query, and the proxy URL is never one the edge cache already holds', async () => {
		const { calls, fetchImpl } = network(() => ({ acao: '*' }));
		await probeSource(row('audius'), { samples: 3, fetchImpl });
		const proxied = calls.filter(isProxy);
		expect(new Set(calls.filter((c) => !isProxy(c)).map((c) => c.url)).size).toBe(3);
		expect(proxied).toHaveLength(3);
		expect(new Set(proxied.map((c) => new URL(c.url).searchParams.get('query'))).size).toBe(3);
		for (const c of proxied) expect(new URL(c.url).searchParams.get('_cb')).toBeTruthy();
		expect(new Set(proxied.map((c) => new URL(c.url).searchParams.get('_cb'))).size).toBe(3);
	});

	it('an upstream answering errors is upstream-down with no direct time, whatever its ACAO', async () => {
		const { fetchImpl } = network((c) => (isProxy(c) ? {} : { status: 500, acao: '*' }));
		const r = await probeSource(row('jamendo'), { samples: 1, fetchImpl });
		expect(r.verdict).toBe('upstream-down');
		expect(r.directMs).toBeNull();
	});
});
