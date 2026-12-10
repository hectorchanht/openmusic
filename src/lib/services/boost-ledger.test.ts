// boost-ledger — FAILING-IF-BROKEN seams (openmusic-boost-chart "NO SILENT BREAKAGE"):
//   1. the (user, device, song) uniqueness constraint
//   2. variant → canonical song (counts never split across provider duplicates)
//   3. chart-count derivation reconciles EXACTLY against the raw boost ledger
//   4. decay is a computed view: windowed-out events are never deleted
//   5. the log is append-only (no UPDATE / DELETE on boost_events in the module source)
//   6. a missing table self-heals through the DDL (additive), any other error rethrows
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sqliteD1 } from './boost-test-db';
import {
	BOOST_DDL,
	BOOST_WINDOW_DAYS,
	DAY_MS,
	WAVE_DAYS,
	boostKey,
	boostState,
	isBoostableKey,
	ledgerChart,
	recordBoost,
	withBoostSchema
} from './boost-ledger';
import { trackRecordKey } from './track-record';

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const base = { artist: '周杰倫', title: '晴天', region: 'HK', now: NOW };

describe('boost ledger — uniqueness (1 user × 1 device × 1 boost per song)', () => {
	it('a second boost by the same account is a no-op, even from a new device', async () => {
		const { db, sqlite } = sqliteD1(BOOST_DDL);
		expect(await recordBoost(db, { ...base, userId: 'u1', deviceHash: 'd1' })).toBe('boosted');
		expect(await recordBoost(db, { ...base, userId: 'u1', deviceHash: 'd1' })).toBe('already');
		expect(await recordBoost(db, { ...base, userId: 'u1', deviceHash: 'd2' })).toBe('already');
		expect(sqlite.prepare('SELECT COUNT(*) AS n FROM boost_events').get()).toEqual({ n: 1 });
	});

	it('a second ACCOUNT on the same device cannot boost the same song (alt-account stuffing)', async () => {
		const { db } = sqliteD1(BOOST_DDL);
		await recordBoost(db, { ...base, userId: 'u1', deviceHash: 'd1' });
		expect(await recordBoost(db, { ...base, userId: 'u2', deviceHash: 'd1' })).toBe('already');
		expect((await boostState(db, boostKey(base.artist, base.title), {}, NOW)).total).toBe(1);
	});

	it('the same device and account CAN boost a different song', async () => {
		const { db } = sqliteD1(BOOST_DDL);
		await recordBoost(db, { ...base, userId: 'u1', deviceHash: 'd1' });
		expect(await recordBoost(db, { ...base, title: '稻香', userId: 'u1', deviceHash: 'd1' })).toBe('boosted');
	});

	it('the constraints live in the schema itself, not only in app code', () => {
		const { sqlite } = sqliteD1(BOOST_DDL);
		const ins = sqlite.prepare(
			'INSERT INTO boost_events (song_key, user_id, device_hash, created_at) VALUES (?, ?, ?, ?)'
		);
		ins.run('a|b', 'u1', 'd1', 1);
		expect(() => ins.run('a|b', 'u1', 'd9', 1)).toThrow(/UNIQUE/);
		expect(() => ins.run('a|b', 'u9', 'd1', 1)).toThrow(/UNIQUE/);
	});
});

describe('boost ledger — canonical song (CANON EVERYWHERE)', () => {
	it('the boost key IS the golden-record key', () => {
		expect(boostKey('周杰倫', '晴天')).toBe(trackRecordKey('周杰倫', '晴天'));
	});

	it('provider variants differing only in case/punctuation/spacing land on ONE song', async () => {
		const { db } = sqliteD1(BOOST_DDL);
		await recordBoost(db, { ...base, artist: 'Taylor Swift', title: 'Love Story', userId: 'u1', deviceHash: 'd1' });
		await recordBoost(db, { ...base, artist: 'taylor swift', title: 'Love  Story!', userId: 'u2', deviceHash: 'd2' });
		await recordBoost(db, { ...base, artist: 'TAYLOR-SWIFT', title: 'love story', userId: 'u3', deviceHash: 'd3' });
		const rows = await ledgerChart(db, NOW);
		expect(rows).toHaveLength(1);
		expect(rows[0].boosts).toBe(3);
	});

	it('a live cut keeps its own record (versioned key, the crowd-pick precedent)', () => {
		expect(boostKey('A', 'Song (Live)')).not.toBe(boostKey('A', 'Song'));
	});

	it('an orphan key (empty artist or title) is not boostable', () => {
		expect(isBoostableKey(boostKey('', '晴天'))).toBe(false);
		expect(isBoostableKey(boostKey('周杰倫', ''))).toBe(false);
		expect(isBoostableKey(boostKey('周杰倫', '晴天'))).toBe(true);
	});
});

describe('boost ledger — chart derivation reconciles with the ledger', () => {
	it('every chart count equals the raw event count inside the window, and the wave sums to it', async () => {
		const { db, sqlite } = sqliteD1(BOOST_DDL);
		let u = 0;
		const songs = ['A', 'B', 'C', 'D'];
		// 40 events spread over 20 days across 4 songs, deterministic.
		for (let i = 0; i < 40; i++) {
			const t = songs[i % 4];
			const ago = (i * 7) % 20;
			await recordBoost(db, { artist: 'X', title: t, region: '', userId: 'u' + ++u, deviceHash: 'd' + u, now: NOW - ago * DAY_MS });
		}
		const rows = await ledgerChart(db, NOW);
		const since = (Math.floor(NOW / DAY_MS) - (BOOST_WINDOW_DAYS - 1)) * DAY_MS;
		for (const r of rows) {
			const raw = sqlite
				.prepare('SELECT COUNT(*) AS n FROM boost_events WHERE song_key = ? AND created_at >= ?')
				.get(r.key, since) as { n: number };
			expect(r.boosts, r.key).toBe(raw.n);
			expect(r.wave).toHaveLength(WAVE_DAYS);
			expect(r.wave.slice(WAVE_DAYS - BOOST_WINDOW_DAYS).reduce((a, b) => a + b, 0)).toBe(r.boosts);
			// the song-level state reports the same window number as the chart
			expect((await boostState(db, r.key, {}, NOW)).boosts).toBe(r.boosts);
		}
		const totalInWindow = sqlite.prepare('SELECT COUNT(*) AS n FROM boost_events WHERE created_at >= ?').get(since) as { n: number };
		expect(rows.reduce((a, r) => a + r.boosts, 0)).toBe(totalInWindow.n);
	});

	it('decay is a view: an aged-out boost leaves the chart but stays in the log and the total', async () => {
		const { db, sqlite } = sqliteD1(BOOST_DDL);
		await recordBoost(db, { ...base, userId: 'u1', deviceHash: 'd1', now: NOW - 30 * DAY_MS });
		expect(await ledgerChart(db, NOW)).toEqual([]);
		const st = await boostState(db, boostKey(base.artist, base.title), { userId: 'u1' }, NOW);
		expect(st).toEqual({ boosts: 0, total: 1, mine: true });
		expect(sqlite.prepare('SELECT COUNT(*) AS n FROM boost_events').get()).toEqual({ n: 1 });
	});
});

describe('boost ledger — immutability + schema', () => {
	it('the module never UPDATEs or DELETEs boost_events (append-only event log)', () => {
		const src = readFileSync('src/lib/services/boost-ledger.ts', 'utf-8');
		const code = src.replace(/\/\/.*$/gm, '');
		expect(code).not.toMatch(/UPDATE\s+boost_events/i);
		expect(code).not.toMatch(/DELETE\s+FROM\s+boost_events/i);
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/INSERT\s+OR\s+REPLACE\s+INTO\s+boost_events/i);
	});

	it('a missing table self-heals through the DDL, then the call succeeds', async () => {
		const { db } = sqliteD1([]);
		const st = await withBoostSchema(db, () => boostState(db, 'a|b', {}, NOW));
		expect(st).toEqual({ boosts: 0, total: 0, mine: false });
	});

	it('any other error is NOT swallowed', async () => {
		const { db } = sqliteD1(BOOST_DDL);
		await expect(withBoostSchema(db, async () => { throw new Error('disk I/O error'); })).rejects.toThrow('disk I/O');
	});
});
