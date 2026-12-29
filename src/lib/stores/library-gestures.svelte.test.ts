// Two library actions with no test that ran them: swipe right to like (with Undo), and the
// "re-download to Canon" run over many songs.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';

const m = vi.hoisted(() => ({
	liked: new Set<string>(),
	toasts: [] as { text: string; action?: { run: () => void } }[],
	bound: new Set<string>(),
	redownload: vi.fn()
}));
vi.mock('$lib/i18n', () => ({ t: (k: string) => k }));
vi.mock('$lib/stores/toast.svelte', () => ({
	toast: { show: (text: string, o?: { action: { run: () => void } }) => void m.toasts.push({ text, action: o?.action }) }
}));
vi.mock('$lib/stores/library.svelte', () => ({
	library: {
		isLikedTrack: (t: Track) => m.liked.has(t.uid),
		toggleLike: (t: Track) => {
			if (!m.liked.delete(t.uid)) m.liked.add(t.uid);
		}
	}
}));
vi.mock('$lib/services/canon-migration', () => ({
	findPreCanonDownloads: (l: Track[]) => l.filter((t) => !m.bound.has(t.title)),
	isCanonBound: (_a: string, title: string) => m.bound.has(title),
	redownloadToCanon: m.redownload
}));

import { likeWithUndo } from '$lib/components/like-with-undo';
import { canonMigration } from './canon-migration.svelte';
import { useAutoAdvancingTimers } from '$lib/testing/auto-timers';

const song = (id: string) => ({ uid: id, title: id, artist: 'A' }) as Track;

beforeEach(() => {
	m.liked.clear();
	m.bound.clear();
	m.toasts = [];
	m.redownload.mockReset();
});

describe('likeWithUndo', () => {
	it('likes, and Undo takes exactly that like back', () => {
		likeWithUndo(song('1'));
		expect([...m.liked]).toEqual(['1']);
		m.toasts[0].action!.run();
		expect([...m.liked]).toEqual([]);
		expect(m.toasts.map((t) => t.text)).toEqual(['toast.liked', 'toast.unliked']);
	});

	it('Undo does not like the song again when it was unliked meanwhile', () => {
		likeWithUndo(song('1'));
		m.liked.clear();
		m.toasts[0].action!.run();
		expect([...m.liked]).toEqual([]);
	});

	it('a second swipe never removes the like and offers no Undo', () => {
		m.liked.add('1');
		likeWithUndo(song('1'));
		expect([...m.liked]).toEqual(['1']);
		expect(m.toasts).toEqual([{ text: 'toast.liked', action: undefined }]);
	});

	it('a song with no id is not called liked', () => {
		likeWithUndo(song(''));
		expect(m.toasts.map((t) => t.text)).toEqual(['home.unplayable']);
	});
});

describe('canonMigration.migrateAll', () => {
	useAutoAdvancingTimers();

	it('counts upgrades, keeps going after a failure and skips a song upgraded meanwhile', async () => {
		m.redownload.mockImplementation(async (t: Track) => {
			if (t.uid === '1') m.bound.add('3');
			return t.uid === '2' ? 'kept-old' : 'upgraded';
		});
		const run = canonMigration.migrateAll([song('1'), song('2'), song('3'), song('4')]);
		expect(canonMigration.job).toEqual({ done: 0, total: 4, saved: 0 });
		expect(await run).toEqual({ saved: 3, total: 4 });
		expect(m.redownload.mock.calls.map(([t]) => t.uid)).toEqual(['1', '2', '4']);
		expect(canonMigration.job).toBeNull();
	});

	it('a second run while one is going, or an empty list, does nothing', async () => {
		m.redownload.mockResolvedValue('upgraded');
		const first = canonMigration.migrateAll([song('1')]);
		expect(await canonMigration.migrateAll([song('2')])).toBeNull();
		await first;
		expect(await canonMigration.migrateAll([])).toBeNull();
		expect(m.redownload).toHaveBeenCalledTimes(1);
	});
});
