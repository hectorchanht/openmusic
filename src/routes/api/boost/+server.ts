// /api/boost — the fan boost (推) endpoint (openmusic-boost-chart v1, Hector 2026-11-21).
//   GET  ?artist=&title=            → 200 { ok, key, boosts, total, mine }   (session optional)
//   POST { artist, title, device? } → 200 { ok, status:'boosted'|'already', key, boosts, total,
//                                           mine:true, device? }              (session REQUIRED)
//
// One account × one device × one boost per CANONICAL song — the semantics live in
// $lib/services/boost-ledger (immutable INSERT-only event log + two UNIQUE constraints); this file
// owns only the HTTP shape. The canonical key is recomputed server-side from artist/title.
//
// Device identity: `device` is the server-issued 64-hex token the client got back from its FIRST
// boost (stored client-side, sent in the JSON body — not a custom header, so the CORS allow-list
// stays untouched). Only SHA-256('boost-device:' + token) is stored. A missing/unknown token mints a
// fresh one, capped at DEVICE_MINT_MAX per account per 30 days ('device-limit' beyond that).
//
// Fail posture: no ACCOUNTS_DB → 503 'unconfigured' (fail closed, like /api/me/sync); no session →
// 401 'signin' (the client turns that into the sign-in prompt). Rank is NEVER buyable: there is no
// parameter here that weights a boost — every row counts exactly 1.
//
// THIS FILE MAY EXPORT ONLY HTTP-VERB HANDLERS.

import type { RequestHandler } from './$types';
import type { Env } from '$lib/proxy/proxy-types';
import { jsonResponse, isAllowedOrigin } from '$lib/proxy/http';
import { getUserFromRequest } from '$lib/server/session';
import { clientIp, rateLimit, randomToken, sha256hex, TOKEN_RE } from '$lib/auth/auth-core';
import {
	bindDevice,
	boostKey,
	boostState,
	deviceKnown,
	devicesMintedSince,
	isBoostableKey,
	recordBoost,
	withBoostSchema,
	DEVICE_MINT_MAX,
	DEVICE_MINT_WINDOW_MS
} from '$lib/services/boost-ledger';

const MAX_BODY_BYTES = 2048;
const MAX_FIELD = 300;
const RATE_MAX = 30;
const RATE_WINDOW_MS = 10 * 60 * 1000;
// Anti-abuse (alt accounts on one network each minting a fresh device): new device tokens per
// client IP per day, on top of the per-account DEVICE_MINT_MAX.
const IP_MINT_MAX = 10;
const IP_MINT_WINDOW_MS = 24 * 3600 * 1000;

function str(v: unknown): string {
	if (typeof v !== 'string') return '';
	const s = v.trim();
	return s.length > MAX_FIELD ? s.slice(0, MAX_FIELD) : s;
}

const deviceHashOf = (token: string) => sha256hex('boost-device:' + token);

export const GET: RequestHandler = async ({ request, url, platform }) => {
	const origin = request.headers.get('origin');
	const db = (platform?.env as Env | undefined)?.ACCOUNTS_DB;
	if (!db) return jsonResponse({ ok: false, err: 'unconfigured' }, origin, { status: 503 });
	const key = boostKey(str(url.searchParams.get('artist')), str(url.searchParams.get('title')));
	if (!isBoostableKey(key)) return jsonResponse({ ok: false, err: 'invalid' }, origin, { status: 400 });
	try {
		const user = await getUserFromRequest(request, db);
		const st = await withBoostSchema(db, () => boostState(db, key, { userId: user?.id ?? null }));
		return jsonResponse({ ok: true, key, ...st }, origin, { cacheControl: 'private, no-store' });
	} catch {
		return jsonResponse({ ok: false, err: 'db-error' }, origin);
	}
};

export const POST: RequestHandler = async ({ request, platform }) => {
	const origin = request.headers.get('origin');
	if (origin !== null && !isAllowedOrigin(origin)) {
		return jsonResponse({ ok: false, err: 'forbidden-origin' }, origin, { status: 403 });
	}
	if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
		return jsonResponse({ ok: false, err: 'unsupported-type' }, origin, { status: 415 });
	}
	const db = (platform?.env as Env | undefined)?.ACCOUNTS_DB;
	if (!db) return jsonResponse({ ok: false, err: 'unconfigured' }, origin, { status: 503 });

	let body: Record<string, unknown>;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY_BYTES) return jsonResponse({ ok: false, err: 'too-large' }, origin, { status: 413 });
		body = JSON.parse(text) as Record<string, unknown>;
	} catch {
		return jsonResponse({ ok: false, err: 'invalid' }, origin, { status: 400 });
	}
	const artist = str(body.artist);
	const title = str(body.title);
	const key = boostKey(artist, title);
	if (!isBoostableKey(key)) return jsonResponse({ ok: false, err: 'invalid' }, origin, { status: 400 });

	try {
		const user = await getUserFromRequest(request, db);
		if (!user) return jsonResponse({ ok: false, err: 'signin' }, origin, { status: 401 });
		if (!(await rateLimit(db, `boost:${user.id}`, RATE_MAX, RATE_WINDOW_MS))) {
			return jsonResponse({ ok: false, err: 'slow-down' }, origin, { status: 429 });
		}
		return await withBoostSchema(db, async () => {
			const now = Date.now();
			// Device: reuse a known token; otherwise mint a fresh one (capped per account).
			const sent = typeof body.device === 'string' && TOKEN_RE.test(body.device) ? body.device : null;
			let deviceHash = sent ? await deviceHashOf(sent) : null;
			let minted: string | null = null;
			if (!deviceHash || !(await deviceKnown(db, deviceHash))) {
				if ((await devicesMintedSince(db, user.id, now - DEVICE_MINT_WINDOW_MS)) >= DEVICE_MINT_MAX) {
					return jsonResponse({ ok: false, err: 'device-limit' }, origin, { status: 429 });
				}
				if (!(await rateLimit(db, `boost-mint:${clientIp(request)}`, IP_MINT_MAX, IP_MINT_WINDOW_MS))) {
					return jsonResponse({ ok: false, err: 'device-limit' }, origin, { status: 429 });
				}
				minted = randomToken();
				deviceHash = await deviceHashOf(minted);
				await bindDevice(db, deviceHash, user.id, now);
			}
			const cf = (platform as { cf?: { country?: unknown } } | undefined)?.cf;
			const region = typeof cf?.country === 'string' ? cf.country.slice(0, 8) : '';
			const status = await recordBoost(db, { userId: user.id, deviceHash, artist, title, region, now });
			const st = await boostState(db, key, { userId: user.id, deviceHash }, now);
			return jsonResponse(
				{ ok: true, status, key, ...st, ...(minted ? { device: minted } : {}) },
				origin,
				{ cacheControl: 'private, no-store' }
			);
		});
	} catch {
		return jsonResponse({ ok: false, err: 'db-error' }, origin);
	}
};
