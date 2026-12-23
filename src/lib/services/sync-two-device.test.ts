// SYNC-TWO-DEVICE-GATE (sync-p0-gaps, 2026-12-23) — the cross-device convergence gate.
//
// Two independent device profiles (separate localStorage/sessionStorage) drive the REAL
// syncOnce() engine against the REAL /api/me/sync GET/PUT handlers over an in-memory D1
// stand-in, signed in as the same account. This pins the "anytime, any place, any
// device" contract the old unit tests could not see:
//   1. concurrent offline edits on both devices converge with NO lost likes
//      (merge-before-push; the old push-first order silently dropped one side);
//   2. a write landing between a device's GET and PUT conflicts (409) and the pass
//      retries through the merge instead of clobbering;
//   3. unchecking a family stops it syncing and deletes NOTHING — not the local copy
//      on either device, not the cloud copy;
//   4. `online` / focus wake the engine immediately instead of waiting for the tick.
// Device-local downloads never reach the cloud copy and survive every apply.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/services/zh-convert', () => ({
	ensureFoldReady: async () => {},
	foldScript: (s: string) => s
}));

import { LIBRARY_KEY, SETTINGS_KEY } from '$lib/backup/backup-logic';
import { sha256hex } from '$lib/auth/auth-core';
import { GET, PUT } from '../../routes/api/me/sync/+server';
import { startSyncEngine, syncOnce, type SyncHooks } from './sync';

const TOKEN = 'c'.repeat(64);
const UID = 'u1';

// --- in-memory D1 stand-in (sessions + per-key sync rows + legacy row) ------------------
function fakeDb() {
	const keyRows = new Map<string, { data: string; updated_at: number }>();
	const sessions = new Map<string, { user_id: string; expires_at: number }>();
	const prepare = (sql: string) => {
		let args: unknown[] = [];
		const stmt = {
			bind(...a: unknown[]) {
				args = a;
				return stmt;
			},
			async first() {
				if (sql.startsWith('SELECT s.user_id AS id')) {
					const s = sessions.get(args[0] as string);
					if (!s || s.expires_at <= (args[1] as number)) return null;
					return { id: s.user_id, email: 't@x.invalid', expires_at: s.expires_at };
				}
				if (sql.startsWith('SELECT MAX(updated_at) AS max_at FROM user_sync_keys')) {
					let max: number | null = null;
					for (const [k, v] of keyRows) {
						if (k.startsWith((args[0] as string) + '|')) max = Math.max(max ?? 0, v.updated_at);
					}
					return { max_at: max };
				}
				return null; // no legacy user_sync row in this gate
			},
			async all() {
				if (sql.startsWith('SELECT key AS k, data, updated_at FROM user_sync_keys')) {
					const out: { k: string; data: string; updated_at: number }[] = [];
					for (const [k, v] of keyRows) {
						const [uid, key] = k.split('|');
						if (uid === (args[0] as string)) out.push({ k: key, data: v.data, updated_at: v.updated_at });
					}
					return { results: out };
				}
				return { results: [] };
			},
			async run() {
				if (sql.startsWith('INSERT INTO user_sync_keys')) {
					const [uid, key, data, updated_at] = args as [string, string, string, number];
					keyRows.set(uid + '|' + key, { data, updated_at });
				} else if (sql.startsWith('DELETE FROM user_sync_keys')) {
					keyRows.delete((args[0] as string) + '|' + (args[1] as string));
				} else if (sql.startsWith('UPDATE sessions SET expires_at')) {
					const s = sessions.get(args[1] as string);
					if (s) s.expires_at = args[0] as number;
				}
				return { success: true };
			}
		};
		return stmt;
	};
	return {
		prepare,
		async batch(stmts: { run(): Promise<unknown> }[]) {
			for (const s of stmts) await s.run();
			return [];
		},
		keyRows,
		async _addSession() {
			sessions.set(await sha256hex('session:' + TOKEN), {
				user_id: UID,
				expires_at: Date.now() + 29 * 24 * 3600 * 1000
			});
		}
	};
}

// --- one device profile ------------------------------------------------------------------
function memStorage() {
	const m = new Map<string, string>();
	const store = {
		get length() {
			return m.size;
		},
		key: (i: number) => [...m.keys()][i] ?? null,
		getItem: (k: string) => m.get(k) ?? null,
		setItem: (k: string, v: string) => void m.set(k, String(v)),
		removeItem: (k: string) => void m.delete(k),
		clear: () => m.clear()
	};
	return store as unknown as Storage;
}

const tr = (uid: string) => ({ uid, title: uid, artist: 'a' });

class Device {
	local = memStorage();
	session = memStorage();
	reloads = 0;
	/** Test seam: runs before this device's PUT reaches the server (race injection). */
	beforePut: (() => Promise<void>) | null = null;

	constructor(private db: ReturnType<typeof fakeDb>) {}

	activate() {
		vi.stubGlobal('localStorage', this.local);
		vi.stubGlobal('sessionStorage', this.session);
		vi.stubGlobal('location', { reload: () => void this.reloads++ });
	}

	hooks(): SyncHooks {
		return {
			request: async (path: string, init?: RequestInit) => {
				const method = init?.method ?? 'GET';
				if (method === 'PUT' && this.beforePut) {
					const hook = this.beforePut;
					this.beforePut = null;
					await hook();
					this.activate(); // the injected work may have activated another device
				}
				const request = new Request('https://openmusic.lol' + path, {
					method,
					headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
					body: init?.body as string | undefined
				});
				const platform = { env: { ACCOUNTS_DB: this.db } } as never;
				return method === 'PUT'
					? PUT({ request, platform } as never)
					: GET({ request, platform } as never);
			},
			isSignedIn: () => true,
			setStatus: () => {},
			setLastSyncedAt: () => {}
		};
	}

	async sync() {
		this.activate();
		await syncOnce(this.hooks());
	}

	setLibrary(likedUids: string[], downloads: unknown[] = []) {
		this.local.setItem(
			LIBRARY_KEY,
			JSON.stringify({
				liked: likedUids.map(tr),
				playlists: [],
				favArtists: [],
				deleted: [],
				downloads,
				unavailable: []
			})
		);
	}

	like(uid: string) {
		const lib = JSON.parse(this.local.getItem(LIBRARY_KEY)!) as { liked: { uid: string }[] };
		lib.liked.push(tr(uid));
		this.local.setItem(LIBRARY_KEY, JSON.stringify(lib));
	}

	likedUids(): string[] {
		const raw = this.local.getItem(LIBRARY_KEY);
		if (!raw) return [];
		return (JSON.parse(raw) as { liked: { uid: string }[] }).liked.map((t) => t.uid).sort();
	}

	setSettings(settings: Record<string, unknown>) {
		this.local.setItem(SETTINGS_KEY, JSON.stringify(settings));
	}

	settings(): Record<string, unknown> {
		return JSON.parse(this.local.getItem(SETTINGS_KEY) ?? '{}') as Record<string, unknown>;
	}
}

let db: ReturnType<typeof fakeDb>;
let a: Device;
let b: Device;

async function cloudLibrary(): Promise<{ liked: { uid: string }[]; downloads?: unknown } | null> {
	const row = db.keyRows.get(`${UID}|${LIBRARY_KEY}`);
	return row ? JSON.parse(row.data) : null;
}

/** A seeds the account; B (empty) pulls it. Both end synced on liked=['base']. */
async function seedBothSynced() {
	a.setSettings({ theme: 'dark' });
	a.setLibrary(['base'], [{ uid: 'base', file: 'device-a-only.mp3' }]);
	await a.sync();
	await b.sync();
	expect(a.likedUids()).toEqual(['base']);
	expect(b.likedUids()).toEqual(['base']);
}

beforeEach(async () => {
	db = fakeDb();
	await db._addSession();
	a = new Device(db);
	b = new Device(db);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('SYNC-TWO-DEVICE-GATE', () => {
	it('concurrent offline edits converge on both devices with no lost likes', async () => {
		await seedBothSynced();
		// Both edit while "offline" (no sync), then B syncs first, A second.
		a.like('song-a');
		b.like('song-b');
		await b.sync();
		await a.sync(); // server ahead + local dirty → merge-before-push
		expect(a.likedUids()).toEqual(['base', 'song-a', 'song-b']);
		await b.sync();
		expect(b.likedUids()).toEqual(['base', 'song-a', 'song-b']);
		// The cloud copy holds the union; A's device-local downloads never travelled.
		const cloud = await cloudLibrary();
		expect(cloud?.liked.map((t) => t.uid).sort()).toEqual(['base', 'song-a', 'song-b']);
		expect(cloud?.downloads).toBeUndefined();
		const aLib = JSON.parse(a.local.getItem(LIBRARY_KEY)!) as { downloads: unknown[] };
		expect(aLib.downloads).toEqual([{ uid: 'base', file: 'device-a-only.mp3' }]);
	});

	it('a write landing between GET and PUT conflicts (409) and retries through the merge', async () => {
		await seedBothSynced();
		a.like('song-a');
		b.like('song-b');
		// B's push lands after A's GET but before A's PUT reaches the server.
		a.beforePut = async () => {
			await b.sync();
		};
		await a.sync();
		expect(a.likedUids()).toEqual(['base', 'song-a', 'song-b']);
		await b.sync();
		expect(b.likedUids()).toEqual(['base', 'song-a', 'song-b']);
	});

	it('unchecking a family stops it syncing and deletes nothing anywhere', async () => {
		await seedBothSynced();
		a.like('song-a');
		await a.sync();
		await b.sync();
		expect(b.likedUids()).toEqual(['base', 'song-a']);

		// A unchecks library. The selection rides the settings blob to B; neither
		// device's local library is wiped and the cloud copy is not deleted.
		a.setSettings({ theme: 'dark', syncItems: { library: false } });
		await a.sync();
		await b.sync();
		expect(a.likedUids()).toEqual(['base', 'song-a']);
		expect(b.likedUids()).toEqual(['base', 'song-a']);
		expect((await cloudLibrary())?.liked.map((t) => t.uid).sort()).toEqual(['base', 'song-a']);

		// While unchecked, B's new like stays on B: it neither pushes nor gets wiped,
		// and A never sees it.
		b.like('song-b-local');
		await b.sync();
		await a.sync();
		expect(b.likedUids()).toEqual(['base', 'song-a', 'song-b-local']);
		expect(a.likedUids()).toEqual(['base', 'song-a']);
		expect((await cloudLibrary())?.liked.map((t) => t.uid).sort()).toEqual(['base', 'song-a']);
	});

	it('online and focus wake the engine immediately; stop() detaches them', async () => {
		const listeners = new Map<string, Set<() => void>>();
		const target = {
			addEventListener: (type: string, fn: () => void) => {
				if (!listeners.has(type)) listeners.set(type, new Set());
				listeners.get(type)!.add(fn);
			},
			removeEventListener: (type: string, fn: () => void) => void listeners.get(type)?.delete(fn)
		};
		vi.stubGlobal('document', target);
		vi.stubGlobal('window', target);
		a.activate();
		let requests = 0;
		const hooks: SyncHooks = {
			request: async () => {
				requests++;
				return new Response(
					JSON.stringify({
						ok: true,
						updatedAt: 0,
						envelope: { app: 'openmusic-backup', format: 1, exportedAt: '', keys: {} }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			},
			isSignedIn: () => true,
			setStatus: () => {},
			setLastSyncedAt: () => {}
		};
		const flush = async () => {
			for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
		};
		const engine = startSyncEngine(hooks);
		await flush();
		const afterStart = requests;
		expect(afterStart).toBeGreaterThan(0);
		for (const fn of listeners.get('online') ?? []) fn();
		await flush();
		expect(requests).toBeGreaterThan(afterStart);
		const afterOnline = requests;
		for (const fn of listeners.get('focus') ?? []) fn();
		await flush();
		expect(requests).toBeGreaterThan(afterOnline);
		engine.stop();
		const afterStop = requests;
		for (const fn of listeners.get('online') ?? []) fn();
		await flush();
		expect(requests).toBe(afterStop);
	});
});
