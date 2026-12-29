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
