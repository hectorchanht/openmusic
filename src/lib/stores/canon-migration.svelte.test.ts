import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Track } from '$lib/sources/types';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';
import { canonMigration } from './canon-migration.svelte';
import { isCanonBound, redownloadToCanon } from '$lib/services/canon-migration';

// canonMigration.migrateAll — coverage burn 2026-12-21. The run rewrites the user's downloads, so:
// one run at a time, one song at a time, honest counts, and a throw must not wedge the job state.

vi.mock('$lib/services/canon-migration', () => ({
	findPreCanonDownloads: vi.fn((t: unknown[]) => t),
	isCanonBound: vi.fn(() => false),
	redownloadToCanon: vi.fn(async () => 'upgraded')
}));
const bound = vi.mocked(isCanonBound);
const redownload = vi.mocked(redownloadToCanon);

useAutoAdvancingTimers();
beforeEach(() => {
	bound.mockReset().mockReturnValue(false);
	redownload.mockReset().mockResolvedValue('upgraded');
});

const track = (i: number) => ({ uid: `netease:${i}`, artist: `a${i}`, title: `t${i}` }) as Track;

describe('canonMigration.migrateAll', () => {
	it('empty list → null, no job', async () => {
		expect(await canonMigration.migrateAll([])).toBeNull();
		expect(canonMigration.job).toBeNull();
	});

	it('upgrades sequentially and claims the run: a second call is a no-op', async () => {
		let active = 0;
		let peak = 0;
		redownload.mockImplementation(async () => {
			peak = Math.max(peak, ++active);
			await new Promise((r) => setTimeout(r, 50));
			active--;
			return 'upgraded';
		});
		const run = canonMigration.migrateAll([track(1), track(2), track(3)]);
		expect(canonMigration.job).toEqual({ done: 0, total: 3, saved: 0 });
		expect(await canonMigration.migrateAll([track(4)])).toBeNull();
		expect(await run).toEqual({ saved: 3, total: 3 });
		expect(peak).toBe(1);
		expect(redownload).toHaveBeenCalledTimes(3);
		expect(canonMigration.job).toBeNull();
	});

	it('kept-old is not counted as saved; live progress tracks both numbers', async () => {
		const seen: unknown[] = [];
		redownload.mockImplementation(async (t) => {
			seen.push({ ...canonMigration.job });
			return t.uid === 'netease:1' ? 'upgraded' : 'kept-old';
		});
		expect(await canonMigration.migrateAll([track(1), track(2), track(3)])).toEqual({ saved: 1, total: 3 });
		expect(seen).toEqual([
			{ done: 0, total: 3, saved: 0 },
			{ done: 1, total: 3, saved: 1 },
			{ done: 2, total: 3, saved: 1 }
		]);
	});

	it('a song already bound by the time its turn comes is not re-downloaded, and counts as done', async () => {
		bound.mockImplementation((artist) => artist === 'a2');
		expect(await canonMigration.migrateAll([track(1), track(2)])).toEqual({ saved: 2, total: 2 });
		expect(redownload.mock.calls.map(([t]) => t.uid)).toEqual(['netease:1']);
	});

	it('one song throwing does not stop the run or leave the job stuck', async () => {
		redownload.mockRejectedValueOnce(new Error('boom'));
		expect(await canonMigration.migrateAll([track(1), track(2)])).toEqual({ saved: 1, total: 2 });
		expect(canonMigration.job).toBeNull();
		expect(await canonMigration.migrateAll([track(3)])).toEqual({ saved: 1, total: 1 });
	});
});
