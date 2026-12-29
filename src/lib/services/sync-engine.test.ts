// Cross-device sync engine — the paths that move or destroy user data: push, first-sync review
// (checkFirstSync / resolveFirstSync), and the background engine lifecycle. The pure helpers are
// covered by sync.test.ts / sync-picker.test.ts and the idle-only pull by sync-resume.test.ts.
//
// The server is an in-memory fake with the real route's contract (GET whole envelope, PUT per-key
// upsert, null deletes). `it.fails` marks a KNOWN BUG: the body states the correct behaviour, so
// the test turns red once the bug is fixed — then change `it.fails` to `it`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/services/zh-convert', () => ({
	ensureFoldReady: async () => {},
	foldScript: (s: string) => s
}));

import { LIBRARY_KEY, SETTINGS_KEY } from '$lib/backup/backup-logic';
import type { SyncHooks, SyncStatus } from './sync';

const META = 'openmusic:sync:v1';
const REVIEW = 'openmusic:sync-review:v1';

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
	} as Storage;
}

const track = (uid: string) => ({ uid, title: uid, artist: 'A', source: 'qq', songid: uid });
const library = (...uids: string[]) => ({ liked: uids.map(track), playlists: [] });
const likedUids = (lib: unknown) => (lib as { liked: { uid: string }[] }).liked.map((t) => t.uid);

let local: Storage;
let sync: typeof import('./sync');
const reload = vi.fn();
const docTarget = new EventTarget();
const winTarget = new EventTarget();

/** Fake /api/me/sync. `failGet` / `failPut` make the next calls fail. */
function fakeServer(initial: Record<string, unknown> | null = null, updatedAt = 100) {
	const s = {
		keys: initial ? { ...initial } : ({} as Record<string, unknown>),
		updatedAt,
		failGet: false,
		failPut: false,
		signedIn: true,
		puts: [] as { keys: Record<string, unknown>; keepalive?: boolean }[],
		gets: 0,
		statuses: [] as SyncStatus[],
		syncedAt: [] as (number | null)[]
	};
	const hooks: SyncHooks = {
		request: async (_path, init) => {
			if (init?.method === 'PUT') {
				const { keys } = JSON.parse(String(init.body)) as { keys: Record<string, unknown> };
				s.puts.push({ keys, keepalive: init.keepalive });
				if (s.failPut) return new Response('{}', { status: 500 });
				for (const [k, v] of Object.entries(keys)) {
					if (v === null) delete s.keys[k];
					else s.keys[k] = v;
				}
				s.updatedAt += 1;
				return new Response(JSON.stringify({ ok: true, updatedAt: s.updatedAt }));
			}
			s.gets += 1;
			if (s.failGet) return new Response('{}', { status: 503 });
			const empty = Object.keys(s.keys).length === 0;
			return new Response(
				JSON.stringify({
					ok: true,
					envelope: empty
						? null
						: { app: 'openmusic-backup', format: 1, exportedAt: '', keys: s.keys },
					updatedAt: empty ? null : s.updatedAt
				})
			);
		},
		isSignedIn: () => s.signedIn,
		setStatus: (st) => void s.statuses.push(st),
		setLastSyncedAt: (t) => void s.syncedAt.push(t)
	};
	return Object.assign(s, { hooks });
}

const setLocal = (k: string, v: unknown) => local.setItem(k, JSON.stringify(v));
const getLocal = (k: string) => JSON.parse(local.getItem(k) ?? 'null') as unknown;

beforeEach(async () => {
	local = memStorage();
	reload.mockReset();
	vi.stubGlobal('localStorage', local);
	vi.stubGlobal('sessionStorage', memStorage());
	vi.stubGlobal('location', { reload });
	vi.stubGlobal('document', docTarget);
	vi.stubGlobal('window', winTarget);
	// The review gate keeps a module-level flag, so each test gets a fresh engine module.
	vi.resetModules();
	sync = await import('./sync');
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('syncOnce — push', () => {
	it('signed out: no request at all', async () => {
		const srv = fakeServer();
		srv.signedIn = false;
		setLocal(LIBRARY_KEY, library('a'));
		await sync.syncOnce(srv.hooks);
		expect(srv.puts).toHaveLength(0);
		expect(srv.gets).toBe(0);
	});

	it('pushes everything once, then only the key that changed', async () => {
		const srv = fakeServer();
		setLocal(SETTINGS_KEY, { theme: 'dark' });
		setLocal(LIBRARY_KEY, library('a'));
		await sync.syncOnce(srv.hooks);
		expect(Object.keys(srv.puts[0].keys).sort()).toEqual([LIBRARY_KEY, SETTINGS_KEY].sort());

		setLocal(LIBRARY_KEY, library('a', 'b'));
		await sync.syncOnce(srv.hooks);
		expect(Object.keys(srv.puts[1].keys)).toEqual([LIBRARY_KEY]);
		expect(srv.statuses.at(-1)).toBe('synced');

		await sync.syncOnce(srv.hooks); // clean → asks, never pushes
		expect(srv.puts).toHaveLength(2);
	});

	it('a failed push reports error, keeps the change dirty, and the next pass retries it', async () => {
		const srv = fakeServer();
		setLocal(LIBRARY_KEY, library('a'));
		srv.failPut = true;
		await sync.syncOnce(srv.hooks);
		expect(srv.statuses.at(-1)).toBe('error');
		expect(srv.syncedAt).toEqual([]);
		expect(local.getItem(META)).toBeNull();

		srv.failPut = false;
		await sync.syncOnce(srv.hooks);
		expect(likedUids(srv.keys[LIBRARY_KEY])).toEqual(['a']);
	});

	it('a key cleared locally is deleted on the server', async () => {
		const srv = fakeServer();
		setLocal(SETTINGS_KEY, { theme: 'dark' });
		setLocal(LIBRARY_KEY, library('a'));
		await sync.syncOnce(srv.hooks);
		local.removeItem(LIBRARY_KEY);
		await sync.syncOnce(srv.hooks);
		expect(srv.puts[1].keys).toEqual({ [LIBRARY_KEY]: null });
		expect(srv.keys).not.toHaveProperty([LIBRARY_KEY]);
	});
});

describe('syncOnce — pull', () => {
	it('an empty device adopts the cloud copy, anchors the meta and reloads once', async () => {
		const srv = fakeServer({ [LIBRARY_KEY]: library('a') });
		await sync.syncOnce(srv.hooks);
		expect(likedUids(getLocal(LIBRARY_KEY))).toEqual(['a']);
		expect((getLocal(META) as { updatedAt: number }).updatedAt).toBe(100);
		await sync.syncOnce(srv.hooks); // post-reload tick must not loop
		expect(reload).toHaveBeenCalledTimes(1);
		expect(srv.puts).toHaveLength(0);
	});

	it('GET failure or an invalid envelope → error, local data untouched', async () => {
		const srv = fakeServer({ [LIBRARY_KEY]: library('a') });
		await sync.syncOnce(srv.hooks);
		const before = local.getItem(LIBRARY_KEY);

		srv.failGet = true;
		await sync.syncOnce(srv.hooks);
		expect(srv.statuses.at(-1)).toBe('error');

		srv.failGet = false;
		srv.updatedAt = 200;
		srv.keys[LIBRARY_KEY] = 'garbage';
		await sync.syncOnce(srv.hooks);
		expect(srv.statuses.at(-1)).toBe('error');
		expect(local.getItem(LIBRARY_KEY)).toBe(before);
	});
});

describe('first-sync review', () => {
	it('both sides differ → preview, and the engine stays parked until the user chooses', async () => {
		const srv = fakeServer({ [LIBRARY_KEY]: library('cloud') });
		setLocal(LIBRARY_KEY, library('mine'));
		const p = await sync.checkFirstSync(srv.hooks);
		expect(p?.library.tracks.incoming.map((t) => t.title)).toEqual(['cloud']);
		expect(p?.library.tracks.outgoing.map((t) => t.title)).toEqual(['mine']);
		expect(sync.isReviewPending()).toBe(true);

		await sync.syncOnce(srv.hooks);
		expect(srv.puts).toHaveLength(0);
		expect(likedUids(getLocal(LIBRARY_KEY))).toEqual(['mine']);
	});

	it('a reload mid-review resumes from the stash without a refetch', async () => {
		const srv = fakeServer({ [LIBRARY_KEY]: library('cloud') });
		setLocal(LIBRARY_KEY, library('mine'));
		await sync.checkFirstSync(srv.hooks);
		vi.resetModules();
		sync = await import('./sync');
		expect(sync.isReviewPending()).toBe(true);
		expect(await sync.checkFirstSync(srv.hooks)).not.toBeNull();
		expect(srv.gets).toBe(1);
	});

	it('no review when the cloud is empty, the device is empty, both agree, or it synced before', async () => {
		setLocal(LIBRARY_KEY, library('a'));
		expect(await sync.checkFirstSync(fakeServer().hooks)).toBeNull();
		expect(await sync.checkFirstSync(fakeServer({ [LIBRARY_KEY]: library('a') }).hooks)).toBeNull();

		const other = fakeServer({ [LIBRARY_KEY]: library('b') });
		local.removeItem(LIBRARY_KEY);
		expect(await sync.checkFirstSync(other.hooks)).toBeNull();
		setLocal(LIBRARY_KEY, library('a'));
		setLocal(META, { updatedAt: 1, hashes: {} });
		expect(await sync.checkFirstSync(other.hooks)).toBeNull();
		expect(sync.isReviewPending()).toBe(false);
	});

	async function review(cloud: Record<string, unknown>, mine: Record<string, unknown>) {
		const srv = fakeServer(cloud);
		for (const [k, v] of Object.entries(mine)) setLocal(k, v);
		expect(await sync.checkFirstSync(srv.hooks)).not.toBeNull();
		return srv;
	}

	it("'mine' uploads the device copy and leaves the device untouched", async () => {
		const srv = await review({ [LIBRARY_KEY]: library('cloud') }, { [LIBRARY_KEY]: library('mine') });
		expect(await sync.resolveFirstSync(srv.hooks, 'mine')).toBe(true);
		expect(likedUids(srv.keys[LIBRARY_KEY])).toEqual(['mine']);
		expect(likedUids(getLocal(LIBRARY_KEY))).toEqual(['mine']);
		expect(sync.isReviewPending()).toBe(false);
		expect(reload).not.toHaveBeenCalled();
	});

	it("'theirs' replaces the device copy, writes nothing to the cloud, and reloads", async () => {
		const srv = await review({ [LIBRARY_KEY]: library('cloud') }, { [LIBRARY_KEY]: library('mine') });
		await sync.resolveFirstSync(srv.hooks, 'theirs');
		expect(likedUids(getLocal(LIBRARY_KEY))).toEqual(['cloud']);
		expect(srv.puts).toHaveLength(0);
		expect(local.getItem(REVIEW)).toBeNull();
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it("'merge' unions both sides on the device", async () => {
		const srv = await review({ [LIBRARY_KEY]: library('cloud') }, { [LIBRARY_KEY]: library('mine') });
		await sync.resolveFirstSync(srv.hooks, 'merge');
		expect(likedUids(getLocal(LIBRARY_KEY)).sort()).toEqual(['cloud', 'mine']);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it('nothing stashed → false, no writes', async () => {
		const srv = fakeServer();
		expect(await sync.resolveFirstSync(srv.hooks, 'theirs')).toBe(false);
		expect(srv.puts).toHaveLength(0);
	});

	// KNOWN BUG: mergeEnvelopes treats a family absent from the cloud as delete-wins, which is right
	// for a converged device but wipes never-uploaded data on a FIRST sync.
	it.fails("KNOWN BUG: 'merge' keeps a local library the cloud has never held", async () => {
		const srv = await review(
			{ [SETTINGS_KEY]: { theme: 'light' } },
			{ [SETTINGS_KEY]: { theme: 'dark' }, [LIBRARY_KEY]: library('mine') }
		);
		await sync.resolveFirstSync(srv.hooks, 'merge');
		expect(getLocal(LIBRARY_KEY)).not.toBeNull();
	});

	// KNOWN BUG: the meta is anchored to the MERGED hashes, so the local-only items look clean and
	// are not uploaded until the user next changes the library.
	it.fails("KNOWN BUG: after 'merge' the next pass uploads the device-only likes", async () => {
		const srv = await review({ [LIBRARY_KEY]: library('cloud') }, { [LIBRARY_KEY]: library('mine') });
		await sync.resolveFirstSync(srv.hooks, 'merge');
		await sync.syncOnce(srv.hooks);
		expect(likedUids(srv.keys[LIBRARY_KEY])).toContain('mine');
	});

	// checkFirstSync returns null for "GET failed" as for "nothing to review". The engine then merges
	// before it pushes (a06a1b36), so the cloud copy survives.
	it('a failed first GET does not let the engine overwrite the cloud', async () => {
		const srv = fakeServer({ [LIBRARY_KEY]: library('cloud') });
		setLocal(LIBRARY_KEY, library('mine'));
		srv.failGet = true;
		expect(await sync.checkFirstSync(srv.hooks)).toBeNull();
		srv.failGet = false;
		await sync.syncOnce(srv.hooks); // what the auth store starts next
		expect(likedUids(srv.keys[LIBRARY_KEY])).toContain('cloud');
	});
});

describe('startSyncEngine', () => {
	const flush = () => vi.advanceTimersByTimeAsync(0);

	it('passes at start, on the interval and on visibilitychange; stop() ends all three', async () => {
		vi.useFakeTimers();
		const srv = fakeServer({ [LIBRARY_KEY]: library('a') });
		setLocal(LIBRARY_KEY, library('a'));
		const engine = sync.startSyncEngine(srv.hooks);
		await flush();
		expect(srv.puts).toHaveLength(1);
		expect(srv.gets).toBe(1);
		await vi.advanceTimersByTimeAsync(sync.SYNC_INTERVAL_MS);
		expect(srv.gets).toBe(2);
		docTarget.dispatchEvent(new Event('visibilitychange'));
		await flush();
		expect(srv.gets).toBe(3);

		engine.stop();
		setLocal(LIBRARY_KEY, library('a', 'b'));
		docTarget.dispatchEvent(new Event('visibilitychange'));
		winTarget.dispatchEvent(new Event('beforeunload'));
		await engine.syncNow();
		await vi.advanceTimersByTimeAsync(sync.SYNC_INTERVAL_MS);
		expect(srv.puts).toHaveLength(1);
		expect(srv.gets).toBe(3);
	});

	it('beforeunload pushes a dirty change with keepalive, and nothing when clean', async () => {
		vi.useFakeTimers();
		const srv = fakeServer();
		setLocal(LIBRARY_KEY, library('a'));
		const engine = sync.startSyncEngine(srv.hooks);
		await flush();
		winTarget.dispatchEvent(new Event('beforeunload'));
		await flush();
		expect(srv.puts).toHaveLength(1);

		setLocal(LIBRARY_KEY, library('a', 'b'));
		winTarget.dispatchEvent(new Event('beforeunload'));
		await flush();
		expect(srv.puts[1].keepalive).toBe(true);
		engine.stop();
	});

	it('beforeunload never pushes while the first-sync review is pending', async () => {
		vi.useFakeTimers();
		const srv = fakeServer({ [LIBRARY_KEY]: library('cloud') });
		setLocal(LIBRARY_KEY, library('mine'));
		await sync.checkFirstSync(srv.hooks);
		const engine = sync.startSyncEngine(srv.hooks);
		winTarget.dispatchEvent(new Event('beforeunload'));
		await flush();
		expect(srv.puts).toHaveLength(0);
		engine.stop();
	});
});
