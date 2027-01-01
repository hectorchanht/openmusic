// Upstream health check (quick-260831-sh9).
//
// WHY THIS EXISTS: on 2026-08-31 we found that kuwo's then-upstream (the cenguigui kuwo API) had been
// serving an EXPIRED TLS certificate since 2026-04-14 — Cloudflare had been returning 526 for
// every /api/kuwo/* request for four and a half months and nobody noticed. Because kuwo was the
// registry's primary source, that silently emptied the similar-song fallbacks and collapsed
// Up-Next to a random grab-bag for any track Last.fm had no data for.
//
// The bug was not the certificate. The bug was that an upstream could die and stay dead without
// producing a single visible signal. This script is that signal.
//
// TWO KINDS OF CHECK, because the kuwo failure and the /api/translate failure look different:
//   1. CERT   — days until each upstream host's TLS certificate expires. Catches the kuwo class
//               BEFORE it breaks, and would have flagged it on day one.
//   2. PAYLOAD — a real request whose RESPONSE BODY is asserted. A 200 is not proof of health:
//               /api/translate is documented in CLAUDE.md as returning 200 with the originals echoed
//               back, and MusicBrainz answers a rate-limit with 200-shaped errors in some paths.
//               Every probe therefore asserts something only a working upstream can produce.
//
// SEVERITY reflects real user impact given the current fallback chains, so the job fails only
// when something is actually broken for users:
//   critical — no fallback covers it; playback or the whole album/cover layer degrades.
//   degraded — a documented fallback absorbs it (quality drops, nothing breaks).
// kuwo is 'degraded' because qq/netease sit above it in the resolve floor (#3), so its loss is
// absorbed. quick-261004-n1i moved it off that dead cenguigui host onto search.kuwo.cn + the
// musicdl resolver chain (haitangw primary), and these probes now watch those hosts. A
// permanently-red check trains people to ignore the whole report, which is how this started.
//
// Run: node scripts/upstream-health.mjs [--origin https://openmusic.lol] [--warn-days 30]
// Exit: 0 all good (or only degraded findings) · 1 a critical check failed.
import tls from 'node:tls';

/** @typedef {'critical'|'degraded'} Severity */

/**
 * @typedef {object} CertCheck
 * @property {string} host
 * @property {Severity} severity
 * @property {string} why  what breaks for users if this host goes away
 */

/**
 * @typedef {object} PayloadCheck
 * @property {string} id
 * @property {Severity} severity
 * @property {string} path      absolute URL, or a /api/... path resolved against --origin
 * @property {(body: string) => boolean} assert
 * @property {string} expects   human description of what `assert` requires
 * @property {(body: string, fetchImpl?: typeof fetch) => Promise<{ok: boolean, detail: string}>} [verify]
 *   optional async second stage, run only when `assert` passed (kuwo/resolve full-length HEAD)
 * @property {(headers: Headers) => string} [why]
 *   optional cause read from the response headers, printed when `assert` failed
 */

/** Hosts whose certificate expiry we track. */
export const CERT_CHECKS = /** @type {CertCheck[]} */ ([
	{ host: 'api.deezer.com', severity: 'critical', why: 'covers, artist albums, similar artists, radio' },
	{ host: 'api.qijieya.cn', severity: 'critical', why: 'netease audio + lyrics (its search is music.163.com now)' },
	{ host: 'api.byfuns.top', severity: 'critical', why: 'netease audio of paid songs — the other resolvers give no link or a 30 s clip' },
	{ host: 'www.jbsou.cn', severity: 'critical', why: 'qq audio (the only resolver) + qq search; netease search and audio fallback' },
	{ host: 'u.y.qq.com', severity: 'critical', why: 'qq song detail — no qq song resolves without it' },
	{ host: 'c.y.qq.com', severity: 'degraded', why: 'qq search second leg (smartbox) + qq lyrics; JBSou covers the search' },
	{ host: 'music.163.com', severity: 'degraded', why: 'netease search first leg; JBSou covers it with names only' },
	{ host: 'musicbrainz.org', severity: 'degraded', why: 'CJK identity + original-script albums; falls back to Deezer' },
	{ host: 'coverartarchive.org', severity: 'degraded', why: 'MusicBrainz album art; falls back to the gradient' },
	{ host: 'ws.audioscrobbler.com', severity: 'degraded', why: 'Last.fm similar/enrich; falls back to Deezer' },
	{ host: 'search.kuwo.cn', severity: 'degraded', why: 'kuwo search — resolve floor #3; qq/netease cover a miss' },
	{
		host: 'musicapi.haitangw.net',
		severity: 'degraded',
		why: 'kuwo audio PRIMARY resolver (musicdl chain); music.nxinxz.com is the http-only second'
	}
]);

/** Parse a JSON body, returning null instead of throwing.
 * @param {string} body
 * @returns {any}
 */
function json(body) {
	try {
		return JSON.parse(body);
	} catch {
		return null;
	}
}

/**
 * Functional probes. Keyless upstreams are hit DIRECTLY (the point is upstream health, not ours).
 * Two kinds go through our own origin: anything needing an edge-injected secret, which also proves
 * the secret is still wired, and qq/netease, whose routes choose between upstreams. A host that
 * answers a CI runner may still refuse our edge, and only the origin shows what a listener gets.
 */
export const PAYLOAD_CHECKS = /** @type {PayloadCheck[]} */ ([
	{
		id: 'deezer/search',
		severity: 'critical',
		path: 'https://api.deezer.com/search/artist?q=Coldplay&limit=5',
		expects: 'an artist array containing a high-fan Coldplay',
		// Asserts nb_fan is present, because the namesake-shell bug (fixed 2026-08-31) was invisible
		// to a mere "did it return rows" check — the shells return rows, just useless ones.
		assert: (b) => {
			const d = json(b);
			return Array.isArray(d?.data) && d.data.some((/** @type {any} */ a) => (a?.nb_fan ?? 0) > 1_000_000);
		}
	},
	{
		id: 'netease/search (via origin)',
		severity: 'critical',
		path: '/api/netease/search?id=Coldplay&limit=5',
		expects: 'a non-empty array of rows carrying name + artist',
		assert: (b) => {
			const d = json(b);
			return Array.isArray(d) && d.length > 0 && typeof d[0]?.name === 'string';
		}
	},
	{
		id: 'qq/search (via origin)',
		severity: 'critical',
		path: '/api/qq/search?msg=Coldplay&limit=5',
		expects: 'rows carrying song_title + song_mid',
		assert: (b) => {
			const d = json(b);
			const rows = Array.isArray(d) ? d : d?.data;
			return Array.isArray(rows) && rows.length > 0 && typeof rows[0]?.song_title === 'string';
		}
	},
	{
		id: 'netease/audio (via origin)',
		severity: 'critical',
		path: '/api/stream-url?source=netease&id=66285',
		expects: 'an https *.music.126.net audio url',
		assert: (b) => /^https:\/\/[a-z0-9-]+\.music\.126\.net\//.test(String(json(b)?.url ?? '')),
		verify: (b, fetchImpl = fetch) => verifyFullLength(json(b)?.url, fetchImpl)
	},
	{
		// A paid song: the first resolver gives no link, so this is the second one (netease.ts).
		id: 'netease/audio-paid (via origin)',
		severity: 'critical',
		path: '/api/stream-url?source=netease&id=536622304&seconds=256',
		expects: 'an https *.music.126.net audio url of a paid song (Lemon, 256 s)',
		assert: (b) => /^https:\/\/[a-z0-9-]+\.music\.126\.net\//.test(String(json(b)?.url ?? '')),
		verify: (b, fetchImpl = fetch) => verifyFullLength(json(b)?.url, fetchImpl)
	},
	{
		id: 'qq/audio (via origin)',
		severity: 'critical',
		path: `/api/jbsou/resolve?type=qq&id=0039MnYb0qxYhV&title=${encodeURIComponent('晴天')}&artist=${encodeURIComponent('周杰伦')}`,
		expects: 'an https *.qq.com audio url',
		assert: (b) => /^https:\/\/[a-z0-9.-]+\.qq\.com\//.test(String(json(b)?.url ?? '')),
		verify: (b, fetchImpl = fetch) => verifyFullLength(json(b)?.url, fetchImpl)
	},
	{
		id: 'musicbrainz/artist',
		severity: 'degraded',
		path: 'https://musicbrainz.org/ws/2/artist/?query=%E5%91%A8%E6%9D%B0%E5%80%AB&fmt=json&limit=1',
		expects: 'a score-100 CJK artist match (the identity layer working, not just a 200)',
		assert: (b) => {
			const d = json(b);
			const a = d?.artists?.[0];
			return !!a?.id && (a?.score ?? 0) >= 90;
		}
	},
	{
		id: 'coverartarchive',
		severity: 'degraded',
		// A stable, long-standing release-group (周杰倫 — 最偉大的作品).
		path: 'https://coverartarchive.org/release-group/8770e36c-464b-47ea-9a62-862025d27bf8/front-250',
		expects: 'image bytes (follows the archive.org redirect)',
		assert: (b) => b.length > 1000
	},
	{
		// The country shelves (shelf-source.ts), through the route a visitor uses.
		id: 'shelves/country (via origin)',
		severity: 'critical',
		path: '/api/charts?src=apple&kind=songs&cc=hk',
		expects: 'a non-empty items array — the country shelves on home are gone without it',
		assert: (b) => json(b)?.items?.length > 0
	},
	{
		// The tag shelves. Pop is only on the allowlist for them, so this also proves the allowlist.
		id: 'shelves/tag (via origin)',
		severity: 'critical',
		path: '/api/deezer/chart?genre=132&limit=5',
		expects: 'tracks and NO artists (artists = the genre id was ignored) — the tag shelves are gone without it',
		assert: (b) => {
			const d = json(b);
			return d?.tracks?.length > 0 && d.artists?.length === 0;
		}
	},
	{
		// The artist page's biography and genres (artist-about.ts): Deezer id → Wikidata → Wikipedia.
		id: 'artist/about (via origin)',
		severity: 'degraded',
		path: '/api/artist-about?deezer=412&lang=en',
		expects: 'the Wikipedia intro of Queen — artist pages have no biography without it',
		assert: (b) => /british rock band/i.test(json(b)?.bio ?? '')
	},
	{
		// An album opened by artist + title: the page reads its songs by this id (album-tracklist.ts).
		id: 'album/by-name (via origin)',
		severity: 'critical',
		// The CDN in front of pages.dev keeps a visitor's answer for a day, also across a deploy that
		// changes it. `probe` makes this its own entry.
		path: '/api/deezer/album?title=Parachutes&artist=Coldplay&probe=id',
		expects: 'a Deezer album id — chart albums open empty without it',
		assert: (b) => json(b)?.id > 0
	},
	{
		// Degraded: Last.fm refuses every read since 2026-12-01 unless the key owner has Pro (error 33),
		// and the shelves no longer read it first. The two probes above are what goes red for them.
		id: 'lastfm/chart (via origin)',
		severity: 'degraded',
		path: '/api/lastfm/discovery?method=chart.gettoptracks&limit=5',
		expects: 'a non-empty items array — Last.fm answers reads again (artist bios, listener counts, similar songs)',
		assert: (b) => {
			const d = json(b);
			return Array.isArray(d?.items) && d.items.length > 0;
		},
		why: (h) =>
			`x-lastfm-error: ${h.get('x-lastfm-error') ?? 'none'} (no-key = LASTFM_KEY missing in Pages, 10 = invalid key, 26 = suspended key, 29 = rate limit, 33 = key owner needs Last.fm Pro)`
	},
	{
		id: 'lastfm/similar (via origin)',
		severity: 'degraded',
		path: '/api/similar?artist=Coldplay&limit=5',
		expects: 'a non-empty artists array — also proves LASTFM_KEY is still injected at the edge',
		assert: (b) => {
			const d = json(b);
			return Array.isArray(d?.artists) && d.artists.length > 0;
		}
	},
	{
		id: 'kuwo/search',
		severity: 'degraded',
		path: 'https://search.kuwo.cn/r.s?all=Coldplay&ft=music&rformat=json&encoding=utf8&rn=5&pn=0&vipver=1&client=kt&cluster=0&mobi=1',
		expects: 'an abslist carrying MUSICRID rows',
		assert: (b) => {
			const d = json(b);
			return Array.isArray(d?.abslist) && d.abslist.length > 0 && typeof d.abslist[0]?.MUSICRID === 'string';
		}
	},
	{
		id: 'kuwo/resolve',
		severity: 'degraded',
		path: 'https://musicapi.haitangw.net/music/kw.php?id=228908&level=standard&type=json',
		expects: 'code 200 and an https *.kuwo.cn audio url — proves the full-length resolver is alive',
		assert: (b) => {
			const d = json(b);
			return d?.code == 200 && /^https:\/\/[a-z0-9-]+\.kuwo\.cn\//.test(String(d?.data?.url ?? ''));
		},
		// A valid url is not proof of a FULL song: kuwo's official endpoint answers this exact shape
		// with an ~11 s preview (~180 KB), and the never-stop guard cannot catch that — the clip plays
		// fine, then ends. HEAD the url and require ≥80% of the full 128k length of the reference
		// track (晴天, 269 s). See quick-261004-n1i / debug kuwo-upstream-dead-gate-never-trips.
		verify: (b, fetchImpl = fetch) => verifyFullLength(json(b)?.data?.url, fetchImpl)
	}
]);

/** The audio probes play 晴天 (269 s) or 葡萄成熟时 (277 s); the lowest full file is 128 kbps. */
export const FULL_SONG_MIN_BYTES = Math.floor(((269 * 128000) / 8) * 0.8);

/**
 * HEAD a resolved audio url → { ok, detail }. ok only when it is at least FULL_SONG_MIN_BYTES.
 * @param {unknown} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ok: boolean, detail: string}>}
 */
export async function verifyFullLength(url, fetchImpl = fetch) {
	const res = await fetchImpl(String(url), { method: 'HEAD', signal: AbortSignal.timeout(15000) });
	const bytes = Number(res.headers.get('content-length') || 0);
	return res.ok && bytes >= FULL_SONG_MIN_BYTES
		? { ok: true, detail: `payload ok, full length (${bytes} bytes)` }
		: { ok: false, detail: `PREVIEW-SIZED audio: ${bytes} bytes < ${FULL_SONG_MIN_BYTES} (http ${res.status}) — resolver serving clips?` };
}

/**
 * Days until `host`'s TLS certificate expires.
 * Resolves to a negative number for an already-expired cert, or null when the handshake itself
 * fails (which is what an expired cert looks like from a validating client — hence `rejectUnauthorized:
 * false`, so we can still READ the dates of a cert that no longer validates and report WHY).
 * @param {string} host
 * @param {number} [timeoutMs]
 * @returns {Promise<{days: number|null, validTo: string|null, error: string|null}>}
 */
export function certDaysRemaining(host, timeoutMs = 10000) {
	return new Promise((resolve) => {
		let settled = false;
		/** @param {{days: number|null, validTo: string|null, error: string|null}} v */
		const done = (v) => {
			if (!settled) {
				settled = true;
				resolve(v);
			}
		};
		try {
			const socket = tls.connect(
				{ host, port: 443, servername: host, rejectUnauthorized: false, timeout: timeoutMs },
				() => {
					const cert = socket.getPeerCertificate();
					socket.end();
					if (!cert || !cert.valid_to) return done({ days: null, validTo: null, error: 'no peer certificate' });
					const expiry = Date.parse(cert.valid_to);
					if (Number.isNaN(expiry)) return done({ days: null, validTo: cert.valid_to, error: 'unparsable valid_to' });
					const days = Math.floor((expiry - Date.now()) / 86_400_000);
					done({ days, validTo: cert.valid_to, error: null });
				}
			);
			socket.on('timeout', () => {
				socket.destroy();
				done({ days: null, validTo: null, error: 'timeout' });
			});
			socket.on('error', (e) => done({ days: null, validTo: null, error: e?.message ?? 'socket error' }));
		} catch (e) {
			done({ days: null, validTo: null, error: e instanceof Error ? e.message : String(e) });
		}
	});
}

/** Resolve a check path against the origin when it is not already absolute.
 * @param {string} path
 * @param {string} origin
 * @returns {string}
 */
export function resolvePath(path, origin) {
	return /^https?:\/\//i.test(path) ? path : `${origin.replace(/\/+$/, '')}${path}`;
}

/**
 * Decide the overall exit code. ONLY critical failures fail the job — a degraded finding is
 * reported and left visible without training people to ignore a permanently-red check.
 * @param {{severity: Severity, ok: boolean}[]} results
 */
export function exitCodeFor(results) {
	return results.some((r) => r.severity === 'critical' && !r.ok) ? 1 : 0;
}

/** @param {string[]} argv */
export function parseArgs(argv) {
	/**
	 * @param {string} flag
	 * @param {string} fallback
	 * @returns {string}
	 */
	const get = (flag, fallback) => {
		const i = argv.indexOf(flag);
		return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
	};
	return {
		origin: get('--origin', 'https://openmusic.lol'),
		warnDays: Number(get('--warn-days', '30')) || 30
	};
}

// ---- runner ------------------------------------------------------------------------------

async function main() {
	const { origin, warnDays } = parseArgs(process.argv.slice(2));
	/** @type {{severity: Severity, ok: boolean}[]} */
	const results = [];
	/** @param {string} s */
	const line = (s) => console.log(s);

	line(`Upstream health — origin ${origin}, cert warning at <${warnDays}d\n`);

	line('CERTIFICATES');
	for (const c of CERT_CHECKS) {
		const { days, validTo, error } = await certDaysRemaining(c.host);
		const ok = error === null && days !== null && days >= warnDays;
		results.push({ severity: c.severity, ok });
		const status = error
			? `HANDSHAKE FAILED (${error})`
			: days !== null && days < 0
				? `EXPIRED ${Math.abs(days)}d ago (${validTo})`
				: `${days}d left (${validTo})`;
		line(`  ${ok ? 'ok  ' : c.severity === 'critical' ? 'FAIL' : 'warn'}  ${c.host.padEnd(24)} ${status}`);
		if (!ok) line(`        ↳ ${c.why}`);
	}

	line('\nPAYLOADS');
	for (const p of PAYLOAD_CHECKS) {
		const url = resolvePath(p.path, origin);
		let ok = false;
		let detail = '';
		// Retry a rate-limit answer. MusicBrainz throttles at ~1 req/s and replies 503; without
		// this the check goes red on timing alone, and a check that cries wolf is one people stop
		// reading — the precise failure mode this script exists to prevent.
		for (let attempt = 0; attempt < 3; attempt++) {
			try {
				const res = await fetch(url, {
					redirect: 'follow',
					headers: {
						// MusicBrainz blocks generic agents; harmless everywhere else.
						'User-Agent': 'openmusic-healthcheck/1.0 ( https://openmusic.lol )'
					},
					signal: AbortSignal.timeout(15000)
				});
				if ((res.status === 503 || res.status === 429) && attempt < 2) {
					await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
					continue;
				}
				const body = await res.text();
				let pass = res.ok && p.assert(body);
				let verdict = pass ? 'payload ok' : `200 but assertion FAILED — expected ${p.expects}`;
				// Optional async second stage (only kuwo/resolve today), run only on a passing body.
				// `ok` is assigned AFTER it, so a verify that throws leaves the check failed, not green.
				if (pass && p.verify) ({ ok: pass, detail: verdict } = await p.verify(body));
				if (!pass && p.why) verdict += `; ${p.why(res.headers)}`;
				ok = pass;
				detail = res.ok ? verdict : `http ${res.status}`;
			} catch (e) {
				detail = e instanceof Error ? e.message : String(e);
			}
			break;
		}
		results.push({ severity: p.severity, ok });
		line(`  ${ok ? 'ok  ' : p.severity === 'critical' ? 'FAIL' : 'warn'}  ${p.id.padEnd(28)} ${detail}`);
	}

	const criticalFails = results.filter((r) => r.severity === 'critical' && !r.ok).length;
	const degradedFails = results.filter((r) => r.severity === 'degraded' && !r.ok).length;
	line(`\n${criticalFails} critical failure(s), ${degradedFails} degraded finding(s).`);
	if (criticalFails === 0 && degradedFails > 0) {
		line('Degraded findings do not fail this job — a fallback covers each of them.');
	}
	process.exit(exitCodeFor(results));
}

// Only run when executed directly, so the tests can import the pure pieces.
if (import.meta.url === `file://${process.argv[1]}`) {
	await main();
}
