// Per-source CORS probe (quick-261201-corsprobe — Hector 2026-10-20: "試晒 CORS 睇下仲有邊個搬得走,
// how faster it can be"; recovered by the 2026-12-01 lost-request sweep).
//
// WHAT IT ANSWERS, per source: can the browser call this upstream DIRECTLY (skipping our /api proxy
// hop, the way netease search, suyin and the qq detail call already do), and how much faster is it?
//
// HOW: for each source's hot call (search) it
//   1. sends the request the BROWSER would send — GET with `Origin: https://openmusic.lol`, or an
//      OPTIONS preflight first when the call is a POST / carries non-safelisted headers;
//   2. reads Access-Control-Allow-Origin off the answer (a browser refuses the body without it);
//   3. times the same search both ways: upstream direct vs https://openmusic.lol/api/<source>/…
//      (each sample uses a different query so the proxy's 300 s–1 h edge cache cannot flatter it).
// Then classify() turns that into one verdict. CORS is not the only wall: a source that needs an
// edge secret (joox token), a header the browser may not set (Referer / User-Agent / Cookie), a
// signed request (bilibili WBI) or is http-only (mixed content on an https page) cannot move even
// when the upstream sends `ACAO: *`, so those blockers are declared per source and win over ACAO.
//
// Run:  node scripts/cors-probe.mjs [--origin https://openmusic.lol] [--samples 3] [--json]
// Exit: 0 always for the report (it measures, it does not gate) · 1 only if the probe itself broke.

export const ORIGIN = 'https://openmusic.lol';

const Q = ['周杰倫 晴天', 'Coldplay Yellow', '陳奕迅 十年', 'Adele Hello', '鄧紫棋 光年之外'];
const enc = encodeURIComponent;

/**
 * @typedef {'direct'|'proxy'} Route
 * @typedef {null|'secret'|'headers'|'signed'|'http-only'} Blocker
 * @typedef {object} SourceProbe
 * @property {string} id         SourceId (registry.ts)
 * @property {Route} today       how the app makes this call on main today
 * @property {Blocker} blocker   a non-CORS reason the browser cannot make the call itself
 * @property {string} why        evidence for `today` / `blocker` (file it lives in)
 * @property {(q: string) => {url: string, method?: string, headers?: Record<string,string>, body?: string}} direct
 * @property {((q: string) => string) | null} proxy   own-origin /api path, or null when there is none
 */

/** One row per SourceId. registry-coverage is asserted in src/lib/health/cors-probe.test.ts. */
export const SOURCE_PROBES = /** @type {SourceProbe[]} */ ([
	{
		id: 'netease', today: 'proxy', blocker: 'headers',
		why: 'proxy/netease.ts — music.163.com cloudsearch with a Referer, then JBSou',
		direct: (q) => ({ url: `https://music.163.com/api/cloudsearch/pc?type=1&limit=10&s=${enc(q)}` }),
		proxy: (q) => `/api/netease/search?id=${enc(q)}&limit=10`
	},
	{
		id: 'qq', today: 'proxy', blocker: 'headers',
		why: 'proxy/qq.ts — JBSou (session cookie) beside the QQ smartbox, which wants a Referer',
		direct: (q) => ({ url: `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?format=json&key=${enc(q)}` }),
		proxy: (q) => `/api/qq/search?msg=${enc(q)}`
	},
	{
		id: 'joox', today: 'proxy', blocker: 'secret',
		why: 'proxy/joox.ts injects JOOX_TOKEN from platform.env — must never reach the client (T-01-04)',
		direct: (q) => ({ url: `https://apicx.asia/api/joox_music?msg=${enc(q)}` }),
		proxy: (q) => `/api/joox/search?msg=${enc(q)}`
	},
	{
		id: 'kuwo', today: 'proxy', blocker: null,
		why: 'proxy/kuwo.ts buildKuwoSearchUrl — plain GET, no headers',
		direct: (q) => ({
			url: `https://search.kuwo.cn/r.s?${new URLSearchParams({ all: q, ft: 'music', rformat: 'json', encoding: 'utf8', rn: '10', pn: '0', vipver: '1', client: 'kt', cluster: '0', mobi: '1' })}`
		}),
		proxy: (q) => `/api/kuwo/search?name=${enc(q)}`
	},
	{
		id: 'suyin', today: 'direct', blocker: null,
		why: 'sources/suyin.ts hits oiapi.net directly (quick-261020-suyin); there is no /api route',
		direct: (q) => ({ url: `https://oiapi.net/api/Kuwo?msg=${enc(q)}&n=10&br=1` }),
		proxy: null
	},
	{
		id: 'gdnetease', today: 'proxy', blocker: null,
		why: 'proxy/gdnetease.ts — plain GET to music-api.gdstudio.xyz',
		direct: (q) => ({ url: `https://music-api.gdstudio.xyz/api.php?source=netease&types=search&name=${enc(q)}&count=10&page=1` }),
		proxy: (q) => `/api/gdnetease/search?id=${enc(q)}`
	},
	{
		id: 'kugou', today: 'proxy', blocker: null,
		why: 'api/kugou/search sends a mobile User-Agent; probed here with the browser UA it would really get',
		direct: (q) => ({
			url: `https://songsearch.kugou.com/song_search_v2?keyword=${enc(q)}&page=1&pagesize=20&userid=-1&clientver=&platform=WebFilter&tag=em&filter=2&iscorrection=1&privilege_filter=0`
		}),
		proxy: (q) => `/api/kugou/search?keyword=${enc(q)}`
	},
	{
		id: 'migu', today: 'proxy', blocker: 'headers',
		why: 'api/migu/search sends Referer http://music.migu.cn/ + an Android UA; a page cannot forge Referer',
		direct: (q) => ({
			url: `https://pd.musicapp.migu.cn/MIGUM2.0/v1.0/content/search_all.do?ua=Android_migu&version=5.0.1&text=${enc(q)}&pageNo=1&pageSize=20&searchSwitch=${enc('{"song":1,"album":0,"singer":0,"tagSong":0,"mvSong":0,"songlist":0,"bestShow":1}')}`
		}),
		proxy: (q) => `/api/migu/search?keyword=${enc(q)}`
	},
	{
		id: 'fivesing', today: 'proxy', blocker: 'http-only',
		why: 'api/fivesing/search calls http://search.5sing.kugou.com — mixed content from an https page',
		direct: (q) => ({ url: `http://search.5sing.kugou.com/home/json?keyword=${enc(q)}&sort=1&page=1&pagesize=20` }),
		proxy: (q) => `/api/fivesing/search?keyword=${enc(q)}`
	},
	{
		id: 'jamendo', today: 'proxy', blocker: null,
		why: 'api/jamendo/search — the client_id is public by Jamendo design (wrangler.jsonc vars)',
		direct: (q) => ({ url: `https://api.jamendo.com/v3.0/tracks/?client_id=1df0a42f&format=json&search=${enc(q)}&audioformat=mp32&limit=10` }),
		proxy: (q) => `/api/jamendo/search?search=${enc(q)}`
	},
	{
		id: 'audius', today: 'proxy', blocker: null,
		why: 'api/audius/search — app_name is a public free-text id',
		direct: (q) => ({ url: `https://api.audius.co/v1/tracks/search?query=${enc(q)}&app_name=musicsquare` }),
		proxy: (q) => `/api/audius/search?query=${enc(q)}`
	},
	{
		id: 'archive', today: 'proxy', blocker: null,
		why: 'api/archive/search does advancedsearch + one metadata call per item server-side (two hops)',
		direct: (q) => ({ url: `https://archive.org/advancedsearch.php?q=${enc(q)}&fl[]=identifier&fl[]=title&rows=10&output=json` }),
		proxy: (q) => `/api/archive/search?keyword=${enc(q)}`
	},
	{
		id: 'bilibili', today: 'proxy', blocker: 'signed',
		why: 'proxy/bilibili.ts WBI-signs search and needs a buvid3 cookie + bilibili Referer for playurl',
		direct: (q) => ({ url: `https://api.bilibili.com/x/web-interface/search/all/v2?keyword=${enc(q)}&page=1` }),
		proxy: (q) => `/api/bilibili/search?keyword=${enc(q)}`
	},
	{
		id: 'ccmixter', today: 'proxy', blocker: null,
		why: 'api/ccmixter/search — plain GET returning XSPF',
		direct: (q) => ({ url: `https://ccmixter.org/api/query?f=xspf&t=search_uploads&search_type=any&search=${enc(q)}&limit=10` }),
		proxy: (q) => `/api/ccmixter/search?search=${enc(q)}`
	},
	{
		id: 'bandcamp', today: 'proxy', blocker: null,
		why: 'api/bandcamp/search POSTs JSON → a browser must preflight it',
		direct: (q) => ({
			url: 'https://bandcamp.com/api/bcsearch_public_api/1/autocomplete_elastic',
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ search_text: q, search_filter: 't', full_page: false, fan_id: null })
		}),
		proxy: (q) => `/api/bandcamp/search?q=${enc(q)}`
	},
	{
		id: 'ytmusic', today: 'proxy', blocker: 'headers',
		why: 'proxy/ytmusic.ts POSTs innertube JSON with client headers (X-YouTube-Client-*) the upstream checks',
		direct: () => ({
			url: 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false',
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-youtube-client-name': '67' },
			body: '{}'
		}),
		proxy: (q) => `/api/ytmusic/search?q=${enc(q)}`
	}
]);

const SAFE_HEADERS = new Set(['accept', 'accept-language', 'content-language']);
const SAFE_CT = /^(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\b/i;

/** Would a browser send an OPTIONS preflight before this request? (Fetch spec "simple request".)
 * @param {{url?: string, method?: string, headers?: Record<string,string>}} req */
export function needsPreflight(req) {
	const m = (req.method ?? 'GET').toUpperCase();
	if (!['GET', 'HEAD', 'POST'].includes(m)) return true;
	for (const [k, v] of Object.entries(req.headers ?? {})) {
		const h = k.toLowerCase();
		if (h === 'content-type') { if (!SAFE_CT.test(v)) return true; continue; }
		if (!SAFE_HEADERS.has(h)) return true;
	}
	return false;
}

/** Does this ACAO value let `origin` read the response?
 * @param {string|null|undefined} acao @param {string} [origin] */
export function acaoAllows(acao, origin = ORIGIN) {
	if (!acao) return false;
	const v = acao.trim();
	return v === '*' || v === origin;
}

/**
 * The verdict for one source. Pure — the seam the test pins.
 * @param {{ blocker: Blocker, ok: boolean, acao: string|null, preflight: null|{ok: boolean, acao: string|null, status?: number} }} r
 *   ok = the upstream answered 2xx with a body; preflight = the OPTIONS answer when one is needed.
 * @returns {'direct-ok'|'no-cors'|'blocked'|'upstream-down'}
 */
export function classify(r) {
	if (r.blocker) return 'blocked';
	if (r.preflight && !(r.preflight.ok && acaoAllows(r.preflight.acao))) return 'no-cors';
	if (!r.ok) return 'upstream-down';
	return acaoAllows(r.acao) ? 'direct-ok' : 'no-cors';
}

/** @param {(number|null)[]} xs @returns {number|null} */
const median = (xs) => {
	const s = /** @type {number[]} */ (xs.filter((x) => Number.isFinite(x))).sort((a, b) => a - b);
	return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};

/** Time one request; returns { ms, status, acao, bytes } or { error }.
 * @param {string} url @param {RequestInit} [init] @param {typeof fetch} [fetchImpl] */
async function timed(url, init = {}, fetchImpl = fetch) {
	const t0 = performance.now();
	try {
		const res = await fetchImpl(url, { ...init, redirect: 'follow', signal: AbortSignal.timeout(10_000) });
		const body = init.method === 'OPTIONS' ? '' : await res.text();
		return { ms: Math.round(performance.now() - t0), status: res.status, acao: res.headers.get('access-control-allow-origin'), bytes: body.length };
	} catch (e) {
		const err = /** @type {any} */ (e);
		return { ms: null, status: 0, acao: null, bytes: 0, error: String(err?.cause?.code ?? err?.name ?? err) };
	}
}

/** Probe one source: n samples each way, plus the preflight when one applies.
 * @param {SourceProbe} p
 * @param {{origin?: string, samples?: number, fetchImpl?: typeof fetch}} [opts] */
export async function probeSource(p, { origin = ORIGIN, samples = 3, fetchImpl = fetch } = {}) {
	const first = p.direct(Q[0]);
	let preflight = null;
	if (needsPreflight(first)) {
		const hdrs = Object.keys(first.headers ?? {}).filter((h) => !SAFE_HEADERS.has(h.toLowerCase())).join(',');
		const r = await timed(first.url, {
			method: 'OPTIONS',
			headers: { Origin: origin, 'Access-Control-Request-Method': first.method ?? 'GET', ...(hdrs ? { 'Access-Control-Request-Headers': hdrs } : {}) }
		}, fetchImpl);
		preflight = { ok: r.status >= 200 && r.status < 300, acao: r.acao, status: r.status };
	}
	const direct = [], proxy = [];
	for (let i = 0; i < samples; i++) {
		const q = Q[i % Q.length];
		const d = p.direct(q);
		direct.push(await timed(d.url, { method: d.method ?? 'GET', headers: { Origin: origin, ...(d.headers ?? {}) }, body: d.body }, fetchImpl));
		// `_cb` is dropped by every proxy adapter (they forward named params only) but is part of the
		// edge-cache key, so the proxy is timed cold — the same footing as the uncached direct call.
		if (p.proxy) {
			const u = new URL(p.proxy(q), origin);
			u.searchParams.set('_cb', `${Date.now()}${i}`);
			proxy.push(await timed(u.toString(), { headers: { Origin: origin } }, fetchImpl));
		}
	}
	const okD = direct.filter((r) => r.status >= 200 && r.status < 300 && r.bytes > 0);
	const acao = direct.find((r) => r.status)?.acao ?? null;
	const verdict = classify({ blocker: p.blocker, ok: okD.length > 0, acao, preflight });
	return {
		id: p.id, today: p.today, blocker: p.blocker, why: p.why, verdict, acao, preflight,
		directStatus: direct.map((r) => r.status || r.error), proxyStatus: proxy.map((r) => r.status || r.error),
		directMs: median(okD.map((r) => r.ms)),
		proxyMs: median(proxy.filter((r) => r.status >= 200 && r.status < 300).map((r) => r.ms))
	};
}

/** @typedef {Awaited<ReturnType<typeof probeSource>>} ProbeRow */

/** The decision a row implies.
 * @param {{verdict: string, today: Route}} row */
export function action(row) {
	if (row.verdict !== 'direct-ok') return 'stay on proxy';
	if (row.today === 'direct') return 'already direct';
	return 'CAN MOVE to browser-direct';
}

/** @param {Pick<ProbeRow, 'id'|'today'|'blocker'|'verdict'|'acao'|'preflight'|'directMs'|'proxyMs'>[]} rows  the fields the table reads */
export function toMarkdown(rows) {
	const out = [
		'| source | today | ACAO (direct) | preflight | blocker | verdict | direct ms | proxy ms | saving | action |',
		'|---|---|---|---|---|---|---|---|---|---|'
	];
	for (const r of rows) {
		const save = r.directMs != null && r.proxyMs != null ? `${r.proxyMs - r.directMs} ms (${Math.round((1 - r.directMs / r.proxyMs) * 100)}%)` : '—';
		const pf = r.preflight ? `${r.preflight.status} ${r.preflight.acao ?? '(none)'}` : 'not needed';
		out.push(`| ${r.id} | ${r.today} | ${r.acao ?? '(none)'} | ${pf} | ${r.blocker ?? '—'} | ${r.verdict} | ${r.directMs ?? '—'} | ${r.proxyMs ?? '—'} | ${save} | ${action(r)} |`);
	}
	return out.join('\n');
}

/** @param {string[]} argv */
export function parseArgs(argv) {
	const a = { origin: ORIGIN, samples: 3, json: false };
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '--origin') a.origin = argv[++i];
		else if (argv[i] === '--samples') a.samples = Math.max(1, Number(argv[++i]) || 3);
		else if (argv[i] === '--json') a.json = true;
	}
	return a;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const args = parseArgs(process.argv.slice(2));
	const rows = [];
	for (const p of SOURCE_PROBES) rows.push(await probeSource(p, args));
	console.log(args.json ? JSON.stringify({ at: new Date().toISOString(), origin: args.origin, samples: args.samples, rows }, null, 2) : toMarkdown(rows));
}
