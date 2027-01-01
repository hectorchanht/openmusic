// auth store — sign-in outcomes, the native bearer, and the first-sync review gate
// (coverage-261228). auth-supporter covers supporter healing and friction-gate covers undoable
// sign-out; requestLink, verify, signInWithGoogle, adoptNativeToken and resolveFirstSyncChoice
// were never executed by any test.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	native: false,
	checkFirstSync: vi.fn(),
	resolveFirstSync: vi.fn(),
	startSyncEngine: vi.fn()
}));
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => h.native } }));
vi.mock('$lib/services/sync', () => ({
	checkFirstSync: h.checkFirstSync,
	isReviewPending: () => false,
	resolveFirstSync: h.resolveFirstSync,
	startSyncEngine: h.startSyncEngine
}));

type Reply = () => Response | Promise<Response>;
const apiFetch = vi.fn();
vi.mock('$lib/services/api-base', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));

const TOKEN_KEY = 'openmusic:auth-token:v1';
const TOKEN = 'a'.repeat(64);
const USER = { id: 'u1', email: 'a@b.co' };
const store = new Map<string, string>();
let replies: Record<string, Reply>;

const json = (body: unknown, status = 200): Reply => () => Response.json(body, { status });
const network: Reply = () => Promise.reject(new TypeError('Failed to fetch'));
const callsTo = (path: string) => apiFetch.mock.calls.filter(([p]) => p === path);

async function freshAuth() {
	vi.resetModules();
	return (await import('./auth.svelte')).auth;
}

beforeEach(() => {
	h.native = false;
	h.checkFirstSync.mockReset().mockResolvedValue(null);
	h.resolveFirstSync.mockReset().mockResolvedValue(true);
	h.startSyncEngine.mockReset().mockReturnValue({ stop: () => {}, syncNow: async () => {} });
	store.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v),
		removeItem: (k: string) => void store.delete(k)
	});
	replies = { '/api/auth/session': json({ user: USER }) };
	apiFetch.mockReset().mockImplementation(async (path: string) => (replies[path] ?? json({}, 404))());
});

afterEach(() => vi.unstubAllGlobals());

describe('requestLink', () => {
	const PATH = '/api/auth/magic-link';

	it('sends the trimmed lower-case address, and the scheme only when given', async () => {
		replies[PATH] = json({ ok: true });
		const auth = await freshAuth();
		expect(await auth.requestLink('  A@B.co ')).toBe('ok');
		await auth.requestLink('a@b.co', { scheme: 'openmusic://' });
		expect(callsTo(PATH).map(([, init]) => JSON.parse(init.body))).toEqual([
			{ email: 'a@b.co' },
			{ email: 'a@b.co', scheme: 'openmusic://' }
		]);
	});

	it('refuses a malformed address without a request', async () => {
		const auth = await freshAuth();
		expect(await auth.requestLink('nope')).toBe('invalid-email');
		expect(apiFetch).not.toHaveBeenCalled();
	});

	it.each([
		['rate-limited', 429, 'rate-limited'],
		['invalid-scheme', 400, 'invalid-scheme'],
		['not-configured', 503, 'not-configured'],
		['send-failed', 502, 'send-failed'],
		['something-new', 500, 'error']
	])('server refusal %s is never retried (a retry could mail twice)', async (err, status, expected) => {
		replies[PATH] = json({ err }, status);
		const auth = await freshAuth();
		expect(await auth.requestLink('a@b.co')).toBe(expected);
		expect(callsTo(PATH)).toHaveLength(1);
	});

	it('a network failure retries once and can recover', async () => {
		let n = 0;
		replies[PATH] = () => (n++ === 0 ? network() : json({ ok: true })());
		const auth = await freshAuth();
		expect(await auth.requestLink('a@b.co')).toBe('ok');
		expect(callsTo(PATH)).toHaveLength(2);
		expect(auth.lastLinkDiag).toBeNull();
	});

	it('two network failures report the raw error plus whether the API is reachable', async () => {
		replies[PATH] = network;
		const auth = await freshAuth();
		expect(await auth.requestLink('a@b.co')).toBe('network');
		expect(callsTo(PATH)).toHaveLength(2);
		expect(auth.lastLinkDiag).toContain('Failed to fetch');
		expect(auth.lastLinkDiag).toContain('probe: HTTP 200');
	});
});

describe.each([
	['verify', '/api/auth/verify'],
	['signInWithGoogle', '/api/auth/google']
] as const)('%s', (method, path) => {
	it('signs in; on web the token never reaches storage or a header', async () => {
		replies[path] = json({ user: USER, token: TOKEN });
		const auth = await freshAuth();
		expect(await auth[method]('credential')).toEqual({ ok: true, scheme: null, token: TOKEN });
		expect(auth.user).toEqual(USER);
		expect(store.has(TOKEN_KEY)).toBe(false);
		await auth.authedFetch('/api/x');
		expect(apiFetch.mock.lastCall![1].headers.get('authorization')).toBeNull();
		expect(apiFetch.mock.lastCall![1].credentials).toBe('include');
	});

	it('native: the token is stored and sent as a bearer', async () => {
		h.native = true;
		replies[path] = json({ user: USER, token: TOKEN });
		const auth = await freshAuth();
		await auth[method]('credential');
		expect(JSON.parse(store.get(TOKEN_KEY)!)).toEqual({ token: TOKEN });
		await auth.authedFetch('/api/x');
		expect(apiFetch.mock.lastCall![1].headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
	});

	it.each<[string, Reply]>([
		['a refusal', json({ err: 'invalid' }, 401)],
		['a 200 without a user', json({ token: TOKEN })],
		['a network failure', network]
	])('%s leaves the user signed out', async (_name, reply) => {
		replies[path] = reply;
		const auth = await freshAuth();
		expect(await auth[method]('credential')).toEqual({ ok: false, scheme: null, token: null });
		expect(auth.user).toBeNull();
		expect(h.startSyncEngine).not.toHaveBeenCalled();
	});
});

describe('adoptNativeToken — an attacker can reach this through a deep link', () => {
	it('ignores web, and any token that is not 64 hex characters', async () => {
		const auth = await freshAuth();
		expect(await auth.adoptNativeToken(TOKEN)).toBe(false);
		h.native = true;
		expect(await auth.adoptNativeToken(`${TOKEN}<script>`)).toBe(false);
		expect(apiFetch).not.toHaveBeenCalled();
		expect(store.has(TOKEN_KEY)).toBe(false);
	});

	it('a token the server knows signs in and stays stored', async () => {
		h.native = true;
		const auth = await freshAuth();
		expect(await auth.adoptNativeToken(TOKEN)).toBe(true);
		expect(auth.user).toEqual(USER);
		expect(store.has(TOKEN_KEY)).toBe(true);
	});

	it('a token the server does not know is dropped', async () => {
		h.native = true;
		replies['/api/auth/session'] = json({ user: null });
		const auth = await freshAuth();
		expect(await auth.adoptNativeToken(TOKEN)).toBe(false);
		expect(store.has(TOKEN_KEY)).toBe(false);
		await auth.authedFetch('/api/x');
		expect(apiFetch.mock.lastCall![1].headers.get('authorization')).toBeNull();
	});
});

describe('first-sync review gate', () => {
	const preview = { marker: 'preview' };

	it('a preview opens the review INSTEAD of the engine; the choice then starts it', async () => {
		h.checkFirstSync.mockResolvedValue(preview);
		const auth = await freshAuth();
		await auth.load();
		await vi.waitFor(() => expect(auth.firstSyncPreview).toEqual(preview));
		expect(h.startSyncEngine).not.toHaveBeenCalled();

		await auth.resolveFirstSyncChoice('mine');
		expect(h.resolveFirstSync).toHaveBeenCalledWith(expect.anything(), 'mine');
		expect(auth.firstSyncPreview).toBeNull();
		expect(h.startSyncEngine).toHaveBeenCalledTimes(1);
	});

	it('a review check that throws never blocks sync', async () => {
		h.checkFirstSync.mockRejectedValue(new Error('boom'));
		const auth = await freshAuth();
		await auth.load();
		await vi.waitFor(() => expect(h.startSyncEngine).toHaveBeenCalledTimes(1));
	});

	it('the engine reads a playback probe registered after it started; none means idle', async () => {
		const auth = await freshAuth();
		await auth.load();
		await vi.waitFor(() => expect(h.startSyncEngine).toHaveBeenCalled());
		const hooks = h.startSyncEngine.mock.calls[0][0];
		expect(hooks.isPlaying()).toBe(false);
		auth.setPlaybackProbe(() => true);
		expect(hooks.isPlaying()).toBe(true);
	});
});

// The APK keeps its session as a stored bearer, so losing it means signing in again by email.
// (coverage-270101)
describe('native: the stored bearer across a restart', () => {
	const saved = () => store.get(TOKEN_KEY);
	beforeEach(() => {
		h.native = true;
		store.set(TOKEN_KEY, JSON.stringify({ token: TOKEN }));
	});

	it('is sent at boot and signs the user in', async () => {
		const auth = await freshAuth();
		await auth.load();
		expect(callsTo('/api/auth/session')[0][1].headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
		expect(auth.user).toEqual(USER);
		expect(saved()).toBeDefined();
	});

	it('is dropped once the server says it is no session', async () => {
		replies['/api/auth/session'] = json({ user: null });
		const auth = await freshAuth();
		await auth.load();
		expect(auth.user).toBeNull();
		expect(saved()).toBeUndefined();
	});

	it('outlives a boot with no network', async () => {
		replies['/api/auth/session'] = network;
		const auth = await freshAuth();
		await auth.load();
		expect(auth.ready).toBe(true);
		expect(saved()).toBeDefined();
	});

	it.each(['{not json', '{"token":42}'])('a corrupt record (%s) is never sent', async (raw) => {
		store.set(TOKEN_KEY, raw);
		const auth = await freshAuth();
		await auth.load();
		expect(callsTo('/api/auth/session')[0][1].headers.get('authorization')).toBeNull();
	});

	// KNOWN BUGS. Each body states the correct behaviour; `it.fails` turns red once fixed: make it a
	// plain `it` then. Both read "the server did not answer" as "the server does not know you".
	it.fails('outlives a boot while the server is down (502 page)', async () => {
		replies['/api/auth/session'] = () => new Response('<h1>Bad gateway</h1>', { status: 502 });
		const auth = await freshAuth();
		await auth.load();
		expect(saved()).toBeDefined();
	});

	it.fails('a sign-in link opened with no network keeps its session: the link cannot be used twice', async () => {
		store.clear();
		replies['/api/auth/session'] = network;
		const auth = await freshAuth();
		await auth.adoptNativeToken(TOKEN);
		expect(saved()).toBeDefined();
	});
});

describe('verifyCode', () => {
	const PATH = '/api/auth/verify-code';

	it.each<[string, Reply, string]>([
		['429', json({ err: 'x' }, 429), 'rate-limited'],
		['too many attempts', json({ err: 'too-many-attempts' }, 401), 'too-many-attempts'],
		['a wrong code', json({ err: 'invalid-code' }, 401), 'invalid-code'],
		['a 200 without a user', json({}), 'invalid-code'],
		['no network', network, 'network']
	])('%s is told apart and never signs in', async (_name, reply, expected) => {
		replies[PATH] = reply;
		const auth = await freshAuth();
		expect(await auth.verifyCode('a@b.co', '123456')).toBe(expected);
		expect(auth.user).toBeNull();
	});
});

describe('logout and "Sync now"', () => {
	const engine = { stop: vi.fn(), syncNow: vi.fn(async () => {}) };
	async function signedIn() {
		h.startSyncEngine.mockReturnValue(engine);
		const auth = await freshAuth();
		await auth.load();
		await vi.waitFor(() => expect(h.startSyncEngine).toHaveBeenCalledTimes(1));
		return auth;
	}
	beforeEach(() => vi.clearAllMocks());

	it('"Sync now" asks the running engine, and does nothing once signed out', async () => {
		const auth = await signedIn();
		await auth.syncNow();
		expect(engine.syncNow).toHaveBeenCalledTimes(1);
		await auth.logout();
		await auth.syncNow();
		expect(engine.syncNow).toHaveBeenCalledTimes(1);
		expect(h.startSyncEngine).toHaveBeenCalledTimes(1);
	});

	it('logout stops the engine and signs out here even when the server is unreachable', async () => {
		const auth = await signedIn();
		replies['/api/auth/logout'] = network;
		await auth.logout();
		expect(engine.stop).toHaveBeenCalledTimes(1);
		expect(auth.user).toBeNull();
	});

	// KNOWN BUG: the three buttons of the open review can still start the sync engine.
	it.fails('logout closes an open first-sync review', async () => {
		h.checkFirstSync.mockResolvedValue({ marker: 'preview' });
		const auth = await freshAuth();
		await auth.load();
		await vi.waitFor(() => expect(auth.firstSyncPreview).not.toBeNull());
		await auth.logout();
		expect(auth.firstSyncPreview).toBeNull();
	});
});
