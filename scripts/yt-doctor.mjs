// OpenMusic DAILY LIVE DOCTOR (openmusic-tubehaus-resolver, Hector 2026-12-01 23:42).
//
// Probes live YouTube leg by leg — NOT just the total — because a green total over a dead leg is
// the seed of silent breakage:
//   search   — the live /api/ytmusic/search answers real results, for several queries
//   visionos — direct InnerTube VISIONOS from THIS host, with the client row in yt-clients.json,
//              and the first 2 MB of real googlevideo bytes
//   tubehaus — the self-hosted TubeHaus: /api/p/health, /api/v1/videos/:id?local=true and the first
//              2 MB of its proxied bytes (SABR is its second foot)
//   edge     — the live production chain https://openmusic.lol/api/ytmusic/stream/:id (first 2 MB,
//              records the x-ytmusic-tier that answered)
// Verdict + ticket text: src/lib/services/yt-doctor.ts (pure, unit-tested).
// YELLOW / RED → a board ticket in ~/agent-board/.planning/todos/pending/ with the evidence; when the
// visionos leg is dead the repair probe tries every `playerCandidates` row and proposes the first one
// that streams (a config-only change; the fix counts only after a GREEN re-run). A run held by the open
// TubeHaus human gate (edge egress refused + tubehaus=unconfigured) goes to parked/ once, with a GATE line.
//
// Run:  node scripts/yt-doctor.mjs [--tubehaus http://100.67.23.125:3010] [--config path.json]
//       [--origin https://openmusic.lol] [--todos ~/agent-board/.planning/todos/pending]
//       [--no-ticket] [--json out.json] [--samples id,id,id] [--skip visionos,tubehaus] [--settle-ms 90000]
// A dead visionos leg is re-probed once after --settle-ms (default SETTLE_MS) before it counts: googlevideo
// refuses this host in bursts that outlast the per-sample 3 s retry (YELLOW 2026-12-19).
// Exit: 0 green · 1 yellow · 2 red.
// Scheduled daily: the full leg-by-leg run on Mac32 (~/Library/LaunchAgents/lol.openmusic.yt-doctor.plist,
// files board tickets) + the production-chain legs in CI (.github/workflows/yt-doctor.yml).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { classify, diagnoseTubehausDown, needsSettle, settleLeg, SETTLE_MS, ticketMarkdown, ticketTarget } from '../src/lib/services/yt-doctor.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, dflt) => {
	const i = process.argv.indexOf('--' + name);
	return i > 0 ? process.argv[i + 1] : dflt;
};
const flag = (name) => process.argv.includes('--' + name);

const CONFIG = arg('config', path.join(HERE, '../src/lib/proxy/yt-clients.json'));
const TABLE = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const TUBEHAUS = arg('tubehaus', process.env.TUBEHAUS_DOCTOR_BASE ?? 'http://100.67.23.125:3010');
const TUBEHAUS_AUTH = process.env.TUBEHAUS_AUTH ?? '';
const ORIGIN = arg('origin', 'https://openmusic.lol');
const TODOS = arg('todos', path.join(os.homedir(), 'agent-board/.planning/todos/pending'));
// Stable, everyday songs (label MV, Cantopop, a long-standing hit) — see docs/spikes/tubehaus-2026-12-06.md.
const SAMPLES = arg('samples', 'JGwWNGJdvx8,bWxHgHLJlYw,kJQP7kiw5Fk').split(',');
const SEARCH_NAMES = ['陳奕迅', 'Adele', '五月天', 'Radiohead', '鄧麗君', 'Daft Punk', '王菲', 'Nina Simone'];
const PROBE_BYTES = 2 * 1024 * 1024;
// --skip visionos,tubehaus — legs this host cannot judge fairly (CI: no tailnet to TubeHaus, and a
// datacenter runner IP is not the edge's egress, so a direct VISIONOS miss there proves nothing).
const SKIP = new Set((arg('skip', '') || '').split(',').filter(Boolean));
const skipped = (leg) => ({ leg, probed: false, samples: [] });

// Mirrors of ytmusic-innertube.ts (src/lib/services/yt-doctor.test.ts asserts they stay equal).
const SEARCH_URL = 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false';
const PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
const IT_HEADERS = { 'content-type': 'application/json', origin: 'https://music.youtube.com', referer: 'https://music.youtube.com/' };

const errText = (e) => String(e?.message ?? e).replace(/key=[\w-]+/g, 'key=…').slice(0, 300);
const now = () => Date.now();

/** Read up to `limit` bytes of a body, then cancel the rest. */
async function readSome(res, limit = PROBE_BYTES) {
	const reader = res.body.getReader();
	let n = 0;
	while (n < limit) {
		const { done, value } = await reader.read();
		if (done) break;
		n += value.byteLength;
	}
	await reader.cancel().catch(() => {});
	return n;
}

async function visitorData() {
	const res = await fetch(SEARCH_URL, {
		method: 'POST',
		headers: IT_HEADERS,
		body: JSON.stringify({ context: { client: { ...TABLE.webRemix, hl: 'en', gl: 'US' } }, query: 'music' }),
		signal: AbortSignal.timeout(10_000)
	});
	if (!res.ok) throw new Error('visitorData search HTTP ' + res.status);
	const j = await res.json();
	return j?.responseContext?.visitorData ?? null;
}

/** One VISIONOS-style resolve + 2 MB of bytes with a given client row. */
async function playWithRow(row, videoId, vd) {
	const t0 = now();
	const { userAgent, ...fields } = row;
	const client = { ...fields, hl: 'en', gl: 'US', ...(vd ? { visitorData: vd } : {}) };
	const res = await fetch(PLAYER_URL, {
		method: 'POST',
		headers: { ...IT_HEADERS, ...(userAgent ? { 'user-agent': userAgent } : {}) },
		body: JSON.stringify({ context: { client }, videoId, contentCheckOk: true, racyCheckOk: true }),
		signal: AbortSignal.timeout(10_000)
	});
	if (!res.ok) return { videoId, ok: false, error: 'player HTTP ' + res.status, ms: now() - t0 };
	const j = await res.json();
	const ps = j?.playabilityStatus;
	if (ps?.status !== 'OK') return { videoId, ok: false, error: `${ps?.status}: ${ps?.reason ?? ''}`.trim(), ms: now() - t0 };
	const fmts = j?.streamingData?.adaptiveFormats ?? [];
	const f =
		fmts.find((x) => x.itag === 140 && x.url) ??
		fmts.filter((x) => x.url && String(x.mimeType).startsWith('audio/mp4')).sort((a, b) => b.bitrate - a.bitrate)[0];
	if (!f) return { videoId, ok: false, error: 'no direct audio/mp4 url (SABR-only / ciphered)', ms: now() - t0 };
	const media = await fetch(f.url, { headers: { Range: 'bytes=0-' }, signal: AbortSignal.timeout(20_000) });
	if (!media.ok) {
		await media.body?.cancel().catch(() => {});
		return { videoId, ok: false, error: 'googlevideo HTTP ' + media.status, ms: now() - t0 };
	}
	const bytes = await readSome(media);
	const want = Math.min(PROBE_BYTES, Number(f.contentLength ?? PROBE_BYTES));
	return { videoId, ok: bytes >= want, bytes, ms: now() - t0, via: `${row.clientName} ${row.clientVersion}`, ...(bytes < want ? { error: `short read ${bytes}/${want}` } : {}) };
}

async function legVisionos() {
	let vd = null;
	try {
		vd = await visitorData();
	} catch (e) {
		return { leg: 'visionos', probed: true, samples: SAMPLES.map((videoId) => ({ videoId, ok: false, error: errText(e) })) };
	}
	const samples = [];
	const play = (id) => playWithRow(TABLE.player, id, vd).catch((e) => ({ videoId: id, ok: false, error: errText(e) }));
	for (const id of SAMPLES) {
		// Same rule as the edge leg: googlevideo answers 403 in bursts (RED 2026-12-16: 3/3 × 403, then
		// the same row streamed seconds later), so a sample fails only when a retry 3 s later fails too.
		let s = await play(id);
		if (!s.ok) {
			await new Promise((r) => setTimeout(r, 3000));
			const again = await play(id);
			s = again.ok ? { ...again, via: `${again.via} (retry; 1st: ${s.error})` } : { ...again, error: `${again.error} (and 1st: ${s.error})` };
		}
		samples.push(s);
	}
	return { leg: 'visionos', probed: true, samples, note: `client ${TABLE.player.clientName} ${TABLE.player.clientVersion} from ${path.basename(CONFIG)}` };
}

// When TubeHaus runs on THIS host, look at it from the host side: who listens on its port, does that
// binary still exist, and does macOS' firewall list it (YELLOW 2026-12-21: a Homebrew Python upgrade
// left a firewall-dropped server and the ticket said only `fetch failed`). Best-effort, macOS only:
// any probe that fails just leaves that fact out. Pure verdict: diagnoseTubehausDown in yt-doctor.ts.
function tubehausHostFacts() {
	let u;
	try {
		u = new URL(TUBEHAUS);
	} catch {
		return null;
	}
	const local = Object.values(os.networkInterfaces()).flat().some((a) => a?.address === u.hostname) || ['localhost', '127.0.0.1'].includes(u.hostname);
	if (!local || process.platform !== 'darwin') return null;
	const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
	const run = (cmd, args) => {
		try {
			return execFileSync(cmd, args, { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] });
		} catch (e) {
			return String(e?.stdout ?? '');
		}
	};
	const pid = Number(run('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).trim().split('\n')[0]);
	const exe = pid ? run('/bin/ps', ['-o', 'comm=', '-p', String(pid)]).trim() : '';
	const fw = '/usr/libexec/ApplicationFirewall/socketfilterfw';
	return {
		port,
		listener: pid && exe ? { pid, exe, exeExists: fs.existsSync(exe) } : null,
		firewallOn: /enabled/i.test(run(fw, ['--getglobalstate'])),
		firewallApps: [...run(fw, ['--listapps']).matchAll(/^\s*\d+ : (.+?)\s*$/gm)].map((m) => m[1])
	};
}

async function legTubehaus() {
	if (!TUBEHAUS) return { leg: 'tubehaus', probed: false, samples: [] };
	const auth = TUBEHAUS_AUTH ? { authorization: 'Bearer ' + TUBEHAUS_AUTH } : {};
	let note = '';
	try {
		const h = await fetch(TUBEHAUS + '/api/p/health', { headers: auth, signal: AbortSignal.timeout(5000) });
		const j = await h.json().catch(() => ({}));
		note = `health ${h.status} ok=${j.ok} version=${j.version ?? '?'} warp=${j.warp_proxy}`;
	} catch (e) {
		note = 'health unreachable: ' + errText(e);
		const facts = tubehausHostFacts();
		const cause = facts ? diagnoseTubehausDown(facts) : '';
		if (cause) note += '; ' + cause;
	}
	const samples = [];
	for (const id of SAMPLES) {
		const t0 = now();
		try {
			const r = await fetch(`${TUBEHAUS}/api/v1/videos/${id}?local=true`, { headers: auth, signal: AbortSignal.timeout(15_000) });
			if (!r.ok) {
				samples.push({ videoId: id, ok: false, error: `videos HTTP ${r.status} ${(await r.text()).slice(0, 160)}`, ms: now() - t0 });
				continue;
			}
			const d = await r.json();
			const fmts = (d.adaptiveFormats ?? []).filter((f) => String(f.type).startsWith('audio/mp4') && f.url);
			const f = fmts.find((x) => Number(x.itag) === 140) ?? fmts.sort((a, b) => b.bitrate - a.bitrate)[0];
			if (!f) {
				samples.push({ videoId: id, ok: false, error: 'no audio/mp4 in adaptiveFormats', ms: now() - t0 });
				continue;
			}
			const url = new URL(f.url, TUBEHAUS).toString();
			const m = await fetch(url, { headers: { Range: 'bytes=0-', ...auth }, signal: AbortSignal.timeout(30_000) });
			if (!m.ok) {
				await m.body?.cancel().catch(() => {});
				samples.push({ videoId: id, ok: false, error: 'companion HTTP ' + m.status, ms: now() - t0 });
				continue;
			}
			const bytes = await readSome(m);
			const want = Math.min(PROBE_BYTES, Number(f.clen ?? PROBE_BYTES));
			samples.push({ videoId: id, ok: bytes >= want, bytes, ms: now() - t0, via: f.url.includes('/companion/sabr') ? 'sabr' : 'plain', ...(bytes < want ? { error: `short read ${bytes}/${want}` } : {}) });
		} catch (e) {
			samples.push({ videoId: id, ok: false, error: errText(e), ms: now() - t0 });
		}
	}
	return { leg: 'tubehaus', probed: true, samples, note };
}

async function legEdge() {
	const samples = [];
	for (const id of SAMPLES) {
		// The live chain sits behind a per-egress-IP bot gate that bursts (spike: ~27 % per click);
		// the player's own background retry absorbs a burst, so a sample counts as failed only when
		// a retry 3 s later fails too (otherwise the daily job is red on noise and gets ignored).
		let s = await edgeSample(id);
		if (!s.ok) {
			await new Promise((r) => setTimeout(r, 3000));
			const again = await edgeSample(id);
			s = again.ok ? { ...again, via: `${again.via ?? '?'} (retry; 1st: ${s.error})` } : { ...again, error: `${again.error} (and 1st: ${s.error})` };
		}
		samples.push(s);
	}
	return { leg: 'edge', probed: true, samples };
}

async function edgeSample(id) {
	const t0 = now();
	try {
		const r = await fetch(`${ORIGIN}/api/ytmusic/stream/${id}`, { headers: { Range: `bytes=0-${PROBE_BYTES - 1}` }, signal: AbortSignal.timeout(30_000) });
		const via = r.headers.get('x-ytmusic-tier') ?? (r.headers.get('x-ytmusic-cache') ? 'cache' : undefined);
		if (!r.ok) {
			await r.body?.cancel().catch(() => {});
			return { videoId: id, ok: false, via, error: `HTTP ${r.status} ${r.headers.get('x-ytmusic-playability') ?? ''} ${r.headers.get('x-ytmusic-reason') ?? ''} tubehaus=${r.headers.get('x-ytmusic-tubehaus') ?? '-'}`.replace(/\s+/g, ' ').trim(), ms: now() - t0 };
		}
		const bytes = await readSome(r);
		return { videoId: id, ok: bytes > 0, bytes, via, ms: now() - t0 };
	} catch (e) {
		return { videoId: id, ok: false, error: errText(e), ms: now() - t0 };
	}
}

async function searchSample(q) {
	const t0 = now();
	const videoId = 'q=' + q;
	try {
		const r = await fetch(`${ORIGIN}/api/ytmusic/search?q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(20_000) });
		const text = await r.text();
		const via = r.headers.get('x-ytmusic-search') ?? undefined;
		// Rows, not just a 200: an envelope with an empty shelf is what an outage used to look like.
		const ok = r.ok && /"videoId":"[\w-]{11}"/.test(text);
		return { videoId, ok, via, ms: now() - t0, ...(ok ? {} : { error: `HTTP ${r.status} ${via ?? ''} ${text.slice(0, 120)}`.replace(/\s+/g, ' ') }) };
	} catch (e) {
		return { videoId, ok: false, error: errText(e), ms: now() - t0 };
	}
}

// Several queries, because YouTube refuses a Cloudflare egress IP in bursts and a single query can pass
// by luck (2026-12-31: about 1 in 4 passed while users saw empty results). The day number keeps each
// query out of the route's 10-minute cache. Same retry rule as the edge leg.
async function legSearch() {
	const day = Math.floor(now() / 864e5) % 1000;
	const sample = async (name) => {
		const q = `${name} ${day}`;
		const first = await searchSample(q);
		if (first.ok) return first;
		await new Promise((r) => setTimeout(r, 3000));
		const again = await searchSample(q);
		return again.ok ? { ...again, via: `${again.via ?? '?'} (retry; 1st: ${first.error})` } : { ...again, error: `${again.error} (and 1st: ${first.error})` };
	};
	// Four at a time: an outage takes about 10 s per answer, and one by one that is three minutes.
	const samples = [];
	for (let i = 0; i < SEARCH_NAMES.length; i += 4) samples.push(...(await Promise.all(SEARCH_NAMES.slice(i, i + 4).map(sample))));
	return { leg: 'search', probed: true, samples };
}

/** Repair probe (TubeHaus repair-tool shape): try every candidate row until one streams. */
async function repairProbe() {
	const tried = [];
	let vd = null;
	try {
		vd = await visitorData();
	} catch {
		/* rows that need no visitorData can still answer */
	}
	for (const row of TABLE.playerCandidates ?? []) {
		const r = await playWithRow(row, SAMPLES[0], vd).catch((e) => ({ ok: false, error: errText(e) }));
		tried.push({ client: `${row.clientName} ${row.clientVersion}`, ok: r.ok, ...(r.ok ? {} : { error: r.error }) });
		if (r.ok) return { row, current: TABLE.player, tried };
	}
	return { row: null, current: TABLE.player, tried };
}

const at = new Date().toISOString();
const legs = await Promise.all([
	SKIP.has('search') ? skipped('search') : legSearch(),
	SKIP.has('visionos') ? skipped('visionos') : legVisionos(),
	SKIP.has('tubehaus') ? skipped('tubehaus') : legTubehaus(),
	SKIP.has('edge') ? skipped('edge') : legEdge()
]);
let verdict = classify(legs);
if (needsSettle(verdict)) {
	const waitMs = Number(arg('settle-ms', SETTLE_MS));
	await new Promise((r) => setTimeout(r, waitMs));
	const i = legs.findIndex((l) => l.leg === 'visionos');
	legs[i] = settleLeg(legs[i], await legVisionos(), waitMs);
	verdict = classify(legs);
}
const repair = verdict.states.visionos === 'dead' ? await repairProbe() : null;
const report = { at, config: CONFIG, verdict, legs, repair };

console.log(verdict.headline);
for (const l of legs) console.log(`  ${l.leg.padEnd(9)} ${verdict.states[l.leg].padEnd(7)} ${l.samples.map((s) => (s.ok ? 'ok' : 'FAIL') + (s.via ? `(${s.via})` : '')).join(' ')}${l.note ? '  — ' + l.note : ''}`);
if (repair) console.log('  repair:', repair.row ? `proposes ${repair.row.clientName} ${repair.row.clientVersion}` : 'no candidate streams', JSON.stringify(repair.tried));

const out = arg('json', null);
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2));

if (verdict.level !== 'green' && !flag('no-ticket')) {
	const day = new Date().toLocaleDateString('sv'); // local YYYY-MM-DD (board todo naming)
	const target = ticketTarget(verdict, legs, day);
	// --todos names the pending column; a gate-held run goes to its sibling parked/ under one stable
	// name, and is not filed again while that ticket is still open in pending/doing/parked.
	const dir = target.column === 'pending' ? TODOS : path.join(path.dirname(TODOS), target.column);
	const file = path.join(dir, target.name);
	const open = target.gated ? ['pending', 'doing', 'parked'].map((c) => path.join(path.dirname(TODOS), c, target.name)).find((f) => fs.existsSync(f)) : null;
	if (open) {
		console.log('  held by an open human gate, ticket already open:', open);
	} else if (fs.existsSync(dir)) {
		fs.writeFileSync(file, ticketMarkdown(verdict, legs, at, repair), { flag: target.gated ? 'wx' : 'w' });
		console.log('  ticket:', file);
	} else {
		console.log('  ticket dir missing, not filed:', dir);
	}
}
process.exit(verdict.level === 'green' ? 0 : verdict.level === 'yellow' ? 1 : 2);
