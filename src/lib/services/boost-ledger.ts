// boost-ledger — the Boost Chart's single source of truth (openmusic-boost-chart, Hector 2026-11-21).
//
// A logged-in fan 推 (boosts) a song: ONE durable act per song, never a repeatable tap-counter.
// The ledger is an IMMUTABLE EVENT LOG (`boost_events`) — rows are only ever INSERTed; there is no
// UPDATE and no DELETE anywhere in this module (boost-ledger.test.ts pins that on the source). Every
// chart number is a COMPUTED VIEW over the log (Amendment 2: "decay = data asset — raw events stored
// forever, decay is a computed view, never a deletion"), so the decay parameters stay re-tunable and
// the full history stays re-derivable.
//
// Identity (locked direction §2, CANON EVERYWHERE): a boost targets the CANONICAL SONG —
// `trackRecordKey` == versionedMatchKey(artist, title), the golden-record key — recomputed HERE on
// the server from artist/title; a client-sent key is never trusted. A boost on any provider variant
// (qq / netease / kuwo …) therefore lands on the one record and counts can never split.
//
// Uniqueness (locked direction §1 + anti-abuse): two UNIQUE constraints on the log itself —
//   UNIQUE(song_key, user_id)      one account, one boost per song (phone + iPad = ONE boost —
//                                  the strict reading of the open grilling question; relaxing it
//                                  later is a constraint drop, while un-stuffing a chart is not
//                                  possible)
//   UNIQUE(song_key, device_hash)  one device, one boost per song (alt accounts on one phone get
//                                  nothing)
// Device identity (Amendment 1): IMEI is NOT readable by a web app/PWA, so it is not promised. The
// device is a SERVER-ISSUED token minted at first boost (64 hex, stored only as a SHA-256 hash,
// bound to the minting account in `boost_devices`), and minting is capped per account so clearing
// storage to farm fresh device tokens is throttled. Stated limit, not overclaimed: many real
// devices/emulators can still multi-vote; the goal is casual stuffing impossible, mass abuse
// expensive and visible (region + timestamps are on every event for detection).
//
// Stored per event: canonical key + display title/artist, user id, device hash, coarse REGION
// (Cloudflare country code — Amendment 4 scale slices by time and region), epoch-ms timestamp.
// Lives in ACCOUNTS_DB (the PII database), never in the anonymous ANALYTICS_DB — a boost row
// carries an account id, and the analytics doctrine forbids identifier columns there.
//
// There is no migrations runner in this project: the DDL below is the single source of truth and
// ensureBoostSchema applies it idempotently (CREATE … IF NOT EXISTS) the first time a route meets a
// missing table — additive only, never an ALTER or DROP.

import { versionedMatchKey } from './dedupe';

/** Rolling chart window (provisional pick pending Hector's decay grilling: rolling 7d vs half-life).
 *  The chart DISPLAYS exactly this number ("boosts this week") — no silent algorithmic demotion. */
export const BOOST_WINDOW_DAYS = 7;
/** Days of per-song daily buckets shipped for the momentum wave. */
export const WAVE_DAYS = 14;
/** New device tokens one account may mint per DEVICE_MINT_WINDOW_MS. */
export const DEVICE_MINT_MAX = 3;
export const DEVICE_MINT_WINDOW_MS = 30 * 24 * 3600 * 1000;
export const DAY_MS = 24 * 3600 * 1000;

export const BOOST_EVENTS_DDL = `CREATE TABLE IF NOT EXISTS boost_events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	song_key TEXT NOT NULL,
	title TEXT NOT NULL DEFAULT '',
	artist TEXT NOT NULL DEFAULT '',
	user_id TEXT NOT NULL,
	device_hash TEXT NOT NULL,
	region TEXT NOT NULL DEFAULT '',
	created_at INTEGER NOT NULL,
	UNIQUE (song_key, user_id),
	UNIQUE (song_key, device_hash)
)`;
export const BOOST_EVENTS_INDEX_DDL = `CREATE INDEX IF NOT EXISTS boost_events_time ON boost_events (created_at, song_key)`;
export const BOOST_DEVICES_DDL = `CREATE TABLE IF NOT EXISTS boost_devices (
	device_hash TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	created_at INTEGER NOT NULL
)`;
export const BOOST_DDL: readonly string[] = [BOOST_EVENTS_DDL, BOOST_EVENTS_INDEX_DDL, BOOST_DEVICES_DDL];

/** The canonical song key a boost targets — the golden-record key (TrackRecord.key). */
export function boostKey(artist: string, title: string): string {
	return versionedMatchKey(artist ?? '', title ?? '');
}

/** A key is boostable only when BOTH halves survived the fold (no '|title' / 'artist|' orphans). */
export function isBoostableKey(key: string): boolean {
	const i = key.indexOf('|');
	return i > 0 && i < key.length - 1;
}

export async function ensureBoostSchema(db: D1Database): Promise<void> {
	for (const sql of BOOST_DDL) await db.prepare(sql).run();
}

/** True for a D1/SQLite "the table is not there yet" error. */
export function isMissingTable(e: unknown): boolean {
	return /no such table/i.test(String((e as { message?: unknown })?.message ?? e));
}

/** Run `fn`; on a missing-table error apply the DDL once and retry. Any other error rethrows. */
export async function withBoostSchema<T>(db: D1Database, fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} catch (e) {
		if (!isMissingTable(e)) throw e;
		await ensureBoostSchema(db);
		return fn();
	}
}

export type BoostOutcome = 'boosted' | 'already';

export interface BoostInput {
	userId: string;
	deviceHash: string;
	artist: string;
	title: string;
	region: string;
	now?: number;
}

/**
 * Record ONE boost. INSERT OR IGNORE against the two UNIQUE constraints: a repeat by the same
 * account OR from the same device is a no-op that reports 'already' (the act is durable; the
 * chart never sees a second row). Never UPDATEs — the log is append-only.
 */
export async function recordBoost(db: D1Database, b: BoostInput): Promise<BoostOutcome> {
	const key = boostKey(b.artist, b.title);
	const res = await db
		.prepare(
			`INSERT OR IGNORE INTO boost_events (song_key, title, artist, user_id, device_hash, region, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`
		)
		.bind(key, b.title, b.artist, b.userId, b.deviceHash, b.region, b.now ?? Date.now())
		.run();
	return (res.meta?.changes ?? 0) > 0 ? 'boosted' : 'already';
}

export interface BoostState {
	/** Boosts inside the rolling window — the number the chart displays. */
	boosts: number;
	/** All-time boosts on the canonical song (the immutable total). */
	total: number;
	/** This account or this device already boosted the song. */
	mine: boolean;
}

export async function boostState(
	db: D1Database,
	key: string,
	who: { userId?: string | null; deviceHash?: string | null },
	now = Date.now()
): Promise<BoostState> {
	const since = windowStart(now);
	const row = await db
		.prepare(
			`SELECT COUNT(*) AS total,
			        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS boosts,
			        SUM(CASE WHEN user_id = ? OR device_hash = ? THEN 1 ELSE 0 END) AS mine
			 FROM boost_events WHERE song_key = ?`
		)
		.bind(since, who.userId ?? '', who.deviceHash ?? '', key)
		.first<{ total: number; boosts: number | null; mine: number | null }>();
	return { boosts: row?.boosts ?? 0, total: row?.total ?? 0, mine: (row?.mine ?? 0) > 0 };
}

/** Is this device hash already bound (to any account)? */
export async function deviceKnown(db: D1Database, deviceHash: string): Promise<boolean> {
	const row = await db.prepare('SELECT 1 AS x FROM boost_devices WHERE device_hash = ?').bind(deviceHash).first();
	return !!row;
}

/** How many device tokens this account minted inside the cap window. */
export async function devicesMintedSince(db: D1Database, userId: string, since: number): Promise<number> {
	const row = await db
		.prepare('SELECT COUNT(*) AS n FROM boost_devices WHERE user_id = ? AND created_at >= ?')
		.bind(userId, since)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

export async function bindDevice(db: D1Database, deviceHash: string, userId: string, now = Date.now()): Promise<void> {
	await db
		.prepare('INSERT OR IGNORE INTO boost_devices (device_hash, user_id, created_at) VALUES (?, ?, ?)')
		.bind(deviceHash, userId, now)
		.run();
}

/** One song's boost line in the chart, derived from the ledger only. */
export interface LedgerRow {
	key: string;
	title: string;
	artist: string;
	/** Boosts inside the rolling window (== the sum of the window's wave buckets). */
	boosts: number;
	/** Daily boost buckets, oldest → newest, WAVE_DAYS long (the momentum wave). */
	wave: number[];
}

/** UTC day index (epoch days) — the wave bucket. */
export function dayIndex(ms: number): number {
	return Math.floor(ms / DAY_MS);
}

/** First ms of the rolling window: today + the previous BOOST_WINDOW_DAYS-1 UTC days. ONE
 *  definition shared by the song state and the chart so the two numbers can never disagree. */
export function windowStart(now = Date.now()): number {
	return (dayIndex(now) - (BOOST_WINDOW_DAYS - 1)) * DAY_MS;
}

/**
 * The chart's boost layer: every song with at least one boost in the WAVE window, its rolling
 * window count and its daily wave. One query over the log; the per-song fold is pure (foldLedger)
 * so the count derivation is node-testable and reconciles exactly with the raw events.
 */
export async function ledgerChart(db: D1Database, now = Date.now()): Promise<LedgerRow[]> {
	const since = (dayIndex(now) - (WAVE_DAYS - 1)) * DAY_MS;
	const res = await db
		.prepare(
			`SELECT song_key AS key, MAX(title) AS title, MAX(artist) AS artist,
			        CAST(created_at / ${DAY_MS} AS INTEGER) AS day, COUNT(*) AS n
			 FROM boost_events WHERE created_at >= ?
			 GROUP BY song_key, day`
		)
		.bind(since)
		.all<{ key: string; title: string; artist: string; day: number; n: number }>();
	return foldLedger(res.results ?? [], now);
}

/** Pure fold of (song, day, n) buckets into chart rows. */
export function foldLedger(
	buckets: readonly { key: string; title: string; artist: string; day: number; n: number }[],
	now = Date.now()
): LedgerRow[] {
	const today = dayIndex(now);
	const first = today - (WAVE_DAYS - 1);
	const windowFirst = today - (BOOST_WINDOW_DAYS - 1);
	const by = new Map<string, LedgerRow>();
	for (const b of buckets) {
		if (b.day < first || b.day > today) continue;
		let r = by.get(b.key);
		if (!r) {
			r = { key: b.key, title: b.title, artist: b.artist, boosts: 0, wave: new Array(WAVE_DAYS).fill(0) };
			by.set(b.key, r);
		}
		r.wave[b.day - first] += b.n;
		if (b.day >= windowFirst) r.boosts += b.n;
		if (!r.title && b.title) r.title = b.title;
		if (!r.artist && b.artist) r.artist = b.artist;
	}
	return [...by.values()].filter((r) => r.boosts > 0);
}
