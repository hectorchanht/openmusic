// Two accounts, one device (coverage-261228) — the real auth store over the real sync engine.
// A signs out, B signs in on the same phone: B's cloud library must survive.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('$lib/services/zh-convert', () => ({ ensureFoldReady: async () => {}, foldScript: (s: string) => s }));

const LIBRARY_KEY = 'openmusic:library:v1';
type Library = { liked: { uid: string; title: string; artist: string }[] };
const library = (...uids: string[]) => ({
	liked: uids.map((uid) => ({ uid, title: uid, artist: 'a' })),
	playlists: [],
	favArtists: [],
	deleted: [],
	downloads: [],
	unavailable: []
});

let clouds: Record<string, { keys: Record<string, unknown>; updatedAt: number }>;
let session: string | null;

vi.mock('$lib/services/api-base', () => ({
	apiFetch: async (path: string, init?: { method?: string; body?: string }) => {
		const body = init?.body ? JSON.parse(init.body) : null;
		if (path === '/api/auth/verify') session = body.token;
		if (path === '/api/auth/logout') session = null;
		const user = session && { id: session, email: `${session}@x.invalid` };
		if (path !== '/api/me/sync') return Response.json({ ok: true, user, token: 't' });
		if (!session) return Response.json({}, { status: 401 });
		const cloud = clouds[session];
		if (init?.method !== 'PUT') {
			const envelope = { app: 'openmusic-backup', format: 1, exportedAt: '', keys: cloud.keys };
			return Response.json({ ok: true, updatedAt: cloud.updatedAt, envelope });
		}
		if (typeof body.baseUpdatedAt === 'number' && cloud.updatedAt > body.baseUpdatedAt) {
			return Response.json({}, { status: 409 });
		}
		cloud.keys = { ...cloud.keys, ...body.keys };
		cloud.updatedAt += 1;
		return Response.json({ ok: true, updatedAt: cloud.updatedAt });
	}
}));

beforeEach(() => {
	const m = new Map<string, string>();
	const storage = {
		get length() {
			return m.size;
		},
		key: (i: number) => [...m.keys()][i] ?? null,
		getItem: (k: string) => m.get(k) ?? null,
		setItem: (k: string, v: string) => void m.set(k, String(v)),
		removeItem: (k: string) => void m.delete(k),
		clear: () => m.clear()
	};
	vi.stubGlobal('localStorage', storage);
	vi.stubGlobal('sessionStorage', { ...storage, clear: () => {} });
	vi.stubGlobal('location', { reload: () => {} });
	vi.stubGlobal('document', new EventTarget());
	vi.stubGlobal('window', new EventTarget());
	session = null;
	clouds = {
		// A synced more recently than B — the ordinary case for the phone's usual owner.
		A: { keys: { [LIBRARY_KEY]: library('song-of-a') }, updatedAt: 200 },
		B: { keys: { [LIBRARY_KEY]: library('song-of-b') }, updatedAt: 100 }
	};
});

afterEach(() => vi.unstubAllGlobals());

const likes = (lib: unknown) => (lib as Library).liked.map((t) => t.uid);

/** A signs in on an empty phone, syncs, signs out; then B signs in. */
async function switchToB() {
	const { auth } = await import('./auth.svelte');
	await auth.verify('A');
	await vi.waitFor(() => expect(auth.syncStatus).toBe('synced'));
	await auth.logout();
	await auth.verify('B');
	await vi.waitFor(() => expect(auth.syncStatus === 'synced' || auth.firstSyncPreview !== null).toBe(true));
	return auth;
}

it('the scenario itself: A pulls their library, and B is signed in afterwards', async () => {
	const auth = await switchToB();
	expect(likes(JSON.parse(localStorage.getItem(LIBRARY_KEY)!))).toContain('song-of-a');
	expect(auth.user?.id).toBe('B');
	await auth.logout();
});

// KNOWN BUG — DATA LOSS (coverage-261228, reported not fixed): signing out keeps
// `openmusic:sync:v1`, whose updatedAt/hashes describe A's cloud. B's sign-in therefore skips the
// first-sync review and reads as "already ahead of the server", so the next like pushes A's whole
// library over B's. `it.fails` turns red once fixed: change it to a plain `it` then.
it.fails("a like made after switching accounts does not overwrite B's cloud library", async () => {
	const auth = await switchToB();
	const lib = JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as Library;
	lib.liked.push({ uid: 'new-like', title: 'new-like', artist: 'a' });
	localStorage.setItem(LIBRARY_KEY, JSON.stringify(lib));
	await auth.syncNow();
	const after = likes(clouds.B.keys[LIBRARY_KEY]);
	await auth.logout();
	expect(after).toContain('song-of-b');
});
