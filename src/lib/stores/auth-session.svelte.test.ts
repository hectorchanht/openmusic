// auth store — sign-in, native bearer custody, sign-out and the first-sync gate.
// (Supporter healing is covered by auth-supporter.svelte.test.ts.) The sync engine is mocked here;
// auth-account-switch.svelte.test.ts runs the store against the real one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	native: false,
	pending: false,
	checkFirstSync: vi.fn(),
	resolveFirstSync: vi.fn(),
	startSyncEngine: vi.fn(),
	stop: vi.fn(),
	syncNow: vi.fn(),
	googleSignOut: vi.fn()
}));
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => h.native } }));
vi.mock('@codetrix-studio/capacitor-google-auth', () => ({
	GoogleAuth: { signOut: h.googleSignOut }
}));
vi.mock('$lib/services/sync', () => ({
	checkFirstSync: h.checkFirstSync,
	isReviewPending: () => h.pending,
	resolveFirstSync: h.resolveFirstSync,
	startSyncEngine: h.startSyncEngine
}));

const TOKEN_KEY = 'openmusic:auth-token:v1';
const TOKEN = 'a'.repeat(64);
const USER = { id: 'user-1', email: 'a@b.co' };

const store = new Map<string, string>();
type Handler = (init: RequestInit) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let calls: { path: string; init: RequestInit }[];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const callsTo = (path: string) => calls.filter((c) => c.path === path);
const authHeader = (path: string) => new Headers(callsTo(path)[0].init.headers).get('authorization');
const settle = () => new Promise((r) => setTimeout(r, 0));

async function freshAuth() {
	vi.resetModules();
	return (await import('./auth.svelte')).auth;
}

beforeEach(() => {
	vi.clearAllMocks();
	h.native = false;
	h.pending = false;
	h.checkFirstSync.mockResolvedValue(null);
	h.resolveFirstSync.mockResolvedValue(true);
	h.startSyncEngine.mockReturnValue({ stop: h.stop, syncNow: h.syncNow });
	store.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v),
		removeItem: (k: string) => void store.delete(k)
	});
	calls = [];
	routes = { '/api/auth/session': () => json({ user: USER, supporter: null }) };
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: unknown, init: RequestInit = {}) => {
			const path = String(url);
			calls.push({ path, init });
			return routes[path]?.(init) ?? json({}, 404);
		})
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('requestLink', () => {
	it('rejects a malformed email without a request; normalises a good one', async () => {
		const auth = await freshAuth();
		expect(await auth.requestLink('nope')).toBe('invalid-email');
		expect(calls).toHaveLength(0);
		routes['/api/auth/magic-link'] = () => json({ ok: true });
		expect(await auth.requestLink('  A@B.co ')).toBe('ok');
		expect(JSON.parse(String(calls[0].init.body))).toEqual({ email: 'a@b.co' });
	});

	it.each(['rate-limited', 'invalid-email', 'invalid-scheme', 'not-configured', 'send-failed'])(
		'server refusal %s is reported as is and never retried (a retry could re-send the mail)',
		async (err) => {
			const auth = await freshAuth();
			routes['/api/auth/magic-link'] = () => json({ ok: false, err }, 400);
			expect(await auth.requestLink('a@b.co')).toBe(err);
			expect(callsTo('/api/auth/magic-link')).toHaveLength(1);
		}
	);

	it('an unknown server error → error', async () => {
		const auth = await freshAuth();
		routes['/api/auth/magic-link'] = () => json({ err: 'other' }, 400);
		expect(await auth.requestLink('a@b.co')).toBe('error');
	});

	it('a network failure retries once and can recover', async () => {
		const auth = await freshAuth();
		let n = 0;
		routes['/api/auth/magic-link'] = () => {
			if (n++ === 0) throw new TypeError('Failed to fetch');
			return json({ ok: true });
		};
		expect(await auth.requestLink('a@b.co')).toBe('ok');
		expect(n).toBe(2);
	});

	it('two network failures → network, with both attempts and the probe in the diagnostic', async () => {
		const auth = await freshAuth();
		routes['/api/auth/magic-link'] = () => {
			throw new TypeError('Failed to fetch');
		};
		expect(await auth.requestLink('a@b.co')).toBe('network');
		expect(callsTo('/api/auth/magic-link')).toHaveLength(2);
		expect(auth.lastLinkDiag).toMatch(/attempt 1: .*attempt 2: .*probe: HTTP 200/);
	});
});

describe('verify / signInWithGoogle / verifyCode', () => {
	it('web: sets the user, starts sync, and never stores the token', async () => {
		const auth = await freshAuth();
		routes['/api/auth/verify'] = () => json({ user: USER, token: TOKEN, scheme: 'openmusic://' });
		expect(await auth.verify('magic')).toEqual({ ok: true, scheme: 'openmusic://', token: TOKEN });
		await settle();
		expect(auth.user).toEqual(USER);
		expect(h.startSyncEngine).toHaveBeenCalledTimes(1);
		expect(store.has(TOKEN_KEY)).toBe(false);
		expect(authHeader('/api/auth/session')).toBeNull();
	});

	it('native: persists the bearer and sends it on the next request', async () => {
		h.native = true;
		const auth = await freshAuth();
		routes['/api/auth/google'] = () => json({ user: USER, token: TOKEN });
		expect((await auth.signInWithGoogle('id-token')).ok).toBe(true);
		await settle();
		expect(JSON.parse(store.get(TOKEN_KEY)!)).toEqual({ token: TOKEN });
		expect(authHeader('/api/auth/session')).toBe(`Bearer ${TOKEN}`);
	});

	it('a refused or unreachable server leaves the user signed out', async () => {
		const auth = await freshAuth();
		const failed = { ok: false, scheme: null, token: null };
		routes['/api/auth/verify'] = () => json({}, 401);
		routes['/api/auth/google'] = () => {
			throw new TypeError('offline');
		};
		expect(await auth.verify('magic')).toEqual(failed);
		expect(await auth.signInWithGoogle('id-token')).toEqual(failed);
		expect(await auth.signInWithGoogle('')).toEqual(failed);
		expect(auth.user).toBeNull();
		expect(h.startSyncEngine).not.toHaveBeenCalled();
	});

	it('verifyCode screens the shape locally', async () => {
		const auth = await freshAuth();
		expect(await auth.verifyCode('a@b.co', '12345')).toBe('invalid');
		expect(await auth.verifyCode('nope', '123456')).toBe('invalid');
		expect(calls).toHaveLength(0);
	});

	it.each([
		[429, {}, 'rate-limited'],
		[400, { err: 'too-many-attempts' }, 'too-many-attempts'],
		[400, { err: 'other' }, 'invalid-code'],
		[200, {}, 'invalid-code'],
		[200, { user: USER, token: null }, 'ok']
	])('verifyCode maps %i %o → %s', async (status, body, want) => {
		const auth = await freshAuth();
		routes['/api/auth/verify-code'] = () => json(body, status);
		expect(await auth.verifyCode('a@b.co', ' 123456 ')).toBe(want);
		expect(auth.user).toEqual(want === 'ok' ? USER : null);
	});

	it('verifyCode reports a network failure as network', async () => {
		const auth = await freshAuth();
		routes['/api/auth/verify-code'] = () => {
			throw new TypeError('offline');
		};
		expect(await auth.verifyCode('a@b.co', '123456')).toBe('network');
	});
});

describe('native bearer custody', () => {
	it('load() sends the stored bearer and drops one the server no longer knows', async () => {
		h.native = true;
		store.set(TOKEN_KEY, JSON.stringify({ token: TOKEN }));
		routes['/api/auth/session'] = () => json({ user: null });
		const auth = await freshAuth();
		await auth.load();
		expect(authHeader('/api/auth/session')).toBe(`Bearer ${TOKEN}`);
		expect(store.has(TOKEN_KEY)).toBe(false);
		expect(auth.ready).toBe(true);
	});

	it('load() offline keeps the stored bearer, so the next boot is still signed in', async () => {
		h.native = true;
		store.set(TOKEN_KEY, JSON.stringify({ token: TOKEN }));
		routes['/api/auth/session'] = () => {
			throw new TypeError('offline');
		};
		const auth = await freshAuth();
		await auth.load();
		expect(auth.user).toBeNull();
		expect(auth.ready).toBe(true);
		expect(store.has(TOKEN_KEY)).toBe(true);
	});

	it('adoptNativeToken refuses web and any payload that is not 64 lowercase hex', async () => {
		const auth = await freshAuth();
		expect(await auth.adoptNativeToken(TOKEN)).toBe(false);
		h.native = true;
		for (const bad of ['', 'A'.repeat(64), `${TOKEN}0`, `${TOKEN}\n`, '../x']) {
			expect(await auth.adoptNativeToken(bad)).toBe(false);
		}
		expect(calls).toHaveLength(0);
		expect(store.size).toBe(0);
	});

	it('adoptNativeToken signs in on a known token and drops an unknown one', async () => {
		h.native = true;
		const auth = await freshAuth();
		expect(await auth.adoptNativeToken(TOKEN)).toBe(true);
		expect(store.has(TOKEN_KEY)).toBe(true);

		routes['/api/auth/session'] = () => json({ user: null });
		expect(await auth.adoptNativeToken('b'.repeat(64))).toBe(false);
		expect(store.has(TOKEN_KEY)).toBe(false);
	});
});

describe('logout', () => {
	it('clears every local credential and stops sync even when the server is unreachable', async () => {
		h.native = true;
		store.set(TOKEN_KEY, JSON.stringify({ token: TOKEN }));
		const auth = await freshAuth();
		await auth.load();
		await settle();
		routes['/api/auth/logout'] = () => {
			throw new TypeError('offline');
		};
		await auth.logout();
		expect(auth.user).toBeNull();
		expect(auth.syncStatus).toBe('idle');
		expect(store.has(TOKEN_KEY)).toBe(false);
		expect(h.stop).toHaveBeenCalledTimes(1);
		expect(h.googleSignOut).toHaveBeenCalledTimes(1);

		calls = [];
		await auth.authedFetch('/api/auth/session');
		expect(authHeader('/api/auth/session')).toBeNull();
	});
});

describe('first-sync gate', () => {
	const PREVIEW = { library: {} };

	it('a preview opens the review instead of starting the engine; the choice starts it', async () => {
		h.checkFirstSync.mockResolvedValue(PREVIEW);
		const auth = await freshAuth();
		await auth.load();
		await settle();
		expect(auth.firstSyncPreview).toEqual(PREVIEW);
		expect(h.startSyncEngine).not.toHaveBeenCalled();

		await auth.resolveFirstSyncChoice('mine');
		expect(h.resolveFirstSync).toHaveBeenCalledWith(expect.anything(), 'mine');
		expect(auth.firstSyncPreview).toBeNull();
		expect(h.startSyncEngine).toHaveBeenCalledTimes(1);
	});

	it('syncNow is a no-op signed out or mid-review, else runs one pass', async () => {
		const auth = await freshAuth();
		await auth.syncNow();
		await auth.load();
		await settle();
		h.pending = true;
		await auth.syncNow();
		expect(h.syncNow).not.toHaveBeenCalled();
		h.pending = false;
		await auth.syncNow();
		expect(h.syncNow).toHaveBeenCalledTimes(1);
	});
});
