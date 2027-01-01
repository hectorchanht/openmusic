// Play history against the real library store: clearing it, or undoing a play, must also hold when
// another device's copy is merged in. Runs the real tombstones. (coverage-270101)
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '$lib/sources/types';
import { memStorage } from '$lib/testing/mem-storage';

vi.mock('$app/environment', () => ({ browser: true }));
const { mem, storage } = memStorage();
vi.stubGlobal('localStorage', storage);

import { HISTORY_KEY } from '$lib/history/history-logic';
import { mergeHistoryEntries } from '$lib/sync/merge-logic';
import { history } from './history.svelte';
import { library } from './library.svelte';

const song = (n: number, source = 'qq'): Track =>
	({ uid: `${source}:${n}`, source, songid: `${n}`, title: `Song ${n}`, artist: 'Artist', album: '' }) as Track;
const uids = () => history.entries.map((e) => e.uid);
const stored = () => (JSON.parse(mem.get(HISTORY_KEY) ?? '[]') as { uid: string }[]).map((e) => e.uid);
const internals = library as unknown as { deleted: string[] };
/** What a merge with `cloud` leaves on this device. */
const mergedWith = (cloud: typeof history.entries) =>
	mergeHistoryEntries(history.entries, cloud, internals.deleted).map((e) => e.uid);

beforeEach(() => {
	mem.clear();
	history.entries = [];
	internals.deleted = [];
});

describe('history', () => {
	it('newest first, saved, and a replay from another source replaces the old row', () => {
		[song(1), song(2), song(1, 'kuwo')].forEach((t) => history.record(t));
		expect(uids()).toEqual(['kuwo:1', 'qq:2']);
		expect(stored()).toEqual(uids());
	});

	it('a cleared history does not come back from another device', () => {
		[song(1), song(2)].forEach((t) => history.record(t));
		const cloud = history.entries;
		history.clear();
		expect(stored()).toEqual([]);
		expect(mergedWith(cloud)).toEqual([]);
	});

	it('undoing a play removes only what that play added, here and after a merge', () => {
		history.record(song(1));
		const before = history.entries;
		history.record(song(2));
		const cloud = history.entries;
		history.rewind(before);
		expect(stored()).toEqual(['qq:1']);
		expect(mergedWith(cloud)).toEqual(['qq:1']);
	});
});

it('load reads the saved list once, one row per song even if two sources played it', async () => {
	mem.set(HISTORY_KEY, JSON.stringify([song(1), song(1, 'kuwo'), song(2)]));
	vi.resetModules();
	const fresh = (await import('./history.svelte')).history;
	fresh.load();
	expect(fresh.entries.map((e) => e.title)).toEqual(['Song 1', 'Song 2']);
	expect(stored()).toEqual(fresh.entries.map((e) => e.uid)); // the clean-up is saved too
	mem.set(HISTORY_KEY, '[]');
	fresh.load();
	expect(fresh.entries).toHaveLength(2);
});
