// First-sign-in sync review (quick-261023-syncmerge-review) — coverage-261228.
//
// checkFirstSync / resolveFirstSync decide what happens to a person's likes the first time a
// device with its own data meets an account with other data. Nothing executed either function
// before this file. Drives the real engine over in-memory Web Storage and a tiny fake cloud.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/services/zh-convert', () => ({
	ensureFoldReady: async () => {},
	foldScript: (s: string) => s
}));

import { LIBRARY_KEY, SETTINGS_KEY } from '$lib/backup/backup-logic';
import {
	SYNC_META_KEY,
	SYNC_REVIEW_KEY,
	checkFirstSync,
	isReviewPending,
	readSyncMeta,
	resolveFirstSync,
	syncOnce,
	type SyncHooks,
	type SyncStatus
} from './sync';

function memStorage(): Storage {
	const m = new Map<string, string>();
	return {
		get length() {
			return m.size;
		},
		key: (i: number) => [...m.keys()][i] ?? null,
		getItem: (k: string) => m.get(k) ?? null,
		setItem: (k: string, v: string) => void m.set(k, String(v)),
		removeItem: (k: string) => void m.delete(k),
		clear: () => m.clear()
	};
}

const library = (...uids: string[]) => ({
	liked: uids.map((uid) => ({ uid, title: uid, artist: 'a' })),
	playlists: [],
	favArtists: [],
	deleted: [],
	downloads: [] as unknown[],
	unavailable: []
});
const likedIn = (lib: unknown): string[] =>
	((lib as { liked?: { uid: string }[] } | undefined)?.liked ?? []).map((t) => t.uid).sort();

const SERVER_AT = 100;
let local: Storage;
let cloud: { keys: Record<string, unknown>; updatedAt: number } | null;
let calls: { method: string; body: { keys: Record<string, unknown>; baseUpdatedAt?: number } | null }[];
let statuses: SyncStatus[];
let signedIn: boolean;
let offline: boolean;
const reload = vi.fn();

const hooks: SyncHooks = {
	request: async (_path, init) => {
		if (offline) throw new TypeError('Failed to fetch');
		const method = init?.method ?? 'GET';
		const body = init?.body ? JSON.parse(String(init.body)) : null;
		calls.push({ method, body });
		if (method === 'PUT') {
			const at = cloud?.updatedAt ?? 0;
			if (typeof body.baseUpdatedAt === 'number' && at > body.baseUpdatedAt) {
				return new Response('{}', { status: 409 });
			}
			const keys = { ...cloud?.keys };
			for (const [k, v] of Object.entries(body.keys)) {
				if (v === null) delete keys[k];
				else keys[k] = v;
			}
			cloud = { keys, updatedAt: at + 1 };
			return Response.json({ ok: true, updatedAt: cloud.updatedAt });
		}
		return Response.json({
			ok: true,
			updatedAt: cloud?.updatedAt ?? null,
			envelope: cloud && { app: 'openmusic-backup', format: 1, exportedAt: '', keys: cloud.keys }
		});
	},
	isSignedIn: () => signedIn,
	setStatus: (s) => void statuses.push(s),
	setLastSyncedAt: () => {}
};

const localLiked = () => likedIn(JSON.parse(local.getItem(LIBRARY_KEY) ?? 'null') ?? undefined);
const cloudLiked = () => likedIn(cloud?.keys[LIBRARY_KEY]);
const puts = () => calls.filter((c) => c.method === 'PUT');

beforeEach(async () => {
	local = memStorage();
	vi.stubGlobal('localStorage', local);
	vi.stubGlobal('sessionStorage', memStorage());
	vi.stubGlobal('location', { reload });
	reload.mockReset();
	calls = [];
	statuses = [];
	signedIn = true;
	offline = false;
	cloud = { keys: { [LIBRARY_KEY]: library('cloud-song') }, updatedAt: SERVER_AT };
	local.setItem(LIBRARY_KEY, JSON.stringify(library('device-song')));
	// Clears the module's in-memory "review pending" flag left by an earlier case.
	await resolveFirstSync({ ...hooks, isSignedIn: () => false }, 'merge');
});

afterEach(() => vi.unstubAllGlobals());

describe('checkFirstSync — when the review opens', () => {
	it('opens when both sides hold different data, changing neither', async () => {
		const preview = await checkFirstSync(hooks);
		expect(preview?.library.tracks.incoming).toHaveLength(1);
		expect(preview?.library.tracks.outgoing).toHaveLength(1);
		expect(localLiked()).toEqual(['device-song']);
		expect(cloudLiked()).toEqual(['cloud-song']);
		expect(puts()).toEqual([]);
	});

	it('parks the engine until the user has chosen', async () => {
		await checkFirstSync(hooks);
		expect(isReviewPending()).toBe(true);
		const before = calls.length;
		await syncOnce(hooks);
		expect(calls).toHaveLength(before);
	});

	it('reopens from the stash after a reload, without a second fetch', async () => {
		await checkFirstSync(hooks);
		offline = true;
		expect(await checkFirstSync(hooks)).not.toBeNull();
	});

	it.each<[string, () => void]>([
		['signed out', () => void (signedIn = false)],
		['the device synced before', () => local.setItem(SYNC_META_KEY, '{"updatedAt":1,"hashes":{}}')],
		['the cloud is empty', () => void (cloud = null)],
		['the device is empty', () => local.clear()],
		['both sides are the same', () => local.setItem(LIBRARY_KEY, JSON.stringify(library('cloud-song')))],
		['the server is unreachable', () => void (offline = true)]
	])('stays closed when %s', async (_name, arrange) => {
		arrange();
		expect(await checkFirstSync(hooks)).toBeNull();
		expect(isReviewPending()).toBe(false);
	});

	it('a device wiped mid-review drops the stale stash', async () => {
		await checkFirstSync(hooks);
		local.removeItem(LIBRARY_KEY);
		expect(await checkFirstSync(hooks)).toBeNull();
		expect(local.getItem(SYNC_REVIEW_KEY)).toBeNull();
	});
});

describe('resolveFirstSync — the three choices', () => {
	it('merge: this device ends with both sides and reloads once', async () => {
		await checkFirstSync(hooks);
		expect(await resolveFirstSync(hooks, 'merge')).toBe(true);
		expect(localLiked()).toEqual(['cloud-song', 'device-song']);
		expect(isReviewPending()).toBe(false);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it('theirs: the device takes the cloud copy, and the next pass has nothing to do', async () => {
		await checkFirstSync(hooks);
		await resolveFirstSync(hooks, 'theirs');
		expect(localLiked()).toEqual(['cloud-song']);
		expect(readSyncMeta(local)?.updatedAt).toBe(SERVER_AT);
		await syncOnce(hooks);
		expect(puts()).toEqual([]);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it('theirs: a family unchecked in the sync picker keeps its local copy', async () => {
		local.setItem(SETTINGS_KEY, JSON.stringify({ syncItems: { library: false } }));
		cloud!.keys[SETTINGS_KEY] = { theme: 'light' };
		await checkFirstSync(hooks);
		await resolveFirstSync(hooks, 'theirs');
		expect(localLiked()).toEqual(['device-song']);
	});

	it('mine: the cloud takes the device copy; the device is untouched and does not reload', async () => {
		await checkFirstSync(hooks);
		await resolveFirstSync(hooks, 'mine');
		expect(cloudLiked()).toEqual(['device-song']);
		expect(localLiked()).toEqual(['device-song']);
		expect(readSyncMeta(local)?.updatedAt).toBe(cloud!.updatedAt);
		expect(reload).not.toHaveBeenCalled();
	});

	it('does nothing when no review is pending', async () => {
		expect(await resolveFirstSync(hooks, 'theirs')).toBe(false);
		expect(localLiked()).toEqual(['device-song']);
		expect(calls).toEqual([]);
	});

	// KNOWN BUG (coverage-261228, reported not fixed): 'merge' anchors the meta to the MERGED state
	// but never pushes it, so the next pass sees nothing changed. Likes that lived only on this
	// device stay off the cloud (status says "synced") until the library happens to change again.
	// The glossary key alone is left un-anchored for exactly this reason. `it.fails` turns red once
	// fixed: change it to a plain `it` then.
	it.fails('merge: likes only this device had reach the cloud on the next pass', async () => {
		await checkFirstSync(hooks);
		await resolveFirstSync(hooks, 'merge');
		await syncOnce(hooks);
		expect(cloudLiked()).toEqual(['cloud-song', 'device-song']);
	});

	// KNOWN BUG (coverage-261228, reported not fixed): 'mine' clears the review before the push, and
	// ignores a failed push. The choice is then lost: the next pass merges the cloud copy in.
	it.fails('mine: a failed push keeps the choice instead of merging later', async () => {
		await checkFirstSync(hooks);
		offline = true;
		await resolveFirstSync(hooks, 'mine');
		expect(statuses.at(-1)).toBe('error');
		offline = false;
		await syncOnce(hooks);
		expect(localLiked()).toEqual(['device-song']);
	});
});
