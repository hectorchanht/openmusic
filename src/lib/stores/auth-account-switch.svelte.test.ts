// auth store + REAL sync engine: two accounts used one after the other on one device.
// `it.fails` marks a KNOWN BUG (correct behaviour in the body): logout() leaves the sync meta and
// the first-sync review stash in localStorage, and neither records which account it belongs to.
// When fixed the test turns red — then change `it.fails` to `it`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('$lib/services/zh-convert', () => ({
	ensureFoldReady: async () => {},
	foldScript: (s: string) => s
}));

const LIBRARY_KEY = 'openmusic:library:v1';
const library = (uid: string) => ({
	liked: [{ uid, title: uid, artist: 'A', source: 'qq', songid: uid }],
	playlists: []
});

let store: Map<string, string>;
let signedInAs: string;
let clouds: Record<string, { keys: Record<string, unknown>; updatedAt: number }>;
let auth: (typeof import('./auth.svelte'))['auth'];

const settle = () => new Promise((r) => setTimeout(r, 20));

async function signIn(id: string) {
	signedInAs = id;
	await auth.verify('magic');
	await settle();
}

beforeEach(async () => {
	store = new Map();
	vi.stubGlobal('localStorage', {
		get length() {
			return store.size;
		},
		key: (i: number) => [...store.keys()][i] ?? null,
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v),
		removeItem: (k: string) => void store.delete(k)
	});
	vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
	vi.stubGlobal('location', { reload: () => {} });
	vi.stubGlobal('document', new EventTarget());
	vi.stubGlobal('window', new EventTarget());
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: unknown, init: RequestInit = {}) => {
			const path = String(url);
			const user = { id: signedInAs, email: `${signedInAs}@b.co` };
			if (path === '/api/me/sync') {
				const cloud = clouds[signedInAs];
				if (init.method === 'PUT') {
					Object.assign(cloud.keys, JSON.parse(String(init.body)).keys);
					cloud.updatedAt += 1;
					return Response.json({ ok: true, updatedAt: cloud.updatedAt });
				}
				const envelope = { app: 'openmusic-backup', format: 1, exportedAt: '', keys: cloud.keys };
				return Response.json({ ok: true, envelope, updatedAt: cloud.updatedAt });
			}
			if (path === '/api/auth/verify') return Response.json({ user, token: null });
			if (path === '/api/auth/session') return Response.json({ user, supporter: null });
			return Response.json({ ok: true });
		})
	);
	vi.resetModules();
	auth = (await import('./auth.svelte')).auth;
});

afterEach(async () => {
	await auth.logout();
	vi.unstubAllGlobals();
});

describe('second account on the same device', () => {
	it('baseline: the first account with differing cloud data gets the review', async () => {
		clouds = { alice: { keys: { [LIBRARY_KEY]: library('alice-song') }, updatedAt: 100 } };
		store.set(LIBRARY_KEY, JSON.stringify(library('device-song')));
		await signIn('alice');
		expect(auth.firstSyncPreview?.library.tracks.incoming.map((t) => t.title)).toEqual(['alice-song']);
	});

	it.fails('KNOWN BUG: a synced device reviews the second account before mixing libraries', async () => {
		clouds = {
			alice: { keys: { [LIBRARY_KEY]: library('alice-song') }, updatedAt: 100 },
			bob: { keys: { [LIBRARY_KEY]: library('bob-song') }, updatedAt: 200 }
		};
		store.set(LIBRARY_KEY, JSON.stringify(library('alice-song')));
		await signIn('alice');
		await auth.logout();
		await signIn('bob');
		expect(auth.firstSyncPreview).not.toBeNull();
	});

	it.fails("KNOWN BUG: the second account is never shown the first account's cloud data", async () => {
		clouds = {
			alice: { keys: { [LIBRARY_KEY]: library('alice-song') }, updatedAt: 100 },
			bob: { keys: { [LIBRARY_KEY]: library('bob-song') }, updatedAt: 200 }
		};
		store.set(LIBRARY_KEY, JSON.stringify(library('device-song')));
		await signIn('alice'); // review opens; alice signs out without choosing
		await auth.logout();
		await signIn('bob');
		expect(auth.firstSyncPreview?.library.tracks.incoming.map((t) => t.title)).toEqual(['bob-song']);
	});
});
